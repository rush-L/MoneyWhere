-- Loan interest and amortization (spec section 9.5, "Loan interest and amortization"). Forward-only and additive: two plan
-- columns, one transaction column, one schedule function, one RPC and three triggers. No existing function is replaced
-- (create_installment_plan, installment_plans_guard, apply_transaction_mutation, transactions_link_immutable and
-- delete_my_account are untouched) and no existing row changes: every existing plan gets rate 0 and keeps its schedule.
--
--   installment_plans.annual_rate_bp        0 (no interest) or 1..10000 basis points per year (0.01% .. 100%). Fixed once the plan
--                         exists. Only a Loan plan may have a rate above 0.
--   installment_plans.interest_category_id  Required exactly when the rate is above 0. An EXPENSE category of the plan's wallet
--                         (composite FK, NO ACTION: a category a plan uses cannot be deleted; a whole-wallet delete still works).
--                         Changeable by those who manage the plan (column grant, like note and pay_from_account_id).
--   transactions.interest_for_transaction_id  Server-set only: the payment transfer an interest expense belongs to. Unique (at most
--                         one interest expense per payment). Composite FK (wallet_id, interest_for_transaction_id) -> transactions
--                         (wallet_id, id) ON DELETE CASCADE: deleting the payment deletes its interest in the same statement. No client
--                         grant: no client INSERT can set it and apply_transaction_mutation never writes it (whitelisted columns).
--   loan_amortization_schedule(principal, rate_bp, count)  The schedule, exactly as src/domain/finance/amortization.ts computes it
--                         (half-up level payment and interest, remainder on the last payment). numeric arithmetic is arbitrary
--                         precision, so (120000 + r)^60 never overflows; div() is an exact integer quotient. Refusals are MW006.
--   create_loan_schedule(...)               Creates a Loan plan, with or without a rate. SECURITY DEFINER (plans have no insert
--                         grant), search_path '', revoked from public/anon. Same membership / archived / idempotency rules as
--                         create_installment_plan path (c).
--   transactions_record_loan_interest       AFTER INSERT on transactions (definer): a linked payment (after the existing link
--                         validation, so a link to a deleted plan was already dropped) of a plan with a rate records the interest
--                         expense of that payment number, in the same statement. A replay of the same transfer id fails the primary
--                         key before any trigger, so it never records twice. The inner INSERT runs every transaction trigger
--                         (owner = auth.uid() = the confirmer, payer defaults to the confirmer, category kind, archived guard).
--
-- Error codes: MW006 (existing) a loan schedule cannot be created as asked, the schedule is refused (too small / too large), a rate
-- on a card plan; MW001 (existing) the interest category is not an expense category; 42501 a rate change, not allowed.

-- ---------------------------------------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------------------------------------
alter table public.installment_plans
  add column annual_rate_bp integer not null default 0 check (annual_rate_bp between 0 and 10000),
  add column interest_category_id uuid;
alter table public.installment_plans add constraint installment_plans_interest_category_check
  check ((annual_rate_bp = 0) = (interest_category_id is null));
alter table public.installment_plans add constraint installment_plans_interest_category_fkey
  foreign key (wallet_id, interest_category_id) references public.categories (wallet_id, id);
create index installment_plans_interest_category_id_idx on public.installment_plans (interest_category_id) where interest_category_id is not null;

grant update (interest_category_id) on public.installment_plans to authenticated;

alter table public.transactions add column interest_for_transaction_id uuid;
alter table public.transactions add constraint transactions_interest_for_key unique (interest_for_transaction_id);
alter table public.transactions add constraint transactions_interest_for_fkey
  foreign key (wallet_id, interest_for_transaction_id) references public.transactions (wallet_id, id) on delete cascade;
alter table public.transactions add constraint transactions_interest_for_expense_check
  check (interest_for_transaction_id is null or type = 'expense');

