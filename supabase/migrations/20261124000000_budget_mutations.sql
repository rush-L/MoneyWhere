-- Offline budget writes (spec sections 12, 12.1, 14, 21, 25): the one concurrency-safe, idempotent write path for
-- monthly budgets, used by the online app and by the offline outbox replay alike.
--
-- budgets.version: starts at 1 and is raised by EVERY update, by a BEFORE UPDATE trigger, so even an old app bundle's
-- direct update (amount / rollover) moves it. Never client-writable: it is in no insert/update column grant.
--
-- apply_budget_mutation is SECURITY INVOKER, like apply_transaction_mutation was in 20261016: the existing budget RLS
-- policies and column grants (owner-only insert/update/delete, member select) stay the guard and are UNCHANGED, so
-- old cached clients that write budgets directly keep working. The function additionally answers FORBIDDEN without
-- writing anything unless the caller owns the wallet named in p_wallet_id (a member, an outsider and a former member
-- all fail that check). The wallet always comes from p_wallet_id and the id from p_budget_id, never from the payload;
-- the payload is a whitelist (CREATE: category_id, month, amount_minor, rollover; UPDATE: amount_minor, rollover).
--
-- Idempotency: budget_mutations records each APPLIED mutation id. A retry after a lost response finds it and answers
-- ALREADY_APPLIED instead of a false conflict. A CREATE that finds its own budget id already in the wallet is also
-- ALREADY_APPLIED (same client id = same queued item). A different budget already holding the (wallet, category,
-- month) key is CONFLICT/duplicate with nothing written. A stale UPDATE/DELETE is CONFLICT/version_mismatch; an
-- UPDATE of a missing budget is CONFLICT/not_found and never recreates it; a DELETE of a missing budget is
-- ALREADY_GONE. Conflicts are data, not errors. Other failures (deleted category 23503, bad amount 23514, the
-- top-level-category trigger) propagate as errors, which the client treats as permanent.
--
-- The ledger has no FK to budgets or wallets (a DELETE removes the row), and its user_id cascades from auth.users,
-- so delete_my_account (which ends with delete from auth.users) is not blocked by ledger rows.

alter table public.budgets add column version bigint not null default 1;

create function public.budgets_bump_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.version := old.version + 1;
  return new;
end $$;

create trigger budgets_bump_version before update on public.budgets
  for each row execute function public.budgets_bump_version();

create table public.budget_mutations (
  mutation_id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  budget_id uuid not null,  -- no FK: DELETE removes the row
  wallet_id uuid not null,  -- no FK: the ledger must never block deleting a wallet or an account
  op text not null check (op in ('CREATE', 'UPDATE', 'DELETE')),
  applied_version bigint not null,
  created_at timestamptz not null default now()
);
alter table public.budget_mutations enable row level security;
revoke all on public.budget_mutations from anon, authenticated;
grant select on public.budget_mutations to authenticated;
grant insert (mutation_id, budget_id, wallet_id, op, applied_version) on public.budget_mutations to authenticated;
create policy budget_mutations_select_own on public.budget_mutations for select using (user_id = auth.uid());
create policy budget_mutations_insert_own on public.budget_mutations for insert with check (user_id = auth.uid());

