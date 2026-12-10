-- Wishlist links and price history (spec section 9.4).
--
--   wishlist_items.link     One optional web address per item. An item field like the note: whoever may edit the item may set,
--                           change or clear it (same update policy and grant). Only http(s), no whitespace, at most 2,000
--                           characters, so a javascript:/data: address can never be stored and rendered as a link.
--   wishlist_price_checks   Prices someone saw for an item, logged by hand. Never change the target, a transaction, Funded or
--                           the status.
--                             select / insert  anyone who can see the item (the item's own visibility rule: the creator for
--                                              a private item, any current member for a wallet item, archived wallet too)
--                             update           none (an entry is deleted and logged again)
--                             delete           the person who logged it while they can see the item, or whoever may delete
--                                              the item (can_manage_wishlist_item: its creator while a member, or the owner)
--                           Entries belong to the item: they follow a move or unassign (visibility is always the item's) and
--                           are deleted with it (on delete cascade, also through the wallet). created_by is ON DELETE SET NULL,
--                           so a deleted account leaves its entries on wallet items anonymized ("Former member") without
--                           changing delete_my_account; its private items, and their entries, are already deleted there.

-- ---------------------------------------------------------------------------------------------------------
-- Link
-- ---------------------------------------------------------------------------------------------------------
alter table public.wishlist_items
  add column link text check (link is null or (char_length(link) <= 2000 and link ~* '^https?://[^[:space:]]+$'));
grant insert (link), update (link) on public.wishlist_items to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Price history
-- ---------------------------------------------------------------------------------------------------------
create table public.wishlist_price_checks (
  id uuid primary key default gen_random_uuid(), -- server-generated; not in the insert grant
  item_id uuid not null references public.wishlist_items (id) on delete cascade,
  -- Never client-supplied: auth.uid() by trigger. NULL once the person deleted their account.
  created_by uuid references auth.users (id) on delete set null,
  price_minor bigint not null check (price_minor between 1 and 9007199254740991),
  seen_on date not null,
  note text check (note is null or char_length(note) between 1 and 80),
  created_at timestamptz not null default now()
);
create index wishlist_price_checks_item_id_idx on public.wishlist_price_checks (item_id);
create index wishlist_price_checks_created_by_idx on public.wishlist_price_checks (created_by);

-- The item's own visibility rule (same as the wishlist_items select policy), evaluated without the caller's RLS.
create function public.can_see_wishlist_item(p_item_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (i.wallet_id is null and i.created_by is not null and i.created_by = auth.uid())
        or (i.wallet_id is not null and public.is_wallet_member(i.wallet_id))
    from public.wishlist_items i where i.id = p_item_id), false)
$$;
revoke execute on function public.can_see_wishlist_item(uuid) from public, anon;
grant execute on function public.can_see_wishlist_item(uuid) to authenticated;

-- Whoever may delete the item (creator while a member, or the wallet owner; the creator for a private item).
create function public.can_manage_wishlist_item_id(p_item_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select public.can_manage_wishlist_item(i.wallet_id, i.created_by) from public.wishlist_items i where i.id = p_item_id), false)
$$;
revoke execute on function public.can_manage_wishlist_item_id(uuid) from public, anon;
grant execute on function public.can_manage_wishlist_item_id(uuid) to authenticated;

-- Creator, trimmed note (empty = none), and a seen date that is not in the future (one day of slack for time zones: "today"
-- is the device's local date, the UI keeps it to today or earlier).
create function public.wishlist_price_checks_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.created_by := auth.uid();
  if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  new.note := nullif(btrim(new.note), '');
  if new.seen_on > current_date + 1 then
    raise exception 'the date seen cannot be in the future' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke execute on function public.wishlist_price_checks_set_owner() from public, anon, authenticated;
create trigger wishlist_price_checks_set_owner before insert on public.wishlist_price_checks
  for each row execute function public.wishlist_price_checks_set_owner();

alter table public.wishlist_price_checks enable row level security;
revoke all on public.wishlist_price_checks from anon, authenticated;
grant select, delete on public.wishlist_price_checks to authenticated;
grant insert (item_id, price_minor, seen_on, note) on public.wishlist_price_checks to authenticated;

create policy wishlist_price_checks_select on public.wishlist_price_checks for select
  using (public.can_see_wishlist_item(item_id));
create policy wishlist_price_checks_insert on public.wishlist_price_checks for insert
  with check (created_by = auth.uid() and public.can_see_wishlist_item(item_id));
create policy wishlist_price_checks_delete on public.wishlist_price_checks for delete
  using (public.can_see_wishlist_item(item_id)
         and ((created_by is not null and created_by = auth.uid()) or public.can_manage_wishlist_item_id(item_id)));
