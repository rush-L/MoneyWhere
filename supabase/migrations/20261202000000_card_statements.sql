-- Card statements, minimum payment and interest (spec section 7.2). The database stores only what a person chose: the card's
-- terms, the "Not charged" marks, and the link on a confirmed interest expense. Statements, minimums and interest are computed
-- on the device and never stored, and nothing is ever posted by the database.
--
--   card_terms              one row per Credit Card. select: any member. insert / update / delete: the wallet owner (like every
--                           other account field). Needs the account to be a Credit Card with a due day (MWC01). A type change
--                           away from Credit Card removes the row; clearing the due day while it exists is refused (MWC01).
--   card_interest_skips     "Not charged" per (card, statement date). select / insert / delete: any member. Refused while the
--                           wallet is archived (MW002) and, for an insert, when an interest expense is linked (MWC02).
--   transactions            interest_statement_date: settable only on INSERT, only on an expense whose account is a Credit Card
--                           with card terms (MWC01); unique (account_id, interest_statement_date). The link never changes, and
--                           the account and type of a linked expense never change (MWC03).
--
-- Decisions worth knowing:
--   * Terms live in their own table, so accounts / account_summaries are untouched (other features recreate those).
--   * The link immutability is a SEPARATE trigger function (transactions_interest_link_immutable), so a later
--     `create or replace` of transactions_link_immutable by another feature cannot drop it.
--   * created_by on skips is ON DELETE SET NULL, so account deletion needs no change.
--   * A confirmation removes a "Not charged" mark of the same charge in the same transaction (a charge is never both). Both
--     paths take the same per-charge advisory lock, so a concurrent mark and confirm cannot both succeed.
--   * apply_transaction_mutation is unchanged: its column whitelist never writes interest_statement_date.

-- ---------------------------------------------------------------------------------------------------------
-- Card terms
-- ---------------------------------------------------------------------------------------------------------
create table public.card_terms (
  account_id uuid primary key references public.accounts (id) on delete cascade,
  -- Never client-supplied: set from the account by trigger.
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  statement_day smallint not null check (statement_day between 1 and 31),
  track_from date not null check (track_from >= date '2000-01-01'),
  rate_bps integer check (rate_bps is null or rate_bps between 1 and 1000),
  min_pct_bps integer check (min_pct_bps is null or min_pct_bps between 1 and 10000),
  min_amount_minor bigint check (min_amount_minor is null or min_amount_minor between 0 and 9007199254740991),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index card_terms_wallet_id_idx on public.card_terms (wallet_id);

create function public.card_terms_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_acc public.accounts;
begin
  if tg_op = 'UPDATE' and new.account_id is distinct from old.account_id then
    raise exception 'the account of card terms cannot change' using errcode = '42501';
  end if;
  select * into v_acc from public.accounts where id = new.account_id;
  if not found then return new; end if; -- unknown account: the FK decides
  new.wallet_id := v_acc.wallet_id;
  -- A non-owner gets only the RLS refusal, never a state-dependent error.
  if not public.is_wallet_owner(v_acc.wallet_id) then return new; end if;
  if v_acc.type <> 'credit_card' or v_acc.due_day is null then
    raise exception 'card terms need a Credit Card with a due day' using errcode = 'MWC01';
  end if;
  return new;
end $$;
revoke execute on function public.card_terms_guard() from public, anon, authenticated;
create trigger card_terms_guard before insert or update on public.card_terms
  for each row execute function public.card_terms_guard();
create trigger card_terms_touch_updated_at before update on public.card_terms
  for each row execute function public.touch_updated_at();

alter table public.card_terms enable row level security;
revoke all on public.card_terms from anon, authenticated;
grant select, delete on public.card_terms to authenticated;
grant insert (account_id, statement_day, track_from, rate_bps, min_pct_bps, min_amount_minor) on public.card_terms to authenticated;
grant update (statement_day, track_from, rate_bps, min_pct_bps, min_amount_minor) on public.card_terms to authenticated;

create policy card_terms_select_member on public.card_terms for select using (public.is_wallet_member(wallet_id));
create policy card_terms_insert_owner on public.card_terms for insert with check (public.is_wallet_owner(wallet_id));
create policy card_terms_update_owner on public.card_terms for update
  using (public.is_wallet_owner(wallet_id)) with check (public.is_wallet_owner(wallet_id));
create policy card_terms_delete_owner on public.card_terms for delete using (public.is_wallet_owner(wallet_id));

-- Accounts: a type change away from Credit Card removes the terms; the due day cannot be cleared while terms exist.
-- Named to sort after accounts_clear_credit_details (which clears due_day on a type change to an asset type).
create function public.accounts_guard_card_terms() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.card_terms where account_id = new.id) then return new; end if;
  if new.type <> 'credit_card' then
    delete from public.card_terms where account_id = new.id;
  elsif new.due_day is null then
    raise exception 'remove the card terms before clearing the due day' using errcode = 'MWC01';
  end if;
  return new;
end $$;
revoke execute on function public.accounts_guard_card_terms() from public, anon, authenticated;
create trigger accounts_guard_card_terms before update on public.accounts
  for each row execute function public.accounts_guard_card_terms();

