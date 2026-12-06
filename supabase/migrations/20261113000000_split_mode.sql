-- Split mode (spec sections 5 and 9.6): expense splits, member balances and settlements.
--
--   wallets.mode          Widened to ('shared_log', 'split'). Changed only by set_wallet_mode (owner, refused while archived, MW002).
--                         Forward-only: the function touches nothing but the wallet row.
--   transaction_splits    One header row per split expense (method). Written only by the functions below.
--   transaction_split_shares
--                         One row per participant: integer minor units (never negative) and, for the Percentage method, basis points.
--                         user_id is NULL once that participant deleted their account ("Deleted account"); NULLs are distinct, so
--                         several anonymized participants can share one split. Select by current wallet members only.
--   split_settlements     payer -> receiver, amount > 0, date, note <= 200. Insert only through record_settlement; delete by the
--                         recorder (still a member) or the wallet owner (also for an anonymized settlement). No update grant.
--                         Allowed while the wallet is archived.
--   transactions          split_rev (server-only counter, so a split-only edit moves `version`) and split_input (write-only input
--                         column: an INSERT that carries a split writes it, the AFTER INSERT trigger turns it into rows and clears it,
--                         so it is always NULL when read).
--
-- Atomicity. CREATE is the existing direct INSERT, so the split rides inside the same statement as `split_input` and is materialised by an
-- AFTER INSERT trigger: the expense and its shares commit together or not at all. A replay of the same CREATE fails on the primary key
-- before any AFTER trigger runs, so shares are never duplicated. EDIT goes through apply_transaction_mutation (payload key `split`:
-- absent = keep, null = remove, object = set), inside the same versioned, idempotent statement.
--
-- Error codes (continuing MW001..MW010). All are rule violations: the offline layer makes the outbox item BLOCKED, never retried.
--   MW011  a participant is not a current member of the wallet
--   MW012  the shares are not valid (empty, duplicated, negative, do not add up to the amount, percentages not 100%)
--   MW013  a split on something that is not an expense
--   Also used: 42501 not allowed, 22023 invalid argument, MW002 wallet archived.
--
-- Former members. wallet_members rows are deleted when someone leaves, and there is no membership history table. A party of a settlement
-- may be a current member or someone the wallet's SPLIT history names: a share participant, the payer of a split expense, or a party of
-- an earlier settlement of that wallet. Anyone who can hold a balance is therefore reachable; an unrelated user id is refused.

alter table public.wallets drop constraint wallets_mode_check;
alter table public.wallets add constraint wallets_mode_check check (mode in ('shared_log', 'split'));

-- ---------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------
create table public.transaction_splits (
  transaction_id uuid primary key references public.transactions (id) on delete cascade,
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  method text not null check (method in ('equal', 'exact', 'percentage')),
  created_at timestamptz not null default now()
);
create index transaction_splits_wallet_id_idx on public.transaction_splits (wallet_id);

create table public.transaction_split_shares (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transaction_splits (transaction_id) on delete cascade,
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  user_id uuid references auth.users (id), -- NULL: the participant deleted their account
  amount_minor bigint not null check (amount_minor between 0 and 9007199254740991),
  percentage_bp integer check (percentage_bp is null or percentage_bp between 0 and 10000),
  constraint transaction_split_shares_user_key unique (transaction_id, user_id)
);
create index transaction_split_shares_transaction_id_idx on public.transaction_split_shares (transaction_id);
create index transaction_split_shares_wallet_id_idx on public.transaction_split_shares (wallet_id);
create index transaction_split_shares_user_id_idx on public.transaction_split_shares (user_id);

