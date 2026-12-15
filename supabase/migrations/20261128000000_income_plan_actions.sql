-- Income plan actions (spec sections 9.3, 12.3, 12.4, 14 and 17.1): Reserve now when applying a plan, and automatic plans on
-- recurring income rules. Forward-only; no existing migration is edited and every existing function keeps working unchanged, so
-- cached app bundles that still call apply_income_allocation are unaffected.
--
--   reserved_fund_entries.allocation_id
--                          The allocation whose Apply wrote this reserve entry ("From income plan"). Set ONLY by apply_income_plan
--                          (no column grant, so a direct insert cannot set it), never updated (entries have no UPDATE grant).
--                          Pinned to the entry's wallet by a composite FK; removing the allocation (or deleting the income, which
--                          cascades to it) sets it NULL and keeps the entry: reserved money is never released silently.
--   income_allocations.auto_applied
--                          true = made by the server from a recurring income rule's plan. Written only by the trigger below.
--   recurring_rules.income_plan_id
--                          Optional plan of the rule's wallet (composite FK; deleting the plan clears it). Income rules only: an
--                          INSERT of an expense / transfer rule with one is refused (MW014); a type change away from income clears it.
--                          Who may set it is who may write the rule (existing RLS and column grants).
--
--   apply_income_plan(transaction, plan, lines, reserve_fund_ids)
--                          apply_income_allocation + one reserve entry per listed fund, in ONE call (all or nothing). The amount is the
--                          fund line's amount computed here from the income's amount, the date is the income's date, there is no note.
--                          Refused (MW014): a fund that is not a line of the allocation, the same fund twice, a line that comes to 0.
--                          The server never checks balances / Free money (a UI rule, as for every reserve entry).
--   transactions_apply_rule_plan (AFTER INSERT on transactions)
--                          A new INCOME carrying recurring_rule_id whose rule names a plan gets a copy of that plan as its allocation
--                          (auto_applied), when the plan fits the amount and the income has none. It never reserves, and it NEVER makes
--                          the transaction write fail: any problem leaves the income without a plan.
--
-- Error codes: MW014 as in 20261114000000 (a plan / allocation / reserve request that is not valid).

-- ---------------------------------------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------------------------------------
alter table public.reserved_fund_entries add column allocation_id uuid;
alter table public.reserved_fund_entries add constraint reserved_fund_entries_allocation_fkey
  foreign key (wallet_id, allocation_id) references public.income_allocations (wallet_id, id) on delete set null (allocation_id);
alter table public.reserved_fund_entries add constraint reserved_fund_entries_allocation_check check (allocation_id is null or kind = 'reserve');
create index reserved_fund_entries_allocation_id_idx on public.reserved_fund_entries (allocation_id) where allocation_id is not null;
-- Deliberately NO insert grant on allocation_id: only apply_income_plan (security definer) writes it.

alter table public.income_allocations add column auto_applied boolean not null default false;

alter table public.recurring_rules add column income_plan_id uuid;
alter table public.recurring_rules add constraint recurring_rules_income_plan_fkey
  foreign key (wallet_id, income_plan_id) references public.income_plans (wallet_id, id) on delete set null (income_plan_id);
alter table public.recurring_rules add constraint recurring_rules_income_plan_check check (income_plan_id is null or type = 'income');
create index recurring_rules_income_plan_id_idx on public.recurring_rules (income_plan_id) where income_plan_id is not null;
grant insert (income_plan_id) on public.recurring_rules to authenticated;
grant update (income_plan_id) on public.recurring_rules to authenticated;

-- Income rules only. A new non-income rule with a plan is refused; a type change away from income clears it (never fails the edit).
create function public.recurring_rules_income_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.type <> 'income' and new.income_plan_id is not null then
    if tg_op = 'INSERT' then
      raise exception 'only an income rule can have an income plan' using errcode = 'MW014';
    end if;
    new.income_plan_id := null;
  end if;
  return new;
