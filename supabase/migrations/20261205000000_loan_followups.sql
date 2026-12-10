-- Loan follow-ups (spec section 9.5, "Loan follow-ups: add-on interest, extra and early payments, long terms"). Forward-only.
-- Replaces two functions (installment_plans_interest_guard, transactions_record_loan_interest), drops and re-creates
-- create_loan_schedule with one more defaulted parameter, and adds a column, a table, three functions, one RPC and one trigger.
-- No existing row changes: every plan gets interest_method 'annuity' and keeps its schedule.
--
--   installment_plans.interest_method  'annuity' (default; the amortized schedule, or no interest at rate 0) or 'add_on' (flat interest
--                         on the original principal). Fixed once the plan exists (no client grant; the guard refuses an UPDATE with 42501).
--                         installment_plans_interest_method_rate_check: add_on needs a rate above 0.
--   payment_count        installment_plans_payment_count_check (2..60) is replaced by one for 2..360, and
--                         transactions_installment_number_check (1..60) by 1..360. A plan on a CREDIT CARD account stays at 2..60: the
--                         interest guard refuses more (MW006), so card behaviour is unchanged. create_installment_plan hard-codes no limit.
--   loan_schedule(principal, rate_bp, count, method, extra_after[], extra_amount[])  The schedule exactly as loanSchedule() in
--                         src/domain/finance/amortization.ts computes it: annuity (half-up level payment and interest, remainder on the
--                         last payment), add-on (T = P*r*N/120000 rounded half up once, principal and interest each spread rounded down,
--                         remainders on the last), plain (rate 0), and extra payments applied in array order (keep the term, lower the
--                         payment; a balance of 0 pays the loan off and every later row is 0). numeric arithmetic is arbitrary
--                         precision and div() is an exact integer quotient. Refusals are MW006 with the messages: "too small" (a part
--                         below one minor unit), "too large" (total above the safe limit), "more than the amount still owed" (an extra above
--                         the balance), "rest cannot be spread" (after an extra the remaining payments get a part below one minor unit).
--                         loan_amortization_schedule (20261201000000) is untouched and superseded: nothing calls it any more.
--   loan_plan_schedule(plan id)  The schedule of a stored plan with its extra payments ordered by (after_payment, created_at, id).
--                         SECURITY DEFINER, search_path '', no client grant: used by triggers and RPCs only.
--   loan_extra_payments  One row per extra payment: plan, the transfer that carries it (unique), after_payment = the number of payments
--                         handled when it was recorded, amount. RLS: members select; no client INSERT/UPDATE/DELETE grant or policy.
--                         Composite FKs ON DELETE CASCADE: deleting the plan deletes the extras and keeps the transfers; deleting the
--                         transfer deletes the extra. created_by is SET NULL when the user's Auth account is deleted
--                         (delete_my_account needs no change, like receipts.uploaded_by).
--   record_loan_extra_payment(...)  The transfer and the extra-payment record in one call, idempotent on the extra id.
--   create_loan_schedule(..., p_interest_method)  Replaced: a tenth parameter with a default, so a call with the nine old named
--                         arguments still works.
--   transactions_record_loan_interest  Replaced: the interest of the payment comes from loan_plan_schedule (the recalculated schedule).
--   transactions_loan_extra_lock  BEFORE UPDATE OR DELETE on transactions: the amount, accounts, type and date of an extra payment's transfer
--                         cannot change (note can); deleting it is refused while a later payment is recorded.
--
-- Error codes: MW006 (existing) a loan schedule or extra payment is refused (see the messages in the functions); MW002 (existing) archived
-- wallet; 42501 not allowed / interest method change; 22023 invalid input of record_loan_extra_payment; MWL01 the transfer of an extra
-- payment cannot be edited; MWL02 the extra payment cannot be deleted while later payments are recorded.

