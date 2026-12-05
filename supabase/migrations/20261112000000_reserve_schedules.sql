-- Scheduled reserving for reserved funds (spec section 12.3, "Scheduled reserving"). A schedule only DESCRIBES a repeating reserve,
-- like a recurring rule (20261031000000): nothing is created by the database or the app on its own. A person reserves an occurrence
-- (a normal reserve entry that carries the occurrence date) or skips it (a row in reserved_fund_skips). Occurrences are never stored.
--
--   reserved_funds          Five new nullable columns hold AT MOST ONE schedule per fund: schedule_amount_minor (1..safe integer),
--                           schedule_frequency ('weekly' | 'monthly'), schedule_interval (1..12), schedule_start_date and the optional
--                           schedule_end_date (on or after the start). All of the first four are set or all are empty, and the end date
--                           is empty without a schedule (CHECK, 23514). They are added to the column-level INSERT and UPDATE grants; the
--                           existing policies already let any current member change a fund, which is the spec: every member sets,
--                           changes or removes a schedule. Removing it = setting all five to NULL.
--   reserved_fund_entries   occurrence_date, settable on INSERT only (there is still no UPDATE grant, so it can never change). Only a
--                           RESERVE entry can carry one (CHECK, 23514). Unique per (fund_id, occurrence_date): at most one entry per
--                           occurrence, a second one fails with 23505 ("This reserve was already recorded."). The entry keeps its date
--                           when the schedule changes or is removed.
--   reserved_fund_skips     (fund_id, occurrence_date) = "this occurrence was skipped". select / insert / delete by any current member
--                           (the policies mirror recurring_skips); wallet_id and created_by are set by trigger and are in no grant.
--                           Rows go with their fund (cascade). Allowed while the wallet is archived, like every fund write.
--
-- Error codes (continuing MW001..MW009):
--   MW010  a skip is refused because a reserve entry is already linked to that occurrence (the app says it was already recorded).
--   Also used: 23505 a second reserve entry for the same (fund, occurrence date),
--              23514 a partial or invalid schedule, or occurrence_date on a release.
--
-- Decisions worth knowing:
--   * Skip and reserve cannot both succeed: both take the same per-occurrence advisory lock (reserved_fund_occurrence_lock) held to the
--     end of the transaction. The skip's BEFORE INSERT trigger refuses (MW010) when an entry exists; the entry's AFTER INSERT trigger
--     deletes a skip of the same occurrence, so a reserve that wins the race removes the skip (the entry wins). Same design as
--     recurring_skips / transactions_after_recurring_insert.
--   * A non-member only gets the RLS refusal, never a state-dependent error: the skip guard returns early for a non-member and for an
--     unknown fund (the FK / NOT NULL decide), and the entry's AFTER trigger only runs for a row RLS already accepted.
--   * Fund writes are allowed in an archived wallet (20261111000000), so neither skips nor entries call assert_wallet_writable. Archived
--     wallets are not shown on the Dashboard or in the notification centre, so nothing is offered as due there.
--   * The server does not check that an occurrence date lies on the schedule, nor amounts against balances (balances depend on offline
--     changes it cannot see), exactly like recurring occurrences and fund entries.

-- ---------------------------------------------------------------------------------------------------------
-- Funds: the schedule
-- ---------------------------------------------------------------------------------------------------------
alter table public.reserved_funds
  add column schedule_amount_minor bigint check (schedule_amount_minor is null or schedule_amount_minor between 1 and 9007199254740991),
  add column schedule_frequency text check (schedule_frequency is null or schedule_frequency in ('weekly', 'monthly')),
  add column schedule_interval smallint check (schedule_interval is null or schedule_interval between 1 and 12),
  add column schedule_start_date date,
  add column schedule_end_date date;

alter table public.reserved_funds add constraint reserved_funds_schedule_check check (
  case when schedule_amount_minor is null
    then schedule_frequency is null and schedule_interval is null and schedule_start_date is null and schedule_end_date is null
    else schedule_frequency is not null and schedule_interval is not null and schedule_start_date is not null
         and (schedule_end_date is null or schedule_end_date >= schedule_start_date)
  end);

