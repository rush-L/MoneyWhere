-- Recurring transactions (spec section 9.3). A rule only DESCRIBES a repeating transaction; nothing is created by the
-- database or the app on its own. A person confirms an occurrence (a normal transaction INSERT that carries a link to
-- the rule and the occurrence date) or skips it (a row in recurring_skips). Occurrences themselves are never stored.
--
--   recurring_rules   select: any member. insert: any member (created_by is set by trigger). update/delete: the creator
--                     while still a member, or the wallet owner (also for an anonymized creator). Allowed while the
--                     wallet is archived, like budgets.
--   recurring_skips   select / insert / delete: any member. Refused while the wallet is archived (MW002) and, for an
--                     insert, when a transaction is already linked to the occurrence (MW003).
--   transactions      recurring_rule_id + occurrence_date, settable only on INSERT, never changed afterwards.
--                     unique (recurring_rule_id, occurrence_date): at most one transaction per occurrence.
--
-- Decisions worth knowing:
--   * The interval column is named interval_count (INTERVAL is a type name).
--   * The composite FKs to accounts / categories are NO ACTION, not RESTRICT, exactly like transactions and budgets:
--     the same refusal for a direct delete, but a whole-wallet delete (which cascades to all of them) still works.
--   * transactions.recurring_rule_id is ON DELETE SET NULL and occurrence_date is kept, so "rule id null, date set" is
--     the representation of "From a deleted recurring rule". The system SET NULL update is exempt from the archived
--     guard (a rule can be deleted in an archived wallet) and from the immutability trigger.
--   * A confirming INSERT whose rule no longer exists is recorded WITHOUT a link (both link columns are nulled by the
--     trigger), so an offline replay never fails because the rule was deleted meanwhile. A rule of another wallet is refused.
--   * A confirmation removes a skip of the same occurrence in the same transaction (an occurrence is never both).
--     Both paths take the same per-occurrence advisory lock, so a concurrent skip and confirm cannot both succeed.

-- ---------------------------------------------------------------------------------------------------------
-- Rules
-- ---------------------------------------------------------------------------------------------------------
create table public.recurring_rules (
  id uuid primary key,  -- client-generated, like transactions
  -- Never client-supplied: set from the account by trigger, then pinned by the composite FKs below.
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  type text not null check (type in ('income', 'expense', 'transfer')),
  -- Always positive; direction comes from `type`. Safe-integer range so JS numbers round-trip exactly.
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  account_id uuid not null,
  destination_account_id uuid,
  category_id uuid,
  -- Optional. NULL = whoever confirms (also what an anonymized payer becomes). A transfer never has one.
  paid_by_user_id uuid references auth.users (id),
  note text check (note is null or char_length(note) <= 500),
  frequency text not null check (frequency in ('weekly', 'monthly', 'yearly')),
  interval_count integer not null default 1 check (interval_count between 1 and 12),
  start_date date not null,  -- the first occurrence; plain dates, no timezone
  end_date date,             -- the last possible occurrence
  paused_at timestamptz,     -- set by trigger (server time) when a rule is paused; NULL = active
  -- Never client-supplied: auth.uid() by trigger. NULL once the creator's account is deleted ("Former member").
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date is null or end_date >= start_date),
  check (type <> 'expense' or category_id is not null),
  check (
    case when type = 'transfer'
      then destination_account_id is not null and category_id is null and paid_by_user_id is null
           and account_id <> destination_account_id
      else destination_account_id is null
    end),
  unique (wallet_id, id),
  foreign key (wallet_id, account_id) references public.accounts (wallet_id, id),
  foreign key (wallet_id, destination_account_id) references public.accounts (wallet_id, id),
  foreign key (wallet_id, category_id) references public.categories (wallet_id, id)
);

