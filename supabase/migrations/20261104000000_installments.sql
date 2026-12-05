-- Installments and loan schedules (spec section 9.5). A plan only DESCRIBES a schedule of monthly payments into a Credit Card
-- or Loan account; nothing is created by the database or the app on its own. A person confirms a payment, which is a normal
-- transfer INSERT carrying a link to the plan and the payment number. Payments themselves are never stored in advance.
--
--   installment_plans  select: any member. update / delete: the creator while still a member, or the wallet owner (also for an
--                      anonymized creator), allowed while the wallet is archived (like recurring rules and budgets). There is NO
--                      insert grant and no insert policy: a plan is created only through create_installment_plan(), which also
--                      records the purchase and fee expenses in the same call (all or nothing).
--   transactions       installment_plan_id + installment_number, settable only on INSERT, never changed afterwards.
--                      unique (installment_plan_id, installment_number): at most one transaction per payment.
--
-- Error codes (new): MW006 a plan cannot be created as asked (wrong account type, ineligible or already-planned purchase,
--                         loan with fee, first payment before the purchase, plan id reused with other inputs)
--                    MW007 an account's type cannot change while a plan uses it
--
-- Decisions worth knowing:
--   * create_installment_plan is SECURITY DEFINER: the plan table has no client insert path, so the one function that may insert
--     into it must run as the owner. It therefore re-checks membership of the account's wallet itself (an unknown account and a
--     non-member get the same 42501), sets search_path = '', is revoked from public/anon and granted to authenticated only.
--     The transaction inserts it makes still run every existing transaction trigger (owner, category kind, archived guard);
--     auth.uid() is the caller, so created_by is the caller.
--   * Fixed fields (account, principal, fee, count, first date, wallet) are immutable by a trigger on top of the column grants.
--     purchase_transaction_id / fee_transaction_id change only to NULL (the FK's SET NULL when that expense is deleted:
--     the plan then shows "Purchase deleted" and its schedule is unchanged).
--   * transactions.installment_plan_id is ON DELETE SET NULL and installment_number is kept, so "plan id null, number set" is
--     the representation of "From a deleted installment plan". The system SET NULL update is exempt from the archived guard
--     (a plan can be deleted in an archived wallet) and from the immutability trigger.
--   * A linked INSERT whose plan no longer exists is recorded WITHOUT a link (both columns nulled), so an offline replay never
--     fails because the plan was deleted meanwhile. A plan of another wallet is refused. An ended plan still accepts a link.
--   * The composite FKs to accounts are NO ACTION like transactions and recurring_rules: a direct delete of an account a plan
--     uses is refused, a whole-wallet delete still works.
--   * No advisory lock is needed (there are no skips): the unique key alone decides between two confirmations.

-- ---------------------------------------------------------------------------------------------------------
-- Plans
-- ---------------------------------------------------------------------------------------------------------
create table public.installment_plans (
  id uuid primary key,  -- client-generated, so a retried creation after a lost response finds the plan
  -- Never client-supplied: set from the account by trigger, then pinned by the composite FKs below.
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  account_id uuid not null,            -- a credit_card or loan account (trigger)
  pay_from_account_id uuid,            -- optional default source at confirm: an asset account (trigger)
  principal_minor bigint not null check (principal_minor between 1 and 9007199254740991),
  fee_minor bigint not null default 0 check (fee_minor >= 0),
  payment_count integer not null check (payment_count between 2 and 60),
  first_payment_date date not null,
  note text check (note is null or char_length(note) <= 500),
  -- Card only. NULL after that expense is deleted ("Purchase deleted"). One expense is in at most one plan.
  purchase_transaction_id uuid references public.transactions (id) on delete set null,
  fee_transaction_id uuid references public.transactions (id) on delete set null,
  ended_at timestamptz,                -- set by trigger (server time) when the plan is ended; NULL = active
  -- Never client-supplied: auth.uid() by trigger. NULL once the creator's account is deleted ("Former member").
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (principal_minor + fee_minor <= 9007199254740991),
  check (fee_minor > 0 or fee_transaction_id is null),
  constraint installment_plans_purchase_key unique (purchase_transaction_id),
  constraint installment_plans_fee_key unique (fee_transaction_id),
  unique (wallet_id, id),
  foreign key (wallet_id, account_id) references public.accounts (wallet_id, id),
  foreign key (wallet_id, pay_from_account_id) references public.accounts (wallet_id, id)
);