-- ---------------------------------------------------------------------------------------------------------
-- The schedule
-- ---------------------------------------------------------------------------------------------------------
create function public.loan_amortization_schedule(p_principal bigint, p_rate_bp integer, p_count integer)
returns table (payment_number integer, payment_minor bigint, interest_minor bigint, principal_minor bigint, balance_minor bigint)
language plpgsql immutable set search_path = '' as $$
declare
  v_d numeric := 120000;
  v_r numeric := p_rate_bp;
  v_qn numeric := 1;
  v_dn numeric := 1;
  v_a numeric;
  v_b numeric := p_principal;
  v_i numeric;
  v_part numeric;
  v_pay numeric;
  v_total numeric := 0;
  k integer;
begin
  if p_principal is null or p_principal < 1 or p_principal > 9007199254740991 then
    raise exception 'the principal must be greater than zero' using errcode = 'MW006';
  end if;
  if p_rate_bp is null or p_rate_bp < 1 or p_rate_bp > 10000 then
    raise exception 'the interest rate must be 0.01%% to 100%%' using errcode = 'MW006';
  end if;
  if p_count is null or p_count < 2 or p_count > 60 then
    raise exception 'payments must be 2 to 60' using errcode = 'MW006';
  end if;
  for k in 1 .. p_count loop
    v_qn := v_qn * (v_d + v_r);
    v_dn := v_dn * v_d;
  end loop;
  -- Half up: floor((2a + b) / 2b) for non-negative a / b.
  v_a := div(2 * p_principal * v_r * v_qn + v_d * (v_qn - v_dn), 2 * v_d * (v_qn - v_dn));
  for k in 1 .. p_count loop
    v_i := div(2 * v_b * v_r + v_d, 2 * v_d);
    if k < p_count then
      v_pay := v_a;
      v_part := v_a - v_i;
      if v_part < 1 then raise exception 'the amount is too small for this rate and number of payments' using errcode = 'MW006'; end if;
    else
      v_part := v_b;
      v_pay := v_b + v_i;
    end if;
    v_b := v_b - v_part;
    if k < p_count and v_b < 1 then
      raise exception 'the amount is too small for this rate and number of payments' using errcode = 'MW006';
    end if;
    v_total := v_total + v_pay;
    if v_total > 9007199254740991 then raise exception 'the total of the payments is too large' using errcode = 'MW006'; end if;
    payment_number := k;
    payment_minor := v_pay;
    interest_minor := v_i;
    principal_minor := v_part;
    balance_minor := v_b;
    return next;
  end loop;