create table public.split_settlements (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  payer_user_id uuid references auth.users (id),    -- NULL: that person deleted their account
  receiver_user_id uuid references auth.users (id), -- NULL: that person deleted their account
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  date date not null,
  note text check (note is null or char_length(note) <= 200),
  created_by uuid references auth.users (id),       -- server-set; NULL once the recorder deleted their account
  created_at timestamptz not null default now(),
  check (payer_user_id is null or receiver_user_id is null or payer_user_id <> receiver_user_id)
);
create index split_settlements_wallet_id_idx on public.split_settlements (wallet_id);
create index split_settlements_payer_idx on public.split_settlements (payer_user_id);
create index split_settlements_receiver_idx on public.split_settlements (receiver_user_id);
create index split_settlements_created_by_idx on public.split_settlements (created_by);

alter table public.transactions add column split_rev integer not null default 0;
alter table public.transactions add column split_input jsonb;

alter table public.transaction_splits enable row level security;
alter table public.transaction_split_shares enable row level security;
alter table public.split_settlements enable row level security;

create policy transaction_splits_select on public.transaction_splits for select using (public.is_wallet_member(wallet_id));
create policy transaction_split_shares_select on public.transaction_split_shares for select using (public.is_wallet_member(wallet_id));
create policy split_settlements_select on public.split_settlements for select using (public.is_wallet_member(wallet_id));

-- Owner, or a current member who recorded it. A NULL recorder (anonymized) is the owner's alone; always a real boolean.
create function public.can_manage_settlement(p_wallet_id uuid, p_created_by uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_wallet_owner(p_wallet_id)
         or (public.is_wallet_member(p_wallet_id) and p_created_by is not null and p_created_by = auth.uid())
$$;
revoke execute on function public.can_manage_settlement(uuid, uuid) from public, anon;
grant execute on function public.can_manage_settlement(uuid, uuid) to authenticated;

create policy split_settlements_delete on public.split_settlements for delete using (public.can_manage_settlement(wallet_id, created_by));

-- Splits are written only by the definer functions below; settlements are inserted only by record_settlement.
revoke all on public.transaction_splits from anon, authenticated;
revoke all on public.transaction_split_shares from anon, authenticated;
revoke all on public.split_settlements from anon, authenticated;
grant select on public.transaction_splits to authenticated;
grant select on public.transaction_split_shares to authenticated;
grant select, delete on public.split_settlements to authenticated;

-- The write-only input column of an INSERT. Never in an UPDATE grant (edits go through apply_transaction_mutation).
grant insert (split_input) on public.transactions to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Mode (owner only, online only, refused while archived)
-- ---------------------------------------------------------------------------------------------------------
create function public.set_wallet_mode(p_wallet_id uuid, p_mode text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_mode is null or p_mode not in ('shared_log', 'split') then raise exception 'invalid mode' using errcode = '22023'; end if;
  if not public.is_wallet_owner(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  -- Same lock as archive_wallet: a concurrent ownership transfer cannot leave a demoted owner changing the mode.
  perform 1 from public.wallet_members where wallet_id = p_wallet_id and user_id = auth.uid() and role = 'owner' for share;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.assert_wallet_writable(p_wallet_id); -- MW002
  update public.wallets set mode = p_mode where id = p_wallet_id and mode <> p_mode; -- nothing else changes
end $$;
revoke execute on function public.set_wallet_mode(uuid, text) from public, anon;
grant execute on function public.set_wallet_mode(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Split validation and storage
-- ---------------------------------------------------------------------------------------------------------
-- The split as a canonical document: {method, shares: [{user_id, amount_minor, percentage_bp}]} ordered by user then amount, so two
-- documents are equal exactly when they mean the same split. Assumes the structure was validated (or comes from the tables).
create function public.split_canonical(p_split jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'method', p_split ->> 'method',
    'shares', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', lower(e ->> 'user_id'),
        'amount_minor', (e ->> 'amount_minor')::bigint,
        'percentage_bp', (e ->> 'percentage_bp')::integer
      ) order by lower(e ->> 'user_id') nulls last, (e ->> 'amount_minor')::bigint)
      from jsonb_array_elements(p_split -> 'shares') e
    ), '[]'::jsonb)
  )
