-- Income plans (spec section 12.4): advisory plans and the allocation of one income.
--
--   income_plans / income_plan_lines
--                          A saved plan: name and 1 to 20 ordered lines (destination + percentage or fixed amount). Written only by
--                          save_income_plan (one atomic call replaces all lines); read by every current wallet member; deleted by
--                          the creator (while still a member) or the wallet owner (also for an anonymized creator).
--   income_allocations / income_allocation_lines
--                          The copy of a plan applied to ONE income (transaction_id is unique: at most one allocation per income).
--                          Written only by apply_income_allocation / update_income_allocation; deleted like a plan.
--
--   Nothing here writes a transaction, a reserve entry or a budget: plans are advisory. Line amounts are never stored: they are
--   computed from the income's current amount (fixed, or floor(amount x basis points / 10000)).
--
-- Error codes (continuing MW001..MW013), all rule violations:
--   MW014  a plan or allocation is not valid (name, line count, amounts, duplicates, percentages over 100%, a destination that is not a
--          top-level expense category / a fund of the wallet, an archived category on a new line, an unknown plan)
--   MW015  the lines add up to more than the income ("The plan adds up to more than this income.")
--   MW016  the income already has an allocation ("This income already has a plan.")
--   MW017  the transaction is not an income of one of the caller's wallets
--   Also used: 42501 not allowed, 28000 not authenticated.
--
-- Decisions worth knowing:
--   * Archived wallets are NOT refused (plans are managed like budgets); assert_wallet_writable is deliberately not called.
--   * A deleted category / fund leaves the line in place with its id NULL (ON DELETE SET NULL on that column only; the wallet column
--     keeps its value). dest_kind says what it was: the app shows "Deleted category" / "Deleted fund". Category deletion is otherwise
--     unchanged.
--   * An archived category cannot start a line. A line that already exists in the plan / allocation being edited (or in the plan an
--     allocation is copied from) keeps it. Lines whose destination was deleted may be kept the same way (never more than exist).
--   * Percentages: a plan or an allocation adds up to at most 10000 basis points (100%).
--   * Changing an income's type to expense or transfer deletes its allocation (trigger); deleting the income cascades.

-- ---------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------
create table public.income_plans (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_by uuid references auth.users (id), -- auth.uid() by trigger; NULL once that account is deleted ("Former member")
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (wallet_id, id)
);
create index income_plans_wallet_id_idx on public.income_plans (wallet_id);
create index income_plans_created_by_idx on public.income_plans (created_by);

create table public.income_plan_lines (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null,
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  position integer not null check (position between 0 and 19),
  dest_kind text not null check (dest_kind in ('category', 'fund', 'other')),
  category_id uuid, -- NULL after the category was deleted (dest_kind stays 'category')
  fund_id uuid,     -- NULL after the fund was deleted
  other_label text check (other_label is null or char_length(btrim(other_label)) between 1 and 40),
  pct_bp integer check (pct_bp is null or pct_bp between 1 and 10000),
  fixed_minor bigint check (fixed_minor is null or fixed_minor between 1 and 9007199254740991),
  check ((pct_bp is null) <> (fixed_minor is null)),
  check (
    (dest_kind = 'category' and fund_id is null and other_label is null) or
    (dest_kind = 'fund' and category_id is null and other_label is null) or
    (dest_kind = 'other' and category_id is null and fund_id is null and other_label is not null)
  ),
  foreign key (wallet_id, plan_id) references public.income_plans (wallet_id, id) on delete cascade,
  foreign key (wallet_id, category_id) references public.categories (wallet_id, id) on delete set null (category_id),
  foreign key (wallet_id, fund_id) references public.reserved_funds (wallet_id, id) on delete set null (fund_id),
  constraint income_plan_lines_position_key unique (plan_id, position),
  constraint income_plan_lines_category_key unique (plan_id, category_id),
  constraint income_plan_lines_fund_key unique (plan_id, fund_id)
);
create unique index income_plan_lines_label_key on public.income_plan_lines (plan_id, lower(btrim(other_label))) where other_label is not null;
create index income_plan_lines_wallet_id_idx on public.income_plan_lines (wallet_id);
create index income_plan_lines_category_id_idx on public.income_plan_lines (category_id) where category_id is not null;
create index income_plan_lines_fund_id_idx on public.income_plan_lines (fund_id) where fund_id is not null;

