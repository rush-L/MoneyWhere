-- Splits on a new installment purchase and its fee (spec sections 9.5, 9.6 and 14). create_installment_plan gains two trailing
-- parameters, so existing named-argument callers keep working:
--
--   p_purchase_split  jsonb  the split of the NEW purchase expense (same document as transactions.split_input), NULL = not split
--   p_fee_split       jsonb  the split of the fee expense, NULL = not split
--
-- Each rides in the INSERT of its expense as split_input; the AFTER INSERT trigger transactions_split_after_insert validates it
-- (MW011 a participant is not a current member, MW012 invalid shares, MW013 not an expense) and stores it. Any failure rolls the whole call
-- back: no plan, no purchase, no fee, no shares. A JSON null is treated as SQL NULL.
--   * a purchase split without a new purchase (an existing expense, or a loan schedule), or a fee split without a fee -> MW006.
--   * the idempotent-retry return stays first and ignores both: a retry with the same plan id returns the plan untouched.
-- A converted existing expense keeps its own split and its fee is recorded not split (the caller passes no split).
-- Everything else is the body of 20261104000000_installments.sql unchanged.

drop function public.create_installment_plan(uuid, uuid, bigint, integer, date, bigint, uuid, text, uuid, uuid, uuid, date, text, uuid, uuid, uuid);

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
  p_fee_category_id uuid default null,
  p_purchase_split jsonb default null,
  p_fee_split jsonb default null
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
  v_purchase_split jsonb := case when jsonb_typeof(p_purchase_split) = 'null' then null else p_purchase_split end;
  v_fee_split jsonb := case when jsonb_typeof(p_fee_split) = 'null' then null else p_fee_split end;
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

  -- A split belongs to an expense this call creates: the new purchase and the fee. Never to an existing purchase or a loan.
  if v_purchase_split is not null and p_new_purchase_id is null then
    raise exception 'a split needs a new purchase' using errcode = 'MW006';
  end if;
  if v_fee_split is not null and v_fee = 0 then
    raise exception 'a fee split needs a fee' using errcode = 'MW006';
  end if;

  -- All inserts run the normal transaction triggers; a failure anywhere rolls the whole call back.
  if p_new_purchase_id is not null then
    insert into public.transactions (id, account_id, category_id, type, amount_minor, date, note, paid_by_user_id, split_input)
    values (p_new_purchase_id, p_account_id, p_purchase_category_id, 'expense', v_principal, v_purchase_date, p_purchase_note, p_purchase_paid_by, v_purchase_split);
  end if;
  if v_fee > 0 then
    insert into public.transactions (id, account_id, category_id, type, amount_minor, date, note, paid_by_user_id, split_input)
    values (p_fee_transaction_id, p_account_id, p_fee_category_id, 'expense', v_fee, v_purchase_date, null, v_fee_payer, v_fee_split);
  end if;

  insert into public.installment_plans (id, account_id, pay_from_account_id, principal_minor, fee_minor, payment_count,
                                        first_payment_date, note, purchase_transaction_id, fee_transaction_id)
  values (p_plan_id, p_account_id, p_pay_from_account_id, v_principal, v_fee, p_payment_count,
          p_first_payment_date, p_note, v_purchase_id, case when v_fee > 0 then p_fee_transaction_id end)
  returning * into v_plan;
  return v_plan;
end $$;
revoke execute on function public.create_installment_plan(uuid, uuid, bigint, integer, date, bigint, uuid, text, uuid, uuid, uuid, date, text, uuid, uuid, uuid, jsonb, jsonb) from public, anon;
grant execute on function public.create_installment_plan(uuid, uuid, bigint, integer, date, bigint, uuid, text, uuid, uuid, uuid, date, text, uuid, uuid, uuid, jsonb, jsonb) to authenticated;
