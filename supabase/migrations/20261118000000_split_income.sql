-- Split income (spec sections 9.3, 9.5, 9.6, 13.1, 14 and 17.1). A split is no longer only for expenses: an INCOME can be split too, and the
-- person who received it owes the other participants their shares (the direction is computed on the device; the stored document is the same
-- {method, shares: [{user_id, amount_minor, percentage_bp}]} for both). Only a TRANSFER is never split. Forward-only: nothing is migrated,
-- no existing row changes, and no new table, column, grant or policy is needed (the split tables, split_input and the recurring
-- split_template column already exist and follow the existing grants).
--
--   1. transactions_split_after_insert   (CREATE: an INSERT that carries split_input) accepts an expense or an income. A transfer with a
--                                        split is refused (MW013, 'a transfer cannot be split'). Validation and storage are unchanged.
--   2. apply_transaction_mutation        (EDIT) is 20261113000000 with only the split branch changed:
--        * payload type transfer (or anything that is not an expense or income): a non-null split is refused (MW013); the split is removed.
--        * payload type expense / income, SAME as the stored type: unchanged. `split` absent keeps it, null removes it, an object sets it;
--          an unchanged split is accepted even if a participant has left.
--        * payload type expense / income, DIFFERENT from the stored type (expense <-> income): the split is REMOVED unless the payload
--          carries a split object. A split carried with a type change counts as CHANGED even when it equals the stored one, because the
--          direction of the debt flipped: every participant must be a CURRENT member (MW011), exactly like a newly set split, and the
--          shape and shares are checked first (MW012).
--      Everything else in the function is copied unchanged (idempotency ledger, optimistic version, whitelisted columns, permissions).
--   3. recurring_rules                   An expense OR income rule can carry a split_template (the check constraint is widened). A transfer
--                                        rule with a template on INSERT is refused (MW013); on UPDATE the template is cleared. On an UPDATE
--                                        that changes the rule's type (expense <-> income) a non-null template is treated as CHANGED and
--                                        validated with current members, like a transaction edit; the client clears it on a type change.
--                                        Same-type behaviour and the delete_my_account exemption are unchanged.
--   4. create_installment_plan           NO change. It already takes p_fee_split together with p_existing_purchase_id (only a fee split
--                                        without a fee is refused), the fee's payer for a converted expense is already the expense's payer
--                                        while still a member, and the fee INSERT runs the normal split trigger, all in one transaction.
--
-- delete_my_account is not touched: it anonymizes shares by user (not by expense), the payer/receiver column is the same for incomes, and
-- the recurring template update does not filter by type.
-- Error codes are the split ones: MW011 a participant is not a current member, MW012 invalid shares, MW013 a transfer cannot be split.

-- ---------------------------------------------------------------------------------------------------------
-- 1. CREATE
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.transactions_split_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.split_input is null or jsonb_typeof(new.split_input) = 'null' then
    if new.split_input is not null then update public.transactions set split_input = null where id = new.id; end if;
    return null;
  end if;
  if new.type not in ('expense', 'income') then raise exception 'a transfer cannot be split' using errcode = 'MW013'; end if;
  perform public.split_validate(new.wallet_id, new.amount_minor, new.split_input, true);
  perform public.split_store(new.id, new.wallet_id, new.split_input);
  update public.transactions set split_input = null where id = new.id; -- the input is consumed, never stored (no version change)
  return null;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- 2. EDIT: 20261113000000 with the split branch changed (see the header).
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
  v_old_type text;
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

  select t.wallet_id, t.type into v_wallet, v_old_type from public.transactions t where t.id = p_transaction_id and public.is_wallet_member(t.wallet_id);
  if found then perform public.assert_wallet_writable(v_wallet); end if;

  if p_op = 'UPDATE' then
    if v_wallet is not null then
      v_cur := public.split_stored(p_transaction_id);
      if p_payload ->> 'type' is null or p_payload ->> 'type' not in ('expense', 'income') then
        if p_payload ? 'split' and jsonb_typeof(p_payload -> 'split') <> 'null' then
          raise exception 'a transfer cannot be split' using errcode = 'MW013';
        end if;
        v_new := null; -- a transfer is never split: the split is removed
      elsif p_payload ->> 'type' <> v_old_type then
        -- expense <-> income: the split is removed unless the payload carries one, which then counts as changed (current members).
        if p_payload ? 'split' and jsonb_typeof(p_payload -> 'split') <> 'null' then
          if jsonb_typeof(p_payload -> 'split') <> 'object' or jsonb_typeof(p_payload -> 'split' -> 'shares') is distinct from 'array' then
            raise exception 'the split is not valid' using errcode = 'MW012';
          end if;
          perform public.split_validate(v_wallet, (p_payload ->> 'amount_minor')::bigint, p_payload -> 'split', false); -- shape and sum first
          v_new := public.split_canonical(p_payload -> 'split');
        else
          v_new := null;
        end if;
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
      v_changed := v_new is distinct from v_cur
        or (v_new is not null and p_payload ->> 'type' in ('expense', 'income') and p_payload ->> 'type' <> v_old_type);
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
-- 3. Recurring rules: a template on an expense or an income rule.
-- ---------------------------------------------------------------------------------------------------------
alter table public.recurring_rules drop constraint recurring_rules_split_template_expense_check;
alter table public.recurring_rules add constraint recurring_rules_split_template_type_check
  check (split_template is null or type in ('expense', 'income'));

create or replace function public.recurring_rules_split_template() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_changed boolean;
  v_stack text;
begin
  if new.split_template is not null and jsonb_typeof(new.split_template) = 'null' then new.split_template := null; end if;
  if new.type not in ('expense', 'income') then
    if tg_op = 'INSERT' and new.split_template is not null then
      raise exception 'a transfer cannot be split' using errcode = 'MW013';
    end if;
    new.split_template := null; -- a type change to a transfer removes the template
    return new;
  end if;
  if new.split_template is null then return new; end if;
  if current_setting('app.account_deletion', true) = 'on' then
    get diagnostics v_stack = pg_context; -- the flag alone is not trusted: only delete_my_account's own anonymizing UPDATE is exempt
    if v_stack like '%PL/pgSQL function %delete_my_account(uuid[])%' then return new; end if;
  end if;

  if tg_op = 'INSERT' or old.split_template is null then
    v_changed := true;
  elsif new.type is distinct from old.type then
    v_changed := true; -- expense <-> income: the direction of the debt flipped, so a kept template needs current members again
  elsif new.split_template is not distinct from old.split_template then
    v_changed := false;
  else
    -- Different documents may still mean the same split (order, case). A malformed document counts as changed, so split_validate refuses it.
    begin
      v_changed := public.split_canonical(new.split_template) is distinct from public.split_canonical(old.split_template);
    exception when others then
      v_changed := true;
    end;
  end if;
  if v_changed or new.amount_minor is distinct from old.amount_minor then
    perform public.split_validate(new.wallet_id, new.amount_minor, new.split_template, true);
  end if;
  return new;
end $$;
revoke execute on function public.recurring_rules_split_template() from public, anon, authenticated;
