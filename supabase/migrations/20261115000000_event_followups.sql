-- Event follow-ups (spec section 12.2): cover, adjustments (add / exclude), repeat with "Create next", and who may adjust.
--
--   events                       + repeat_kind / repeat_months (optional repeat) and previous_event_id (the event this one was created
--                                from: same wallet, ON DELETE SET NULL, at most one next event per event)
--   event_cover_accounts         The accounts an event is limited to. No rows = every account. NO ACTION foreign key to accounts, so a
--                                covered account cannot be deleted (like a category limit).
--   event_cover_categories       The top-level expense categories an event is limited to (subcategories roll up). No rows = every
--                                category. NO ACTION foreign key to categories, so a covered category cannot be deleted.
--   event_adjustments            (event, transaction, kind 'added' | 'excluded'). No created_by on purpose: nothing here points at a
--                                user, so account deletion needs no change. Cascades from the event and from the transaction. At most one
--                                row per (event, transaction), and an expense is ADDED to at most one event (partial unique index).
--   event_adjusters              Members the owner allowed to adjust event expenses. (wallet, user) -> wallet_members ON DELETE CASCADE,
--                                so removing or leaving drops the permission and a rejoin starts without it. A role change (ownership
--                                transfer) drops it for both people involved by trigger.
--
-- Linking stays computed on the device. Nothing here reads, writes or locks a transaction except the adjustment functions, which read the
-- transaction's wallet and type; apply_transaction_mutation and the transaction triggers are untouched.
--
-- Access. Select for every current wallet member (RLS). NO direct write grants: the owner writes events through the RPCs below, the owner
-- and an allowed member adjust through add_event_expense / exclude_event_expense / remove_event_adjustment, and only the owner calls
-- set_event_adjuster. An archived wallet does NOT block any of them (events and adjustments stay manageable, like budgets, spec 5).
--
-- Error codes (continuing MWE01..MWE03 of the events migration), all rule violations:
--   MWE04  a NEW cover category that is archived
--   MWE05  an adjustment for something that is not an expense of this event's wallet (income, transfer, another wallet's, unknown)
--   MWE06  the expense is already added to this event
--   MWE07  an exclusion of an expense that is added to an event (Remove the add first)
--   MWE08  Create next from an event that has no repeat
--   MWE09  Create next from an event that has not ended
--   MWE10  the previous event already has a next event
--   Also used: 42501 not allowed, 23514 invalid input, P0002 member not found, 28000 not authenticated.
--
-- Account deletion needs no change: no table here has a user reference except event_adjusters, whose foreign key to wallet_members
-- cascades when delete_my_account removes the user's memberships.

-- ---------------------------------------------------------------------------------------------------------
-- events: repeat and previous event
-- ---------------------------------------------------------------------------------------------------------
alter table public.events
  add column repeat_kind text check (repeat_kind in ('yearly', 'months')),
  add column repeat_months smallint,
  add column previous_event_id uuid;
alter table public.events add constraint events_repeat_check check (
  (repeat_kind is null and repeat_months is null)
  or (repeat_kind = 'yearly' and repeat_months is null)
  or (repeat_kind = 'months' and repeat_months is not null and repeat_months between 1 and 12)
);
alter table public.events add constraint events_previous_not_self check (previous_event_id is null or previous_event_id <> id);
-- The composite key pins the previous event to the same wallet; deleting it only clears the link (the wallet column keeps its value).
alter table public.events add constraint events_previous_fk foreign key (previous_event_id, wallet_id)
  references public.events (id, wallet_id) on delete set null (previous_event_id);
-- At most one next event per event, also for concurrent creates.
create unique index events_previous_event_key on public.events (previous_event_id) where previous_event_id is not null;

-- ---------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------
create table public.event_cover_accounts (
  event_id uuid not null,
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  account_id uuid not null,
  primary key (event_id, account_id),
  foreign key (event_id, wallet_id) references public.events (id, wallet_id) on delete cascade,
  -- NO ACTION (not RESTRICT) like event_category_limits: deleting an account in a cover is refused, a whole-wallet delete still works.
  foreign key (wallet_id, account_id) references public.accounts (wallet_id, id)
);
create index event_cover_accounts_wallet_idx on public.event_cover_accounts (wallet_id);
create index event_cover_accounts_account_idx on public.event_cover_accounts (account_id);

