-- Wishlist (spec section 9.4).
--
--   wishlist_items   An item WITHOUT a wallet is private: only its creator can see, edit or delete it. An item WITH a wallet
--                    is shared with it: select / insert / update by any current member; delete, unassign and move only by
--                    the creator (while still a member) or the wallet owner (also for an anonymized creator). Allowed while
--                    the wallet is archived, like budgets (the money movements are transaction writes and stay guarded).
--   transactions     wishlist_item_id, settable only on INSERT, never changed afterwards. It is deliberately NOT a foreign
--                    key: deleting an item never touches a transaction, and a link whose item no longer exists is the
--                    representation of "From a deleted wishlist item". Item ids are SERVER-generated (default
--                    gen_random_uuid(), `id` is not in the insert grant), so a deleted item's id can never be reused to adopt
--                    its old transactions.
--   profiles         net_monthly_income_minor and work_hours_per_week: the private money-time declaration. profiles stays
--                    readable and writable by its owner only; no co-member function returns the new columns.
--
-- Error codes: MW001 category is not an expense category (same code as the transaction category rule),
--              MW005 the wallet or funding account of an item cannot change once it has linked transactions.
--
-- Decisions worth knowing:
--   * unassign_wishlist_item(id): the owner cannot unassign another member's item with a plain UPDATE (Postgres applies the select
--     policy to the new, private row), so unassigning goes through this function; the guard trigger still decides who may.
--   * Funding account and category deletion: the composite FKs are ON DELETE SET NULL on their own column only, so the
--     wallet column is never touched. A funding account with linked transfers cannot be deleted anyway (it has transactions).
--   * Moving or unassigning is refused with MW005 while linked transactions exist (a SET NULL of the funding account by the
--     account's deletion, which only happens without linked transfers, or by a whole-wallet delete, is not a change).
--   * One purchase per item: a unique partial index on the expense rows. The client maps the unique violation to BLOCKED.
--   * An insert whose item does not exist (deleted meanwhile) is recorded WITHOUT the link, so an offline replay never fails
--     for that. An item that is private, or in another wallet, is refused.

-- ---------------------------------------------------------------------------------------------------------
-- Profiles: the private income declaration
-- ---------------------------------------------------------------------------------------------------------
alter table public.profiles
  add column net_monthly_income_minor bigint check (net_monthly_income_minor is null or net_monthly_income_minor between 1 and 9007199254740991),
  add column work_hours_per_week smallint check (work_hours_per_week is null or work_hours_per_week between 1 and 80);
grant update (net_monthly_income_minor, work_hours_per_week) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Items
-- ---------------------------------------------------------------------------------------------------------
create table public.wishlist_items (
  id uuid primary key default gen_random_uuid(), -- server-generated; not in any grant
  wallet_id uuid references public.wallets (id) on delete cascade, -- null = private to the creator
  -- Never client-supplied: auth.uid() by trigger. NULL once the creator's account is deleted ("Former member").
  created_by uuid references auth.users (id),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  target_minor bigint not null check (target_minor between 1 and 9007199254740991),
  funding_account_id uuid,
  category_id uuid,
  target_date date,
  wait_until date,
  note text check (note is null or char_length(note) <= 500),
  decision text not null default 'planned' check (decision in ('waiting', 'planned', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (funding_account_id is null or wallet_id is not null),
  check (category_id is null or wallet_id is not null),
  foreign key (wallet_id, funding_account_id) references public.accounts (wallet_id, id) on delete set null (funding_account_id),
  foreign key (wallet_id, category_id) references public.categories (wallet_id, id) on delete set null (category_id)
);
create index wishlist_items_wallet_id_idx on public.wishlist_items (wallet_id);
create index wishlist_items_created_by_idx on public.wishlist_items (created_by);
create index wishlist_items_funding_account_id_idx on public.wishlist_items (funding_account_id);
create index wishlist_items_category_id_idx on public.wishlist_items (category_id);

-- Owner or a member who created the item; a private item is its creator's alone. Always a real boolean.
create function public.can_manage_wishlist_item(p_wallet_id uuid, p_created_by uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when p_wallet_id is null then p_created_by is not null and p_created_by = auth.uid()
    else public.is_wallet_owner(p_wallet_id)
         or (public.is_wallet_member(p_wallet_id) and p_created_by is not null and p_created_by = auth.uid())
  end
$$;
revoke execute on function public.can_manage_wishlist_item(uuid, uuid) from public, anon;
grant execute on function public.can_manage_wishlist_item(uuid, uuid) to authenticated;

-- Creator and trimmed name.
create function public.wishlist_items_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  end if;
  new.name := btrim(new.name);
  return new;
end $$;
revoke execute on function public.wishlist_items_set_owner() from public, anon, authenticated;

-- The funding account is an asset account, the category an expense category (the composite FKs already pin both to the wallet).
create function public.wishlist_items_validate() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.funding_account_id is not null
     and (tg_op = 'INSERT' or new.funding_account_id is distinct from old.funding_account_id)
     and exists (select 1 from public.accounts where id = new.funding_account_id and type not in ('cash', 'e_wallet', 'bank')) then
    raise exception 'the funding account must be a cash, e-wallet or bank account' using errcode = 'check_violation';
  end if;
  if new.category_id is not null
     and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id)
     and exists (select 1 from public.categories where id = new.category_id and kind <> 'expense') then
    raise exception 'the category must be an expense category' using errcode = 'MW001';
  end if;
  return new;
end $$;
revoke execute on function public.wishlist_items_validate() from public, anon, authenticated;

-- Moving / unassigning and the funding account.
create function public.wishlist_items_guard_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.wallet_id is distinct from old.wallet_id then
    if not public.can_manage_wishlist_item(old.wallet_id, old.created_by) then
      raise exception 'only the creator or the wallet owner can move this item' using errcode = '42501';
    end if;
    if new.wallet_id is null and new.created_by is null then
      raise exception 'an item without a creator cannot become private' using errcode = '42501';
    end if;
    if exists (select 1 from public.transactions where wishlist_item_id = old.id) then
      raise exception 'the wallet cannot change once the item has linked transactions' using errcode = 'MW005';
    end if;
  end if;
  if new.funding_account_id is distinct from old.funding_account_id
     and not (new.funding_account_id is null and not exists (select 1 from public.accounts where id = old.funding_account_id))
     and exists (select 1 from public.transactions where wishlist_item_id = old.id) then
    raise exception 'the funding account cannot change once the item has linked transactions' using errcode = 'MW005';
  end if;
  return new;
end $$;
revoke execute on function public.wishlist_items_guard_update() from public, anon, authenticated;

create trigger wishlist_items_set_owner before insert or update on public.wishlist_items
  for each row execute function public.wishlist_items_set_owner();
create trigger wishlist_items_validate before insert or update on public.wishlist_items
  for each row execute function public.wishlist_items_validate();
create trigger wishlist_items_guard_update before update on public.wishlist_items
  for each row execute function public.wishlist_items_guard_update();
create trigger wishlist_items_touch_updated_at before update on public.wishlist_items
  for each row execute function public.touch_updated_at();

alter table public.wishlist_items enable row level security;
revoke all on public.wishlist_items from anon, authenticated;
grant select, delete on public.wishlist_items to authenticated;
grant insert (wallet_id, name, target_minor, funding_account_id, category_id, target_date, wait_until, note, decision) on public.wishlist_items to authenticated;
grant update (wallet_id, name, target_minor, funding_account_id, category_id, target_date, wait_until, note, decision) on public.wishlist_items to authenticated;

create policy wishlist_items_select on public.wishlist_items for select using (
  (wallet_id is null and created_by = auth.uid()) or (wallet_id is not null and public.is_wallet_member(wallet_id)));
create policy wishlist_items_insert on public.wishlist_items for insert with check (
  created_by = auth.uid() and (wallet_id is null or public.is_wallet_member(wallet_id)));
-- The new row must be private (the trigger limits who may unassign and refuses an orphan) or in a wallet the caller belongs to.
create policy wishlist_items_update on public.wishlist_items for update
  using ((wallet_id is null and created_by = auth.uid()) or (wallet_id is not null and public.is_wallet_member(wallet_id)))
  with check (wallet_id is null or public.is_wallet_member(wallet_id));
create policy wishlist_items_delete on public.wishlist_items for delete
  using (public.can_manage_wishlist_item(wallet_id, created_by));

-- Unassign (wallet -> private). A plain UPDATE would fail for the owner unassigning ANOTHER member's item, because Postgres
-- also applies the select policy to the new row and a private item is visible to its creator only. So the owner (or the
-- creator) goes through this function. The guard trigger still decides who may and refuses it while transactions are linked;
-- the item returns to its creator as a private item, without funding account or category (both need a wallet).
create function public.unassign_wishlist_item(p_item_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select wallet_id into v_wallet from public.wishlist_items where id = p_item_id;
  if v_wallet is null or not public.is_wallet_member(v_wallet) then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.wishlist_items set wallet_id = null, funding_account_id = null, category_id = null where id = p_item_id;
end $$;
revoke execute on function public.unassign_wishlist_item(uuid) from public, anon;
grant execute on function public.unassign_wishlist_item(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Transactions: the link
-- ---------------------------------------------------------------------------------------------------------
alter table public.transactions add column wishlist_item_id uuid; -- no foreign key, on purpose (see the header)
create index transactions_wishlist_item_id_idx on public.transactions (wishlist_item_id) where wishlist_item_id is not null;
-- At most one purchase (expense) per item.
create unique index transactions_wishlist_purchase_key on public.transactions (wishlist_item_id) where type = 'expense' and wishlist_item_id is not null;

-- INSERT only. There is deliberately no UPDATE grant (and apply_transaction_mutation never writes this column).
grant insert (wishlist_item_id) on public.transactions to authenticated;

-- Insert-time validation. Named to sort after transactions_set_owner (which derives wallet_id).
--   item deleted meanwhile -> recorded without a link (offline replay must not fail for this)
--   private item / item of another wallet -> refused
--   income -> refused; transfer -> the funding account must be its destination (fund) or source (withdraw); expense = the purchase
create function public.transactions_validate_wishlist_link() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_item public.wishlist_items;
  v_wallet uuid;
begin
  if new.wishlist_item_id is null then return new; end if;
  select * into v_item from public.wishlist_items where id = new.wishlist_item_id;
  if not found then
    new.wishlist_item_id := null;
    return new;
  end if;
  v_wallet := coalesce(new.wallet_id, (select wallet_id from public.accounts where id = new.account_id));
  if v_item.wallet_id is null or v_item.wallet_id is distinct from v_wallet then
    raise exception 'wishlist item belongs to another wallet or has none' using errcode = '42501';
  end if;
  if new.type = 'income' then
    raise exception 'an income cannot be linked to a wishlist item' using errcode = 'check_violation';
  end if;
  if new.type = 'transfer'
     and (v_item.funding_account_id is null
          or v_item.funding_account_id not in (new.account_id, new.destination_account_id)) then
    raise exception 'a linked transfer must move money into or out of the funding account' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_validate_wishlist_link() from public, anon, authenticated;
create trigger transactions_validate_wishlist_link before insert on public.transactions
  for each row execute function public.transactions_validate_wishlist_link();

-- The link never changes (recurring link rule from 20261031000000 kept as is).
create or replace function public.transactions_link_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.occurrence_date is distinct from old.occurrence_date
     or (new.recurring_rule_id is distinct from old.recurring_rule_id and new.recurring_rule_id is not null) then
    raise exception 'the recurring link of a transaction cannot be changed' using errcode = '42501';
  end if;
  if new.wishlist_item_id is distinct from old.wishlist_item_id then
    raise exception 'the wishlist link of a transaction cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261031000000 plus items. The user's private items are deleted; items in a surviving wallet are
-- anonymized (created_by NULL). Items of a sole-owner wallet go with the wallet (cascade). Everything else is unchanged.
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

  update public.recurring_rules set
    created_by = case when created_by = v_me then null else created_by end,
    paid_by_user_id = case when paid_by_user_id = v_me then null else paid_by_user_id end
  where created_by = v_me or paid_by_user_id = v_me;
  update public.recurring_skips set created_by = null where created_by = v_me;

  delete from public.wishlist_items where created_by = v_me and wallet_id is null; -- private: deleted
  update public.wishlist_items set created_by = null where created_by = v_me;       -- shared: anonymized

  delete from public.wallet_members where user_id = v_me;
  update public.wallets set created_by = null where created_by = v_me;
  delete from auth.users where id = v_me; -- cascades: profile (and its income declaration), rate events, mutation ledger, own invitations, Auth's sessions/identities
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.delete_my_account(uuid[]) from public, anon;
grant execute on function public.delete_my_account(uuid[]) to authenticated;