-- ---------------------------------------------------------------------------------------------------------
-- Plan columns and limits
-- ---------------------------------------------------------------------------------------------------------
alter table public.installment_plans
  add column interest_method text not null default 'annuity' check (interest_method in ('annuity', 'add_on'));
alter table public.installment_plans add constraint installment_plans_interest_method_rate_check
  check (interest_method = 'annuity' or annual_rate_bp > 0);

alter table public.installment_plans drop constraint installment_plans_payment_count_check;
alter table public.installment_plans add constraint installment_plans_payment_count_check check (payment_count between 2 and 360);
alter table public.transactions drop constraint transactions_installment_number_check;
alter table public.transactions add constraint transactions_installment_number_check
  check (installment_number is null or installment_number between 1 and 360);

-- ---------------------------------------------------------------------------------------------------------
-- The schedule
-- ---------------------------------------------------------------------------------------------------------
create function public.loan_schedule(
  p_principal bigint,
  p_rate_bp integer,
  p_count integer,
  p_method text default 'annuity',
  p_extra_after integer[] default '{}',
  p_extra_amount bigint[] default '{}'
) returns table (payment_number integer, payment_minor bigint, interest_minor bigint, principal_minor bigint, balance_minor bigint)
language plpgsql immutable set search_path = '' as $$
declare
  v_d numeric := 120000;
  v_r numeric := coalesce(p_rate_bp, 0);
  v_big numeric := 9007199254740991;
  v_declining boolean;
  v_addon boolean;
  v_qn numeric;
  v_dn numeric;
  v_a numeric := 0;
  v_part numeric := 0;
  v_t numeric := 0;
  v_ti numeric := 0;
  v_b numeric := p_principal;
  v_i numeric;
  v_take numeric;
  v_pay numeric;
  v_total numeric := 0;
  v_applied boolean := false;
  v_hit boolean;
  v_n integer;
  v_x integer;
  k integer;
  j integer;