create table public.income_allocations (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  plan_id uuid references public.income_plans (id) on delete set null, -- NULL: started blank, or the plan was deleted
  plan_name text check (plan_name is null or char_length(plan_name) between 1 and 60), -- snapshot; NULL: started blank
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint income_allocations_transaction_key unique (transaction_id),
  unique (wallet_id, id)
);
create index income_allocations_wallet_id_idx on public.income_allocations (wallet_id);
create index income_allocations_plan_id_idx on public.income_allocations (plan_id) where plan_id is not null;
create index income_allocations_created_by_idx on public.income_allocations (created_by);

create table public.income_allocation_lines (
  id uuid primary key default gen_random_uuid(),
  allocation_id uuid not null,
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  position integer not null check (position between 0 and 19),
  dest_kind text not null check (dest_kind in ('category', 'fund', 'other')),
  category_id uuid,
  fund_id uuid,
  other_label text check (other_label is null or char_length(btrim(other_label)) between 1 and 40),
  pct_bp integer check (pct_bp is null or pct_bp between 1 and 10000),
  fixed_minor bigint check (fixed_minor is null or fixed_minor between 1 and 9007199254740991),
  check ((pct_bp is null) <> (fixed_minor is null)),
  check (
    (dest_kind = 'category' and fund_id is null and other_label is null) or
    (dest_kind = 'fund' and category_id is null and other_label is null) or
    (dest_kind = 'other' and category_id is null and fund_id is null and other_label is not null)
  ),
  foreign key (wallet_id, allocation_id) references public.income_allocations (wallet_id, id) on delete cascade,
  foreign key (wallet_id, category_id) references public.categories (wallet_id, id) on delete set null (category_id),
  foreign key (wallet_id, fund_id) references public.reserved_funds (wallet_id, id) on delete set null (fund_id),
  constraint income_allocation_lines_position_key unique (allocation_id, position),
  constraint income_allocation_lines_category_key unique (allocation_id, category_id),
  constraint income_allocation_lines_fund_key unique (allocation_id, fund_id)
);
create unique index income_allocation_lines_label_key on public.income_allocation_lines (allocation_id, lower(btrim(other_label))) where other_label is not null;
create index income_allocation_lines_wallet_id_idx on public.income_allocation_lines (wallet_id);
create index income_allocation_lines_category_id_idx on public.income_allocation_lines (category_id) where category_id is not null;
create index income_allocation_lines_fund_id_idx on public.income_allocation_lines (fund_id) where fund_id is not null;

create trigger income_plans_touch_updated_at before update on public.income_plans
  for each row execute function public.touch_updated_at();
create trigger income_allocations_touch_updated_at before update on public.income_allocations
  for each row execute function public.touch_updated_at();

-- Creator and trimmed name / snapshot. Never client-supplied.
create function public.income_plans_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  end if;
  new.name := btrim(new.name);
  return new;
end $$;
revoke execute on function public.income_plans_set_owner() from public, anon, authenticated;
create trigger income_plans_set_owner before insert or update on public.income_plans
  for each row execute function public.income_plans_set_owner();

create function public.income_allocations_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  end if;
  return new;
end $$;
revoke execute on function public.income_allocations_set_owner() from public, anon, authenticated;
create trigger income_allocations_set_owner before insert or update on public.income_allocations
  for each row execute function public.income_allocations_set_owner();