create index recurring_rules_wallet_id_idx on public.recurring_rules (wallet_id);
create index recurring_rules_account_id_idx on public.recurring_rules (account_id);
create index recurring_rules_destination_account_id_idx on public.recurring_rules (destination_account_id);
create index recurring_rules_category_id_idx on public.recurring_rules (category_id);

-- Identity, wallet and the pause timestamp come from the database. The payer must be a CURRENT member of the rule's
-- wallet when it is set or changed (an untouched payer who later left is kept, history is not rewritten). Clearing it is
-- always fine (empty = whoever confirms; this is also how account deletion anonymizes it).
create function public.recurring_rules_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select wallet_id into new.wallet_id from public.accounts where id = new.account_id;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
    new.paused_at := case when new.paused_at is null then null else now() end;
  else
    new.paused_at := case when new.paused_at is null then null else coalesce(old.paused_at, now()) end;
  end if;
  if new.type = 'transfer' then
    new.paid_by_user_id := null;
  elsif new.paid_by_user_id is not null
     and (tg_op = 'INSERT' or new.paid_by_user_id is distinct from old.paid_by_user_id)
     and not exists (select 1 from public.wallet_members where wallet_id = new.wallet_id and user_id = new.paid_by_user_id) then
    raise exception 'payer must be a current member of the wallet' using errcode = '42501';
  end if;
  return new;  -- unknown account leaves wallet_id NULL, which fails NOT NULL
end $$;
revoke execute on function public.recurring_rules_set_owner() from public, anon, authenticated;

-- Category kind must match the rule type (same rule as transactions, errcode MW001). Fires after set_owner (name order).
create function public.recurring_rules_validate_category_kind() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_kind text;
begin
  if tg_op = 'UPDATE' and new.category_id is not distinct from old.category_id and new.type is not distinct from old.type then
    return new;
  end if;
  if new.type = 'transfer' or new.category_id is null then return new; end if;
  select kind into v_kind from public.categories where id = new.category_id and wallet_id = new.wallet_id;
  if v_kind is not null and v_kind <> new.type then
    raise exception 'category kind does not match the rule type' using errcode = 'MW001';
  end if;
  return new;
end $$;
revoke execute on function public.recurring_rules_validate_category_kind() from public, anon, authenticated;

create function public.recurring_rules_wallet_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.wallet_id is distinct from old.wallet_id then
    raise exception 'a recurring rule cannot move between wallets' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.recurring_rules_wallet_immutable() from public, anon, authenticated;

create trigger recurring_rules_set_owner before insert or update on public.recurring_rules
  for each row execute function public.recurring_rules_set_owner();
create trigger recurring_rules_validate_category_kind before insert or update of category_id, type on public.recurring_rules
  for each row execute function public.recurring_rules_validate_category_kind();
create trigger recurring_rules_wallet_immutable before update on public.recurring_rules
  for each row execute function public.recurring_rules_wallet_immutable();
create trigger recurring_rules_touch_updated_at before update on public.recurring_rules
  for each row execute function public.touch_updated_at();

alter table public.recurring_rules enable row level security;
revoke all on public.recurring_rules from anon, authenticated;
grant select, delete on public.recurring_rules to authenticated;
grant insert (id, account_id, destination_account_id, category_id, paid_by_user_id, type, amount_minor, note,
              frequency, interval_count, start_date, end_date, paused_at) on public.recurring_rules to authenticated;
grant update (account_id, destination_account_id, category_id, paid_by_user_id, type, amount_minor, note,
              frequency, interval_count, start_date, end_date, paused_at) on public.recurring_rules to authenticated;