create index installment_plans_wallet_id_idx on public.installment_plans (wallet_id);
create index installment_plans_account_id_idx on public.installment_plans (account_id);
create index installment_plans_pay_from_account_id_idx on public.installment_plans (pay_from_account_id);
create index installment_plans_created_by_idx on public.installment_plans (created_by);

-- Identity, wallet and the end timestamp come from the database. The account must be a card or loan, Pay from an asset account
-- (checked when set or changed, so an untouched history is never re-validated).
create function public.installment_plans_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select wallet_id into new.wallet_id from public.accounts where id = new.account_id;
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
    new.ended_at := case when new.ended_at is null then null else now() end;
    if exists (select 1 from public.accounts where id = new.account_id and type not in ('credit_card', 'loan')) then
      raise exception 'an installment plan needs a credit card or loan account' using errcode = 'MW006';
    end if;
  else
    new.ended_at := case when new.ended_at is null then null else coalesce(old.ended_at, now()) end;
  end if;
  if new.pay_from_account_id is not null
     and (tg_op = 'INSERT' or new.pay_from_account_id is distinct from old.pay_from_account_id)
     and exists (select 1 from public.accounts where id = new.pay_from_account_id and type not in ('cash', 'e_wallet', 'bank')) then
    raise exception 'Pay from must be a cash, e-wallet or bank account' using errcode = 'check_violation';
  end if;
  return new;  -- unknown account leaves wallet_id NULL, which fails NOT NULL
end $$;
revoke execute on function public.installment_plans_set_owner() from public, anon, authenticated;

-- A loan has no purchase, no fee and no fee expense (only the system SET NULL ever changes the expense ids, and only to NULL).
create function public.installment_plans_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.accounts where id = new.account_id and type = 'loan')
       and (new.fee_minor <> 0 or new.purchase_transaction_id is not null or new.fee_transaction_id is not null) then
      raise exception 'a loan schedule has no purchase and no fee' using errcode = 'MW006';
    end if;
    return new;
  end if;
  if new.wallet_id is distinct from old.wallet_id
     or new.account_id is distinct from old.account_id
     or new.principal_minor is distinct from old.principal_minor
     or new.fee_minor is distinct from old.fee_minor
     or new.payment_count is distinct from old.payment_count
     or new.first_payment_date is distinct from old.first_payment_date
     or (new.purchase_transaction_id is distinct from old.purchase_transaction_id and new.purchase_transaction_id is not null)
     or (new.fee_transaction_id is distinct from old.fee_transaction_id and new.fee_transaction_id is not null)
     or (new.created_by is distinct from old.created_by and new.created_by is not null) then
    raise exception 'the schedule of an installment plan cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.installment_plans_guard() from public, anon, authenticated;

create trigger installment_plans_set_owner before insert or update on public.installment_plans
  for each row execute function public.installment_plans_set_owner();
create trigger installment_plans_guard before insert or update on public.installment_plans
  for each row execute function public.installment_plans_guard();
create trigger installment_plans_touch_updated_at before update on public.installment_plans
  for each row execute function public.touch_updated_at();

-- An account used by a plan keeps its type (a loan schedule has no transactions, so the history lock would not hold it).
create function public.accounts_guard_installment_type() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.type is distinct from old.type
     and exists (select 1 from public.installment_plans where account_id = old.id or pay_from_account_id = old.id) then
    raise exception 'an installment plan uses this account: its type cannot change' using errcode = 'MW007';
  end if;
  return new;
end $$;
revoke execute on function public.accounts_guard_installment_type() from public, anon, authenticated;
create trigger accounts_guard_installment_type before update on public.accounts
  for each row execute function public.accounts_guard_installment_type();

alter table public.installment_plans enable row level security;
revoke all on public.installment_plans from anon, authenticated;
grant select, delete on public.installment_plans to authenticated;
-- Deliberately NO insert grant: plans are created by create_installment_plan() only.
grant update (note, pay_from_account_id, ended_at) on public.installment_plans to authenticated;

