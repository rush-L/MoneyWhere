-- Events (spec section 12.2): a budget for a set period of one wallet, with optional per-category limits.
--
--   events                  One row per event. Dates are plain `date`s, both included (no time of day, no timezone). Nothing links a
--                           transaction to an event: which expenses count is computed on the device from the transaction date, so this
--                           migration changes no transaction column, RPC or trigger.
--   event_category_limits   At most one limit per top-level EXPENSE category of the event's wallet.
--
-- Access. Select for every current wallet member (RLS). There is NO direct insert / update / delete grant: owners write
-- through the four RPCs below (create_event, update_event, end_event_now, delete_event), which check ownership, refuse an
-- archived wallet (MW002, like transaction writes; spec 12.2 makes events read-only there) and validate the category limits.
-- Former members, non-members and anon read nothing. Nothing here reads or writes a transaction, so deleting an event can
-- never change one.
--
-- No overlap (race-safe). Two events of one wallet cannot share a day, an event ending on the day another starts overlaps.
-- A BEFORE INSERT/UPDATE trigger takes a transaction-level advisory lock per wallet and then looks for an overlapping event,
-- so two concurrent writes of one wallet are serialised: the second waits for the first to commit and then sees it (READ
-- COMMITTED takes a new snapshot per statement). An exclusion constraint would need btree_gist, which not every environment
-- offers, and the trigger covers every write path. The refusal is SQLSTATE MWE01; DETAIL is JSON {"name","start","end"} of
-- the other event so the app can name it.
--
-- Error codes: MWE01 overlap, MWE02 a NEW category limit on an archived category, MWE03 End now on an event that is not Active,
-- MW002 archived wallet, 42501 not allowed (not an owner, or the event is not visible), 23514 invalid input.
--
-- Account deletion needs no change: like budgets, events carry no user reference (no created_by), and they go with their wallet.

create table public.events (
  id uuid primary key default gen_random_uuid(), -- server-generated; not in any grant
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  start_date date not null,
  end_date date not null,
  -- Safe-integer range so JS numbers round-trip exactly.
  limit_minor bigint not null check (limit_minor between 1 and 9007199254740991),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date),
  unique (id, wallet_id)
);
create index events_wallet_dates_idx on public.events (wallet_id, start_date);

create trigger events_touch_updated_at before update on public.events
  for each row execute function public.touch_updated_at();

create table public.event_category_limits (
  event_id uuid not null,
  wallet_id uuid not null references public.wallets (id) on delete cascade, -- directly too, so a wallet delete removes the limits before its categories
  category_id uuid not null,
  limit_minor bigint not null check (limit_minor between 1 and 9007199254740991),
  primary key (event_id, category_id),
  -- The wallet column pins the category and the event to one wallet. Cascades from the event (and the wallet).
  foreign key (event_id, wallet_id) references public.events (id, wallet_id) on delete cascade,
  -- NO ACTION (not RESTRICT) like budgets: deleting a category that has a limit is refused, a whole-wallet delete still works.
  foreign key (wallet_id, category_id) references public.categories (wallet_id, id)
);
create index event_category_limits_wallet_idx on public.event_category_limits (wallet_id);
create index event_category_limits_category_idx on public.event_category_limits (category_id);

alter table public.events enable row level security;
alter table public.event_category_limits enable row level security;
revoke all on public.events, public.event_category_limits from anon, authenticated;
grant select on public.events, public.event_category_limits to authenticated;

create policy events_select_member on public.events for select using (public.is_wallet_member(wallet_id));
create policy event_category_limits_select_member on public.event_category_limits for select using (public.is_wallet_member(wallet_id));

-- ---------------------------------------------------------------------------------------------------------
-- Overlap guard
-- ---------------------------------------------------------------------------------------------------------
create function public.events_guard_overlap() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_other public.events;
begin
  perform pg_advisory_xact_lock(hashtextextended('events:' || new.wallet_id::text, 0));
  select * into v_other from public.events
    where wallet_id = new.wallet_id and id <> new.id and start_date <= new.end_date and end_date >= new.start_date
    order by start_date, id limit 1;
  if found then
    raise exception 'event dates overlap another event' using errcode = 'MWE01',
      detail = jsonb_build_object('name', v_other.name, 'start', v_other.start_date, 'end', v_other.end_date)::text;
  end if;
  return new;