-- Owner, or a member who created the rule. A NULL creator (anonymized) is the owner's alone; always a real boolean.
create function public.can_manage_recurring_rule(p_wallet_id uuid, p_created_by uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_wallet_owner(p_wallet_id)
         or (public.is_wallet_member(p_wallet_id) and p_created_by is not null and p_created_by = auth.uid())
$$;
revoke execute on function public.can_manage_recurring_rule(uuid, uuid) from public, anon;
grant execute on function public.can_manage_recurring_rule(uuid, uuid) to authenticated;

create policy recurring_rules_select_member on public.recurring_rules for select using (public.is_wallet_member(wallet_id));
create policy recurring_rules_insert_member on public.recurring_rules for insert
  with check (public.is_wallet_member(wallet_id) and created_by = auth.uid());
create policy recurring_rules_update on public.recurring_rules for update
  using (public.can_manage_recurring_rule(wallet_id, created_by))
  with check (public.can_manage_recurring_rule(wallet_id, created_by));
create policy recurring_rules_delete on public.recurring_rules for delete
  using (public.can_manage_recurring_rule(wallet_id, created_by));

-- ---------------------------------------------------------------------------------------------------------
-- Skips
-- ---------------------------------------------------------------------------------------------------------
create table public.recurring_skips (
  rule_id uuid not null references public.recurring_rules (id) on delete cascade,
  occurrence_date date not null,
  -- Never client-supplied: both come from the rule / auth.uid() by trigger.
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  primary key (rule_id, occurrence_date)
);
create index recurring_skips_wallet_id_idx on public.recurring_skips (wallet_id);

-- One lock per occurrence, shared by skip and confirm, held to the end of the transaction.
create function public.recurring_occurrence_lock(p_rule_id uuid, p_date date) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('recurring:' || p_rule_id::text || ':' || p_date::text, 0))
$$;
revoke execute on function public.recurring_occurrence_lock(uuid, date) from public, anon, authenticated;

create function public.recurring_skips_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    select wallet_id into new.wallet_id from public.recurring_rules where id = new.rule_id;
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
    -- Unknown rule: the FK / NOT NULL decide. A non-member gets only the RLS refusal, never a state-dependent error.
    if new.wallet_id is null or not public.is_wallet_member(new.wallet_id) then return new; end if;
    perform public.recurring_occurrence_lock(new.rule_id, new.occurrence_date);
    perform public.assert_wallet_writable(new.wallet_id);
    if exists (select 1 from public.transactions where recurring_rule_id = new.rule_id and occurrence_date = new.occurrence_date) then
      raise exception 'occurrence already recorded' using errcode = 'MW003';
    end if;
    return new;
  end if;
  -- DELETE (Unskip). Cascades from deleting a rule or a wallet must keep working in an archived wallet: by then the
  -- rule (or the whole wallet) is already gone.
  if exists (select 1 from public.recurring_rules where id = old.rule_id)
     and exists (select 1 from public.wallets where id = old.wallet_id) then
    perform public.assert_wallet_writable(old.wallet_id);
  end if;
  return old;
end $$;
revoke execute on function public.recurring_skips_guard() from public, anon, authenticated;

create trigger recurring_skips_guard before insert or delete on public.recurring_skips
  for each row execute function public.recurring_skips_guard();

alter table public.recurring_skips enable row level security;
revoke all on public.recurring_skips from anon, authenticated;
grant select, delete on public.recurring_skips to authenticated;
grant insert (rule_id, occurrence_date) on public.recurring_skips to authenticated;

create policy recurring_skips_select_member on public.recurring_skips for select using (public.is_wallet_member(wallet_id));
create policy recurring_skips_insert_member on public.recurring_skips for insert
  with check (public.is_wallet_member(wallet_id) and created_by = auth.uid());
create policy recurring_skips_delete_member on public.recurring_skips for delete using (public.is_wallet_member(wallet_id));

-- ---------------------------------------------------------------------------------------------------------
-- Transactions: the link
-- ---------------------------------------------------------------------------------------------------------
alter table public.transactions add column recurring_rule_id uuid references public.recurring_rules (id) on delete set null;
alter table public.transactions add column occurrence_date date;
-- A link always has its date. The reverse is allowed: after the rule is deleted the date stays ("from a deleted rule").
alter table public.transactions add constraint transactions_recurring_link_check
  check (recurring_rule_id is null or occurrence_date is not null);
