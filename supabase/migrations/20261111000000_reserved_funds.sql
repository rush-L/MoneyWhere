-- Reserved funds and Available to spend (spec section 12.3).
--
--   reserved_funds         One row per fund: money set aside on ONE asset account of a wallet. It never moves money. Select / insert /
--                          update by any current wallet member; delete only by the creator (while still a member) or the wallet
--                          owner (also for an anonymized creator). Allowed while the wallet is archived, like budgets and wishlist
--                          items (spending from a fund is a transaction write and stays guarded by the archive trigger).
--   reserved_fund_entries  Reserve / release entries of a fund. Select + insert only: there is no update or delete grant, so an
--                          entry can never be edited; it disappears only with its fund or wallet (cascade).
--   transactions           reserved_fund_id, settable only on INSERT, never changed afterwards. Deliberately NOT a foreign key,
--                          like wishlist_item_id: deleting a fund never touches a transaction, and a link whose fund no longer
--                          exists is the representation of "From a deleted fund". Fund ids are server-generated (default
--                          gen_random_uuid(), `id` is in no grant), so a deleted fund's id can never be reused to adopt its
--                          old transactions. apply_transaction_mutation never writes the column (it is not redefined here).
--
-- Error codes (continuing MW001..MW007):
--   MW008  a fund cannot be created, changed or linked as asked: a credit account, an account change (or a change of the account's
--          type to a credit type) while the fund is held / has linked expenses, a link on an income or transfer, a link on an
--          expense whose account is not the fund's account, both a wishlist item and an event on one fund.
--   MW009  a fund-linked expense cannot change its type or account ("This expense was spent from a reserved fund, ...").
--   Also used: 42501 a wishlist item / event / fund of another wallet (or a private item) was referenced,
--              23505 a wishlist item or event already has a fund (unique keys reserved_funds_wishlist_item_key / _event_key),
--              23503 an account that holds a fund is deleted (the composite FK is NO ACTION; the client names the fund).
--
-- Decisions worth knowing:
--   * Account type: a fund needs an asset account (cash, e_wallet, bank). The type of an account that holds a fund cannot be
--     changed to a credit type (accounts_guard_fund_type, MW008); the app locks the type of accounts with transactions anyway.
--   * The account of a fund can change only while no transaction links to it (reserved_funds_validate, MW008). Its entries carry
--     no account, so they move with it.
--   * A wishlist item / event is linked by a plain FK ON DELETE SET NULL on that column only (the wallet column is never touched),
--     UNIQUE per column so an item or event has at most one fund. The wallet match is checked by trigger. When a wishlist item
--     is moved to another wallet or made private its fund link is cleared (wishlist_items_clear_fund_link); events never move.
--   * A linked INSERT whose fund no longer exists is recorded WITHOUT the link, so an offline replay never fails for that.
--     A fund of another wallet is refused (42501).
--   * Locked type / account of a linked expense apply for as long as the link exists, also after the fund was deleted: the link is
--     immutable and the lock follows the link.
--   * The server checks amounts (> 0, safe-integer bound), never balances: balances depend on offline changes it cannot see.

-- ---------------------------------------------------------------------------------------------------------
-- Funds
-- ---------------------------------------------------------------------------------------------------------
create table public.reserved_funds (
  id uuid primary key default gen_random_uuid(), -- server-generated; not in any grant
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  account_id uuid not null, -- an asset account of the wallet (trigger + composite FK)
  name text not null check (char_length(btrim(name)) between 1 and 60),
  target_amount_minor bigint check (target_amount_minor is null or target_amount_minor between 1 and 9007199254740991),
  target_date date,
  wishlist_item_id uuid references public.wishlist_items (id) on delete set null,
  event_id uuid references public.events (id) on delete set null,
  note text check (note is null or char_length(note) <= 500),
  -- Never client-supplied: auth.uid() by trigger. NULL once the creator's account is deleted ("Former member").
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (wishlist_item_id is null or event_id is null),
  constraint reserved_funds_wishlist_item_key unique (wishlist_item_id),
  constraint reserved_funds_event_key unique (event_id),
  unique (wallet_id, id),
  -- NO ACTION like transactions and installment plans: deleting an account that holds a fund is refused, a whole-wallet delete still works.
  foreign key (wallet_id, account_id) references public.accounts (wallet_id, id)
);
create index reserved_funds_wallet_id_idx on public.reserved_funds (wallet_id);
create index reserved_funds_account_id_idx on public.reserved_funds (account_id);
create index reserved_funds_created_by_idx on public.reserved_funds (created_by);

