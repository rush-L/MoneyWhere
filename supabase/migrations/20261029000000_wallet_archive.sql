-- Wallet archive (spec section 5). A wallet-wide, owner-only, reversible read-only state for TRANSACTIONS.
--   * wallets.archived_at (null = active). NOT in any column grant: clients cannot write it directly, only the two RPCs can.
--   * Blocked while archived, for owner AND member, with the distinct SQLSTATE 'MW002' ("wallet is archived"):
--       - transaction INSERT / UPDATE: a BEFORE trigger (covers the direct insert and every UPDATE path)
--       - apply_transaction_mutation, UPDATE and DELETE: an explicit check, so a stale-version attempt is also MW002
--         (not CONFLICT) and the outbox item becomes BLOCKED. DELETE is deliberately NOT guarded by a trigger: a wallet
--         delete cascades to its transactions and must keep working.
--       - create_wallet_invitation (MW002) and accept_wallet_invitation (the same generic {ok:false} as an invalid
--         link, token NOT consumed, so the archived state is not leaked)
--   * archive_wallet revokes every open invitation in the SAME transaction. unarchive_wallet does not restore them.
--   * Everything else is untouched and still allowed: reads, export, owner CRUD on accounts / categories / budgets,
--     rename, revoke invitation, remove member, leave, transfer ownership, wallet delete, delete_my_account.
--
-- Concurrency. Every guarded write takes `select ... from wallets for share` (assert_wallet_writable) and holds it to the
-- end of its transaction; archive_wallet's UPDATE takes FOR NO KEY UPDATE, which conflicts with FOR SHARE. So a write
-- either commits before the archive (the archive waits for it) or starts after it and sees archived_at (READ COMMITTED
-- re-reads the newest row version after waiting). A plain read, or the FK's key-share lock alone, would not be enough.
-- Lock order: wallet_members -> wallet_invitations -> wallets, the same as delete_my_account (D9). accept_wallet_invitation
-- locks the invitation row first and the wallet second, so archive_wallet must lock the open invitations BEFORE it
-- updates the wallet, or the two could deadlock.

alter table public.wallets add column archived_at timestamptz;
-- No grant change: `update (name)` stays the only client-writable column. archived_at has no grant, which is intended.