-- At most one transaction per occurrence (NULL rule ids never collide).
alter table public.transactions add constraint transactions_recurring_occurrence_key unique (recurring_rule_id, occurrence_date);

-- INSERT only. There is deliberately no UPDATE grant (and apply_transaction_mutation never writes these columns).
grant insert (recurring_rule_id, occurrence_date) on public.transactions to authenticated;

-- Insert-time validation. Named to sort after transactions_set_owner (which derives wallet_id).
--   no rule id            -> no link at all (a stray date is dropped)
--   rule deleted meanwhile -> recorded without a link (offline replay must not fail for this)
--   rule of another wallet -> refused
create function public.transactions_validate_recurring_link() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  if new.recurring_rule_id is null then
    new.occurrence_date := null;
    return new;
  end if;
  if new.occurrence_date is null then
    raise exception 'occurrence date required with a recurring rule' using errcode = 'check_violation';
  end if;
  select wallet_id into v_wallet from public.recurring_rules where id = new.recurring_rule_id;
  if not found then
    new.recurring_rule_id := null;
    new.occurrence_date := null;
  elsif v_wallet is distinct from coalesce(new.wallet_id, (select wallet_id from public.accounts where id = new.account_id)) then
    raise exception 'recurring rule belongs to another wallet' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_validate_recurring_link() from public, anon, authenticated;
create trigger transactions_validate_recurring_link before insert on public.transactions
  for each row execute function public.transactions_validate_recurring_link();

-- The link never changes. The only allowed change is the system's SET NULL when the rule is deleted.
create function public.transactions_link_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.occurrence_date is distinct from old.occurrence_date
     or (new.recurring_rule_id is distinct from old.recurring_rule_id and new.recurring_rule_id is not null) then
    raise exception 'the recurring link of a transaction cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_link_immutable() from public, anon, authenticated;
create trigger transactions_link_immutable before update on public.transactions
  for each row execute function public.transactions_link_immutable();

-- A confirmation wins over a skip of the same occurrence (never both). Same lock as the skip trigger.
create function public.transactions_after_recurring_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.recurring_rule_id is not null then
    perform public.recurring_occurrence_lock(new.recurring_rule_id, new.occurrence_date);
    delete from public.recurring_skips where rule_id = new.recurring_rule_id and occurrence_date = new.occurrence_date;
  end if;
  return null;
end $$;
revoke execute on function public.transactions_after_recurring_insert() from public, anon, authenticated;
create trigger transactions_after_recurring_insert after insert on public.transactions
  for each row execute function public.transactions_after_recurring_insert();

-- transactions_guard_archived: identical to 20261029000000 plus one exemption. The system's SET NULL (rule deleted) only
-- changes recurring_rule_id (and updated_at), and deleting a rule is allowed in an archived wallet.
create or replace function public.transactions_guard_archived() returns trigger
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
    if new.recurring_rule_id is null and old.recurring_rule_id is not null
       and (to_jsonb(new) - 'recurring_rule_id' - 'updated_at') = (to_jsonb(old) - 'recurring_rule_id' - 'updated_at') then
      return new;
    end if;
    perform public.assert_wallet_writable(old.wallet_id); -- wallet_id is immutable
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261027000000 plus rules and skips. In a surviving wallet the deleted user's rules and skips are
-- anonymized (created_by NULL) and a rule they were payer of loses the payer (NULL = whoever confirms). Rules of a
-- sole-owner wallet go with the wallet (cascade). Everything else is copied unchanged.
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

  delete from public.wallet_members where user_id = v_me;
  update public.wallets set created_by = null where created_by = v_me;
  delete from auth.users where id = v_me; -- cascades: profile, rate events, mutation ledger, own invitations, Auth's sessions/identities
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.delete_my_account(uuid[]) from public, anon;
grant execute on function public.delete_my_account(uuid[]) to authenticated;
