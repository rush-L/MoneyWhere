-- Archived categories and colours (spec section 11.2).
--
--   archived_at  null = active. Archive is a PICKER rule only: nothing here ever refuses a transaction (direct insert,
--                versioned RPC update or outbox replay) because its category is archived, and no existing row changes.
--                A subcategory of an archived parent reads as archived in the app; only the parent's own flag is stored.
--   color        optional palette NAME (not a hex value, so the shades can be tuned later without changing data).
--                Top-level categories only (expense or income): the CHECK refuses a colour on a subcategory.
--
-- Archiving (archived_at null -> not null) is REFUSED with MW004 while the category, or for a top-level category any of
-- its subcategories, is used by
--   (a) a budget for the current month (server date) or a later month, or
--   (b) a recurring rule whose end_date is null or has not passed (paused rules included).
-- Past budgets and ended rules do not block it. Unarchiving is never refused. The refusal names what blocks it in
-- DETAIL ('budget:YYYY-MM-01' or 'rule:<uuid>') so the app can show a message that names the budget month or the rule.
--
-- The timestamp is set by the database (now()) and never rewritten once archived, so a client clock cannot change it.
--
-- Grants: archived_at and color are updatable, color is insertable. archived_at is deliberately NOT insertable (a
-- category is created active). Owner-only write RLS is unchanged; members and former members see the columns through
-- the existing select policy and cannot change them.

alter table public.categories
  add column archived_at timestamptz,
  add column color text,
  add constraint categories_color_palette check (color is null or color in ('blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'grey')),
  add constraint categories_color_top_level check (color is null or parent_id is null);

grant insert (color) on public.categories to authenticated;
grant update (archived_at, color) on public.categories to authenticated;

create function public.categories_guard_archive() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_month date;
  v_rule uuid;
begin
  if new.archived_at is not distinct from old.archived_at then
    return new;
  end if;
  if old.archived_at is not null then
    -- Already archived: unarchiving (null) is always allowed; any other change keeps the original timestamp.
    if new.archived_at is not null then
      new.archived_at := old.archived_at;
    end if;
    return new;
  end if;

  -- Archiving. The category itself and, for a top-level category, its subcategories.
  select b.month into v_month
    from public.budgets b
   where b.category_id in (select c.id from public.categories c where c.id = old.id or c.parent_id = old.id)
     and b.month >= date_trunc('month', current_date)::date
   order by b.month
   limit 1;
  if found then
    raise exception 'category is used by a budget for the current or a later month' using errcode = 'MW004', detail = 'budget:' || v_month::text;
  end if;

  select r.id into v_rule
    from public.recurring_rules r
   where r.category_id in (select c.id from public.categories c where c.id = old.id or c.parent_id = old.id)
     and (r.end_date is null or r.end_date >= current_date)
   order by r.created_at, r.id
   limit 1;
  if found then
    raise exception 'category is used by a recurring rule that has not ended' using errcode = 'MW004', detail = 'rule:' || v_rule::text;
  end if;

  new.archived_at := now();
  return new;
end $$;

revoke execute on function public.categories_guard_archive() from public, anon, authenticated;

create trigger categories_guard_archive before update of archived_at on public.categories
  for each row execute function public.categories_guard_archive();
