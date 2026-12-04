-- Credit cards and loans (spec section 7.1): optional credit limit and due day on accounts.
--
--   credit_limit_minor  Credit Card only; greater than zero; safe-integer range like every other amount.
--   due_day             Credit Card and Loan; day of the month, 1 to 31.
--
-- Both are advisory display details. They are NOT part of the history lock (accounts_guard_history only guards type
-- and opening balance), so the owner can change them at any time, also after the account has transactions. The existing
-- owner-only insert/update policies keep gating who can write them. Existing rows default to NULL.
--
-- An asset account never has them (CHECKs). A type change to an asset type (only possible before history) clears both
-- in a BEFORE UPDATE trigger, so the CHECK never refuses that edit. A type change from card to loan clears the limit.

alter table public.accounts
  add column credit_limit_minor bigint
    check (credit_limit_minor is null or credit_limit_minor between 1 and 9007199254740991),
  add column due_day smallint
    check (due_day is null or due_day between 1 and 31),
  add constraint accounts_credit_limit_card_only check (credit_limit_minor is null or type = 'credit_card'),
  add constraint accounts_due_day_credit_only check (due_day is null or type in ('credit_card', 'loan'));

create function public.accounts_clear_credit_details() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.type is distinct from old.type then
    if new.type <> 'credit_card' then new.credit_limit_minor := null; end if;
    if new.type not in ('credit_card', 'loan') then new.due_day := null; end if;
  end if;
  return new;
end $$;
revoke execute on function public.accounts_clear_credit_details() from public, anon, authenticated;

create trigger accounts_clear_credit_details before update on public.accounts
  for each row execute function public.accounts_clear_credit_details();

-- Column grants: the same pattern as the other editable fields.
grant insert (credit_limit_minor, due_day) on public.accounts to authenticated;
grant update (credit_limit_minor, due_day) on public.accounts to authenticated;

-- account_summaries returns the two new columns at the end, so one call still loads everything the Accounts page,
-- the Dashboard and the offline snapshot need. A changed return type needs drop + create; the body, the SECURITY
-- INVOKER setting and the grants are otherwise identical to 20261013000000.
drop function public.account_summaries(uuid);
create function public.account_summaries(p_wallet_id uuid)
returns table (
  account_id uuid,
  wallet_id uuid,
  account_name text,
  account_type text,
  holder text,
  currency text,
  opening_balance_minor bigint,
  current_balance_minor bigint,
  has_transactions boolean,
  credit_limit_minor bigint,
  due_day smallint
)
language sql stable security invoker set search_path = '' as $$
  select a.id, a.wallet_id, a.name, a.type, a.holder, a.currency, a.opening_balance_minor,
         (a.opening_balance_minor + coalesce(sum(
            case
              when t.type = 'income'   and t.account_id = a.id then t.amount_minor
              when t.type = 'expense'  and t.account_id = a.id then -t.amount_minor
              when t.type = 'transfer' and t.account_id = a.id then -t.amount_minor
              when t.type = 'transfer' and t.destination_account_id = a.id then t.amount_minor
              else 0
            end), 0))::bigint,
         count(t.id) > 0,
         a.credit_limit_minor, a.due_day
  from public.accounts a
  left join public.transactions t
    on t.wallet_id = a.wallet_id and (t.account_id = a.id or t.destination_account_id = a.id)
  where a.wallet_id = p_wallet_id
  group by a.id
  order by a.created_at, a.id
$$;
revoke execute on function public.account_summaries(uuid) from public, anon;
grant execute on function public.account_summaries(uuid) to authenticated;