begin
  if p_principal is null or p_principal < 1 or p_principal > 9007199254740991 then
    raise exception 'the principal must be greater than zero' using errcode = 'MW006';
  end if;
  if p_rate_bp is null or p_rate_bp < 0 or p_rate_bp > 10000 then
    raise exception 'the interest rate must be 0.01%% to 100%%' using errcode = 'MW006';
  end if;
  if p_count is null or p_count < 2 or p_count > 360 then
    raise exception 'payments must be 2 to 360' using errcode = 'MW006';
  end if;
  if p_method is null or p_method not in ('annuity', 'add_on') then
    raise exception 'unknown interest method' using errcode = 'MW006';
  end if;
  if p_method = 'add_on' and p_rate_bp < 1 then
    raise exception 'add-on interest needs an interest rate' using errcode = 'MW006';
  end if;
  if coalesce(cardinality(p_extra_after), 0) <> coalesce(cardinality(p_extra_amount), 0) then
    raise exception 'the extra payments are not valid' using errcode = 'MW006';
  end if;
  v_x := coalesce(cardinality(p_extra_after), 0);
  for j in 1 .. v_x loop
    if p_extra_after[j] is null or p_extra_after[j] < 0 or p_extra_after[j] > p_count - 1
       or p_extra_amount[j] is null or p_extra_amount[j] < 1 or p_extra_amount[j] > 9007199254740991 then
      raise exception 'the extra payment is not valid' using errcode = 'MW006';
    end if;
  end loop;

  v_declining := p_method = 'annuity' and p_rate_bp > 0;
  v_addon := p_method = 'add_on';
  if v_addon then
    if p_principal < p_count then
      raise exception 'the amount is too small for this rate and number of payments' using errcode = 'MW006';
    end if;
    v_t := div(2 * p_principal * v_r * p_count + v_d, 2 * v_d); -- half up, one rounding
    v_ti := div(v_t, p_count);
  end if;

  for k in 1 .. p_count loop
    v_n := p_count - k + 1;
    v_hit := false;
    for j in 1 .. v_x loop
      if p_extra_after[j] = k - 1 then
        if p_extra_amount[j] > v_b then
          raise exception 'the extra payment is more than the amount still owed' using errcode = 'MW006';
        end if;
        v_b := v_b - p_extra_amount[j];
        v_hit := true;
        v_applied := true;
      end if;
    end loop;
    if v_b = 0 then
      payment_number := k; payment_minor := 0; interest_minor := 0; principal_minor := 0; balance_minor := 0;
      return next;
      continue;
    end if;
    if v_hit or k = 1 then
      if v_declining then
        if v_n >= 2 then
          v_qn := 1;
          v_dn := 1;
          for j in 1 .. v_n loop
            v_qn := v_qn * (v_d + v_r);
            v_dn := v_dn * v_d;
          end loop;
          -- Half up: floor((2a + b) / 2b) for non-negative a / b.
          v_a := div(2 * v_b * v_r * v_qn + v_d * (v_qn - v_dn), 2 * v_d * (v_qn - v_dn));
        end if;
      else
        v_part := div(v_b, v_n);
        if v_n > 1 and v_part < 1 and v_applied then
          raise exception 'the rest cannot be spread over the remaining payments' using errcode = 'MW006';
        end if;
      end if;
    end if;
    if v_declining then
      v_i := div(2 * v_b * v_r + v_d, 2 * v_d);
      if k < p_count then
        v_pay := v_a;
        v_take := v_a - v_i;
        if v_take < 1 then
          if v_applied then raise exception 'the rest cannot be spread over the remaining payments' using errcode = 'MW006'; end if;
          raise exception 'the amount is too small for this rate and number of payments' using errcode = 'MW006';
        end if;
      else
        v_take := v_b;
        v_pay := v_b + v_i;
      end if;
    else
      v_i := case when v_addon then (case when k < p_count then v_ti else v_t - (p_count - 1) * v_ti end) else 0 end;
      v_take := case when k < p_count then v_part else v_b end;
      v_pay := v_take + v_i;
    end if;
    v_b := v_b - v_take;
    if v_declining and k < p_count and v_b < 1 then
      if v_applied then raise exception 'the rest cannot be spread over the remaining payments' using errcode = 'MW006'; end if;
      raise exception 'the amount is too small for this rate and number of payments' using errcode = 'MW006';
    end if;
    v_total := v_total + v_pay;
    if v_total > v_big then raise exception 'the total of the payments is too large' using errcode = 'MW006'; end if;
    payment_number := k;
    payment_minor := v_pay;
    interest_minor := v_i;
    principal_minor := v_take;
    balance_minor := v_b;
    return next;
  end loop;
end $$;
revoke execute on function public.loan_schedule(bigint, integer, integer, text, integer[], bigint[]) from public, anon;
grant execute on function public.loan_schedule(bigint, integer, integer, text, integer[], bigint[]) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Extra payments (the table is created before loan_plan_schedule, which reads it)
-- ---------------------------------------------------------------------------------------------------------
create table public.loan_extra_payments (
  id uuid primary key,  -- client-generated, so a retried call after a lost response finds the record
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  plan_id uuid not null,
  transaction_id uuid not null,
  after_payment integer not null check (after_payment between 0 and 359),
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint loan_extra_payments_transaction_key unique (transaction_id),
  constraint loan_extra_payments_plan_fkey foreign key (wallet_id, plan_id) references public.installment_plans (wallet_id, id) on delete cascade,
  constraint loan_extra_payments_transaction_fkey foreign key (wallet_id, transaction_id) references public.transactions (wallet_id, id) on delete cascade
);
create index loan_extra_payments_plan_idx on public.loan_extra_payments (plan_id, after_payment);
create index loan_extra_payments_created_by_idx on public.loan_extra_payments (created_by);

