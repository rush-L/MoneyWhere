-- Loan safety and shortening the term (spec section 9.5, "Loan safety and shortening the term"). Forward-only.
-- Adds a column, drops and re-creates two functions with one more defaulted parameter, replaces two functions and adds one.
-- No existing row changes: every extra payment recorded before this migration becomes term_mode 'lower' and keeps its schedule.
--
--   loan_extra_payments.term_mode  'lower' (default: keep the term, lower the payment) or 'shorten' (keep the payment, fewer payments).
--                         Fixed once recorded; no client write grant (unchanged).
--   loan_schedule(..., p_extra_mode text[])  A seventh parameter with a default: the choice of each extra payment, same order as the
--                         other two arrays (a missing element or an empty array = 'lower'; any other length, or an unknown value,
--                         is MW006 "the extra payments are not valid"). The schedule is exactly loanSchedule() in
--                         src/domain/finance/amortization.ts: E is the number of the last payment (the count at first); 'lower'
--                         recalculates over the E - k + 1 payments still in the term, 'shorten' keeps the payment (annuity: the level
--                         payment; otherwise the principal part) and moves E to the payment that repays the balance, never later
--                         than before. Rows after E are 0. An add-on payment still due keeps its interest, a dropped one has none.
--                         With every extra on 'lower' the rows are the same as before this migration.
--   loan_plan_schedule(plan id)  Also passes the choices (same order: after_payment, created_at, id).
--   loan_plan_paid_off(plan id)  True when an extra payment brought the plan's balance to 0. SECURITY DEFINER, search_path '', no
--                         client grant: used by the functions below.
--   record_loan_extra_payment(..., p_term_mode)  Replaced: an eighth parameter with a default, so a call with the seven old named
--                         arguments still works (lower). Null = 'lower'; anything else than lower/shorten is 22023 "unknown term choice".
--                         An idempotent retry compares the choice too. A payoff (the amount equals all that is owed) stores 'lower'.
--                         With nothing owed: "the loan is already paid off" if paid off, "the plan is completed" otherwise (every
--                         payment up to the shortened last one is handled).
--   transactions_loan_extra_lock  Replaced: while a loan is paid off, deleting an extra payment that has a LATER extra payment in
--                         schedule order is refused (MWL03); only the payoff itself can be deleted first.
--
-- Error codes: MW006 (existing) a schedule or extra payment is refused; 22023 (existing) invalid input of record_loan_extra_payment;
-- MWL02 (existing) the extra payment cannot be deleted while later payments are recorded (checked first); MWL03 the extra payment cannot
-- be deleted while the loan is paid off and a later extra payment (the payoff) exists.

alter table public.loan_extra_payments
  add column term_mode text not null default 'lower' check (term_mode in ('lower', 'shorten'));