create table public.event_cover_categories (
  event_id uuid not null,
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  category_id uuid not null,
  primary key (event_id, category_id),
  foreign key (event_id, wallet_id) references public.events (id, wallet_id) on delete cascade,
  foreign key (wallet_id, category_id) references public.categories (wallet_id, id)
);
create index event_cover_categories_wallet_idx on public.event_cover_categories (wallet_id);
create index event_cover_categories_category_idx on public.event_cover_categories (category_id);

create table public.event_adjustments (
  event_id uuid not null,
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  kind text not null check (kind in ('added', 'excluded')),
  created_at timestamptz not null default now(),
  primary key (event_id, transaction_id),
  foreign key (event_id, wallet_id) references public.events (id, wallet_id) on delete cascade
);
-- An expense is added to at most one event (a second add MOVES it, see add_event_expense); this also backs the race.
create unique index event_adjustments_added_key on public.event_adjustments (transaction_id) where kind = 'added';
create index event_adjustments_wallet_idx on public.event_adjustments (wallet_id);
create index event_adjustments_transaction_idx on public.event_adjustments (transaction_id);

create table public.event_adjusters (
  wallet_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (wallet_id, user_id),
  foreign key (wallet_id, user_id) references public.wallet_members (wallet_id, user_id) on delete cascade
);

alter table public.event_cover_accounts enable row level security;
alter table public.event_cover_categories enable row level security;
alter table public.event_adjustments enable row level security;
alter table public.event_adjusters enable row level security;
revoke all on public.event_cover_accounts, public.event_cover_categories, public.event_adjustments, public.event_adjusters from anon, authenticated;
grant select on public.event_cover_accounts, public.event_cover_categories, public.event_adjustments, public.event_adjusters to authenticated;

create policy event_cover_accounts_select_member on public.event_cover_accounts for select using (public.is_wallet_member(wallet_id));
create policy event_cover_categories_select_member on public.event_cover_categories for select using (public.is_wallet_member(wallet_id));
create policy event_adjustments_select_member on public.event_adjustments for select using (public.is_wallet_member(wallet_id));
create policy event_adjusters_select_member on public.event_adjusters for select using (public.is_wallet_member(wallet_id));

-- An ownership transfer (or any role change) leaves nobody with a stale permission: the former owner has no row and must be allowed
-- again, and the new owner needs none (the owner can always adjust). wallet_members.role is only changed by transfer_wallet_ownership.
create function public.event_adjusters_on_role_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role then
    delete from public.event_adjusters where wallet_id = new.wallet_id and user_id = new.user_id;
  end if;
  return new;
end $$;
revoke execute on function public.event_adjusters_on_role_change() from public, anon, authenticated;
create trigger event_adjusters_on_role_change after update of role on public.wallet_members
  for each row execute function public.event_adjusters_on_role_change();

-- The owner, or a current member the owner allowed. Always a real boolean. Internal: only the functions below call it.
create function public.can_adjust_events(p_wallet_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.is_wallet_owner(p_wallet_id), false)
         or exists (select 1 from public.event_adjusters a
                    where a.wallet_id = p_wallet_id and a.user_id = auth.uid() and coalesce(public.is_wallet_member(p_wallet_id), false))