end $$;
revoke execute on function public.events_guard_overlap() from public, anon, authenticated;
create trigger events_guard_overlap before insert or update of wallet_id, start_date, end_date on public.events
  for each row execute function public.events_guard_overlap();

-- ---------------------------------------------------------------------------------------------------------
-- Category limits: replace the event's set atomically. p_limits = [{"category_id": uuid, "limit_minor": n}, ...] (null = none).
--   * each category must be a top-level EXPENSE category of the event's wallet (anything else, including another wallet's: 23514)
--   * at most one limit per category, each between 1 and the safe-integer maximum
--   * a limit on an ARCHIVED category is refused (MWE02) unless the event already had a limit on it (it keeps it, spec 11.2)
--   * categories not listed lose their limit
-- ---------------------------------------------------------------------------------------------------------
create function public.event_replace_category_limits(p_event_id uuid, p_wallet_id uuid, p_limits jsonb) returns void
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
-- Owner RPCs
-- ---------------------------------------------------------------------------------------------------------
create function public.create_event(p_wallet_id uuid, p_name text, p_start date, p_end date, p_limit bigint, p_category_limits jsonb default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_owner(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.assert_wallet_writable(p_wallet_id);
  insert into public.events (wallet_id, name, start_date, end_date, limit_minor)
    values (p_wallet_id, btrim(p_name), p_start, p_end, p_limit) returning id into v_id;
  perform public.event_replace_category_limits(v_id, p_wallet_id, p_category_limits);
  return v_id;
end $$;

-- Name, dates, budget and category limits. The wallet never changes. Dates of an Ended event can still be edited.
create function public.update_event(p_event_id uuid, p_name text, p_start date, p_end date, p_limit bigint, p_category_limits jsonb default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select wallet_id into v_wallet from public.events where id = p_event_id;
  if v_wallet is null or not public.is_wallet_owner(v_wallet) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.assert_wallet_writable(v_wallet);
  update public.events set name = btrim(p_name), start_date = p_start, end_date = p_end, limit_minor = p_limit where id = p_event_id;
  perform public.event_replace_category_limits(p_event_id, v_wallet, p_category_limits);
end $$;

-- End now (spec 12.2): the end date becomes the caller's local date `p_today`. Only an Active event (start <= today <= end) can
-- be ended. The server cannot know the device's date, so it accepts a date within a day of its own (every time zone).
create function public.end_event_now(p_event_id uuid, p_today date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_event public.events;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_event from public.events where id = p_event_id;
  if not found or not public.is_wallet_owner(v_event.wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.assert_wallet_writable(v_event.wallet_id);
  if p_today is null or p_today not between current_date - 1 and current_date + 1 then
    raise exception 'the date is not today' using errcode = '23514';
  end if;
  if not (v_event.start_date <= p_today and p_today <= v_event.end_date) then
    raise exception 'only an active event can be ended' using errcode = 'MWE03';
  end if;
  update public.events set end_date = p_today where id = p_event_id;
end $$;

-- Removes the event and its category limits only; no transaction is read or changed.
create function public.delete_event(p_event_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select wallet_id into v_wallet from public.events where id = p_event_id;
  if v_wallet is null or not public.is_wallet_owner(v_wallet) then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.assert_wallet_writable(v_wallet);
  delete from public.events where id = p_event_id;
end $$;

revoke execute on function public.create_event(uuid, text, date, date, bigint, jsonb) from public, anon;
revoke execute on function public.update_event(uuid, text, date, date, bigint, jsonb) from public, anon;
revoke execute on function public.end_event_now(uuid, date) from public, anon;
revoke execute on function public.delete_event(uuid) from public, anon;
grant execute on function public.create_event(uuid, text, date, date, bigint, jsonb) to authenticated;
grant execute on function public.update_event(uuid, text, date, date, bigint, jsonb) to authenticated;
grant execute on function public.end_event_now(uuid, date) to authenticated;
grant execute on function public.delete_event(uuid) to authenticated;