alter table public.loan_extra_payments enable row level security;
revoke all on public.loan_extra_payments from anon, authenticated;
grant select on public.loan_extra_payments to authenticated;
create policy loan_extra_payments_select_member on public.loan_extra_payments for select using (public.is_wallet_member(wallet_id));

-- The schedule of a stored plan, extras included.
create function public.loan_plan_schedule(p_plan_id uuid)
returns table (payment_number integer, payment_minor bigint, interest_minor bigint, principal_minor bigint, balance_minor bigint)
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.installment_plans;
  v_after integer[];
  v_amount bigint[];
begin
  select * into v_plan from public.installment_plans where id = p_plan_id;
  if not found then return; end if;
  select coalesce(array_agg(e.after_payment order by e.after_payment, e.created_at, e.id), '{}'),
         coalesce(array_agg(e.amount_minor order by e.after_payment, e.created_at, e.id), '{}')
    into v_after, v_amount
    from public.loan_extra_payments e where e.plan_id = p_plan_id;
  return query
    select s.payment_number, s.payment_minor, s.interest_minor, s.principal_minor, s.balance_minor
      from public.loan_schedule(v_plan.principal_minor, v_plan.annual_rate_bp, v_plan.payment_count, v_plan.interest_method, v_after, v_amount) s;