-- Owner, or a member who created the fund. A NULL creator (anonymized) is the owner's alone; always a real boolean.
create function public.can_manage_reserved_fund(p_wallet_id uuid, p_created_by uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_wallet_owner(p_wallet_id)
         or (public.is_wallet_member(p_wallet_id) and p_created_by is not null and p_created_by = auth.uid())
$$;
revoke execute on function public.can_manage_reserved_fund(uuid, uuid) from public, anon;
grant execute on function public.can_manage_reserved_fund(uuid, uuid) to authenticated;

-- Creator and trimmed name.
create function public.reserved_funds_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  end if;
  new.name := btrim(new.name);
  return new;
end $$;
revoke execute on function public.reserved_funds_set_owner() from public, anon, authenticated;

-- Account, links and the account-change rule.
create function public.reserved_funds_validate() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet uuid;
begin
  if tg_op = 'INSERT' or new.account_id is distinct from old.account_id then
    if exists (select 1 from public.accounts where id = new.account_id and type not in ('cash', 'e_wallet', 'bank')) then
      raise exception 'a reserved fund must be held on a cash, e-wallet or bank account' using errcode = 'MW008';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.account_id is distinct from old.account_id
     and exists (select 1 from public.transactions where reserved_fund_id = old.id) then
    raise exception 'the account cannot change while the fund has linked expenses' using errcode = 'MW008';
  end if;
  if new.wishlist_item_id is not null and (tg_op = 'INSERT' or new.wishlist_item_id is distinct from old.wishlist_item_id) then
    select wallet_id into v_wallet from public.wishlist_items where id = new.wishlist_item_id;
    if found and v_wallet is distinct from new.wallet_id then
      raise exception 'the wishlist item belongs to another wallet or is private' using errcode = '42501';
    end if;
  end if;
  if new.event_id is not null and (tg_op = 'INSERT' or new.event_id is distinct from old.event_id) then
    select wallet_id into v_wallet from public.events where id = new.event_id;
    if found and v_wallet is distinct from new.wallet_id then
      raise exception 'the event belongs to another wallet' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.reserved_funds_validate() from public, anon, authenticated;

create trigger reserved_funds_set_owner before insert or update on public.reserved_funds
  for each row execute function public.reserved_funds_set_owner();
create trigger reserved_funds_validate before insert or update on public.reserved_funds
  for each row execute function public.reserved_funds_validate();
create trigger reserved_funds_touch_updated_at before update on public.reserved_funds
  for each row execute function public.touch_updated_at();

alter table public.reserved_funds enable row level security;
revoke all on public.reserved_funds from anon, authenticated;
grant select, delete on public.reserved_funds to authenticated;
grant insert (wallet_id, account_id, name, target_amount_minor, target_date, wishlist_item_id, event_id, note) on public.reserved_funds to authenticated;
-- No wallet_id: a fund never changes wallet.
grant update (account_id, name, target_amount_minor, target_date, wishlist_item_id, event_id, note) on public.reserved_funds to authenticated;

create policy reserved_funds_select on public.reserved_funds for select using (public.is_wallet_member(wallet_id));
create policy reserved_funds_insert on public.reserved_funds for insert with check (created_by = auth.uid() and public.is_wallet_member(wallet_id));
create policy reserved_funds_update on public.reserved_funds for update
  using (public.is_wallet_member(wallet_id)) with check (public.is_wallet_member(wallet_id));
create policy reserved_funds_delete on public.reserved_funds for delete using (public.can_manage_reserved_fund(wallet_id, created_by));

-- A wishlist item that leaves its wallet (moved or made private) can no longer be linked to that wallet's fund.
create function public.wishlist_items_clear_fund_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.reserved_funds set wishlist_item_id = null where wishlist_item_id = new.id and wallet_id is distinct from new.wallet_id;
  return null;
end $$;
revoke execute on function public.wishlist_items_clear_fund_link() from public, anon, authenticated;
create trigger wishlist_items_clear_fund_link after update of wallet_id on public.wishlist_items
  for each row when (new.wallet_id is distinct from old.wallet_id) execute function public.wishlist_items_clear_fund_link();

-- An account that holds a fund keeps an asset type.
create function public.accounts_guard_fund_type() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.type is distinct from old.type and new.type not in ('cash', 'e_wallet', 'bank')
     and exists (select 1 from public.reserved_funds where account_id = old.id) then
    raise exception 'a reserved fund is held on this account: its type cannot become a credit type' using errcode = 'MW008';
  end if;
  return new;
end $$;
revoke execute on function public.accounts_guard_fund_type() from public, anon, authenticated;
create trigger accounts_guard_fund_type before update on public.accounts
  for each row execute function public.accounts_guard_fund_type();

-- ---------------------------------------------------------------------------------------------------------
-- Entries
-- ---------------------------------------------------------------------------------------------------------
create table public.reserved_fund_entries (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null,
  -- Set from the fund by trigger and pinned to it by the composite FK; directly too, so a wallet delete is simple.
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  kind text not null check (kind in ('reserve', 'release')),
  amount_minor bigint not null check (amount_minor between 1 and 9007199254740991),
  entry_date date not null default current_date,
  note text check (note is null or char_length(note) <= 500),
  created_by uuid references auth.users (id), -- auth.uid() by trigger; NULL once that account is deleted
  created_at timestamptz not null default now(),
  foreign key (wallet_id, fund_id) references public.reserved_funds (wallet_id, id) on delete cascade
);
create index reserved_fund_entries_fund_id_idx on public.reserved_fund_entries (fund_id, entry_date);
create index reserved_fund_entries_wallet_id_idx on public.reserved_fund_entries (wallet_id);
create index reserved_fund_entries_created_by_idx on public.reserved_fund_entries (created_by);

create function public.reserved_fund_entries_set_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.created_by := auth.uid();
  if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  new.wallet_id := (select wallet_id from public.reserved_funds where id = new.fund_id); -- NULL for an unknown fund: NOT NULL refuses it
  return new;
end $$;
revoke execute on function public.reserved_fund_entries_set_owner() from public, anon, authenticated;
create trigger reserved_fund_entries_set_owner before insert on public.reserved_fund_entries
  for each row execute function public.reserved_fund_entries_set_owner();

alter table public.reserved_fund_entries enable row level security;
revoke all on public.reserved_fund_entries from anon, authenticated;
grant select on public.reserved_fund_entries to authenticated;
grant insert (fund_id, kind, amount_minor, entry_date, note) on public.reserved_fund_entries to authenticated; -- no update / delete grant: entries are never edited
create policy reserved_fund_entries_select on public.reserved_fund_entries for select using (public.is_wallet_member(wallet_id));
create policy reserved_fund_entries_insert on public.reserved_fund_entries for insert with check (created_by = auth.uid() and public.is_wallet_member(wallet_id));

-- ---------------------------------------------------------------------------------------------------------
-- Transactions: the link
-- ---------------------------------------------------------------------------------------------------------
alter table public.transactions add column reserved_fund_id uuid; -- no foreign key, on purpose (see the header)
create index transactions_reserved_fund_id_idx on public.transactions (reserved_fund_id) where reserved_fund_id is not null;

-- INSERT only. There is deliberately no UPDATE grant (and apply_transaction_mutation never writes this column).
grant insert (reserved_fund_id) on public.transactions to authenticated;

-- Insert-time validation. Named to sort after transactions_set_owner (which derives wallet_id).
--   fund deleted meanwhile -> recorded without a link (offline replay must not fail for this)
--   fund of another wallet -> refused; income / transfer / another account than the fund's -> refused
create function public.transactions_validate_reserved_fund_link() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_fund public.reserved_funds;
  v_wallet uuid;
begin
  if new.reserved_fund_id is null then return new; end if;
  select * into v_fund from public.reserved_funds where id = new.reserved_fund_id;
  if not found then
    new.reserved_fund_id := null;
    return new;
  end if;
  v_wallet := coalesce(new.wallet_id, (select wallet_id from public.accounts where id = new.account_id));
  if v_fund.wallet_id is distinct from v_wallet then
    raise exception 'reserved fund belongs to another wallet' using errcode = '42501';
  end if;
  if new.type <> 'expense' then
    raise exception 'only an expense can be linked to a reserved fund' using errcode = 'MW008';
  end if;
  if new.account_id is distinct from v_fund.account_id then
    raise exception 'the expense must be on the fund''s account' using errcode = 'MW008';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_validate_reserved_fund_link() from public, anon, authenticated;
create trigger transactions_validate_reserved_fund_link before insert on public.transactions
  for each row execute function public.transactions_validate_reserved_fund_link();

-- The links never change (recurring, wishlist and installment rules from 20261104000000 kept as is). New: the fund link, and the
-- type and account of a fund-linked expense (MW009).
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
  if new.installment_number is distinct from old.installment_number
     or (new.installment_plan_id is distinct from old.installment_plan_id and new.installment_plan_id is not null) then
    raise exception 'the installment link of a transaction cannot be changed' using errcode = '42501';
  end if;
  if new.reserved_fund_id is distinct from old.reserved_fund_id then
    raise exception 'the reserved-fund link of a transaction cannot be changed' using errcode = '42501';
  end if;
  if old.reserved_fund_id is not null and (new.type is distinct from old.type or new.account_id is distinct from old.account_id) then
    raise exception 'this expense was spent from a reserved fund: its account and type cannot change' using errcode = 'MW009';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261104000000 plus funds. Funds and entries in a surviving wallet are anonymized (created_by NULL, so only the
-- owner deletes the fund). Those of a sole-owner wallet go with the wallet (cascade). Everything else is copied unchanged.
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

  update public.installment_plans set created_by = null where created_by = v_me;

  update public.reserved_funds set created_by = null where created_by = v_me;
  update public.reserved_fund_entries set created_by = null where created_by = v_me;

  delete from public.wishlist_items where created_by = v_me and wallet_id is null; -- private: deleted
  update public.wishlist_items set created_by = null where created_by = v_me;       -- shared: anonymized

  delete from public.wallet_members where user_id = v_me;
  update public.wallets set created_by = null where created_by = v_me;
  delete from auth.users where id = v_me; -- cascades: profile (and its income declaration), rate events, mutation ledger, own invitations, Auth's sessions/identities
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.delete_my_account(uuid[]) from public, anon;
grant execute on function public.delete_my_account(uuid[]) to authenticated;