-- ---------------------------------------------------------------------------------------------------------
-- Internal guard: raises MW002 when the wallet is archived. VOLATILE on purpose (a lock clause is not allowed in a
-- STABLE function). An unknown wallet is not archived (the callers' own FK / RLS checks decide those).
-- ---------------------------------------------------------------------------------------------------------
create function public.assert_wallet_writable(p_wallet_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_archived timestamptz;
begin
  select archived_at into v_archived from public.wallets where id = p_wallet_id for share;
  if v_archived is not null then
    raise exception 'wallet is archived' using errcode = 'MW002';
  end if;
end $$;
revoke execute on function public.assert_wallet_writable(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Transactions: INSERT and UPDATE are refused while the wallet is archived.
--   * The TRIGGER is named transactions_wallet_archived so it fires after transactions_set_owner (triggers run in name
--     order; set_owner derives wallet_id on INSERT). The wallet is also looked up from the account here, so the order is not load-bearing.
--   * An INSERT whose id already exists is let through: it can only end in the unique violation (23505) that the
--     outbox replay already treats as "an earlier attempt committed". Refusing it here would turn a lost-response
--     replay of a transaction that DID reach the server into a BLOCKED item. Nothing is written on that path.
--   * The anonymizing UPDATE inside delete_my_account is exempt (archived wallets are treated like active ones there).
--     Same proof as D9's payer rule: the transaction-local flag AND the PL/pgSQL call stack must show delete_my_account.
-- ---------------------------------------------------------------------------------------------------------
create function public.transactions_guard_archived() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_stack text;
  v_wallet uuid;
begin
  if tg_op = 'INSERT' then
    v_wallet := coalesce(new.wallet_id, (select wallet_id from public.accounts where id = new.account_id));
    if v_wallet is null then return new; end if; -- unknown account: NOT NULL / FK decide
    if exists (select 1 from public.transactions where id = new.id) then return new; end if;
    perform public.assert_wallet_writable(v_wallet);
  else
    if current_setting('app.account_deletion', true) = 'on' then
      get diagnostics v_stack = pg_context;
      if v_stack like '%PL/pgSQL function %delete_my_account(uuid[])%' then return new; end if;
    end if;
    perform public.assert_wallet_writable(old.wallet_id); -- wallet_id is immutable
  end if;
  return new;
end $$;
revoke execute on function public.transactions_guard_archived() from public, anon, authenticated;

create trigger transactions_wallet_archived before insert or update on public.transactions
  for each row execute function public.transactions_guard_archived();

-- ---------------------------------------------------------------------------------------------------------
-- apply_transaction_mutation: identical to 20261027000000 (D9) except the declared v_wallet and the archive check
-- after the idempotency lookup. A replay of an already-applied mutation still answers ALREADY_APPLIED; a rejected
-- mutation raises before anything is written, so no ledger row exists and a retry after unarchive is not "already applied".
-- Only rows the caller can see are checked, so the archived state is not revealed to a non-member.
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.apply_transaction_mutation(
  p_mutation_id uuid,
  p_op text,
  p_transaction_id uuid,
  p_expected_version bigint,
  p_payload jsonb default null,
  p_own_only boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_prev public.transaction_mutations;
  v_row public.transactions;
  v_version bigint;
  v_wallet uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if p_op not in ('UPDATE', 'DELETE') then raise exception 'invalid operation' using errcode = '22023'; end if;
  if p_op = 'UPDATE' and p_payload is null then raise exception 'payload required' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || p_mutation_id::text, 0));
  select * into v_prev from public.transaction_mutations where mutation_id = p_mutation_id and user_id = v_uid;
  if found then
    if v_prev.transaction_id <> p_transaction_id or v_prev.op <> p_op then
      raise exception 'mutation id reused for a different mutation' using errcode = '22023';
    end if;
    return jsonb_build_object('status', 'ALREADY_APPLIED', 'version', v_prev.applied_version);
  end if;

  select t.wallet_id into v_wallet from public.transactions t where t.id = p_transaction_id and public.is_wallet_member(t.wallet_id);
  if found then perform public.assert_wallet_writable(v_wallet); end if;

  if p_op = 'UPDATE' then
    -- Whitelisted columns only. wallet_id / created_by / version are never read from the payload.
    update public.transactions t set
      account_id = (p_payload ->> 'account_id')::uuid,
      destination_account_id = (p_payload ->> 'destination_account_id')::uuid,
      category_id = (p_payload ->> 'category_id')::uuid,
      type = p_payload ->> 'type',
      amount_minor = (p_payload ->> 'amount_minor')::bigint,
      date = (p_payload ->> 'date')::date,
      note = p_payload ->> 'note',
      paid_by_user_id = case
        when p_payload ->> 'type' = 'transfer' then null
        when t.type = 'transfer' then coalesce((p_payload ->> 'paid_by_user_id')::uuid, v_uid)
        else coalesce((p_payload ->> 'paid_by_user_id')::uuid, t.paid_by_user_id)
      end
    where t.id = p_transaction_id and t.version = p_expected_version
      and public.can_manage_transaction(t.wallet_id, t.created_by)
      and (not p_own_only or t.created_by = v_uid)
    returning t.version into v_version;
  else
    delete from public.transactions t
    where t.id = p_transaction_id and t.version = p_expected_version
      and public.can_manage_transaction(t.wallet_id, t.created_by)
      and (not p_own_only or t.created_by = v_uid)
    returning t.version into v_version;
  end if;

  if found then
    insert into public.transaction_mutations (mutation_id, user_id, transaction_id, op, applied_version)
    values (p_mutation_id, v_uid, p_transaction_id, p_op, v_version);
    return jsonb_build_object('status', 'APPLIED', 'version', v_version);
  end if;

  select * into v_row from public.transactions where id = p_transaction_id and public.is_wallet_member(wallet_id);
  if not found then
    return case p_op when 'DELETE' then jsonb_build_object('status', 'ALREADY_GONE')
                     else jsonb_build_object('status', 'CONFLICT', 'reason', 'not_found') end;
  end if;
  if (p_own_only and v_row.created_by <> v_uid) or not public.can_manage_transaction(v_row.wallet_id, v_row.created_by) then
    return jsonb_build_object('status', 'FORBIDDEN');
  end if;
  return jsonb_build_object('status', 'CONFLICT', 'reason', 'version_mismatch', 'version', v_row.version);
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Invitations. create_wallet_invitation and accept_wallet_invitation are 20261023000000 plus the archive check only.
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.create_wallet_invitation(p_wallet_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_token text;
  v_row public.wallet_invitations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_owner(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.assert_wallet_writable(p_wallet_id);
  if not public.membership_rate_check('invite_create', 20, interval '1 hour') then
    raise exception 'rate limit exceeded' using errcode = '54000';
  end if;
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.wallet_invitations (wallet_id, created_by, token_hash)
  values (p_wallet_id, auth.uid(), sha256(convert_to(v_token, 'utf8')))
  returning * into v_row;
  return jsonb_build_object('id', v_row.id, 'token', v_token, 'expires_at', v_row.expires_at);
end $$;

create or replace function public.accept_wallet_invitation(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.wallet_invitations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.membership_rate_check('invite_attempt', 20, interval '15 minutes') then
    raise exception 'rate limit exceeded' using errcode = '54000';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false); end if;
  -- The row lock makes acceptance single-use: a concurrent or replayed accept waits here, then sees accepted_at set.
  select * into v_inv from public.wallet_invitations where token_hash = sha256(convert_to(p_token, 'utf8')) for update;
  if not found or v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now() then
    return jsonb_build_object('ok', false);
  end if;
  -- Archived wallet: indistinguishable from an invalid link, and the invitation is left as it was. The wallet row is
  -- locked FOR SHARE (after the invitation row, like everywhere else) so a concurrent archive cannot slip past.
  perform 1 from public.wallets where id = v_inv.wallet_id and archived_at is null for share;
  if not found then return jsonb_build_object('ok', false); end if;
  -- Already a member: succeed without consuming the invitation.
  if exists (select 1 from public.wallet_members where wallet_id = v_inv.wallet_id and user_id = auth.uid()) then
    return jsonb_build_object('ok', true, 'wallet_id', v_inv.wallet_id, 'joined', false);
  end if;
  update public.wallet_invitations set accepted_at = now(), accepted_by = auth.uid() where id = v_inv.id;
  insert into public.wallet_members (wallet_id, user_id, role) values (v_inv.wallet_id, auth.uid(), 'member');
  return jsonb_build_object('ok', true, 'wallet_id', v_inv.wallet_id, 'joined', true);
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Owner: archive / unarchive. Idempotent: repeating either is a no-op that keeps the original timestamp.
-- The caller's owner row is locked FOR SHARE first (a concurrent ownership transfer takes it FOR UPDATE), so a
-- demoted owner cannot archive; then the open invitations, then the wallet (see the lock order above).
-- ---------------------------------------------------------------------------------------------------------
create function public.archive_wallet(p_wallet_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_owner(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform 1 from public.wallet_members where wallet_id = p_wallet_id and user_id = auth.uid() and role = 'owner' for share;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  perform 1 from public.wallet_invitations
    where wallet_id = p_wallet_id and accepted_at is null and revoked_at is null order by id for update;
  update public.wallets set archived_at = now() where id = p_wallet_id and archived_at is null;
  -- A new statement after the wallet update: sees any invitation committed while we waited for the wallet lock.
  update public.wallet_invitations set revoked_at = now()
    where wallet_id = p_wallet_id and accepted_at is null and revoked_at is null;
end $$;

create function public.unarchive_wallet(p_wallet_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_owner(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform 1 from public.wallet_members where wallet_id = p_wallet_id and user_id = auth.uid() and role = 'owner' for share;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.wallets set archived_at = null where id = p_wallet_id and archived_at is not null;
end $$;

revoke execute on function public.archive_wallet(uuid), public.unarchive_wallet(uuid) from public, anon;
grant execute on function public.archive_wallet(uuid), public.unarchive_wallet(uuid) to authenticated;
