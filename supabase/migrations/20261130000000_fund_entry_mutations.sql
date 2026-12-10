-- Offline reserve and release entries (spec sections 12.3, 14, 21, 25): the one idempotent write path for reserved-fund
-- entries, used by the online app and by the offline outbox replay alike.
--
-- Entries are never edited or deleted (20261111000000: select + insert only), so there is no version and no mutation
-- ledger: the entry's own client-generated UUID is the idempotency key. A replay that finds its own id already stored
-- (and visible to the caller) answers ALREADY_APPLIED and writes nothing.
--
-- add_fund_entry is SECURITY INVOKER: the existing entry RLS policy (created_by = auth.uid() and a current member of
-- the fund's wallet), the column grants, the set-owner trigger (created_by, wallet_id from the fund), the CHECKs, the
-- occurrence unique key and the skip-removal trigger (20261112000000) stay the guard and are UNCHANGED. The only new
-- grant is INSERT on the id column, so the client can supply the UUID it queued. p_wallet_id is only used to answer
-- before writing: FORBIDDEN unless the caller is a current member of it (outsider, former member), FUND_GONE when no
-- fund with that id is in that wallet (deleted meanwhile, or another wallet's fund). The stored wallet_id still comes
-- from the fund (trigger), never from the caller.
--
-- Statuses (data, not errors): APPLIED, ALREADY_APPLIED, FORBIDDEN, FUND_GONE, OCCURRENCE_TAKEN (another entry already
-- holds this fund's scheduled occurrence). Invalid entries (amount, kind, an occurrence date on a release, a note too
-- long) propagate as 22xxx/23xxx errors, which the client treats as permanent.

grant insert (id) on public.reserved_fund_entries to authenticated;

create function public.add_fund_entry(
  p_id uuid,
  p_wallet_id uuid,
  p_fund_id uuid,
  p_kind text,
  p_amount_minor bigint,
  p_entry_date date,
  p_note text default null,
  p_occurrence_date date default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_fund uuid;
  v_constraint text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if p_id is null or p_wallet_id is null or p_fund_id is null then raise exception 'id, wallet and fund are required' using errcode = '22023'; end if;

  -- Serialise replays of the same entry id (two tabs) so the check below cannot race.
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  select fund_id into v_fund from public.reserved_fund_entries where id = p_id;  -- RLS: current members of its wallet only
  if found then
    if v_fund <> p_fund_id then raise exception 'entry id reused for a different fund' using errcode = '22023'; end if;
    return jsonb_build_object('status', 'ALREADY_APPLIED');
  end if;

  if not public.is_wallet_member(p_wallet_id) then
    return jsonb_build_object('status', 'FORBIDDEN');
  end if;
  if not exists (select 1 from public.reserved_funds where id = p_fund_id and wallet_id = p_wallet_id) then
    return jsonb_build_object('status', 'FUND_GONE');
  end if;
  if p_occurrence_date is not null
     and exists (select 1 from public.reserved_fund_entries where fund_id = p_fund_id and occurrence_date = p_occurrence_date) then
    return jsonb_build_object('status', 'OCCURRENCE_TAKEN');
  end if;

  begin
    insert into public.reserved_fund_entries (id, fund_id, kind, amount_minor, entry_date, note, occurrence_date)
    values (p_id, p_fund_id, p_kind, p_amount_minor, coalesce(p_entry_date, current_date), p_note, p_occurrence_date);
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'reserved_fund_entries_occurrence_key' then
      return jsonb_build_object('status', 'OCCURRENCE_TAKEN');
    end if;
    -- The primary key: an entry with this id exists but is not visible to the caller (it is in no wallet they are a member of).
    return jsonb_build_object('status', 'FORBIDDEN');
  end;
  return jsonb_build_object('status', 'APPLIED');
end $$;
revoke execute on function public.add_fund_entry(uuid, uuid, uuid, text, bigint, date, text, date) from public, anon;
grant execute on function public.add_fund_entry(uuid, uuid, uuid, text, bigint, date, text, date) to authenticated;