$$;

-- The stored split of a transaction in canonical form, or NULL when it has none.
revoke execute on function public.split_canonical(jsonb) from public, anon, authenticated;

create function public.split_stored(p_transaction_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.split_canonical(jsonb_build_object(
    'method', s.method,
    'shares', (select jsonb_agg(jsonb_build_object('user_id', h.user_id, 'amount_minor', h.amount_minor, 'percentage_bp', h.percentage_bp))
               from public.transaction_split_shares h where h.transaction_id = s.transaction_id)))
  from public.transaction_splits s where s.transaction_id = p_transaction_id
$$;
revoke execute on function public.split_stored(uuid) from public, anon, authenticated;

-- Checks a split against an expense amount. p_check_members: every participant must be a CURRENT member of the wallet (set or change);
-- without it only the shape and the sum are checked (an unchanged split whose amount did not move; null participants are tolerated).
create function public.split_validate(p_wallet_id uuid, p_amount bigint, p_split jsonb, p_check_members boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  e jsonb;
  v_sum numeric := 0;
  v_bp numeric := 0;
  v_count int := 0;
  v_method text;
  v_users text[] := '{}';
  v_user text;
begin
  if p_split is null or jsonb_typeof(p_split) <> 'object' or jsonb_typeof(p_split -> 'shares') is distinct from 'array' then
    raise exception 'the split is not valid' using errcode = 'MW012';
  end if;
  v_method := p_split ->> 'method';
  if v_method is null or v_method not in ('equal', 'exact', 'percentage') then
    raise exception 'the split method is not valid' using errcode = 'MW012';
  end if;
  for e in select * from jsonb_array_elements(p_split -> 'shares') loop
    v_count := v_count + 1;
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'amount_minor') is distinct from 'number'
       or (e ->> 'amount_minor') !~ '^[0-9]{1,16}$' or (e ->> 'amount_minor')::numeric > 9007199254740991 then
      raise exception 'a share must be a whole, non-negative amount' using errcode = 'MW012';
    end if;
    v_sum := v_sum + (e ->> 'amount_minor')::numeric;
    if v_method = 'percentage' then
      if jsonb_typeof(e -> 'percentage_bp') is distinct from 'number' or (e ->> 'percentage_bp') !~ '^[0-9]{1,5}$' or (e ->> 'percentage_bp')::int > 10000 then
        raise exception 'a percentage must be between 0 and 100' using errcode = 'MW012';
      end if;
      v_bp := v_bp + (e ->> 'percentage_bp')::int;
    elsif e ->> 'percentage_bp' is not null then
      raise exception 'only a percentage split carries percentages' using errcode = 'MW012';
    end if;
    v_user := e ->> 'user_id';
    if v_user is not null then
      if v_user !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
        raise exception 'a participant is not valid' using errcode = 'MW012';
      end if;
      v_user := lower(v_user);
      if v_user = any (v_users) then raise exception 'a participant appears twice' using errcode = 'MW012'; end if;
      v_users := v_users || v_user;
    end if;
  end loop;
  if v_count = 0 then raise exception 'a split needs at least one participant' using errcode = 'MW012'; end if;
  if v_sum <> p_amount then raise exception 'the shares must add up to the amount' using errcode = 'MW012'; end if;
  if v_method = 'percentage' and v_bp <> 10000 then raise exception 'the percentages must add up to 100%%' using errcode = 'MW012'; end if;
  if p_check_members then
    if v_count <> coalesce(array_length(v_users, 1), 0)
       or exists (select 1 from unnest(v_users) u where not exists (
            select 1 from public.wallet_members m where m.wallet_id = p_wallet_id and m.user_id = u::uuid)) then
      raise exception 'the split includes someone who is no longer a member' using errcode = 'MW011';
    end if;
  end if;
end $$;
revoke execute on function public.split_validate(uuid, bigint, jsonb, boolean) from public, anon, authenticated;

-- Replaces a transaction's split (already validated).
create function public.split_store(p_transaction_id uuid, p_wallet_id uuid, p_split jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.transaction_splits where transaction_id = p_transaction_id; -- cascades the shares
  insert into public.transaction_splits (transaction_id, wallet_id, method) values (p_transaction_id, p_wallet_id, p_split ->> 'method');
  insert into public.transaction_split_shares (transaction_id, wallet_id, user_id, amount_minor, percentage_bp)
  select p_transaction_id, p_wallet_id, (e ->> 'user_id')::uuid, (e ->> 'amount_minor')::bigint, (e ->> 'percentage_bp')::integer
  from jsonb_array_elements(p_split -> 'shares') e;
end $$;
revoke execute on function public.split_store(uuid, uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- CREATE: an INSERT that carries split_input. AFTER INSERT, so a duplicate id (the idempotent replay) never gets here.
-- ---------------------------------------------------------------------------------------------------------
create function public.transactions_split_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.split_input is null or jsonb_typeof(new.split_input) = 'null' then
    if new.split_input is not null then update public.transactions set split_input = null where id = new.id; end if;
    return null;
  end if;
  if new.type <> 'expense' then raise exception 'only an expense can be split' using errcode = 'MW013'; end if;
  perform public.split_validate(new.wallet_id, new.amount_minor, new.split_input, true);
  perform public.split_store(new.id, new.wallet_id, new.split_input);
  update public.transactions set split_input = null where id = new.id; -- the input is consumed, never stored (no version change)
  return null;
end $$;
revoke execute on function public.transactions_split_after_insert() from public, anon, authenticated;
create trigger transactions_split_after_insert after insert on public.transactions
  for each row execute function public.transactions_split_after_insert();

-- A split-only edit is a real change: it moves the version (optimistic concurrency, offline replay).
create or replace function public.transactions_bump_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.account_id, new.destination_account_id, new.category_id, new.type, new.amount_minor, new.date, new.note, new.paid_by_user_id, new.split_rev)
     is distinct from
     (old.account_id, old.destination_account_id, old.category_id, old.type, old.amount_minor, old.date, old.note, old.paid_by_user_id, old.split_rev)
  then new.version := old.version + 1;
  else new.version := old.version;
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- EDIT: 20261029000000 plus the split. Payload key `split`: absent keeps the stored split (older queued edits), null removes it,
-- an object sets it. A type other than expense removes it. An unchanged split is accepted even if a participant has left; a changed
-- one needs current members. A kept split whose amount moved must still add up (MW012).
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
  v_cur jsonb;
  v_new jsonb;
  v_changed boolean := false;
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
    if v_wallet is not null then
      v_cur := public.split_stored(p_transaction_id);
      if p_payload ->> 'type' is distinct from 'expense' then
        if p_payload ? 'split' and jsonb_typeof(p_payload -> 'split') <> 'null' then
          raise exception 'only an expense can be split' using errcode = 'MW013';
        end if;
        v_new := null; -- a type change away from expense removes the split
      elsif p_payload ? 'split' then
        if jsonb_typeof(p_payload -> 'split') = 'null' then v_new := null;
        else
          if jsonb_typeof(p_payload -> 'split') <> 'object' or jsonb_typeof(p_payload -> 'split' -> 'shares') is distinct from 'array' then
            raise exception 'the split is not valid' using errcode = 'MW012';
          end if;
          perform public.split_validate(v_wallet, (p_payload ->> 'amount_minor')::bigint, p_payload -> 'split', false); -- shape and sum first
          v_new := public.split_canonical(p_payload -> 'split');
        end if;
      else v_new := v_cur;
      end if;
      v_changed := v_new is distinct from v_cur;
    end if;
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
      end,
      split_rev = t.split_rev + case when v_changed then 1 else 0 end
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
    if p_op = 'UPDATE' then
      if v_new is null then
        if v_cur is not null then delete from public.transaction_splits where transaction_id = p_transaction_id; end if;
      elsif v_changed then
        perform public.split_validate(v_wallet, (p_payload ->> 'amount_minor')::bigint, v_new, true);
        perform public.split_store(p_transaction_id, v_wallet, v_new);
      else
        -- Unchanged (or kept): the participants may have left, but the shares must still add up to the (possibly new) amount.
        perform public.split_validate(v_wallet, (p_payload ->> 'amount_minor')::bigint, v_new, false);
      end if;
    end if;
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
-- Settlements
-- ---------------------------------------------------------------------------------------------------------
-- A current member, or someone the wallet's split history names (see the header).
create function public.is_settlement_party(p_wallet_id uuid, p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user_id is not null and (
    exists (select 1 from public.wallet_members where wallet_id = p_wallet_id and user_id = p_user_id)
    or exists (select 1 from public.transaction_split_shares where wallet_id = p_wallet_id and user_id = p_user_id)
    or exists (select 1 from public.transaction_splits s join public.transactions t on t.id = s.transaction_id
               where s.wallet_id = p_wallet_id and t.paid_by_user_id = p_user_id)
    or exists (select 1 from public.split_settlements where wallet_id = p_wallet_id and (payer_user_id = p_user_id or receiver_user_id = p_user_id))
  )
$$;
revoke execute on function public.is_settlement_party(uuid, uuid) from public, anon, authenticated;

create function public.record_settlement(p_wallet_id uuid, p_payer uuid, p_receiver uuid, p_amount_minor bigint, p_date date, p_note text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(p_note), '');
  v_id uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_member(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_payer is null or p_receiver is null or p_payer = p_receiver then raise exception 'choose two different people' using errcode = '22023'; end if;
  if p_amount_minor is null or p_amount_minor < 1 or p_amount_minor > 9007199254740991 then raise exception 'the amount must be greater than zero' using errcode = '22023'; end if;
  if p_date is null then raise exception 'a date is required' using errcode = '22023'; end if;
  if v_note is not null and char_length(v_note) > 200 then raise exception 'the note is too long' using errcode = '22023'; end if;
  if not (v_uid = p_payer or v_uid = p_receiver or public.is_wallet_owner(p_wallet_id)) then
    raise exception 'you can only record a settlement you pay or receive' using errcode = '42501';
  end if;
  if not (public.is_settlement_party(p_wallet_id, p_payer) and public.is_settlement_party(p_wallet_id, p_receiver)) then
    raise exception 'both people must belong to the wallet' using errcode = '22023';
  end if;
  insert into public.split_settlements (wallet_id, payer_user_id, receiver_user_id, amount_minor, date, note, created_by)
  values (p_wallet_id, p_payer, p_receiver, p_amount_minor, p_date, v_note, v_uid)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.record_settlement(uuid, uuid, uuid, bigint, date, text) from public, anon;
grant execute on function public.record_settlement(uuid, uuid, uuid, bigint, date, text) to authenticated;

-- Realtime: the same private broadcast as transactions, so balances reload when a settlement is recorded or deleted.
create trigger split_settlements_notify after insert or delete on public.split_settlements
  for each row execute function public.notify_transaction_change();

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261112000000 plus the split. The user is anonymized (NULL) as a participant, a settlement party and the
-- recorder, so the other members' balances do not change. (Transactions' payer is already anonymized above; shares and payer together
-- form the "Deleted account" bucket.) Those of a sole-owner wallet go with the wallet. Everything else is copied unchanged.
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

  update public.transaction_split_shares set user_id = null where user_id = v_me;
  update public.split_settlements set
    payer_user_id = case when payer_user_id = v_me then null else payer_user_id end,
    receiver_user_id = case when receiver_user_id = v_me then null else receiver_user_id end,
    created_by = case when created_by = v_me then null else created_by end
  where payer_user_id = v_me or receiver_user_id = v_me or created_by = v_me;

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
