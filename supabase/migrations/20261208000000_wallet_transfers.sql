-- Transfer to another wallet (spec section 10.1). Forward-only. A transfer between an account of wallet A and an account of wallet B, recorded by
-- someone who is a current member of BOTH, is stored as TWO ordinary transfer rows (one per wallet, on that wallet's own account) plus one link
-- row. Each wallet stays its own authorization boundary: the wallet derivation, account FK, account-deletion guard, realtime, exports and RLS keep
-- working per wallet.
--
--   transactions.wallet_transfer_id / wallet_transfer_leg   NULL on every ordinary row. Set together at creation by record_wallet_transfer, never
--                         changed. 'out' = on the source account in the sending wallet, 'in' = on the destination account in the receiving wallet.
--                         No client grant (insert or update). A leg has no destination account, no category and no payer: transactions_shape_check
--                         is relaxed ONLY for a row that carries a link id.
--   wallet_transfers      The pairing: link id (generated on the device, so a retry records nothing twice), the two wallets, the two transaction
--                         ids and the recorder. Composite FKs (wallet, transaction) -> transactions (wallet_id, id) ON DELETE SET NULL (transaction
--                         column): deleting one wallet (or a sole owner's delete_my_account) removes that wallet's leg and leaves the other leg
--                         with a link whose other side is NULL ("deleted wallet"). The wallet ids carry no FK, so they may dangle. created_by is
--                         ON DELETE SET NULL to auth.users: account deletion leaves the pair locked, nobody can act as the recorder, and
--                         delete_my_account needs no change (it anonymises the legs' created_by as for any transaction).
--                         RLS: readable only by a member of BOTH wallets. No write grant: only the security definer functions below write it.
--   record_wallet_transfer / update_wallet_transfer / delete_wallet_transfer / wallet_transfer_info   The only ways to create, change, remove
--                         and read the pairing. SECURITY DEFINER, search_path '', revoked from public/anon, granted to authenticated.
--   transactions_lock_wallet_transfer   BEFORE UPDATE OR DELETE on transactions (additive: apply_transaction_mutation is NOT replaced). A direct edit or delete of a
--                         leg, a change of its type, account or link fields, and adding a link to an ordinary row are refused with MW025 under every
--                         writer. Exempt: update_wallet_transfer / delete_wallet_transfer (flag AND PL/pgSQL call stack, like delete_my_account's
--                         proof, so a client cannot forge it), delete_my_account's anonymising created_by update (no guarded column changes), and a
--                         delete once the wallet row is gone (a whole-wallet delete cascades).
--   refuse_wallet_transfer_link   BEFORE INSERT/UPDATE on every table that can point at a transaction (settlement link, splits, income allocations,
--                         event adjustments, receipts, loan extra payments, installment purchase/fee): a leg can never be adopted by them.
--   account_summaries     Replaced: the 'in' leg credits its own account (the one place server-side balance code changes).
--
-- Error codes: MW025 a transfer between two wallets cannot be edited or deleted as a plain transaction (a rule violation: the offline layer makes an
--   outbox item BLOCKED, never retried). Also used: MW002 a wallet is archived, 42501 not allowed, 22023 invalid argument, 28000 not signed in.
-- Account refusal: a missing, equal, same-wallet, foreign or non-member account is ONE generic 22023, so another wallet and its accounts are never
--   revealed to a member of only one wallet.

-- ---------------------------------------------------------------------------------------------------------
-- 1. Columns and shape
-- ---------------------------------------------------------------------------------------------------------
alter table public.transactions add column wallet_transfer_id uuid;
alter table public.transactions add column wallet_transfer_leg text;
alter table public.transactions add constraint transactions_wallet_transfer_leg_check
  check ((wallet_transfer_id is null) = (wallet_transfer_leg is null) and (wallet_transfer_leg is null or wallet_transfer_leg in ('out', 'in')));
create unique index transactions_wallet_transfer_leg_key on public.transactions (wallet_transfer_id, wallet_transfer_leg) where wallet_transfer_id is not null;

alter table public.transactions drop constraint transactions_shape_check;
alter table public.transactions add constraint transactions_shape_check check (
  case when type = 'transfer'
    then category_id is null and paid_by_user_id is null
         and case when wallet_transfer_id is null
               then destination_account_id is not null and account_id <> destination_account_id
               else destination_account_id is null end
    else destination_account_id is null and wallet_transfer_id is null
  end);

-- ---------------------------------------------------------------------------------------------------------
-- 2. The link table
-- ---------------------------------------------------------------------------------------------------------
create table public.wallet_transfers (
  id uuid primary key,
  out_wallet_id uuid not null,
  in_wallet_id uuid not null,
  out_transaction_id uuid,
  in_transaction_id uuid,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint wallet_transfers_wallets_check check (out_wallet_id <> in_wallet_id),
  constraint wallet_transfers_out_key unique (out_transaction_id),
  constraint wallet_transfers_in_key unique (in_transaction_id),
  constraint wallet_transfers_out_fkey foreign key (out_wallet_id, out_transaction_id) references public.transactions (wallet_id, id) on delete set null (out_transaction_id),
  constraint wallet_transfers_in_fkey foreign key (in_wallet_id, in_transaction_id) references public.transactions (wallet_id, id) on delete set null (in_transaction_id)
);
alter table public.wallet_transfers enable row level security;
revoke all on public.wallet_transfers from anon, authenticated;
grant select on public.wallet_transfers to authenticated;
create policy wallet_transfers_select_both on public.wallet_transfers for select
  using (public.is_wallet_member(out_wallet_id) and public.is_wallet_member(in_wallet_id));

-- ---------------------------------------------------------------------------------------------------------
-- 3. The lock (MW025)
-- ---------------------------------------------------------------------------------------------------------
create function public.transactions_lock_wallet_transfer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_stack text;
begin
  if tg_op = 'DELETE' then
    if old.wallet_transfer_id is null then return old; end if;
    if not exists (select 1 from public.wallets where id = old.wallet_id) then return old; end if; -- a whole-wallet delete cascades
    if current_setting('app.wallet_transfer', true) = 'on' then
      get diagnostics v_stack = pg_context;
      if v_stack like '%PL/pgSQL function %delete_wallet_transfer(%' then return old; end if;
    end if;
    raise exception 'this transfer moves money between two wallets' using errcode = 'MW025';
  end if;

  if old.wallet_transfer_id is null then
    if new.wallet_transfer_id is not null or new.wallet_transfer_leg is not null then
      raise exception 'this transfer moves money between two wallets' using errcode = 'MW025';
    end if;
    return new;
  end if;

  get diagnostics v_stack = pg_context;
  if current_setting('app.wallet_transfer', true) = 'on' and v_stack like '%PL/pgSQL function %update_wallet_transfer(%' then
    -- the recorder's edit: amount, date and note only
    if (new.account_id, new.destination_account_id, new.type, new.category_id, new.paid_by_user_id, new.wallet_transfer_id, new.wallet_transfer_leg)
       is distinct from
       (old.account_id, old.destination_account_id, old.type, old.category_id, old.paid_by_user_id, old.wallet_transfer_id, old.wallet_transfer_leg) then
      raise exception 'this transfer moves money between two wallets' using errcode = 'MW025';
    end if;
    return new;
  end if;
  if (new.account_id, new.destination_account_id, new.type, new.amount_minor, new.date, new.note, new.category_id, new.paid_by_user_id, new.wallet_transfer_id, new.wallet_transfer_leg)
     is distinct from
     (old.account_id, old.destination_account_id, old.type, old.amount_minor, old.date, old.note, old.category_id, old.paid_by_user_id, old.wallet_transfer_id, old.wallet_transfer_leg)
     or v_stack like '%apply_transaction_mutation(%' then -- even an edit that changes nothing is a refused edit
    raise exception 'this transfer moves money between two wallets' using errcode = 'MW025';
  end if;
  return new; -- delete_my_account's anonymising created_by update, updated_at, version
end $$;
revoke execute on function public.transactions_lock_wallet_transfer() from public, anon, authenticated;
create trigger transactions_lock_wallet_transfer before update or delete on public.transactions
  for each row execute function public.transactions_lock_wallet_transfer();

-- ---------------------------------------------------------------------------------------------------------
-- 4. Never combined with the other links
-- ---------------------------------------------------------------------------------------------------------
create function public.refuse_wallet_transfer_link() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row jsonb := to_jsonb(new);
  v_col text;
  v_id uuid;
begin
  foreach v_col in array tg_argv loop
    v_id := nullif(v_row ->> v_col, '')::uuid;
    if v_id is not null and exists (select 1 from public.transactions where id = v_id and wallet_transfer_id is not null) then
      raise exception 'a transfer between two wallets cannot be combined with this' using errcode = '22023';
    end if;
  end loop;
  return new;
end $$;
revoke execute on function public.refuse_wallet_transfer_link() from public, anon, authenticated;
create trigger split_settlements_refuse_wallet_transfer before insert or update on public.split_settlements
  for each row execute function public.refuse_wallet_transfer_link('transfer_transaction_id');
create trigger transaction_splits_refuse_wallet_transfer before insert or update on public.transaction_splits
  for each row execute function public.refuse_wallet_transfer_link('transaction_id');
create trigger income_allocations_refuse_wallet_transfer before insert or update on public.income_allocations
  for each row execute function public.refuse_wallet_transfer_link('transaction_id');
create trigger event_adjustments_refuse_wallet_transfer before insert or update on public.event_adjustments
  for each row execute function public.refuse_wallet_transfer_link('transaction_id');
create trigger receipts_refuse_wallet_transfer before insert or update on public.receipts
  for each row execute function public.refuse_wallet_transfer_link('transaction_id');
create trigger loan_extra_payments_refuse_wallet_transfer before insert or update on public.loan_extra_payments
  for each row execute function public.refuse_wallet_transfer_link('transaction_id');
create trigger installment_plans_refuse_wallet_transfer before insert or update on public.installment_plans
  for each row execute function public.refuse_wallet_transfer_link('purchase_transaction_id', 'fee_transaction_id');

-- ---------------------------------------------------------------------------------------------------------
-- 5. Balances: the 'in' leg credits its own account (identical to 20261101000000 otherwise)
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.account_summaries(p_wallet_id uuid)
returns table (
  account_id uuid,
  wallet_id uuid,
  account_name text,
  account_type text,
  holder text,
  currency text,
  opening_balance_minor bigint,
  current_balance_minor bigint,
  has_transactions boolean,
  credit_limit_minor bigint,
  due_day smallint
)
language sql stable security invoker set search_path = '' as $$
  select a.id, a.wallet_id, a.name, a.type, a.holder, a.currency, a.opening_balance_minor,
         (a.opening_balance_minor + coalesce(sum(
            case
              when t.type = 'income'   and t.account_id = a.id then t.amount_minor
              when t.type = 'expense'  and t.account_id = a.id then -t.amount_minor
              when t.type = 'transfer' and t.wallet_transfer_leg = 'in' and t.account_id = a.id then t.amount_minor
              when t.type = 'transfer' and t.account_id = a.id then -t.amount_minor
              when t.type = 'transfer' and t.destination_account_id = a.id then t.amount_minor
              else 0
            end), 0))::bigint,
         count(t.id) > 0,
         a.credit_limit_minor, a.due_day
  from public.accounts a
  left join public.transactions t
    on t.wallet_id = a.wallet_id and (t.account_id = a.id or t.destination_account_id = a.id)
  where a.wallet_id = p_wallet_id
  group by a.id
  order by a.created_at, a.id
$$;

-- ---------------------------------------------------------------------------------------------------------
-- 6. Record
-- ---------------------------------------------------------------------------------------------------------
create function public.record_wallet_transfer(
  p_link_id uuid,
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_amount_minor bigint,
  p_date date,
  p_note text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(p_note), '');
  v_from public.accounts;
  v_to public.accounts;
  v_link public.wallet_transfers;
  v_out public.transactions;
  v_in public.transactions;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_link_id is null then raise exception 'a transfer id is required' using errcode = '22023'; end if;
  if p_amount_minor is null or p_amount_minor < 1 or p_amount_minor > 9007199254740991 then raise exception 'the amount must be greater than zero' using errcode = '22023'; end if;
  if p_date is null then raise exception 'a date is required' using errcode = '22023'; end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'the note is too long' using errcode = '22023'; end if;

  select * into v_from from public.accounts where id = p_from_account_id;
  select * into v_to from public.accounts where id = p_to_account_id;
  if v_from.id is null or v_to.id is null or v_from.wallet_id = v_to.wallet_id
     or not public.is_wallet_member(v_from.wallet_id) or not public.is_wallet_member(v_to.wallet_id) then
    raise exception 'choose one account of this wallet and one account of another wallet you belong to' using errcode = '22023';
  end if;

  -- Idempotency: the same caller replaying the same call gets the stored pair; any other use of the id is refused.
  perform pg_advisory_xact_lock(hashtextextended('wallet_transfer:' || p_link_id::text, 0));
  select * into v_link from public.wallet_transfers where id = p_link_id;
  if found then
    select * into v_out from public.transactions where id = v_link.out_transaction_id;
    select * into v_in from public.transactions where id = v_link.in_transaction_id;
    if v_out.id is not null and v_in.id is not null and v_link.created_by = v_uid
       and v_out.account_id = p_from_account_id and v_in.account_id = p_to_account_id
       and v_out.amount_minor = p_amount_minor and v_out.date = p_date and v_out.note is not distinct from v_note then
      return jsonb_build_object('link_id', v_link.id, 'out_transaction_id', v_out.id, 'in_transaction_id', v_in.id, 'version', v_out.version);
    end if;
    raise exception 'transfer id reused' using errcode = '22023';
  end if;

  perform public.assert_wallet_writable(v_from.wallet_id); -- MW002
  perform public.assert_wallet_writable(v_to.wallet_id);
  if v_from.currency <> v_to.currency then raise exception 'both wallets must use the same currency' using errcode = '22023'; end if;

  insert into public.wallet_transfers (id, out_wallet_id, in_wallet_id, created_by) values (p_link_id, v_from.wallet_id, v_to.wallet_id, v_uid);
  -- Normal INSERTs, so every transaction trigger runs: created_by = auth.uid(), wallet from the account, archived guard.
  insert into public.transactions (id, account_id, type, amount_minor, date, note, wallet_transfer_id, wallet_transfer_leg)
  values (gen_random_uuid(), p_from_account_id, 'transfer', p_amount_minor, p_date, v_note, p_link_id, 'out') returning * into v_out;
  insert into public.transactions (id, account_id, type, amount_minor, date, note, wallet_transfer_id, wallet_transfer_leg)
  values (gen_random_uuid(), p_to_account_id, 'transfer', p_amount_minor, p_date, v_note, p_link_id, 'in') returning * into v_in;
  update public.wallet_transfers set out_transaction_id = v_out.id, in_transaction_id = v_in.id where id = p_link_id;

  return jsonb_build_object('link_id', p_link_id, 'out_transaction_id', v_out.id, 'in_transaction_id', v_in.id, 'version', v_out.version);
end $$;
revoke execute on function public.record_wallet_transfer(uuid, uuid, uuid, bigint, date, text) from public, anon;
grant execute on function public.record_wallet_transfer(uuid, uuid, uuid, bigint, date, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- 7. Edit (amount, date, note) on both sides, versioned
-- ---------------------------------------------------------------------------------------------------------
create function public.update_wallet_transfer(
  p_link_id uuid,
  p_expected_version bigint,
  p_amount_minor bigint,
  p_date date,
  p_note text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(p_note), '');
  v_link public.wallet_transfers;
  v_out public.transactions;
  v_in public.transactions;
  v_version bigint;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_link from public.wallet_transfers where id = p_link_id;
  -- One answer for "no such transfer", "not yours" and "no longer a member of both": nothing about the other wallet is revealed.
  if not found or v_link.created_by is distinct from v_uid or v_link.out_transaction_id is null or v_link.in_transaction_id is null
     or not public.is_wallet_member(v_link.out_wallet_id) or not public.is_wallet_member(v_link.in_wallet_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_expected_version is null then raise exception 'a version is required' using errcode = '22023'; end if;
  if p_amount_minor is null or p_amount_minor < 1 or p_amount_minor > 9007199254740991 then raise exception 'the amount must be greater than zero' using errcode = '22023'; end if;
  if p_date is null then raise exception 'a date is required' using errcode = '22023'; end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'the note is too long' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended('wallet_transfer:' || p_link_id::text, 0));
  perform public.assert_wallet_writable(v_link.out_wallet_id); -- MW002
  perform public.assert_wallet_writable(v_link.in_wallet_id);
  select * into v_out from public.transactions where id = v_link.out_transaction_id for update;
  select * into v_in from public.transactions where id = v_link.in_transaction_id for update;
  if v_out.id is null or v_in.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if v_out.version <> p_expected_version or v_in.version <> p_expected_version then
    return jsonb_build_object('status', 'CONFLICT', 'version', greatest(v_out.version, v_in.version));
  end if;

  perform set_config('app.wallet_transfer', 'on', true);
  update public.transactions set amount_minor = p_amount_minor, date = p_date, note = v_note where id in (v_out.id, v_in.id);
  perform set_config('app.wallet_transfer', 'off', true);
  select version into v_version from public.transactions where id = v_out.id;
  return jsonb_build_object('status', 'APPLIED', 'version', v_version);
end $$;
revoke execute on function public.update_wallet_transfer(uuid, bigint, bigint, date, text) from public, anon;
grant execute on function public.update_wallet_transfer(uuid, bigint, bigint, date, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- 8. Delete both sides and the link (or the one surviving side when the other wallet is gone)
-- ---------------------------------------------------------------------------------------------------------
create function public.delete_wallet_transfer(p_link_id uuid, p_expected_version bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_link public.wallet_transfers;
  v_out public.transactions;
  v_in public.transactions;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_link_id is null or p_expected_version is null then raise exception 'a transfer id and version are required' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('wallet_transfer:' || p_link_id::text, 0));
  select * into v_link from public.wallet_transfers where id = p_link_id;
  if not found then return jsonb_build_object('status', 'ALREADY_GONE'); end if;
  if v_link.created_by is distinct from v_uid then raise exception 'not allowed' using errcode = '42501'; end if;
  if v_link.out_transaction_id is not null and v_link.in_transaction_id is not null then
    if not (public.is_wallet_member(v_link.out_wallet_id) and public.is_wallet_member(v_link.in_wallet_id)) then
      raise exception 'not allowed' using errcode = '42501';
    end if;
  elsif v_link.out_transaction_id is not null then
    if not public.is_wallet_member(v_link.out_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  elsif v_link.in_transaction_id is not null then
    if not public.is_wallet_member(v_link.in_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  else
    raise exception 'not allowed' using errcode = '42501';
  end if;

  if v_link.out_transaction_id is not null then
    perform public.assert_wallet_writable(v_link.out_wallet_id); -- MW002
    select * into v_out from public.transactions where id = v_link.out_transaction_id for update;
  end if;
  if v_link.in_transaction_id is not null then
    perform public.assert_wallet_writable(v_link.in_wallet_id);
    select * into v_in from public.transactions where id = v_link.in_transaction_id for update;
  end if;
  if (v_out.id is not null and v_out.version <> p_expected_version) or (v_in.id is not null and v_in.version <> p_expected_version) then
    return jsonb_build_object('status', 'CONFLICT', 'version', greatest(coalesce(v_out.version, 0), coalesce(v_in.version, 0)));
  end if;

  perform set_config('app.wallet_transfer', 'on', true);
  delete from public.transactions where id in (v_out.id, v_in.id);
  perform set_config('app.wallet_transfer', 'off', true);
  delete from public.wallet_transfers where id = p_link_id;
  return jsonb_build_object('status', 'APPLIED');
end $$;
revoke execute on function public.delete_wallet_transfer(uuid, bigint) from public, anon;
grant execute on function public.delete_wallet_transfer(uuid, bigint) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- 9. What the transaction list shows for each leg of a wallet (the link table itself stays unreadable to a member of one wallet)
--    state: 'both' (caller is a member of both wallets: other wallet and account named), 'one' (member of only this wallet: nothing
--    about the other wallet), 'deleted' (the other side is gone). can_manage: the recorder, still a member of both ('both') or of this
--    wallet ('deleted': delete only). The recorder's name is for a member of only one wallet: the leg's own created_by, a co-member.
-- ---------------------------------------------------------------------------------------------------------
create function public.wallet_transfer_info(p_wallet_id uuid)
returns table (
  transaction_id uuid,
  link_id uuid,
  leg text,
  state text,
  other_wallet_id uuid,
  other_wallet_name text,
  other_account_id uuid,
  other_account_name text,
  other_account_type text,
  can_manage boolean
)
language sql stable security definer set search_path = '' as $$
  select t.id, t.wallet_transfer_id, t.wallet_transfer_leg,
         case when o.id is null then 'deleted' when public.is_wallet_member(o.wallet_id) then 'both' else 'one' end,
         case when o.id is not null and public.is_wallet_member(o.wallet_id) then o.wallet_id end,
         case when o.id is not null and public.is_wallet_member(o.wallet_id) then w.name end,
         case when o.id is not null and public.is_wallet_member(o.wallet_id) then o.account_id end,
         case when o.id is not null and public.is_wallet_member(o.wallet_id) then oa.name end,
         case when o.id is not null and public.is_wallet_member(o.wallet_id) then oa.type end,
         l.created_by is not distinct from auth.uid() and l.created_by is not null and (o.id is null or public.is_wallet_member(o.wallet_id))
  from public.transactions t
  join public.wallet_transfers l on l.id = t.wallet_transfer_id
  left join public.transactions o on o.id = case t.wallet_transfer_leg when 'out' then l.in_transaction_id else l.out_transaction_id end
  left join public.wallets w on w.id = o.wallet_id
  left join public.accounts oa on oa.id = o.account_id
  where t.wallet_id = p_wallet_id and public.is_wallet_member(p_wallet_id)
  order by t.id
$$;
revoke execute on function public.wallet_transfer_info(uuid) from public, anon;
grant execute on function public.wallet_transfer_info(uuid) to authenticated;