end $$;
revoke execute on function public.loan_plan_schedule(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Plan rules (replaces the guard of 20261201000000; behaviour kept, three rules added)
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.installment_plans_interest_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (new.annual_rate_bp is distinct from old.annual_rate_bp or new.interest_method is distinct from old.interest_method) then
    raise exception 'the schedule of an installment plan cannot be changed' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and new.payment_count > 60
     and exists (select 1 from public.accounts where id = new.account_id and type = 'credit_card') then
    raise exception 'payments must be 2 to 60 for a card' using errcode = 'MW006';
  end if;
  if tg_op = 'INSERT' and new.annual_rate_bp > 0 then
    if not exists (select 1 from public.accounts where id = new.account_id and type = 'loan') then
      raise exception 'only a loan schedule can have an interest rate' using errcode = 'MW006';
    end if;
    perform 1 from public.loan_schedule(new.principal_minor, new.annual_rate_bp, new.payment_count, new.interest_method);
  end if;
  if new.interest_category_id is not null
     and (tg_op = 'INSERT' or new.interest_category_id is distinct from old.interest_category_id)
     and exists (select 1 from public.categories where id = new.interest_category_id and kind <> 'expense') then
    raise exception 'the interest category must be an expense category' using errcode = 'MW001';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- create_loan_schedule with an interest method
-- ---------------------------------------------------------------------------------------------------------
drop function public.create_loan_schedule(uuid, uuid, bigint, integer, date, integer, uuid, uuid, text);
create function public.create_loan_schedule(
  p_plan_id uuid,
  p_account_id uuid,
  p_principal_minor bigint,
  p_payment_count integer,
  p_first_payment_date date,
  p_annual_rate_bp integer default 0,
  p_interest_category_id uuid default null,
  p_pay_from_account_id uuid default null,
  p_note text default null,
  p_interest_method text default 'annuity'
) returns public.installment_plans
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_acc public.accounts;
  v_plan public.installment_plans;
  v_rate integer := coalesce(p_annual_rate_bp, 0);
  v_method text := coalesce(p_interest_method, 'annuity');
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
       and v_plan.interest_method = v_method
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
  if v_method not in ('annuity', 'add_on') then
    raise exception 'unknown interest method' using errcode = 'MW006';
  end if;
  if v_method = 'add_on' and v_rate = 0 then
    raise exception 'add-on interest needs an interest rate' using errcode = 'MW006';
  end if;
  if v_rate > 0 and p_interest_category_id is null then
    raise exception 'an interest rate needs an interest category' using errcode = 'MW006';
  end if;
  if v_rate = 0 and p_interest_category_id is not null then
    raise exception 'no interest category without an interest rate' using errcode = 'MW006';
  end if;

  insert into public.installment_plans (id, account_id, pay_from_account_id, principal_minor, fee_minor, payment_count,
                                        first_payment_date, note, annual_rate_bp, interest_category_id, interest_method)
  values (p_plan_id, p_account_id, p_pay_from_account_id, p_principal_minor, 0, p_payment_count,
          p_first_payment_date, p_note, v_rate, p_interest_category_id, v_method)
  returning * into v_plan;
  return v_plan;
end $$;
revoke execute on function public.create_loan_schedule(uuid, uuid, bigint, integer, date, integer, uuid, uuid, text, text) from public, anon;
grant execute on function public.create_loan_schedule(uuid, uuid, bigint, integer, date, integer, uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- The interest expense, from the recalculated schedule (replaces the function of 20261201000000)
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.transactions_record_loan_interest() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.installment_plans;
  v_interest bigint;
begin
  if new.installment_plan_id is null or new.installment_number is null then return null; end if;
  select * into v_plan from public.installment_plans where id = new.installment_plan_id;
  if not found or v_plan.annual_rate_bp = 0 then return null; end if;
  select s.interest_minor into v_interest
    from public.loan_plan_schedule(v_plan.id) s
    where s.payment_number = new.installment_number;
  if v_interest is null or v_interest <= 0 then return null; end if;
  insert into public.transactions (id, account_id, category_id, type, amount_minor, date, note, interest_for_transaction_id)
  values (gen_random_uuid(), v_plan.account_id, v_plan.interest_category_id, 'expense', v_interest, new.date,
          'Interest · payment ' || new.installment_number || ' of ' || v_plan.payment_count, new.id);
  return null;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- record_loan_extra_payment: the transfer and the record, all or nothing
-- ---------------------------------------------------------------------------------------------------------
create function public.record_loan_extra_payment(
  p_extra_id uuid,
  p_transaction_id uuid,
  p_plan_id uuid,
  p_from_account_id uuid,
  p_amount_minor bigint,
  p_date date,
  p_note text default null
) returns public.loan_extra_payments
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_plan public.installment_plans;
  v_extra public.loan_extra_payments;
  v_type text;
  v_from_wallet uuid;
  v_k integer;
  v_max integer;
  v_missing integer;
  v_owed numeric;
begin
  if v_me is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_plan from public.installment_plans where id = p_plan_id;
  if not found or not public.is_wallet_member(v_plan.wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_extra_id is null or p_transaction_id is null then raise exception 'ids are required' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended('loan_extra:' || p_plan_id::text, 0));

  -- Idempotent retry: the caller's own record with the same inputs is returned untouched.
  select * into v_extra from public.loan_extra_payments where id = p_extra_id;
  if found then
    if v_extra.created_by is not distinct from v_me and v_extra.plan_id = p_plan_id
       and v_extra.transaction_id = p_transaction_id and v_extra.amount_minor = p_amount_minor then
      return v_extra;
    end if;
    raise exception 'this extra payment id is already used' using errcode = 'MW006';
  end if;

  perform public.assert_wallet_writable(v_plan.wallet_id); -- MW002
  if not exists (select 1 from public.accounts where id = v_plan.account_id and type = 'loan') then
    raise exception 'extra payments are for loan schedules' using errcode = 'MW006';
  end if;
  if v_plan.ended_at is not null then raise exception 'the plan is ended' using errcode = 'MW006'; end if;
  if p_amount_minor is null or p_amount_minor < 1 or p_amount_minor > 9007199254740991 then
    raise exception 'the amount must be greater than zero' using errcode = '22023';
  end if;
  if p_date is null then raise exception 'a date is required' using errcode = '22023'; end if;
  if p_note is not null and char_length(p_note) > 200 then raise exception 'the note is too long' using errcode = '22023'; end if;
  select type, wallet_id into v_type, v_from_wallet from public.accounts where id = p_from_account_id;
  if not found or v_from_wallet <> v_plan.wallet_id or v_type not in ('cash', 'e_wallet', 'bank') then
    raise exception 'choose a cash, e-wallet or bank account of this wallet' using errcode = '22023';
  end if;

  -- Position: after the last handled payment, which must be contiguous 1..k.
  select count(*), coalesce(max(installment_number), 0) into v_k, v_max
    from public.transactions where installment_plan_id = p_plan_id;
  if v_max <> v_k then
    select min(g) into v_missing from generate_series(1, v_max) g
      where not exists (select 1 from public.transactions t where t.installment_plan_id = p_plan_id and t.installment_number = g);
    raise exception 'record payment % first', v_missing using errcode = 'MW006';
  end if;
  if v_k >= v_plan.payment_count then raise exception 'the plan is completed' using errcode = 'MW006'; end if;

  if v_k = 0 then
    v_owed := v_plan.principal_minor;
  else
    select s.balance_minor into v_owed from public.loan_plan_schedule(p_plan_id) s where s.payment_number = v_k;
  end if;
  v_owed := v_owed - coalesce((select sum(amount_minor) from public.loan_extra_payments where plan_id = p_plan_id and after_payment = v_k), 0);
  if v_owed <= 0 then raise exception 'the loan is already paid off' using errcode = 'MW006'; end if;
  if p_amount_minor > v_owed then raise exception 'the extra payment is more than the amount still owed' using errcode = 'MW006'; end if;

  -- A normal INSERT, so every transaction trigger runs as the caller: created_by = auth.uid(), wallet from the account, transfer rules.
  insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date, note)
  values (p_transaction_id, p_from_account_id, v_plan.account_id, 'transfer', p_amount_minor, p_date,
          coalesce(nullif(btrim(p_note), ''), 'Extra payment'));
  insert into public.loan_extra_payments (id, wallet_id, plan_id, transaction_id, after_payment, amount_minor, created_by)
  values (p_extra_id, v_plan.wallet_id, p_plan_id, p_transaction_id, v_k, p_amount_minor, v_me)
  returning * into v_extra;

  -- The rest must still be spreadable; if not, this raises and everything above is rolled back.
  perform 1 from public.loan_plan_schedule(p_plan_id);
  return v_extra;
end $$;
revoke execute on function public.record_loan_extra_payment(uuid, uuid, uuid, uuid, bigint, date, text) from public, anon;
grant execute on function public.record_loan_extra_payment(uuid, uuid, uuid, uuid, bigint, date, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- The transfer is locked to its extra-payment record
-- ---------------------------------------------------------------------------------------------------------
create function public.transactions_loan_extra_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_extra public.loan_extra_payments;
begin
  select * into v_extra from public.loan_extra_payments where transaction_id = old.id;
  if not found then return case tg_op when 'DELETE' then old else new end; end if;
  if tg_op = 'DELETE' then
    -- A whole-wallet delete (the wallet row is already gone when the cascade reaches here) removes everything.
    if not exists (select 1 from public.wallets where id = old.wallet_id) then return old; end if;
    if exists (select 1 from public.transactions t
                where t.installment_plan_id = v_extra.plan_id and t.installment_number > v_extra.after_payment) then
      raise exception 'delete the payments recorded after this extra payment first' using errcode = 'MWL02';
    end if;
    return old;
  end if;
  if (new.account_id, new.destination_account_id, new.type, new.amount_minor, new.date)
     is distinct from
     (old.account_id, old.destination_account_id, old.type, old.amount_minor, old.date) then
    raise exception 'this transfer is an extra payment of a loan schedule' using errcode = 'MWL01';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_loan_extra_lock() from public, anon, authenticated;
create trigger transactions_loan_extra_lock before update or delete on public.transactions
  for each row execute function public.transactions_loan_extra_lock();