create function public.apply_budget_mutation(
  p_mutation_id uuid,
  p_op text,
  p_budget_id uuid,
  p_wallet_id uuid,
  p_expected_version bigint,
  p_payload jsonb default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_prev public.budget_mutations;
  v_row public.budgets;
  v_version bigint;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if p_op is null or p_op not in ('CREATE', 'UPDATE', 'DELETE') then raise exception 'invalid operation' using errcode = '22023'; end if;
  if p_op in ('CREATE', 'UPDATE') and p_payload is null then raise exception 'payload required' using errcode = '22023'; end if;

  -- Serialise replays of the same mutation id (two tabs) so the ledger check below cannot race.
  perform pg_advisory_xact_lock(hashtextextended(p_mutation_id::text, 0));
  select * into v_prev from public.budget_mutations where mutation_id = p_mutation_id;  -- RLS: own rows only
  if found then
    if v_prev.budget_id <> p_budget_id or v_prev.op <> p_op then
      raise exception 'mutation id reused for a different mutation' using errcode = '22023';
    end if;
    return jsonb_build_object('status', 'ALREADY_APPLIED', 'version', v_prev.applied_version);
  end if;

  -- Only the owner of the named wallet may go on. Nothing has been written yet.
  if not public.is_wallet_owner(p_wallet_id) then
    return jsonb_build_object('status', 'FORBIDDEN');
  end if;

  if p_op = 'CREATE' then
    begin
      insert into public.budgets (id, wallet_id, category_id, month, amount_minor, rollover)
      values (p_budget_id, p_wallet_id, (p_payload ->> 'category_id')::uuid, (p_payload ->> 'month')::date,
              (p_payload ->> 'amount_minor')::bigint, coalesce((p_payload ->> 'rollover')::boolean, false))
      returning version into v_version;
    exception when unique_violation then
      -- The savepoint rolled the insert back. Which key was it?
      select * into v_row from public.budgets where id = p_budget_id and wallet_id = p_wallet_id;
      if found then  -- this very budget id is already there: a replay whose ledger row was never written
        insert into public.budget_mutations (mutation_id, budget_id, wallet_id, op, applied_version)
        values (p_mutation_id, p_budget_id, p_wallet_id, 'CREATE', v_row.version);
        return jsonb_build_object('status', 'ALREADY_APPLIED', 'version', v_row.version);
      end if;
      select * into v_row from public.budgets
        where wallet_id = p_wallet_id and category_id = (p_payload ->> 'category_id')::uuid and month = (p_payload ->> 'month')::date;
      if found then
        return jsonb_build_object('status', 'CONFLICT', 'reason', 'duplicate', 'id', v_row.id);
      end if;
      return jsonb_build_object('status', 'FORBIDDEN');  -- the id belongs to a budget that is not in this wallet (or not visible)
    end;
    insert into public.budget_mutations (mutation_id, budget_id, wallet_id, op, applied_version)
    values (p_mutation_id, p_budget_id, p_wallet_id, 'CREATE', v_version);
    return jsonb_build_object('status', 'APPLIED', 'version', v_version);
  end if;

  if p_op = 'UPDATE' then
    update public.budgets b set
      amount_minor = (p_payload ->> 'amount_minor')::bigint,
      rollover = coalesce((p_payload ->> 'rollover')::boolean, b.rollover)
    where b.id = p_budget_id and b.wallet_id = p_wallet_id and b.version = p_expected_version
    returning b.version into v_version;
  else
    delete from public.budgets b
    where b.id = p_budget_id and b.wallet_id = p_wallet_id and b.version = p_expected_version
    returning b.version into v_version;
  end if;

  if found then
    insert into public.budget_mutations (mutation_id, budget_id, wallet_id, op, applied_version)
    values (p_mutation_id, p_budget_id, p_wallet_id, p_op, v_version);
    return jsonb_build_object('status', 'APPLIED', 'version', v_version);
  end if;

  select * into v_row from public.budgets where id = p_budget_id and wallet_id = p_wallet_id;
  if not found then
    return case p_op when 'DELETE' then jsonb_build_object('status', 'ALREADY_GONE')
                     else jsonb_build_object('status', 'CONFLICT', 'reason', 'not_found') end;
  end if;
  return jsonb_build_object('status', 'CONFLICT', 'reason', 'version_mismatch', 'version', v_row.version);
end $$;
revoke execute on function public.apply_budget_mutation(uuid, text, uuid, uuid, bigint, jsonb) from public, anon;
grant execute on function public.apply_budget_mutation(uuid, text, uuid, uuid, bigint, jsonb) to authenticated;