-- ---------------------------------------------------------------------------------------------------------
-- RLS: members read; writes go through the functions below, deletes through the policies below.
-- ---------------------------------------------------------------------------------------------------------
alter table public.income_plans enable row level security;
alter table public.income_plan_lines enable row level security;
alter table public.income_allocations enable row level security;
alter table public.income_allocation_lines enable row level security;
revoke all on public.income_plans, public.income_plan_lines, public.income_allocations, public.income_allocation_lines from anon, authenticated;
grant select on public.income_plans, public.income_plan_lines, public.income_allocations, public.income_allocation_lines to authenticated;
grant delete on public.income_plans, public.income_allocations to authenticated;

-- Owner, or a current member who created it. A NULL creator (anonymized) is the owner's alone; always a real boolean.
create function public.can_manage_income_plan(p_wallet_id uuid, p_created_by uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_wallet_owner(p_wallet_id)
         or (public.is_wallet_member(p_wallet_id) and p_created_by is not null and p_created_by = auth.uid())
$$;
revoke execute on function public.can_manage_income_plan(uuid, uuid) from public, anon;
grant execute on function public.can_manage_income_plan(uuid, uuid) to authenticated;

create policy income_plans_select on public.income_plans for select using (public.is_wallet_member(wallet_id));
create policy income_plan_lines_select on public.income_plan_lines for select using (public.is_wallet_member(wallet_id));
create policy income_allocations_select on public.income_allocations for select using (public.is_wallet_member(wallet_id));
create policy income_allocation_lines_select on public.income_allocation_lines for select using (public.is_wallet_member(wallet_id));
create policy income_plans_delete on public.income_plans for delete using (public.can_manage_income_plan(wallet_id, created_by));
create policy income_allocations_delete on public.income_allocations for delete using (public.can_manage_income_plan(wallet_id, created_by));

-- ---------------------------------------------------------------------------------------------------------
-- Line validation (shared). Returns the normalized lines as a jsonb array.
--   p_keep_categories      archived categories already present in the thing being edited (they may stay)
--   p_keep_deleted_*       how many lines whose category / fund was deleted already exist (they may stay, never more)
-- ---------------------------------------------------------------------------------------------------------
create function public.income_plan_validate_lines(
  p_wallet_id uuid, p_lines jsonb, p_keep_categories uuid[], p_keep_deleted_categories integer, p_keep_deleted_funds integer
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  e jsonb;
  v_out jsonb := '[]'::jsonb;
  v_kind text;
  v_pct numeric;
  v_fixed numeric;
  v_cat uuid;
  v_fund uuid;
  v_label text;
  v_cat_row public.categories;
  v_pct_sum numeric := 0;
  v_cats uuid[] := '{}';
  v_funds uuid[] := '{}';
  v_labels text[] := '{}';
  v_del_cat integer := 0;
  v_del_fund integer := 0;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'the lines are not valid' using errcode = 'MW014';
  end if;
  if jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 20 then
    raise exception 'there must be 1 to 20 lines' using errcode = 'MW014';
  end if;
  for e in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(e) <> 'object' then raise exception 'a line is not valid' using errcode = 'MW014'; end if;
    v_kind := e ->> 'dest_kind';
    v_pct := (e ->> 'pct_bp')::numeric;
    v_fixed := (e ->> 'fixed_minor')::numeric;
    v_cat := (e ->> 'category_id')::uuid;
    v_fund := (e ->> 'fund_id')::uuid;
    v_label := btrim(e ->> 'other_label');

    if (v_pct is null) = (v_fixed is null) then
      raise exception 'a line needs either a percentage or a fixed amount' using errcode = 'MW014';
    end if;
    if v_pct is not null and (v_pct <> trunc(v_pct) or v_pct < 1 or v_pct > 10000) then
      raise exception 'a percentage is 0.01%% to 100%%' using errcode = 'MW014';
    end if;
    if v_fixed is not null and (v_fixed <> trunc(v_fixed) or v_fixed < 1 or v_fixed > 9007199254740991) then
      raise exception 'a fixed amount is not valid' using errcode = 'MW014';
    end if;
    v_pct_sum := v_pct_sum + coalesce(v_pct, 0);

    if v_kind = 'category' then
      if v_fund is not null or v_label is not null then raise exception 'a line is not valid' using errcode = 'MW014'; end if;
      if v_cat is null then
        v_del_cat := v_del_cat + 1;
      else
        select * into v_cat_row from public.categories where id = v_cat and wallet_id = p_wallet_id;
        if not found or v_cat_row.kind <> 'expense' or v_cat_row.parent_id is not null then
          raise exception 'a category must be a top-level expense category of this wallet' using errcode = 'MW014';
        end if;
        if v_cat_row.archived_at is not null and not (v_cat = any (coalesce(p_keep_categories, '{}'))) then
          raise exception 'an archived category cannot be added' using errcode = 'MW014';
        end if;
        if v_cat = any (v_cats) then raise exception 'a category can appear once' using errcode = 'MW014'; end if;
        v_cats := v_cats || v_cat;
      end if;
    elsif v_kind = 'fund' then
      if v_cat is not null or v_label is not null then raise exception 'a line is not valid' using errcode = 'MW014'; end if;
      if v_fund is null then
        v_del_fund := v_del_fund + 1;
      else
        if not exists (select 1 from public.reserved_funds where id = v_fund and wallet_id = p_wallet_id) then
          raise exception 'a fund must belong to this wallet' using errcode = 'MW014';
        end if;
        if v_fund = any (v_funds) then raise exception 'a fund can appear once' using errcode = 'MW014'; end if;
        v_funds := v_funds || v_fund;
      end if;
    elsif v_kind = 'other' then
      if v_cat is not null or v_fund is not null then raise exception 'a line is not valid' using errcode = 'MW014'; end if;
      if v_label is null or char_length(v_label) < 1 or char_length(v_label) > 40 then
        raise exception 'a label is 1 to 40 characters' using errcode = 'MW014';
      end if;
      if lower(v_label) = any (v_labels) then raise exception 'a label can appear once' using errcode = 'MW014'; end if;
      v_labels := v_labels || lower(v_label);
    else
      raise exception 'a line is not valid' using errcode = 'MW014';
    end if;

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'dest_kind', v_kind, 'category_id', v_cat, 'fund_id', v_fund,
      'other_label', case when v_kind = 'other' then v_label end,
      'pct_bp', v_pct::integer, 'fixed_minor', v_fixed::bigint));
  end loop;
  if v_pct_sum > 10000 then raise exception 'the percentages add up to more than 100%%' using errcode = 'MW014'; end if;
  if v_del_cat > coalesce(p_keep_deleted_categories, 0) or v_del_fund > coalesce(p_keep_deleted_funds, 0) then
    raise exception 'a deleted category or fund cannot be added' using errcode = 'MW014';
  end if;
  return v_out;