grant insert (schedule_amount_minor, schedule_frequency, schedule_interval, schedule_start_date, schedule_end_date) on public.reserved_funds to authenticated;
grant update (schedule_amount_minor, schedule_frequency, schedule_interval, schedule_start_date, schedule_end_date) on public.reserved_funds to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Entries: the occurrence they reserve
-- ---------------------------------------------------------------------------------------------------------
alter table public.reserved_fund_entries add column occurrence_date date;
alter table public.reserved_fund_entries add constraint reserved_fund_entries_occurrence_check check (occurrence_date is null or kind = 'reserve');
-- At most one entry per occurrence (NULL dates never collide).
create unique index reserved_fund_entries_occurrence_key on public.reserved_fund_entries (fund_id, occurrence_date) where occurrence_date is not null;

-- INSERT only. There is deliberately no UPDATE grant on this table.
grant insert (occurrence_date) on public.reserved_fund_entries to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Skips
-- ---------------------------------------------------------------------------------------------------------
create table public.reserved_fund_skips (
  fund_id uuid not null,
  occurrence_date date not null,
  -- Never client-supplied: both come from the fund / auth.uid() by trigger.
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  created_by uuid references auth.users (id), -- NULL once that account is deleted
  created_at timestamptz not null default now(),
  primary key (fund_id, occurrence_date),
  foreign key (wallet_id, fund_id) references public.reserved_funds (wallet_id, id) on delete cascade
);
create index reserved_fund_skips_wallet_id_idx on public.reserved_fund_skips (wallet_id);
create index reserved_fund_skips_created_by_idx on public.reserved_fund_skips (created_by);

-- One lock per occurrence, shared by skip and reserve, held to the end of the transaction.
create function public.reserved_fund_occurrence_lock(p_fund_id uuid, p_date date) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('reserved_fund:' || p_fund_id::text || ':' || p_date::text, 0))
$$;
revoke execute on function public.reserved_fund_occurrence_lock(uuid, date) from public, anon, authenticated;

create function public.reserved_fund_skips_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select wallet_id into new.wallet_id from public.reserved_funds where id = new.fund_id;
  new.created_by := auth.uid();
  if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  -- Unknown fund: the FK / NOT NULL decide. A non-member gets only the RLS refusal, never a state-dependent error.
  if new.wallet_id is null or not public.is_wallet_member(new.wallet_id) then return new; end if;
  perform public.reserved_fund_occurrence_lock(new.fund_id, new.occurrence_date);
  if exists (select 1 from public.reserved_fund_entries where fund_id = new.fund_id and occurrence_date = new.occurrence_date) then
    raise exception 'occurrence already reserved' using errcode = 'MW010';
  end if;
  return new;
end $$;
revoke execute on function public.reserved_fund_skips_guard() from public, anon, authenticated;
create trigger reserved_fund_skips_guard before insert on public.reserved_fund_skips
  for each row execute function public.reserved_fund_skips_guard();

alter table public.reserved_fund_skips enable row level security;
revoke all on public.reserved_fund_skips from anon, authenticated;
grant select, delete on public.reserved_fund_skips to authenticated;
grant insert (fund_id, occurrence_date) on public.reserved_fund_skips to authenticated;

create policy reserved_fund_skips_select on public.reserved_fund_skips for select using (public.is_wallet_member(wallet_id));
create policy reserved_fund_skips_insert on public.reserved_fund_skips for insert
  with check (public.is_wallet_member(wallet_id) and created_by = auth.uid());
create policy reserved_fund_skips_delete on public.reserved_fund_skips for delete using (public.is_wallet_member(wallet_id));

-- A reserve entry wins over a skip of the same occurrence (never both). Same lock as the skip trigger. AFTER INSERT, so it only
-- runs for a row that passed RLS and the unique key; a concurrent skip that got the lock first has committed by the time this
-- waits, and is removed here.
create function public.reserved_fund_entries_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.occurrence_date is not null then
    perform public.reserved_fund_occurrence_lock(new.fund_id, new.occurrence_date);
    delete from public.reserved_fund_skips where fund_id = new.fund_id and occurrence_date = new.occurrence_date;
  end if;
  return null;