-- ---------------------------------------------------------------------------------------------------------
-- "Not charged"
-- ---------------------------------------------------------------------------------------------------------
create table public.card_interest_skips (
  account_id uuid not null references public.accounts (id) on delete cascade,
  statement_date date not null,
  -- Never client-supplied: both come from the account / auth.uid() by trigger.
  wallet_id uuid not null references public.wallets (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (account_id, statement_date)
);
create index card_interest_skips_wallet_id_idx on public.card_interest_skips (wallet_id);

-- One lock per charge, shared by "Not charged" and confirm, held to the end of the transaction.
create function public.card_interest_lock(p_account_id uuid, p_date date) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('card-interest:' || p_account_id::text || ':' || p_date::text, 0))
$$;
revoke execute on function public.card_interest_lock(uuid, date) from public, anon, authenticated;

create function public.card_interest_skips_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    select wallet_id into new.wallet_id from public.accounts where id = new.account_id;
    new.created_by := auth.uid();
    if new.created_by is null then raise exception 'not authenticated' using errcode = '28000'; end if;
    if new.wallet_id is null or not public.is_wallet_member(new.wallet_id) then return new; end if;
    perform public.card_interest_lock(new.account_id, new.statement_date);
    perform public.assert_wallet_writable(new.wallet_id);
    if exists (select 1 from public.transactions where account_id = new.account_id and interest_statement_date = new.statement_date) then
      raise exception 'interest charge already recorded' using errcode = 'MWC02';
    end if;
    return new;
  end if;
  -- DELETE (Undo). Cascades from deleting the account or the wallet must keep working in an archived wallet.
  if exists (select 1 from public.accounts where id = old.account_id)
     and exists (select 1 from public.wallets where id = old.wallet_id) then
    perform public.assert_wallet_writable(old.wallet_id);
  end if;
  return old;
end $$;
revoke execute on function public.card_interest_skips_guard() from public, anon, authenticated;
create trigger card_interest_skips_guard before insert or delete on public.card_interest_skips
  for each row execute function public.card_interest_skips_guard();

alter table public.card_interest_skips enable row level security;
revoke all on public.card_interest_skips from anon, authenticated;
grant select, delete on public.card_interest_skips to authenticated;
grant insert (account_id, statement_date) on public.card_interest_skips to authenticated;

create policy card_interest_skips_select_member on public.card_interest_skips for select using (public.is_wallet_member(wallet_id));
create policy card_interest_skips_insert_member on public.card_interest_skips for insert
  with check (public.is_wallet_member(wallet_id) and created_by = auth.uid());
create policy card_interest_skips_delete_member on public.card_interest_skips for delete using (public.is_wallet_member(wallet_id));

-- ---------------------------------------------------------------------------------------------------------
-- Transactions: the link
-- ---------------------------------------------------------------------------------------------------------
alter table public.transactions add column interest_statement_date date;
-- At most one interest expense per card and statement (NULL dates never collide).
alter table public.transactions add constraint transactions_card_interest_key unique (account_id, interest_statement_date);

-- INSERT only. There is deliberately no UPDATE grant (and apply_transaction_mutation never writes this column).
grant insert (interest_statement_date) on public.transactions to authenticated;

create function public.transactions_validate_interest_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.interest_statement_date is null then return new; end if;
  -- A same-id replay (lost response) must reach the primary key and be recognised as already applied, even if the terms
  -- were removed since; the row itself was validated when it was first inserted.
  if exists (select 1 from public.transactions where id = new.id) then return new; end if;
  if new.type <> 'expense' then
    raise exception 'an interest charge must be an expense' using errcode = 'check_violation';
  end if;
  if not exists (
    select 1 from public.accounts a join public.card_terms c on c.account_id = a.id
    where a.id = new.account_id and a.type = 'credit_card'
  ) then
    raise exception 'this card no longer has card terms' using errcode = 'MWC01';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_validate_interest_link() from public, anon, authenticated;
create trigger transactions_validate_interest_link before insert on public.transactions
  for each row execute function public.transactions_validate_interest_link();

create function public.transactions_interest_link_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.interest_statement_date is distinct from old.interest_statement_date then
    raise exception 'the interest link of a transaction cannot be changed' using errcode = '42501';
  end if;
  if old.interest_statement_date is not null and (new.type is distinct from old.type or new.account_id is distinct from old.account_id) then
    raise exception 'this expense is an interest charge: its account and type cannot change' using errcode = 'MWC03';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_interest_link_immutable() from public, anon, authenticated;
create trigger transactions_interest_link_immutable before update on public.transactions
  for each row execute function public.transactions_interest_link_immutable();

-- A confirmation wins over a "Not charged" mark of the same charge (never both). Same lock as the skip trigger.
create function public.transactions_after_interest_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.interest_statement_date is not null then
    perform public.card_interest_lock(new.account_id, new.interest_statement_date);
    delete from public.card_interest_skips where account_id = new.account_id and statement_date = new.interest_statement_date;
  end if;
  return null;
end $$;
revoke execute on function public.transactions_after_interest_insert() from public, anon, authenticated;
create trigger transactions_after_interest_insert after insert on public.transactions
  for each row execute function public.transactions_after_interest_insert();
