-- Split template on recurring rules (spec sections 9.3, 9.6, 14 and 17.2). An EXPENSE rule can carry the split its confirmations
-- start from: a method (equal / exact / percentage) and a fixed list of participants, stored exactly like a split of the rule's amount,
-- {method, shares: [{user_id, amount_minor, percentage_bp}]}, the same document a transaction CREATE carries in split_input.
--
--   recurring_rules.split_template   jsonb, NULL = no template. Settable by whoever may update the rule (the existing RLS decides).
--                                    Existing rules keep NULL: nothing is backfilled and nobody is added automatically.
--
-- Rules (BEFORE INSERT OR UPDATE trigger, which fires after recurring_rules_set_owner derives wallet_id):
--   * Only an expense can carry a template. An INSERT of an income or transfer with one is refused (MW013, like a split on a
--     non-expense transaction). Changing an existing rule's type away from expense CLEARS the template instead of failing.
--   * On INSERT, or on UPDATE when the template changed (compared in canonical form) or the amount changed while one is present,
--     it is validated with split_validate against the rule's amount, participants must be CURRENT members (MW011) and the shares
--     must be valid and add up (MW012). An UPDATE that leaves the template and amount alone is accepted even when a participant
--     has since left, the same rule as an unchanged payer or an unchanged expense split.
--   * A JSON null is stored as SQL NULL.
--   * Validation is skipped inside delete_my_account's anonymizing UPDATE (app.account_deletion = 'on' and that function on the call
--     stack, like transactions_guard_archived): the leaving user is still a member then, and becomes a null participant.
--
-- Error codes are the split ones: MW011 participant not a current member, MW012 invalid shares, MW013 not an expense.
-- Offline: a rule change needs a connection and is never queued, so nothing here touches the outbox. A confirmation carries its split in the
-- normal transaction CREATE (split_input), which already becomes BLOCKED when a participant left before it synced.

alter table public.recurring_rules add column split_template jsonb;

-- A template only ever sits on an expense. The trigger below clears it on a type change first, so this never fires for a user action.
alter table public.recurring_rules add constraint recurring_rules_split_template_expense_check
  check (split_template is null or type = 'expense');

-- The new column follows the existing column-list grants (no direct write to anything not named there).
grant insert (split_template) on public.recurring_rules to authenticated;
grant update (split_template) on public.recurring_rules to authenticated;

create function public.recurring_rules_split_template() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_changed boolean;
  v_stack text;
begin
  if new.split_template is not null and jsonb_typeof(new.split_template) = 'null' then new.split_template := null; end if;
  if new.type <> 'expense' then
    if tg_op = 'INSERT' and new.split_template is not null then
      raise exception 'only an expense can be split' using errcode = 'MW013';
    end if;
    new.split_template := null; -- a type change away from expense removes the template
    return new;
  end if;
  if new.split_template is null then return new; end if;
  if current_setting('app.account_deletion', true) = 'on' then
    get diagnostics v_stack = pg_context; -- the flag alone is not trusted: only delete_my_account's own anonymizing UPDATE is exempt
    if v_stack like '%PL/pgSQL function %delete_my_account(uuid[])%' then return new; end if;
  end if;

  if tg_op = 'INSERT' or old.split_template is null then
    v_changed := true;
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

-- Name order: after recurring_rules_set_owner (wallet_id is derived there), before the category and wallet checks.
create trigger recurring_rules_split_template before insert or update on public.recurring_rules
  for each row execute function public.recurring_rules_split_template();

-- ---------------------------------------------------------------------------------------------------------
-- Account deletion: 20261114000000 plus one step. In the retained rules' split templates the deleted user becomes a null
-- participant (order and every other field kept), which confirming drops like a former member. That update runs with
-- app.account_deletion on, so the template trigger does not re-validate it. Everything else is copied unchanged.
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
  -- The user becomes an anonymous (null) participant in every split template; order and other fields are kept.
  perform set_config('app.account_deletion', 'on', true);
  update public.recurring_rules set split_template = jsonb_set(split_template, '{shares}', (
    select jsonb_agg(case when lower(s.e ->> 'user_id') = v_me::text then jsonb_set(s.e, '{user_id}', 'null'::jsonb) else s.e end order by s.n)
    from jsonb_array_elements(split_template -> 'shares') with ordinality as s(e, n)))
  where jsonb_typeof(split_template -> 'shares') = 'array'
    and exists (select 1 from jsonb_array_elements(split_template -> 'shares') x where lower(x ->> 'user_id') = v_me::text);
  perform set_config('app.account_deletion', 'off', true);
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