end $$;
revoke execute on function public.recurring_rules_income_plan() from public, anon, authenticated;
create trigger recurring_rules_income_plan before insert or update on public.recurring_rules
  for each row execute function public.recurring_rules_income_plan();

-- ---------------------------------------------------------------------------------------------------------
-- Reserve now: apply + reserve entries in one call
-- ---------------------------------------------------------------------------------------------------------
create function public.apply_income_plan(p_transaction_id uuid, p_plan_id uuid, p_lines jsonb, p_reserve_fund_ids uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_tx public.transactions;
  v_fund uuid;
  v_line public.income_allocation_lines;
  v_amount numeric;
  v_funds uuid[] := coalesce(p_reserve_fund_ids, '{}');
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  -- Every check of a plain Apply (membership, income only, one allocation, lines, over the income) happens first.
  v_id := public.apply_income_allocation(p_transaction_id, p_plan_id, p_lines);
  if cardinality(v_funds) = 0 then return v_id; end if;
  if (select count(distinct f) from unnest(v_funds) f) <> cardinality(v_funds) or array_position(v_funds, null) is not null then
    raise exception 'a fund can be reserved once' using errcode = 'MW014';
  end if;
  select * into v_tx from public.transactions where id = p_transaction_id;
  foreach v_fund in array v_funds loop
    select * into v_line from public.income_allocation_lines where allocation_id = v_id and fund_id = v_fund;
    if not found then raise exception 'only a fund line of this plan can be reserved' using errcode = 'MW014'; end if;
    v_amount := coalesce(v_line.fixed_minor::numeric, div(v_tx.amount_minor::numeric * v_line.pct_bp, 10000));
    if v_amount < 1 then raise exception 'a reserve must be more than zero' using errcode = 'MW014'; end if;
    insert into public.reserved_fund_entries (fund_id, kind, amount_minor, entry_date, note, allocation_id)
    values (v_fund, 'reserve', v_amount::bigint, v_tx.date, null, v_id);
  end loop;
  return v_id;
end $$;
revoke execute on function public.apply_income_plan(uuid, uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.apply_income_plan(uuid, uuid, jsonb, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Automatic plans: a confirmed income of a rule with a plan
-- ---------------------------------------------------------------------------------------------------------
create function public.transactions_apply_rule_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.income_plans;
  v_lines jsonb;
  v_id uuid;
begin
  if auth.uid() is null then return null; end if; -- the allocation's creator is whoever confirmed; nobody, nothing
  select p.* into v_plan
    from public.recurring_rules r join public.income_plans p on p.id = r.income_plan_id
   where r.id = new.recurring_rule_id and p.wallet_id = new.wallet_id;
  if not found then return null; end if;
  begin
    select jsonb_agg(jsonb_build_object('dest_kind', dest_kind, 'category_id', category_id, 'fund_id', fund_id, 'other_label', other_label,
                                        'pct_bp', pct_bp, 'fixed_minor', fixed_minor) order by position)
      into v_lines from public.income_plan_lines where plan_id = v_plan.id;
    if v_lines is null or public.income_plan_total(new.amount_minor, v_lines) > new.amount_minor then return null; end if;
    insert into public.income_allocations (wallet_id, transaction_id, plan_id, plan_name, auto_applied)
    values (new.wallet_id, new.id, v_plan.id, v_plan.name, true)
    on conflict (transaction_id) do nothing
    returning id into v_id;
    if v_id is not null then perform public.income_allocation_store_lines(v_id, new.wallet_id, v_lines); end if;
  exception when others then
    -- Advisory only: the income is saved without a plan, and "Plan this income" is offered as usual.
    raise warning 'automatic income plan skipped for %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke execute on function public.transactions_apply_rule_plan() from public, anon, authenticated;
create trigger transactions_apply_rule_plan after insert on public.transactions
  for each row when (new.type = 'income' and new.recurring_rule_id is not null)
  execute function public.transactions_apply_rule_plan();