-- ---------------------------------------------------------------------------------------------------------
-- The schedule, with the choice of each extra payment
-- ---------------------------------------------------------------------------------------------------------
drop function public.loan_schedule(bigint, integer, integer, text, integer[], bigint[]);
create function public.loan_schedule(
  p_principal bigint,
  p_rate_bp integer,
  p_count integer,
  p_method text default 'annuity',
  p_extra_after integer[] default '{}',
  p_extra_amount bigint[] default '{}',
  p_extra_mode text[] default '{}'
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
  v_e integer := p_count; -- E: the number of the current last payment
  v_bb numeric;
  v_end integer;
  k integer;
  j integer;
  m integer;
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
  if coalesce(cardinality(p_extra_after), 0) <> coalesce(cardinality(p_extra_amount), 0)
     or coalesce(cardinality(p_extra_mode), 0) not in (0, coalesce(cardinality(p_extra_after), 0)) then
    raise exception 'the extra payments are not valid' using errcode = 'MW006';
  end if;
  v_x := coalesce(cardinality(p_extra_after), 0);
  for j in 1 .. v_x loop
    if p_extra_after[j] is null or p_extra_after[j] < 0 or p_extra_after[j] > p_count - 1
       or p_extra_amount[j] is null or p_extra_amount[j] < 1 or p_extra_amount[j] > 9007199254740991
       or coalesce(p_extra_mode[j], 'lower') not in ('lower', 'shorten') then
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

  if v_declining then
    -- The level payment from the principal over the whole term, half up: floor((2a + b) / 2b) for non-negative a / b.
    v_qn := 1;
    v_dn := 1;
    for j in 1 .. p_count loop
      v_qn := v_qn * (v_d + v_r);
      v_dn := v_dn * v_d;
    end loop;
    v_a := div(2 * v_b * v_r * v_qn + v_d * (v_qn - v_dn), 2 * v_d * (v_qn - v_dn));
  else
    v_part := div(p_principal, p_count);
  end if;

  for k in 1 .. p_count loop
    v_hit := false;
    for j in 1 .. v_x loop
      if p_extra_after[j] = k - 1 then
        if p_extra_amount[j] > v_b then
          raise exception 'the extra payment is more than the amount still owed' using errcode = 'MW006';
        end if;
        v_b := v_b - p_extra_amount[j];
        v_applied := true;
        v_hit := true;
        if v_b = 0 then
          v_e := k - 1; -- paid off: a later extra at this position is refused above (more than the balance)
          continue;
        end if;
        if coalesce(p_extra_mode[j], 'lower') = 'lower' then
          v_n := v_e - k + 1;
          if v_declining then
            if v_n >= 2 then
              v_qn := 1;
              v_dn := 1;
              for m in 1 .. v_n loop
                v_qn := v_qn * (v_d + v_r);
                v_dn := v_dn * v_d;
              end loop;
              v_a := div(2 * v_b * v_r * v_qn + v_d * (v_qn - v_dn), 2 * v_d * (v_qn - v_dn));
            end if;
          else
            v_part := div(v_b, v_n);
          end if;
        else
          -- Shorten: keep the payment; E becomes the last payment needed, never later than the current one.
          if v_declining then
            v_bb := v_b;
            v_end := v_e;
            for m in k .. v_e loop
              v_i := div(2 * v_bb * v_r + v_d, 2 * v_d);
              if m = v_e or v_bb + v_i <= v_a then
                v_end := m;
                exit;
              end if;
              v_take := v_a - v_i;
              if v_take < 1 then
                raise exception 'the rest cannot be spread over the remaining payments' using errcode = 'MW006';
              end if;
              v_bb := v_bb - v_take;
            end loop;
            v_e := v_end;
          else
            if v_part < 1 then
              raise exception 'the rest cannot be spread over the remaining payments' using errcode = 'MW006';
            end if;
            v_e := least(v_e, k - 1 + div(v_b + v_part - 1, v_part)::integer);
          end if;
        end if;
      end if;
    end loop;
    if v_b = 0 or k > v_e then
      payment_number := k; payment_minor := 0; interest_minor := 0; principal_minor := 0; balance_minor := 0;
      return next;
      continue;
    end if;
    if v_declining then
      v_i := div(2 * v_b * v_r + v_d, 2 * v_d);
      if k < v_e then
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
      if v_hit and k < v_e and v_part < 1 then
        raise exception 'the rest cannot be spread over the remaining payments' using errcode = 'MW006';
      end if;
      -- The add-on interest is keyed on the original term: a shortened last payment keeps its flat interest.
      v_i := case when v_addon then (case when k < p_count then v_ti else v_t - (p_count - 1) * v_ti end) else 0 end;
      v_take := case when k < v_e then v_part else v_b end;
      v_pay := v_take + v_i;
    end if;
    v_b := v_b - v_take;
    if v_declining and k < v_e and v_b < 1 then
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
revoke execute on function public.loan_schedule(bigint, integer, integer, text, integer[], bigint[], text[]) from public, anon;
grant execute on function public.loan_schedule(bigint, integer, integer, text, integer[], bigint[], text[]) to authenticated;

-- The schedule of a stored plan, extras and their choices included.
create or replace function public.loan_plan_schedule(p_plan_id uuid)
returns table (payment_number integer, payment_minor bigint, interest_minor bigint, principal_minor bigint, balance_minor bigint)
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.installment_plans;
  v_after integer[];
  v_amount bigint[];
  v_mode text[];
begin
  select * into v_plan from public.installment_plans where id = p_plan_id;
  if not found then return; end if;
  select coalesce(array_agg(e.after_payment order by e.after_payment, e.created_at, e.id), '{}'),
         coalesce(array_agg(e.amount_minor order by e.after_payment, e.created_at, e.id), '{}'),
         coalesce(array_agg(e.term_mode order by e.after_payment, e.created_at, e.id), '{}')
    into v_after, v_amount, v_mode
    from public.loan_extra_payments e where e.plan_id = p_plan_id;
  return query
    select s.payment_number, s.payment_minor, s.interest_minor, s.principal_minor, s.balance_minor
      from public.loan_schedule(v_plan.principal_minor, v_plan.annual_rate_bp, v_plan.payment_count, v_plan.interest_method, v_after, v_amount, v_mode) s;
end $$;
revoke execute on function public.loan_plan_schedule(uuid) from public, anon, authenticated;

-- True when an extra payment brought the plan's balance to 0: the row after the last extra's position is a zero row that
-- was not already zero before it.
create function public.loan_plan_paid_off(p_plan_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_m integer;
  v_pay bigint;
  v_prev bigint;
begin
  select max(after_payment) into v_m from public.loan_extra_payments where plan_id = p_plan_id;
  if v_m is null then return false; end if;
  select s.payment_minor into v_pay from public.loan_plan_schedule(p_plan_id) s where s.payment_number = v_m + 1;
  if v_pay is null or v_pay <> 0 then return false; end if;
  if v_m = 0 then return true; end if;
  select s.balance_minor into v_prev from public.loan_plan_schedule(p_plan_id) s where s.payment_number = v_m;
  return v_prev > 0;
end $$;
revoke execute on function public.loan_plan_paid_off(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- record_loan_extra_payment with a choice
-- ---------------------------------------------------------------------------------------------------------
drop function public.record_loan_extra_payment(uuid, uuid, uuid, uuid, bigint, date, text);
create function public.record_loan_extra_payment(
  p_extra_id uuid,
  p_transaction_id uuid,
  p_plan_id uuid,
  p_from_account_id uuid,
  p_amount_minor bigint,
  p_date date,
  p_note text default null,
  p_term_mode text default 'lower'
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
  v_mode text := coalesce(p_term_mode, 'lower');
begin
  if v_me is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_plan from public.installment_plans where id = p_plan_id;
  if not found or not public.is_wallet_member(v_plan.wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_extra_id is null or p_transaction_id is null then raise exception 'ids are required' using errcode = '22023'; end if;
  if v_mode not in ('lower', 'shorten') then raise exception 'unknown term choice' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended('loan_extra:' || p_plan_id::text, 0));

  -- Idempotent retry: the caller's own record with the same inputs is returned untouched.
  select * into v_extra from public.loan_extra_payments where id = p_extra_id;
  if found then
    if v_extra.created_by is not distinct from v_me and v_extra.plan_id = p_plan_id
       and v_extra.transaction_id = p_transaction_id and v_extra.amount_minor = p_amount_minor
       and v_extra.term_mode = v_mode then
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
  if v_owed <= 0 then
    if public.loan_plan_paid_off(p_plan_id) then raise exception 'the loan is already paid off' using errcode = 'MW006'; end if;
    raise exception 'the plan is completed' using errcode = 'MW006';
  end if;
  if p_amount_minor > v_owed then raise exception 'the extra payment is more than the amount still owed' using errcode = 'MW006'; end if;
  if p_amount_minor = v_owed then v_mode := 'lower'; end if; -- a payoff: the choice changes nothing

  -- A normal INSERT, so every transaction trigger runs as the caller: created_by = auth.uid(), wallet from the account, transfer rules.
  insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date, note)
  values (p_transaction_id, p_from_account_id, v_plan.account_id, 'transfer', p_amount_minor, p_date,
          coalesce(nullif(btrim(p_note), ''), 'Extra payment'));
  insert into public.loan_extra_payments (id, wallet_id, plan_id, transaction_id, after_payment, amount_minor, term_mode, created_by)
  values (p_extra_id, v_plan.wallet_id, p_plan_id, p_transaction_id, v_k, p_amount_minor, v_mode, v_me)
  returning * into v_extra;

  -- The rest must still be spreadable; if not, this raises and everything above is rolled back.
  perform 1 from public.loan_plan_schedule(p_plan_id);
  return v_extra;
end $$;
revoke execute on function public.record_loan_extra_payment(uuid, uuid, uuid, uuid, bigint, date, text, text) from public, anon;
grant execute on function public.record_loan_extra_payment(uuid, uuid, uuid, uuid, bigint, date, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Undo-payoff safety: while the loan is paid off only the payoff itself can be deleted first
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.transactions_loan_extra_lock() returns trigger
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
    if public.loan_plan_paid_off(v_extra.plan_id)
       and exists (select 1 from public.loan_extra_payments e
                    where e.plan_id = v_extra.plan_id
                      and (e.after_payment, e.created_at, e.id) > (v_extra.after_payment, v_extra.created_at, v_extra.id)) then
      raise exception 'this loan is paid off; delete the payoff payment first' using errcode = 'MWL03';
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
