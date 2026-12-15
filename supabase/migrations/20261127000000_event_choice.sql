-- Event choice of the transaction form, queued offline (spec 12.2, 14).
--
-- set_event_choice sets one expense's event state in ONE call, declaratively, so a queued choice can be replayed safely:
--   'date'  no add, and not excluded from the event the expense's date gave on the device (p_date_event_id, may be null)
--   'add'   added to p_event_id (an add to another event moves here; an exclusion from p_event_id is replaced)
--   'none'  no add, and excluded from p_date_event_id
-- p_base_added_to / p_base_excluded are the state the user started from (the event it was added to, and whether it was excluded from
-- p_date_event_id). Result:
--   'UNCHANGED' the expense is already in the chosen state (also a replay after a lost response): nothing written
--   'APPLIED'   the state was the base state and is now the chosen one
--   'CONFLICT'  someone changed the state first, or an event is gone / not of this wallet: nothing written, the server wins
--   'GONE'      no such transaction in this wallet (deleted meanwhile; deleting removed its adjustments): nothing written
-- Errors: 28000 not signed in; 42501 not the owner or an allowed member (same rule as add / exclude / remove); MWE05 not an expense;
-- 22023 a bad choice. No new table and nothing stores who called it (adjustments carry no creator, spec 12.2). The existing
-- add_event_expense / exclude_event_expense / remove_event_adjustment stay for the event page.
create function public.set_event_choice(
  p_wallet_id uuid, p_transaction_id uuid, p_choice text, p_event_id uuid, p_date_event_id uuid, p_base_added_to uuid, p_base_excluded boolean
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_type text;
  v_added uuid;
  v_excl boolean;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_wallet_id is null or not public.can_adjust_events(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_transaction_id is null or p_choice is null or p_choice not in ('date', 'add', 'none')
     or (p_choice = 'add' and p_event_id is null) or (p_choice = 'none' and p_date_event_id is null) then
    raise exception 'bad event choice' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('event_adjust:' || p_transaction_id::text, 0)); -- same lock as the other adjustments

  select type into v_type from public.transactions where id = p_transaction_id and wallet_id = p_wallet_id;
  if not found then return 'GONE'; end if;
  if v_type <> 'expense' then raise exception 'only an expense of this wallet can be adjusted' using errcode = 'MWE05'; end if;

  if (p_choice = 'add' and not exists (select 1 from public.events where id = p_event_id and wallet_id = p_wallet_id))
     or (p_date_event_id is not null and not exists (select 1 from public.events where id = p_date_event_id and wallet_id = p_wallet_id)) then
    return 'CONFLICT';
  end if;

  select event_id into v_added from public.event_adjustments where transaction_id = p_transaction_id and kind = 'added';
  v_excl := p_date_event_id is not null and exists (
    select 1 from public.event_adjustments where transaction_id = p_transaction_id and event_id = p_date_event_id and kind = 'excluded');

  if (p_choice = 'add' and v_added is not distinct from p_event_id)
     or (p_choice = 'date' and v_added is null and not v_excl)
     or (p_choice = 'none' and v_added is null and v_excl) then
    return 'UNCHANGED';
  end if;
  if v_added is distinct from p_base_added_to or v_excl <> coalesce(p_base_excluded, false) then
    return 'CONFLICT';
  end if;

  delete from public.event_adjustments where transaction_id = p_transaction_id and kind = 'added';
  if p_choice = 'add' then
    delete from public.event_adjustments where event_id = p_event_id and transaction_id = p_transaction_id and kind = 'excluded';
    insert into public.event_adjustments (event_id, wallet_id, transaction_id, kind) values (p_event_id, p_wallet_id, p_transaction_id, 'added');
  elsif p_choice = 'date' then
    if p_date_event_id is not null then
      delete from public.event_adjustments where event_id = p_date_event_id and transaction_id = p_transaction_id and kind = 'excluded';
    end if;
  else
    insert into public.event_adjustments (event_id, wallet_id, transaction_id, kind) values (p_date_event_id, p_wallet_id, p_transaction_id, 'excluded')
      on conflict (event_id, transaction_id) do nothing;
  end if;
  return 'APPLIED';
end $$;

revoke execute on function public.set_event_choice(uuid, uuid, text, uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.set_event_choice(uuid, uuid, text, uuid, uuid, uuid, boolean) to authenticated;
