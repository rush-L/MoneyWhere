-- Income categories (spec section 11.1). Categories get an immutable `kind` ('expense' | 'income').
--   * Income categories are flat: no parent, and never a parent. A subcategory's kind equals its parent's.
--   * Names are unique per (wallet, kind), case-insensitively: an expense "Other" and an income "Other" may coexist.
--   * Six income defaults are seeded into every new wallet (via seed_default_categories, which create_wallet already
--     calls, so create_wallet itself needs no change) and into every existing wallet below.
--   * Category use is enforced by a TRIGGER on transactions, so it covers every write path: direct INSERT and the
--     UPDATE path inside apply_transaction_mutation (online and offline replay). Errcode MW001.
--       expense  -> category required (existing CHECK) and must be an expense category of the same wallet
--       income   -> category optional; if set it must be an income category of the same wallet
--       transfer -> no category (existing shape CHECK)
--   * Legacy rows: NO backfill and no change to any transaction. The trigger runs only on INSERT and on an UPDATE that
--     changes category_id or type, so an old income row that already points at an expense category stays valid and can
--     still be edited (amount, note, ...) as long as its category/type are untouched. The migration cannot fail on it.
--   * Budgets: top-level EXPENSE categories only.
--   * Grants: `kind` is in the INSERT grant and deliberately NOT in the UPDATE grant (immutable). Owner-only write RLS
--     is unchanged. The column default 'expense' keeps a stale cached client (which sends no kind) creating expense
--     categories, as before.

alter table public.categories
  add column kind text not null default 'expense' check (kind in ('expense', 'income'));

grant insert (kind) on public.categories to authenticated;

-- The old index is a plain unique INDEX (nothing depends on it: the (wallet_id, parent_id) FK uses the
-- unique (wallet_id, id) constraint, and no code uses ON CONFLICT against it), so it can be replaced.
drop index public.categories_wallet_name_key;
create unique index categories_wallet_name_key on public.categories (wallet_id, kind, lower(btrim(name)));

-- Depth rule plus kind rules. parent_id and kind are never updatable, so checking on insert is enough.
create or replace function public.categories_guard_depth() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  p public.categories;
begin
  if new.parent_id is not null then
    select * into p from public.categories where id = new.parent_id;
    if found then
      if p.parent_id is not null then
        raise exception 'subcategories cannot have subcategories' using errcode = 'check_violation';
      end if;
      if p.kind <> new.kind or p.kind = 'income' or new.kind = 'income' then
        raise exception 'income categories cannot have subcategories' using errcode = 'check_violation';
      end if;
    elsif new.kind = 'income' then
      raise exception 'income categories cannot have subcategories' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

-- Budgets: top-level expense categories only.
create or replace function public.budgets_guard_top_level() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.categories where id = new.category_id and parent_id is not null) then
    raise exception 'a budget must use a top-level category' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.categories where id = new.category_id and kind <> 'expense') then
    raise exception 'a budget must use an expense category' using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- Transaction category kind. Named so it fires after transactions_set_owner (which derives wallet_id).
-- A category that is not found in the transaction's wallet is left to the composite FK, as before.
create function public.transactions_validate_category_kind() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_kind text;
begin
  if tg_op = 'UPDATE' and new.category_id is not distinct from old.category_id and new.type is not distinct from old.type then
    return new;  -- untouched category/type: never re-validate history
  end if;
  if new.type = 'transfer' or new.category_id is null then
    return new;  -- the shape / expense-needs-category CHECKs decide these
  end if;
  select kind into v_kind from public.categories where id = new.category_id and wallet_id = new.wallet_id;
  if v_kind is not null and v_kind <> new.type then
    raise exception 'category kind does not match the transaction type' using errcode = 'MW001';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_validate_category_kind() from public, anon, authenticated;

create trigger transactions_validate_category_kind before insert or update of category_id, type on public.transactions
  for each row execute function public.transactions_validate_category_kind();

-- Income starter set. Internal: not callable by clients. Idempotent (a name that already exists is skipped).
create function public.seed_income_categories(p_wallet_id uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.categories (wallet_id, name, kind)
  select p_wallet_id, n, 'income' from unnest(array['Salary', 'Business', 'Freelance', 'Gifts', 'Interest', 'Other']) as n
  on conflict (wallet_id, kind, lower(btrim(name))) do nothing
$$;
revoke execute on function public.seed_income_categories(uuid) from public, anon, authenticated;

create or replace function public.seed_default_categories(p_wallet_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  defaults constant json := '{
    "Food": ["Groceries", "Restaurants", "Coffee"],
    "Transportation": ["Fuel", "Public Transportation", "Ride Sharing"],
    "Bills": ["Electricity", "Water", "Internet", "Phone"],
    "Lifestyle": ["Entertainment", "Shopping", "Hobbies"]
  }';
  parent record;
  pid uuid;
begin
  for parent in select key, value from json_each(defaults) loop
    insert into public.categories (wallet_id, name) values (p_wallet_id, parent.key) returning id into pid;
    insert into public.categories (wallet_id, parent_id, name)
      select p_wallet_id, pid, json_array_elements_text(parent.value);
  end loop;
  perform public.seed_income_categories(p_wallet_id);
end $$;
revoke execute on function public.seed_default_categories(uuid) from public, anon, authenticated;

-- Wallets that already exist get the income starter set only (their expense categories are untouched).
select public.seed_income_categories(id) from public.wallets;