-- Owner, or a member who created the plan. A NULL creator (anonymized) is the owner's alone; always a real boolean.
create function public.can_manage_installment_plan(p_wallet_id uuid, p_created_by uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_wallet_owner(p_wallet_id)
         or (public.is_wallet_member(p_wallet_id) and p_created_by is not null and p_created_by = auth.uid())
$$;
revoke execute on function public.can_manage_installment_plan(uuid, uuid) from public, anon;
grant execute on function public.can_manage_installment_plan(uuid, uuid) to authenticated;

create policy installment_plans_select_member on public.installment_plans for select using (public.is_wallet_member(wallet_id));
create policy installment_plans_update on public.installment_plans for update
  using (public.can_manage_installment_plan(wallet_id, created_by))
  with check (public.can_manage_installment_plan(wallet_id, created_by));
create policy installment_plans_delete on public.installment_plans for delete
  using (public.can_manage_installment_plan(wallet_id, created_by));

-- ---------------------------------------------------------------------------------------------------------
-- Transactions: the link
-- ---------------------------------------------------------------------------------------------------------
alter table public.transactions add column installment_plan_id uuid references public.installment_plans (id) on delete set null;
alter table public.transactions add column installment_number integer;
alter table public.transactions add constraint transactions_installment_number_check
  check (installment_number is null or installment_number between 1 and 60);
-- A link always has its number. The reverse is allowed: after the plan is deleted the number stays ("from a deleted plan").
alter table public.transactions add constraint transactions_installment_link_check
  check (installment_plan_id is null or installment_number is not null);
-- At most one transaction per payment (NULL plan ids never collide).
alter table public.transactions add constraint transactions_installment_payment_key unique (installment_plan_id, installment_number);

-- INSERT only. There is deliberately no UPDATE grant (and apply_transaction_mutation never writes these columns).
grant insert (installment_plan_id, installment_number) on public.transactions to authenticated;

-- Insert-time validation. Named to sort after transactions_set_owner (which derives wallet_id).
--   no plan id              -> no link at all (a stray number is dropped)
--   plan deleted meanwhile  -> recorded without a link (offline replay must not fail for this)
--   plan of another wallet  -> refused (42501)
--   not a transfer, destination is not the plan's account, number outside 1..payment_count -> refused (23514)
-- An ended plan is still accepted.
create function public.transactions_validate_installment_link() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.installment_plans;
begin
  if new.installment_plan_id is null then
    new.installment_number := null;
    return new;
  end if;
  if new.installment_number is null then
    raise exception 'payment number required with an installment plan' using errcode = 'check_violation';
  end if;
  select * into v_plan from public.installment_plans where id = new.installment_plan_id;
  if not found then
    new.installment_plan_id := null;
    new.installment_number := null;
    return new;
  end if;
  if v_plan.wallet_id is distinct from coalesce(new.wallet_id, (select wallet_id from public.accounts where id = new.account_id)) then
    raise exception 'installment plan belongs to another wallet' using errcode = '42501';
  end if;
  if new.type <> 'transfer' then
    raise exception 'an installment payment must be a transfer' using errcode = 'check_violation';
  end if;
  if new.destination_account_id is distinct from v_plan.account_id then
    raise exception 'an installment payment must go into the plan''s account' using errcode = 'check_violation';
  end if;
  if new.installment_number < 1 or new.installment_number > v_plan.payment_count then
    raise exception 'payment number is outside the plan' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_validate_installment_link() from public, anon, authenticated;
create trigger transactions_validate_installment_link before insert on public.transactions
  for each row execute function public.transactions_validate_installment_link();

-- The link never changes (recurring and wishlist rules from 20261103000000 kept as is). The only allowed installment change is
-- the system's SET NULL of the plan id when the plan is deleted.
create or replace function public.transactions_link_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.occurrence_date is distinct from old.occurrence_date
     or (new.recurring_rule_id is distinct from old.recurring_rule_id and new.recurring_rule_id is not null) then
    raise exception 'the recurring link of a transaction cannot be changed' using errcode = '42501';
  end if;
  if new.wishlist_item_id is distinct from old.wishlist_item_id then
    raise exception 'the wishlist link of a transaction cannot be changed' using errcode = '42501';
  end if;
  if new.installment_number is distinct from old.installment_number
     or (new.installment_plan_id is distinct from old.installment_plan_id and new.installment_plan_id is not null) then
    raise exception 'the installment link of a transaction cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;

-- transactions_guard_archived: identical to 20261031000000 plus one exemption. The system's SET NULL of installment_plan_id
-- (plan deleted) changes nothing else, and deleting a plan is allowed in an archived wallet.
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
    if new.installment_plan_id is null and old.installment_plan_id is not null
       and (to_jsonb(new) - 'installment_plan_id' - 'updated_at') = (to_jsonb(old) - 'installment_plan_id' - 'updated_at') then
      return new;
    end if;
    perform public.assert_wallet_writable(old.wallet_id); -- wallet_id is immutable
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- create_installment_plan: the purchase expense (card, new), the fee expense (card, fee above zero) and the plan in ONE call.
--   (a) p_new_purchase_id set      a new expense on the card, amount = p_principal_minor
--   (b) p_existing_purchase_id set an expense already on the card (same wallet, not in a plan): principal = its amount,
--                                  purchase date = its date (p_principal_minor must be NULL or equal)
--   (c) neither                    a Loan account: schedule only, fee must be 0
-- Idempotent: the same plan id from the same creator with the same inputs returns the existing plan and writes nothing.
-- ---------------------------------------------------------------------------------------------------------
create function public.create_installment_plan(
  p_plan_id uuid,
  p_account_id uuid,
  p_principal_minor bigint,
  p_payment_count integer,
  p_first_payment_date date,
  p_fee_minor bigint default 0,
  p_pay_from_account_id uuid default null,
  p_note text default null,
  p_existing_purchase_id uuid default null,
  p_new_purchase_id uuid default null,
  p_purchase_category_id uuid default null,
  p_purchase_date date default null,
  p_purchase_note text default null,
  p_purchase_paid_by uuid default null,
  p_fee_transaction_id uuid default null,
  p_fee_category_id uuid default null
) returns public.installment_plans
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_acc public.accounts;
  v_plan public.installment_plans;
  v_existing public.transactions;
  v_fee bigint := coalesce(p_fee_minor, 0);
  v_principal bigint := p_principal_minor;
  v_purchase_id uuid := coalesce(p_existing_purchase_id, p_new_purchase_id);
  v_purchase_date date;
  v_fee_payer uuid;
begin
  if v_me is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_acc from public.accounts where id = p_account_id;
  -- An unknown account and a wallet the caller is not in look the same.
  if not found or not public.is_wallet_member(v_acc.wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;

  -- Idempotent retry: the caller's own plan with the same inputs is returned untouched. A purchase or fee id the plan no
  -- longer has (that expense was deleted since) is not a difference.
  select * into v_plan from public.installment_plans where id = p_plan_id;
  if found then
    if v_plan.created_by is not distinct from v_me
       and v_plan.account_id = p_account_id
       and v_plan.pay_from_account_id is not distinct from p_pay_from_account_id
       and (v_principal is null or v_plan.principal_minor = v_principal)
       and v_plan.fee_minor = v_fee
       and v_plan.payment_count = p_payment_count
       and v_plan.first_payment_date = p_first_payment_date
       and v_plan.note is not distinct from p_note
       and (v_plan.purchase_transaction_id is null or v_plan.purchase_transaction_id is not distinct from v_purchase_id)
       and (v_plan.fee_transaction_id is null or v_plan.fee_transaction_id is not distinct from p_fee_transaction_id) then
      return v_plan;
    end if;
    raise exception 'this plan id is already used' using errcode = 'MW006';
  end if;

  perform public.assert_wallet_writable(v_acc.wallet_id);

  if v_acc.type not in ('credit_card', 'loan') then
    raise exception 'an installment plan needs a credit card or loan account' using errcode = 'MW006';
  end if;
  if p_existing_purchase_id is not null and p_new_purchase_id is not null then
    raise exception 'choose a new purchase or an existing one, not both' using errcode = 'MW006';
  end if;

  if v_acc.type = 'loan' then
    if v_fee <> 0 or v_purchase_id is not null or p_fee_transaction_id is not null or p_fee_category_id is not null then
      raise exception 'a loan schedule has no purchase and no fee' using errcode = 'MW006';
    end if;
  else
    if v_purchase_id is null then
      raise exception 'a card installment needs a purchase' using errcode = 'MW006';
    end if;
    if v_fee > 0 and (p_fee_transaction_id is null or p_fee_category_id is null) then
      raise exception 'a fee needs a fee expense id and category' using errcode = 'MW006';
    end if;
    if v_fee = 0 and (p_fee_transaction_id is not null or p_fee_category_id is not null) then
      raise exception 'no fee expense without a fee' using errcode = 'MW006';
    end if;
    if p_existing_purchase_id is not null then
      select * into v_existing from public.transactions where id = p_existing_purchase_id for update;
      if not found or v_existing.wallet_id is distinct from v_acc.wallet_id or v_existing.type <> 'expense'
         or v_existing.account_id <> p_account_id then
        raise exception 'only an expense on this card can start a plan' using errcode = 'MW006';
      end if;
      if exists (select 1 from public.installment_plans
                 where purchase_transaction_id = p_existing_purchase_id or fee_transaction_id = p_existing_purchase_id) then
        raise exception 'this expense is already in an installment plan' using errcode = 'MW006';
      end if;
      if p_principal_minor is not null and p_principal_minor <> v_existing.amount_minor then
        raise exception 'the principal is the expense amount' using errcode = 'MW006';
      end if;
      v_principal := v_existing.amount_minor;
      v_purchase_date := v_existing.date;
      -- The fee follows the purchase's payer while that person is still a member.
      select user_id into v_fee_payer from public.wallet_members where wallet_id = v_acc.wallet_id and user_id = v_existing.paid_by_user_id;
    else
      if p_purchase_category_id is null or p_purchase_date is null then
        raise exception 'a new purchase needs a category and a date' using errcode = 'MW006';
      end if;
      v_purchase_date := p_purchase_date;
      v_fee_payer := p_purchase_paid_by;
    end if;
    if p_first_payment_date < v_purchase_date then
      raise exception 'the first payment cannot be before the purchase' using errcode = 'MW006';
    end if;
  end if;

  if v_principal is null then raise exception 'principal required' using errcode = 'check_violation'; end if;

  -- All inserts run the normal transaction triggers; a failure anywhere rolls the whole call back.
  if p_new_purchase_id is not null then
    insert into public.transactions (id, account_id, category_id, type, amount_minor, date, note, paid_by_user_id)
    values (p_new_purchase_id, p_account_id, p_purchase_category_id, 'expense', v_principal, v_purchase_date, p_purchase_note, p_purchase_paid_by);
  end if;
  if v_fee > 0 then
    insert into public.transactions (id, account_id, category_id, type, amount_minor, date, note, paid_by_user_id)
    values (p_fee_transaction_id, p_account_id, p_fee_category_id, 'expense', v_fee, v_purchase_date, null, v_fee_payer);
  end if;

  insert into public.installment_plans (id, account_id, pay_from_account_id, principal_minor, fee_minor, payment_count,
                                        first_payment_date, note, purchase_transaction_id, fee_transaction_id)
  values (p_plan_id, p_account_id, p_pay_from_account_id, v_principal, v_fee, p_payment_count,
          p_first_payment_date, p_note, v_purchase_id, case when v_fee > 0 then p_fee_transaction_id end)
  returning * into v_plan;
  return v_plan;
end $$;
revoke execute on function public.create_installment_plan(uuid, uuid, bigint, integer, date, bigint, uuid, text, uuid, uuid, uuid, date, text, uuid, uuid, uuid) from public, anon;
grant execute on function public.create_installment_plan(uuid, uuid, bigint, integer, date, bigint, uuid, text, uuid, uuid, uuid, date, text, uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261103000000 plus plans. Plans in a surviving wallet are anonymized (created_by NULL, so only the owner
-- manages them). Plans of a sole-owner wallet go with the wallet (cascade). Everything else is copied unchanged.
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

  delete from public.wishlist_items where created_by = v_me and wallet_id is null; -- private: deleted
  update public.wishlist_items set created_by = null where created_by = v_me;       -- shared: anonymized

  delete from public.wallet_members where user_id = v_me;
  update public.wallets set created_by = null where created_by = v_me;
  delete from auth.users where id = v_me; -- cascades: profile (and its income declaration), rate events, mutation ledger, own invitations, Auth's sessions/identities
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.delete_my_account(uuid[]) from public, anon;
grant execute on function public.delete_my_account(uuid[]) to authenticated;