$$;
revoke execute on function public.can_adjust_events(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Cover: replace the event's accounts and / or categories atomically. NULL = leave that set as it is; an empty array = all (no rows).
--   * every account must belong to the event's wallet; every category must be a top-level EXPENSE category of it (else 23514)
--   * a NEW archived category is refused (MWE04); one the event already covers keeps it (spec 11.2)
-- ---------------------------------------------------------------------------------------------------------
create function public.event_replace_cover(p_event_id uuid, p_wallet_id uuid, p_accounts uuid[], p_categories uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
  x uuid;
  c public.categories;
begin
  if p_accounts is not null then
    if exists (select 1 from unnest(p_accounts) a where a is null) then raise exception 'the cover is not valid' using errcode = '23514'; end if;
    select coalesce(array_agg(distinct a), '{}') into v_ids from unnest(p_accounts) a;
    foreach x in array v_ids loop
      if not exists (select 1 from public.accounts where id = x and wallet_id = p_wallet_id) then
        raise exception 'a covered account must belong to this wallet' using errcode = '23514';
      end if;
    end loop;
    delete from public.event_cover_accounts where event_id = p_event_id and account_id <> all (v_ids);
    insert into public.event_cover_accounts (event_id, wallet_id, account_id)
      select p_event_id, p_wallet_id, a from unnest(v_ids) a on conflict do nothing;
  end if;

  if p_categories is not null then
    if exists (select 1 from unnest(p_categories) k where k is null) then raise exception 'the cover is not valid' using errcode = '23514'; end if;
    select coalesce(array_agg(distinct k), '{}') into v_ids from unnest(p_categories) k;
    foreach x in array v_ids loop
      select * into c from public.categories where id = x and wallet_id = p_wallet_id;
      if not found or c.parent_id is not null or c.kind <> 'expense' then
        raise exception 'a covered category must be a top-level expense category of this wallet' using errcode = '23514';
      end if;
      if c.archived_at is not null
         and not exists (select 1 from public.event_cover_categories where event_id = p_event_id and category_id = x) then
        raise exception 'an archived category cannot be added to the cover' using errcode = 'MWE04';
      end if;
    end loop;
    delete from public.event_cover_categories where event_id = p_event_id and category_id <> all (v_ids);
    insert into public.event_cover_categories (event_id, wallet_id, category_id)
      select p_event_id, p_wallet_id, k from unnest(v_ids) k on conflict do nothing;
  end if;
end $$;
revoke execute on function public.event_replace_cover(uuid, uuid, uuid[], uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Category limits. Copied from 20261110000000_events.sql; the only change: when the event covers chosen categories, a limit can only be
-- on one of them (23514). Callers replace the cover first, so the check sees the cover being saved.
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.event_replace_category_limits(p_event_id uuid, p_wallet_id uuid, p_limits jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[] := '{}';
  r record;
  c public.categories;
begin
  if p_limits is null or p_limits = 'null'::jsonb then p_limits := '[]'::jsonb; end if;
  if jsonb_typeof(p_limits) <> 'array' then raise exception 'category limits must be a list' using errcode = '23514'; end if;
  if exists (select 1 from jsonb_array_elements(p_limits) e where jsonb_typeof(e) <> 'object') then
    raise exception 'category limits must be a list of objects' using errcode = '23514';
  end if;

  for r in select x.category_id, x.limit_minor from jsonb_to_recordset(p_limits) as x(category_id uuid, limit_minor bigint) loop
    if r.category_id is null or r.limit_minor is null or r.limit_minor not between 1 and 9007199254740991 then
      raise exception 'each category limit needs a category and an amount greater than zero' using errcode = '23514';
    end if;
    if r.category_id = any (v_ids) then raise exception 'a category can have only one limit' using errcode = '23514'; end if;
    select * into c from public.categories where id = r.category_id and wallet_id = p_wallet_id;
    if not found or c.parent_id is not null or c.kind <> 'expense' then
      raise exception 'a limit needs a top-level expense category of this wallet' using errcode = '23514';
    end if;
    if c.archived_at is not null
       and not exists (select 1 from public.event_category_limits where event_id = p_event_id and category_id = r.category_id) then
      raise exception 'an archived category cannot get a new limit' using errcode = 'MWE02';
    end if;
    -- NEW in 20261115000000: with a category cover, limits only on chosen categories.
    if exists (select 1 from public.event_cover_categories where event_id = p_event_id)
       and not exists (select 1 from public.event_cover_categories where event_id = p_event_id and category_id = r.category_id) then
      raise exception 'a limit must be on a category this event covers' using errcode = '23514';
    end if;
    v_ids := v_ids || r.category_id;
  end loop;

  delete from public.event_category_limits where event_id = p_event_id and category_id <> all (v_ids);
  insert into public.event_category_limits (event_id, wallet_id, category_id, limit_minor)
    select p_event_id, p_wallet_id, x.category_id, x.limit_minor
    from jsonb_to_recordset(p_limits) as x(category_id uuid, limit_minor bigint)
    on conflict (event_id, category_id) do update set limit_minor = excluded.limit_minor;
end $$;
revoke execute on function public.event_replace_category_limits(uuid, uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Owner RPCs. create_event and update_event are copied from 20261110000000_events.sql with extra parameters: the old signatures are dropped
-- (no ambiguous overloads) and the new ones keep every old parameter first, so an older client's call still resolves.
--   create_event: NULL cover / repeat = none. p_previous_event_id + p_today = "Create next" (checked below).
--   update_event: NULL cover / repeat = leave as it is (so an older client that does not send them never clears them); an empty
--                 array = all; p_repeat_kind 'none' = repeat off. The previous event never changes.
-- ---------------------------------------------------------------------------------------------------------
drop function public.create_event(uuid, text, date, date, bigint, jsonb);
drop function public.update_event(uuid, text, date, date, bigint, jsonb);

create function public.create_event(
  p_wallet_id uuid, p_name text, p_start date, p_end date, p_limit bigint, p_category_limits jsonb default null,
  p_cover_accounts uuid[] default null, p_cover_categories uuid[] default null,
  p_repeat_kind text default null, p_repeat_months integer default null,
  p_previous_event_id uuid default null, p_today date default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_prev public.events;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_owner(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_repeat_kind is not null and p_repeat_kind not in ('yearly', 'months') then raise exception 'the repeat is not valid' using errcode = '23514'; end if;

  if p_previous_event_id is not null then
    -- Lock the previous event: two concurrent "Create next" calls take turns, and the second finds the first (MWE10).
    select * into v_prev from public.events where id = p_previous_event_id for update;
    if not found or v_prev.wallet_id <> p_wallet_id then raise exception 'not allowed' using errcode = '42501'; end if;
    if v_prev.repeat_kind is null then raise exception 'the event does not repeat' using errcode = 'MWE08'; end if;
    -- The server cannot know the device's date, so it accepts a date within a day of its own (every time zone), like end_event_now.
    if p_today is null or p_today not between current_date - 1 and current_date + 1 then raise exception 'the date is not today' using errcode = '23514'; end if;
    if not (p_today > v_prev.end_date) then raise exception 'the event has not ended' using errcode = 'MWE09'; end if;
    if exists (select 1 from public.events where previous_event_id = v_prev.id) then raise exception 'the event already has a next event' using errcode = 'MWE10'; end if;
  end if;

  insert into public.events (wallet_id, name, start_date, end_date, limit_minor, repeat_kind, repeat_months, previous_event_id)
    values (p_wallet_id, btrim(p_name), p_start, p_end, p_limit, p_repeat_kind, case when p_repeat_kind = 'months' then p_repeat_months else null end, p_previous_event_id)
    returning id into v_id;
  perform public.event_replace_cover(v_id, p_wallet_id, coalesce(p_cover_accounts, '{}'), coalesce(p_cover_categories, '{}'));
  perform public.event_replace_category_limits(v_id, p_wallet_id, p_category_limits);
  return v_id;
end $$;

create function public.update_event(
  p_event_id uuid, p_name text, p_start date, p_end date, p_limit bigint, p_category_limits jsonb default null,
  p_cover_accounts uuid[] default null, p_cover_categories uuid[] default null,
  p_repeat_kind text default null, p_repeat_months integer default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
  v_kind text;
  v_months smallint;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select wallet_id, repeat_kind, repeat_months into v_wallet, v_kind, v_months from public.events where id = p_event_id;
  if v_wallet is null or not public.is_wallet_owner(v_wallet) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_repeat_kind is not null then
    if p_repeat_kind not in ('none', 'yearly', 'months') then raise exception 'the repeat is not valid' using errcode = '23514'; end if;
    v_kind := case when p_repeat_kind = 'none' then null else p_repeat_kind end;
    v_months := case when p_repeat_kind = 'months' then p_repeat_months else null end;
  end if;
  update public.events set name = btrim(p_name), start_date = p_start, end_date = p_end, limit_minor = p_limit, repeat_kind = v_kind, repeat_months = v_months where id = p_event_id;
  perform public.event_replace_cover(p_event_id, v_wallet, p_cover_accounts, p_cover_categories);
  perform public.event_replace_category_limits(p_event_id, v_wallet, p_category_limits);
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Adjustments. The owner and an allowed member. One transaction at a time is serialised by an advisory lock, so a move and a
-- concurrent add cannot interleave (the partial unique index is the backstop).
-- ---------------------------------------------------------------------------------------------------------
create function public.event_adjust_check(p_event_id uuid, p_transaction_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
  v_tx record;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select wallet_id into v_wallet from public.events where id = p_event_id;
  if v_wallet is null or not public.can_adjust_events(v_wallet) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('event_adjust:' || p_transaction_id::text, 0));
  select wallet_id, type into v_tx from public.transactions where id = p_transaction_id;
  if not found or v_tx.wallet_id <> v_wallet or v_tx.type <> 'expense' then
    raise exception 'only an expense of this wallet can be adjusted' using errcode = 'MWE05';
  end if;
  return v_wallet;
end $$;
revoke execute on function public.event_adjust_check(uuid, uuid) from public, anon, authenticated;

-- Count the expense toward this event. If it is added to another event, that add moves here in the same call (same transaction).
create function public.add_event_expense(p_event_id uuid, p_transaction_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  v_wallet := public.event_adjust_check(p_event_id, p_transaction_id);
  if exists (select 1 from public.event_adjustments where event_id = p_event_id and transaction_id = p_transaction_id and kind = 'added') then
    raise exception 'the expense is already added to this event' using errcode = 'MWE06';
  end if;
  delete from public.event_adjustments where transaction_id = p_transaction_id and kind = 'added'; -- the move: out of the other event
  delete from public.event_adjustments where event_id = p_event_id and transaction_id = p_transaction_id and kind = 'excluded'; -- an exclusion here is replaced by the add
  insert into public.event_adjustments (event_id, wallet_id, transaction_id, kind) values (p_event_id, v_wallet, p_transaction_id, 'added');
end $$;

-- Take an expense out of this event (and so out of every event). Refused for an expense that is added to an event: Remove that first.
create function public.exclude_event_expense(p_event_id uuid, p_transaction_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  v_wallet := public.event_adjust_check(p_event_id, p_transaction_id);
  if exists (select 1 from public.event_adjustments where transaction_id = p_transaction_id and kind = 'added') then
    raise exception 'an expense added to an event cannot be excluded' using errcode = 'MWE07';
  end if;
  insert into public.event_adjustments (event_id, wallet_id, transaction_id, kind) values (p_event_id, v_wallet, p_transaction_id, 'excluded')
    on conflict (event_id, transaction_id) do nothing;
end $$;

-- Remove (undo an add) and Include again (undo an exclusion): deletes the event's adjustment of that transaction, whatever its kind.
-- Quietly does nothing when there is none. No transaction is read, so it also works for one that has since become income.
create function public.remove_event_adjustment(p_event_id uuid, p_transaction_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select wallet_id into v_wallet from public.events where id = p_event_id;
  if v_wallet is null or not public.can_adjust_events(v_wallet) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('event_adjust:' || p_transaction_id::text, 0));
  delete from public.event_adjustments where event_id = p_event_id and transaction_id = p_transaction_id;
end $$;

-- Owner only: allow or stop a member adjusting event expenses. The target must be a current plain member of the wallet.
create function public.set_event_adjuster(p_wallet_id uuid, p_user_id uuid, p_allowed boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_owner(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_allowed is null then raise exception 'choose allow or stop' using errcode = '23514'; end if;
  -- Locked, so a concurrent remove / leave waits and then this fails, or this waits and the cascade removes the row.
  perform 1 from public.wallet_members where wallet_id = p_wallet_id and user_id = p_user_id and role = 'member' for share;
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;
  if p_allowed then
    insert into public.event_adjusters (wallet_id, user_id) values (p_wallet_id, p_user_id) on conflict do nothing;
  else
    delete from public.event_adjusters where wallet_id = p_wallet_id and user_id = p_user_id;
  end if;
end $$;

revoke execute on function public.create_event(uuid, text, date, date, bigint, jsonb, uuid[], uuid[], text, integer, uuid, date) from public, anon;
revoke execute on function public.update_event(uuid, text, date, date, bigint, jsonb, uuid[], uuid[], text, integer) from public, anon;
revoke execute on function public.add_event_expense(uuid, uuid) from public, anon;
revoke execute on function public.exclude_event_expense(uuid, uuid) from public, anon;
revoke execute on function public.remove_event_adjustment(uuid, uuid) from public, anon;
revoke execute on function public.set_event_adjuster(uuid, uuid, boolean) from public, anon;
grant execute on function public.create_event(uuid, text, date, date, bigint, jsonb, uuid[], uuid[], text, integer, uuid, date) to authenticated;
grant execute on function public.update_event(uuid, text, date, date, bigint, jsonb, uuid[], uuid[], text, integer) to authenticated;
grant execute on function public.add_event_expense(uuid, uuid) to authenticated;
grant execute on function public.exclude_event_expense(uuid, uuid) to authenticated;
grant execute on function public.remove_event_adjustment(uuid, uuid) to authenticated;
grant execute on function public.set_event_adjuster(uuid, uuid, boolean) to authenticated;