end $$;
revoke execute on function public.loan_amortization_schedule(bigint, integer, integer) from public, anon;
grant execute on function public.loan_amortization_schedule(bigint, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Plan rules for the rate and the interest category (a separate trigger; installment_plans_guard is unchanged)
-- ---------------------------------------------------------------------------------------------------------
create function public.installment_plans_interest_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.annual_rate_bp is distinct from old.annual_rate_bp then
    raise exception 'the schedule of an installment plan cannot be changed' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and new.annual_rate_bp > 0 then
    if not exists (select 1 from public.accounts where id = new.account_id and type = 'loan') then
      raise exception 'only a loan schedule can have an interest rate' using errcode = 'MW006';
    end if;
    perform 1 from public.loan_amortization_schedule(new.principal_minor, new.annual_rate_bp, new.payment_count);
  end if;
  if new.interest_category_id is not null
     and (tg_op = 'INSERT' or new.interest_category_id is distinct from old.interest_category_id)
     and exists (select 1 from public.categories where id = new.interest_category_id and kind <> 'expense') then
    raise exception 'the interest category must be an expense category' using errcode = 'MW001';
  end if;
  return new;
end $$;
revoke execute on function public.installment_plans_interest_guard() from public, anon, authenticated;
-- Named to sort after installment_plans_guard and installment_plans_set_owner (which derives wallet_id).
create trigger installment_plans_zinterest_guard before insert or update on public.installment_plans
  for each row execute function public.installment_plans_interest_guard();

-- ---------------------------------------------------------------------------------------------------------
-- create_loan_schedule
-- ---------------------------------------------------------------------------------------------------------
create function public.create_loan_schedule(
  p_plan_id uuid,
  p_account_id uuid,
  p_principal_minor bigint,
  p_payment_count integer,
  p_first_payment_date date,
  p_annual_rate_bp integer default 0,
  p_interest_category_id uuid default null,
  p_pay_from_account_id uuid default null,
  p_note text default null
) returns public.installment_plans
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_acc public.accounts;
  v_plan public.installment_plans;
  v_rate integer := coalesce(p_annual_rate_bp, 0);
begin
  if v_me is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_acc from public.accounts where id = p_account_id;
  if not found or not public.is_wallet_member(v_acc.wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;

  -- Idempotent retry: the caller's own plan with the same inputs is returned untouched.
  select * into v_plan from public.installment_plans where id = p_plan_id;
  if found then
    if v_plan.created_by is not distinct from v_me
       and v_plan.account_id = p_account_id
       and v_plan.principal_minor = p_principal_minor
       and v_plan.payment_count = p_payment_count
       and v_plan.first_payment_date = p_first_payment_date
       and v_plan.annual_rate_bp = v_rate
       and v_plan.interest_category_id is not distinct from p_interest_category_id
       and v_plan.pay_from_account_id is not distinct from p_pay_from_account_id
       and v_plan.note is not distinct from p_note then
      return v_plan;
    end if;
    raise exception 'this plan id is already used' using errcode = 'MW006';
  end if;

  perform public.assert_wallet_writable(v_acc.wallet_id);
  if v_acc.type <> 'loan' then
    raise exception 'a loan schedule needs a loan account' using errcode = 'MW006';
  end if;
  if v_rate > 0 and p_interest_category_id is null then
    raise exception 'an interest rate needs an interest category' using errcode = 'MW006';
  end if;
  if v_rate = 0 and p_interest_category_id is not null then
    raise exception 'no interest category without an interest rate' using errcode = 'MW006';
  end if;

  insert into public.installment_plans (id, account_id, pay_from_account_id, principal_minor, fee_minor, payment_count,
                                        first_payment_date, note, annual_rate_bp, interest_category_id)
  values (p_plan_id, p_account_id, p_pay_from_account_id, p_principal_minor, 0, p_payment_count,
          p_first_payment_date, p_note, v_rate, p_interest_category_id)
  returning * into v_plan;
  return v_plan;
end $$;
revoke execute on function public.create_loan_schedule(uuid, uuid, bigint, integer, date, integer, uuid, uuid, text) from public, anon;
grant execute on function public.create_loan_schedule(uuid, uuid, bigint, integer, date, integer, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- The interest expense, recorded with its payment
-- ---------------------------------------------------------------------------------------------------------
create function public.transactions_record_loan_interest() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.installment_plans;
  v_interest bigint;
begin
  if new.installment_plan_id is null or new.installment_number is null then return null; end if;
  select * into v_plan from public.installment_plans where id = new.installment_plan_id;
  if not found or v_plan.annual_rate_bp = 0 then return null; end if;
  select s.interest_minor into v_interest
    from public.loan_amortization_schedule(v_plan.principal_minor, v_plan.annual_rate_bp, v_plan.payment_count) s
    where s.payment_number = new.installment_number;
  if v_interest is null or v_interest <= 0 then return null; end if;
  insert into public.transactions (id, account_id, category_id, type, amount_minor, date, note, interest_for_transaction_id)
  values (gen_random_uuid(), v_plan.account_id, v_plan.interest_category_id, 'expense', v_interest, new.date,
          'Interest · payment ' || new.installment_number || ' of ' || v_plan.payment_count, new.id);
  return null;
end $$;
revoke execute on function public.transactions_record_loan_interest() from public, anon, authenticated;
create trigger transactions_record_loan_interest after insert on public.transactions
  for each row execute function public.transactions_record_loan_interest();