end $$;
revoke execute on function public.income_plan_validate_lines(uuid, jsonb, uuid[], integer, integer) from public, anon, authenticated;

-- Sum of the line amounts for an income: fixed amounts plus floor(amount x bp / 10000), exact in numeric.
create function public.income_plan_total(p_amount bigint, p_lines jsonb) returns numeric
language sql immutable set search_path = '' as $$
  select coalesce(sum(coalesce((l ->> 'fixed_minor')::numeric, div(p_amount::numeric * (l ->> 'pct_bp')::numeric, 10000))), 0)
  from jsonb_array_elements(p_lines) l
$$;
revoke execute on function public.income_plan_total(bigint, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Plans
-- ---------------------------------------------------------------------------------------------------------
-- p_plan_id NULL creates a plan in p_wallet_id; otherwise edits that plan (its wallet never changes) and replaces all its lines.
create function public.save_income_plan(p_wallet_id uuid, p_plan_id uuid, p_name text, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.income_plans;
  v_wallet uuid;
  v_keep_cats uuid[] := '{}';
  v_del_cat integer := 0;
  v_del_fund integer := 0;
  v_lines jsonb;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then
    raise exception 'the name is 1 to 60 characters' using errcode = 'MW014';
  end if;
  if p_plan_id is null then
    v_wallet := p_wallet_id;
    if v_wallet is null or not public.is_wallet_member(v_wallet) then raise exception 'not allowed' using errcode = '42501'; end if;
  else
    select * into v_plan from public.income_plans where id = p_plan_id for update;
    if not found or not public.is_wallet_member(v_plan.wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
    v_wallet := v_plan.wallet_id;
    select coalesce(array_agg(category_id) filter (where category_id is not null), '{}'),
           count(*) filter (where dest_kind = 'category' and category_id is null),
           count(*) filter (where dest_kind = 'fund' and fund_id is null)
      into v_keep_cats, v_del_cat, v_del_fund
      from public.income_plan_lines where plan_id = p_plan_id;
  end if;
  v_lines := public.income_plan_validate_lines(v_wallet, p_lines, v_keep_cats, v_del_cat, v_del_fund);

  if p_plan_id is null then
    insert into public.income_plans (wallet_id, name) values (v_wallet, p_name) returning * into v_plan;
  else
    update public.income_plans set name = p_name where id = p_plan_id returning * into v_plan;
    delete from public.income_plan_lines where plan_id = p_plan_id;
  end if;
  insert into public.income_plan_lines (plan_id, wallet_id, position, dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor)
  select v_plan.id, v_wallet, (t.ord - 1)::integer, t.l ->> 'dest_kind', (t.l ->> 'category_id')::uuid, (t.l ->> 'fund_id')::uuid,
         t.l ->> 'other_label', (t.l ->> 'pct_bp')::integer, (t.l ->> 'fixed_minor')::bigint
  from jsonb_array_elements(v_lines) with ordinality as t (l, ord);
  return v_plan.id;
end $$;
revoke execute on function public.save_income_plan(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.save_income_plan(uuid, uuid, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Allocations
-- ---------------------------------------------------------------------------------------------------------
create function public.income_allocation_store_lines(p_allocation_id uuid, p_wallet_id uuid, p_lines jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.income_allocation_lines (allocation_id, wallet_id, position, dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor)
  select p_allocation_id, p_wallet_id, (t.ord - 1)::integer, t.l ->> 'dest_kind', (t.l ->> 'category_id')::uuid, (t.l ->> 'fund_id')::uuid,
         t.l ->> 'other_label', (t.l ->> 'pct_bp')::integer, (t.l ->> 'fixed_minor')::bigint
  from jsonb_array_elements(p_lines) with ordinality as t (l, ord)
$$;
revoke execute on function public.income_allocation_store_lines(uuid, uuid, jsonb) from public, anon, authenticated;

-- Applies the lines to an income. p_plan_id NULL = started blank. Any current member may apply to any income of the wallet.
create function public.apply_income_allocation(p_transaction_id uuid, p_plan_id uuid, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_tx public.transactions;
  v_plan public.income_plans;
  v_keep_cats uuid[] := '{}';
  v_del_cat integer := 0;
  v_del_fund integer := 0;
  v_lines jsonb;
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_tx from public.transactions where id = p_transaction_id and public.is_wallet_member(wallet_id) for share;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  if v_tx.type <> 'income' then raise exception 'only an income can have a plan' using errcode = 'MW017'; end if;
  if exists (select 1 from public.income_allocations where transaction_id = p_transaction_id) then
    raise exception 'This income already has a plan.' using errcode = 'MW016';
  end if;
  if p_plan_id is not null then
    select * into v_plan from public.income_plans where id = p_plan_id and wallet_id = v_tx.wallet_id;
    if not found then raise exception 'the plan was not found' using errcode = 'MW014'; end if;
    select coalesce(array_agg(category_id) filter (where category_id is not null), '{}'),
           count(*) filter (where dest_kind = 'category' and category_id is null),
           count(*) filter (where dest_kind = 'fund' and fund_id is null)
      into v_keep_cats, v_del_cat, v_del_fund
      from public.income_plan_lines where plan_id = p_plan_id;
  end if;
  v_lines := public.income_plan_validate_lines(v_tx.wallet_id, p_lines, v_keep_cats, v_del_cat, v_del_fund);
  if public.income_plan_total(v_tx.amount_minor, v_lines) > v_tx.amount_minor then
    raise exception 'The plan adds up to more than this income.' using errcode = 'MW015';
  end if;
  insert into public.income_allocations (wallet_id, transaction_id, plan_id, plan_name)
  values (v_tx.wallet_id, p_transaction_id, p_plan_id, v_plan.name)
  returning id into v_id;
  perform public.income_allocation_store_lines(v_id, v_tx.wallet_id, v_lines);
  return v_id;
end $$;
revoke execute on function public.apply_income_allocation(uuid, uuid, jsonb) from public, anon;
grant execute on function public.apply_income_allocation(uuid, uuid, jsonb) to authenticated;

-- Replaces the lines of an allocation (creator while a member, or the owner). The plan name and link never change.
create function public.update_income_allocation(p_allocation_id uuid, p_lines jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_alloc public.income_allocations;
  v_amount bigint;
  v_keep_cats uuid[];
  v_del_cat integer;
  v_del_fund integer;
  v_lines jsonb;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_alloc from public.income_allocations where id = p_allocation_id for update;
  if not found or not public.is_wallet_member(v_alloc.wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if not public.can_manage_income_plan(v_alloc.wallet_id, v_alloc.created_by) then raise exception 'not allowed' using errcode = '42501'; end if;
  select amount_minor into v_amount from public.transactions where id = v_alloc.transaction_id for share;
  select coalesce(array_agg(category_id) filter (where category_id is not null), '{}'),
         count(*) filter (where dest_kind = 'category' and category_id is null),
         count(*) filter (where dest_kind = 'fund' and fund_id is null)
    into v_keep_cats, v_del_cat, v_del_fund
    from public.income_allocation_lines where allocation_id = p_allocation_id;
  v_lines := public.income_plan_validate_lines(v_alloc.wallet_id, p_lines, v_keep_cats, v_del_cat, v_del_fund);
  if public.income_plan_total(v_amount, v_lines) > v_amount then
    raise exception 'The plan adds up to more than this income.' using errcode = 'MW015';
  end if;
  delete from public.income_allocation_lines where allocation_id = p_allocation_id;
  perform public.income_allocation_store_lines(p_allocation_id, v_alloc.wallet_id, v_lines);
  update public.income_allocations set updated_at = now() where id = p_allocation_id;
end $$;
revoke execute on function public.update_income_allocation(uuid, jsonb) from public, anon;
grant execute on function public.update_income_allocation(uuid, jsonb) to authenticated;

-- An income that stops being an income loses its allocation (deleting the income cascades by foreign key).
create function public.transactions_drop_income_allocation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.income_allocations where transaction_id = new.id;
  return null;
end $$;
revoke execute on function public.transactions_drop_income_allocation() from public, anon, authenticated;
create trigger transactions_drop_income_allocation after update of type on public.transactions
  for each row when (new.type <> 'income' and old.type is distinct from new.type)
  execute function public.transactions_drop_income_allocation();

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261113000000 plus plans and allocations (created_by NULL, so only the owner manages them). Those of a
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

  update public.income_plans set created_by = null where created_by = v_me;
  update public.income_allocations set created_by = null where created_by = v_me;

  delete from public.wishlist_items where created_by = v_me and wallet_id is null; -- private: deleted
  update public.wishlist_items set created_by = null where created_by = v_me;       -- shared: anonymized

  delete from public.wallet_members where user_id = v_me;
  update public.wallets set created_by = null where created_by = v_me;
  delete from auth.users where id = v_me; -- cascades: profile (and its income declaration), rate events, mutation ledger, own invitations, Auth's sessions/identities
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.delete_my_account(uuid[]) from public, anon;
grant execute on function public.delete_my_account(uuid[]) to authenticated;