end $$;
revoke execute on function public.reserved_fund_entries_after_insert() from public, anon, authenticated;
create trigger reserved_fund_entries_after_insert after insert on public.reserved_fund_entries
  for each row execute function public.reserved_fund_entries_after_insert();

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261111000000 plus the skips (created_by anonymized in a surviving wallet; those of a sole-owner wallet go with
-- the wallet by cascade). Everything else is copied unchanged.
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.delete_my_account(p_confirmed_wallet_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_plan jsonb;
  v_sole uuid[];
  v_confirmed uuid[];
begin
  if v_me is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_confirmed_wallet_ids is null then raise exception 'confirmed wallets required' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended('delete_account:' || v_me::text, 0)); -- one deletion per user at a time
  if not exists (select 1 from auth.users where id = v_me) then
    return jsonb_build_object('ok', true); -- already deleted: a retry after a lost response is harmless
  end if;

  perform 1 from public.wallet_members where user_id = v_me order by wallet_id for update;
  perform 1 from public.wallet_invitations
    where wallet_id in (select wallet_id from public.wallet_members where user_id = v_me and role = 'owner')
    order by id for update;
  perform 1 from public.wallets
    where id in (select wallet_id from public.wallet_members where user_id = v_me and role = 'owner')
    order by id for update;

  v_plan := public.account_deletion_plan(v_me); -- a new statement after the locks: sees every committed join
  if jsonb_array_length(v_plan -> 'blocking') > 0 then
    return jsonb_build_object('ok', false, 'reason', 'blocked', 'wallets', v_plan -> 'blocking');
  end if;
  select coalesce(array_agg((e ->> 'id')::uuid order by (e ->> 'id')::uuid), '{}') into v_sole
    from jsonb_array_elements(v_plan -> 'will_delete') e;
  select coalesce(array_agg(distinct x order by x), '{}') into v_confirmed from unnest(p_confirmed_wallet_ids) x;
  if v_confirmed is distinct from v_sole then
    return jsonb_build_object('ok', false, 'reason', 'changed');
  end if;

  -- Past every check. Wallets where the user is the only member go, with everything in them.
  delete from public.wallets where id = any (v_sole);

  -- Surviving wallets keep their history; only this user's identity is removed. One UPDATE, so each row is touched once.
  perform set_config('app.account_deletion', 'on', true);
  update public.transactions set
    created_by = case when created_by = v_me then null else created_by end,
    paid_by_user_id = case when paid_by_user_id = v_me then null else paid_by_user_id end
  where created_by = v_me or paid_by_user_id = v_me;
  perform set_config('app.account_deletion', 'off', true);

  update public.recurring_rules set
    created_by = case when created_by = v_me then null else created_by end,
    paid_by_user_id = case when paid_by_user_id = v_me then null else paid_by_user_id end
  where created_by = v_me or paid_by_user_id = v_me;
  update public.recurring_skips set created_by = null where created_by = v_me;

  update public.installment_plans set created_by = null where created_by = v_me;

  update public.reserved_funds set created_by = null where created_by = v_me;
  update public.reserved_fund_entries set created_by = null where created_by = v_me;
  update public.reserved_fund_skips set created_by = null where created_by = v_me;

  delete from public.wishlist_items where created_by = v_me and wallet_id is null; -- private: deleted
  update public.wishlist_items set created_by = null where created_by = v_me;       -- shared: anonymized

  delete from public.wallet_members where user_id = v_me;
  update public.wallets set created_by = null where created_by = v_me;
  delete from auth.users where id = v_me; -- cascades: profile (and its income declaration), rate events, mutation ledger, own invitations, Auth's sessions/identities
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.delete_my_account(uuid[]) from public, anon;
grant execute on function public.delete_my_account(uuid[]) to authenticated;
