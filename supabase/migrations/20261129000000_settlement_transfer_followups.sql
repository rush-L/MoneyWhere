-- Settlement transfers in another wallet, and linking a transfer already recorded (spec section 9.6, "Transfer in another wallet",
-- "Linking a transfer already recorded"). Forward-only, on top of 20261123000000_settlement_transfers.
--
-- Each wallet stays its own authorization boundary. The settlement belongs to its wallet W and follows W's rules (who may record or
-- delete it). The transfer belongs to ONE wallet V (W itself, or another wallet), both of its accounts are in V, and it follows V's rules:
-- only a current member of V can create it, only its recorder or V's owner (still a member) can link or delete it.
--
--   split_settlements.transfer_wallet_id   The transfer's wallet; NULL exactly when transfer_transaction_id is NULL (check). Backfilled with
--                         wallet_id for existing linked rows. The composite FK (transfer_wallet_id, transfer_transaction_id) -> transactions
--                         (wallet_id, id) replaces split_settlements_transfer_fkey (which pinned the transfer to W). ON DELETE SET NULL of both
--                         columns: deleting V (a whole-wallet delete or a sole owner's delete_my_account) leaves a plain settlement in W. The lock
--                         trigger means no other path removes a linked transfer. Still no client grant on the column.
--   record_settlement_with_transfer        Replaced, same signature and return. The two accounts may now belong to any ONE wallet the caller is a
--                         current member of (W or another). A caller who is not a member of the accounts' wallet gets the same generic 22023 as
--                         for an unknown account, so another wallet is never revealed. Both W and V must be active (MW002); same currency.
--   link_settlement_transfer(...)          New. Records a settlement and links an existing transfer in one call (both or neither). Same settlement
--                         checks as above; the transfer must be a transfer with exactly the settlement's amount, not linked yet (unique key), no
--                         recurring / installment / wishlist / fund link, in a wallet where the caller is a current member AND its recorder or
--                         owner. The settlement takes the transfer's date. The transfer is not changed. Idempotent on the device-generated id.
--   split_settlements_delete_transfer      Replaced. When a settlement is deleted, its transfer is deleted only if the deleter may delete it in V
--                         (current member of V and its recorder or V's owner); V must then be active (MW002). Otherwise the transfer is KEPT as
--                         an ordinary transfer (the link went with the settlement row). Deleting W keeps the transfer in another wallet V.
--   settlement_transfer_links(p_wallet_id) New. For a member of p_wallet_id: which of its transfers belong to a settlement (any wallet), with the
--                         two parties only when the caller is also a member of the settlement's wallet. Lets a member of V only see the lock.
--
-- Unchanged: transactions_settlement_lock (it keys on the transfer's own wallet, so it already holds for a transfer in another wallet,
-- V's owner included), record_settlement, delete_my_account (anonymises; the link stays), the settlements' RLS and grants.
-- Error codes: no new ones. 28000 not signed in, 42501 not allowed, 22023 invalid argument, MW002 a wallet is archived.

alter table public.split_settlements add column transfer_wallet_id uuid;
update public.split_settlements set transfer_wallet_id = wallet_id where transfer_transaction_id is not null;
alter table public.split_settlements drop constraint split_settlements_transfer_fkey;
alter table public.split_settlements add constraint split_settlements_transfer_fkey
  foreign key (transfer_wallet_id, transfer_transaction_id) references public.transactions (wallet_id, id) on delete set null (transfer_wallet_id, transfer_transaction_id);
alter table public.split_settlements add constraint split_settlements_transfer_wallet_check
  check ((transfer_wallet_id is null) = (transfer_transaction_id is null));
create index split_settlements_transfer_wallet_idx on public.split_settlements (transfer_wallet_id) where transfer_wallet_id is not null;

-- ---------------------------------------------------------------------------------------------------------
-- The settlement checks shared by both ways of recording one with a transfer (same codes as record_settlement)
-- ---------------------------------------------------------------------------------------------------------
create function public.assert_settlement_input(p_wallet_id uuid, p_settlement_id uuid, p_payer uuid, p_receiver uuid, p_amount_minor bigint, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_member(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_settlement_id is null then raise exception 'a settlement id is required' using errcode = '22023'; end if;
  if p_payer is null or p_receiver is null or p_payer = p_receiver then raise exception 'choose two different people' using errcode = '22023'; end if;
  if p_amount_minor is null or p_amount_minor < 1 or p_amount_minor > 9007199254740991 then raise exception 'the amount must be greater than zero' using errcode = '22023'; end if;
  if p_note is not null and char_length(p_note) > 200 then raise exception 'the note is too long' using errcode = '22023'; end if;
  if not (v_uid = p_payer or v_uid = p_receiver or public.is_wallet_owner(p_wallet_id)) then
    raise exception 'you can only record a settlement you pay or receive' using errcode = '42501';
  end if;
  if not (public.is_settlement_party(p_wallet_id, p_payer) and public.is_settlement_party(p_wallet_id, p_receiver)) then
    raise exception 'both people must belong to the wallet' using errcode = '22023';
  end if;
end $$;
revoke execute on function public.assert_settlement_input(uuid, uuid, uuid, uuid, bigint, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Record the settlement and a NEW transfer (this wallet or another wallet of the caller)
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.record_settlement_with_transfer(
  p_settlement_id uuid,
  p_wallet_id uuid,
  p_payer uuid,
  p_receiver uuid,
  p_amount_minor bigint,
  p_date date,
  p_note text,
  p_from_account_id uuid,
  p_to_account_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(p_note), '');
  v_set public.split_settlements;
  v_tx public.transactions;
  v_transfer uuid;
  v_tw uuid;
begin
  perform public.assert_settlement_input(p_wallet_id, p_settlement_id, p_payer, p_receiver, p_amount_minor, v_note);
  if p_date is null then raise exception 'a date is required' using errcode = '22023'; end if;

  -- Idempotency: the same caller replaying the same call gets the stored pair; any other use of the id is refused.
  perform pg_advisory_xact_lock(hashtextextended('settlement:' || p_settlement_id::text, 0));
  select * into v_set from public.split_settlements where id = p_settlement_id;
  if found then
    select * into v_tx from public.transactions where id = v_set.transfer_transaction_id;
    if v_tx.id is not null
       and v_set.wallet_id = p_wallet_id and v_set.created_by = v_uid
       and v_set.payer_user_id is not distinct from p_payer and v_set.receiver_user_id is not distinct from p_receiver
       and v_set.amount_minor = p_amount_minor and v_set.date = p_date and v_set.note is not distinct from v_note
       and v_tx.account_id = p_from_account_id and v_tx.destination_account_id = p_to_account_id then
      return jsonb_build_object('settlement_id', v_set.id, 'transfer_transaction_id', v_tx.id);
    end if;
    raise exception 'settlement id reused' using errcode = '22023';
  end if;

  perform public.assert_wallet_writable(p_wallet_id); -- MW002

  -- Both accounts in ONE wallet the caller is a current member of, with the settlement wallet's currency. Every failure is the same
  -- generic message, so an account of a wallet the caller cannot see is never revealed.
  select a.wallet_id into v_tw from public.accounts a where a.id = p_from_account_id;
  if p_from_account_id is null or p_to_account_id is null or p_from_account_id = p_to_account_id or v_tw is null
     or not public.is_wallet_member(v_tw)
     or (select count(*) from public.accounts a
         where a.wallet_id = v_tw and a.id in (p_from_account_id, p_to_account_id)
           and a.currency = (select currency from public.wallets where id = p_wallet_id)) <> 2 then
    raise exception 'choose two different accounts of this wallet' using errcode = '22023';
  end if;
  if v_tw <> p_wallet_id then perform public.assert_wallet_writable(v_tw); end if; -- MW002 for the transfer's wallet

  -- A normal INSERT, so every transaction trigger runs: created_by = auth.uid(), wallet from the account, transfer rules, archived guard.
  v_transfer := gen_random_uuid();
  insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date, note)
  values (v_transfer, p_from_account_id, p_to_account_id, 'transfer', p_amount_minor, p_date, v_note);

  insert into public.split_settlements (id, wallet_id, payer_user_id, receiver_user_id, amount_minor, date, note, created_by, transfer_transaction_id, transfer_wallet_id)
  values (p_settlement_id, p_wallet_id, p_payer, p_receiver, p_amount_minor, p_date, v_note, v_uid, v_transfer, v_tw);

  return jsonb_build_object('settlement_id', p_settlement_id, 'transfer_transaction_id', v_transfer);
end $$;
revoke execute on function public.record_settlement_with_transfer(uuid, uuid, uuid, uuid, bigint, date, text, uuid, uuid) from public, anon;
grant execute on function public.record_settlement_with_transfer(uuid, uuid, uuid, uuid, bigint, date, text, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Record the settlement and LINK a transfer already recorded
-- ---------------------------------------------------------------------------------------------------------
create function public.link_settlement_transfer(
  p_settlement_id uuid,
  p_wallet_id uuid,
  p_payer uuid,
  p_receiver uuid,
  p_amount_minor bigint,
  p_note text,
  p_transfer_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_note text := nullif(btrim(p_note), '');
  v_set public.split_settlements;
  v_tx public.transactions;
begin
  perform public.assert_settlement_input(p_wallet_id, p_settlement_id, p_payer, p_receiver, p_amount_minor, v_note);

  perform pg_advisory_xact_lock(hashtextextended('settlement:' || p_settlement_id::text, 0));
  select * into v_set from public.split_settlements where id = p_settlement_id;
  if found then
    if v_set.wallet_id = p_wallet_id and v_set.created_by = v_uid and v_set.transfer_transaction_id is not distinct from p_transfer_id
       and v_set.payer_user_id is not distinct from p_payer and v_set.receiver_user_id is not distinct from p_receiver
       and v_set.amount_minor = p_amount_minor and v_set.note is not distinct from v_note then
      return jsonb_build_object('settlement_id', v_set.id, 'transfer_transaction_id', v_set.transfer_transaction_id);
    end if;
    raise exception 'settlement id reused' using errcode = '22023';
  end if;

  perform public.assert_wallet_writable(p_wallet_id); -- MW002

  -- The transfer: visible to the caller only as a current member of its wallet; otherwise the same generic refusal as an unknown id.
  perform pg_advisory_xact_lock(hashtextextended('settlement-transfer:' || coalesce(p_transfer_id::text, ''), 0));
  select * into v_tx from public.transactions where id = p_transfer_id for update;
  if v_tx.id is null or not public.is_wallet_member(v_tx.wallet_id) then
    raise exception 'choose a transfer of a wallet you belong to' using errcode = '22023';
  end if;
  if not (v_tx.created_by is not distinct from v_uid or public.is_wallet_owner(v_tx.wallet_id)) then -- an anonymized creator (NULL): owner only
    raise exception 'you can only link a transfer you recorded' using errcode = '42501';
  end if;
  if v_tx.type <> 'transfer' or v_tx.amount_minor <> p_amount_minor
     or v_tx.recurring_rule_id is not null or v_tx.installment_plan_id is not null or v_tx.wishlist_item_id is not null or v_tx.reserved_fund_id is not null
     or (select currency from public.accounts where id = v_tx.account_id) <> (select currency from public.wallets where id = p_wallet_id) then
    raise exception 'this transfer cannot be linked to the settlement' using errcode = '22023';
  end if;
  if exists (select 1 from public.split_settlements where transfer_transaction_id = v_tx.id) then
    raise exception 'this transfer already belongs to a settlement' using errcode = '22023';
  end if;
  if v_tx.wallet_id <> p_wallet_id then perform public.assert_wallet_writable(v_tx.wallet_id); end if; -- MW002

  insert into public.split_settlements (id, wallet_id, payer_user_id, receiver_user_id, amount_minor, date, note, created_by, transfer_transaction_id, transfer_wallet_id)
  values (p_settlement_id, p_wallet_id, p_payer, p_receiver, p_amount_minor, v_tx.date, v_note, v_uid, v_tx.id, v_tx.wallet_id);

  return jsonb_build_object('settlement_id', p_settlement_id, 'transfer_transaction_id', v_tx.id);
end $$;
revoke execute on function public.link_settlement_transfer(uuid, uuid, uuid, uuid, bigint, text, uuid) from public, anon;
grant execute on function public.link_settlement_transfer(uuid, uuid, uuid, uuid, bigint, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Deleting the settlement deletes its transfer only where the deleter may delete it; otherwise the transfer is kept, unlinked
-- ---------------------------------------------------------------------------------------------------------
create or replace function public.split_settlements_delete_transfer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_tw uuid := coalesce(old.transfer_wallet_id, old.wallet_id);
  v_creator uuid;
begin
  if old.transfer_transaction_id is null then return null; end if; -- a plain settlement: nothing else to delete, allowed while archived
  if not exists (select 1 from public.wallets where id = v_tw) then return null; end if; -- the transfer's wallet is being deleted: its cascade removes it
  if not exists (select 1 from public.wallets where id = old.wallet_id) then return null; end if; -- the settlement's wallet is deleted: a transfer in another wallet stays
  select created_by into v_creator from public.transactions where id = old.transfer_transaction_id;
  if not found then return null; end if;
  if v_uid is not null and not (public.is_wallet_member(v_tw) and (v_creator is not distinct from v_uid or public.is_wallet_owner(v_tw))) then
    return null; -- the deleter has no right to delete it in its wallet: kept as an ordinary transfer (the link went with the settlement row)
  end if;
  perform public.assert_wallet_writable(v_tw); -- MW002: removing the transfer is a transaction write
  delete from public.transactions where id = old.transfer_transaction_id;
  return null;
end $$;
revoke execute on function public.split_settlements_delete_transfer() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Which transfers of a wallet belong to a settlement (the transaction list labels and locks them)
-- ---------------------------------------------------------------------------------------------------------
create function public.settlement_transfer_links(p_wallet_id uuid)
returns table (transfer_transaction_id uuid, payer_user_id uuid, receiver_user_id uuid, other_wallet boolean)
language sql stable security definer set search_path = '' as $$
  select s.transfer_transaction_id,
         case when public.is_wallet_member(s.wallet_id) then s.payer_user_id end,
         case when public.is_wallet_member(s.wallet_id) then s.receiver_user_id end,
         s.wallet_id <> s.transfer_wallet_id
  from public.split_settlements s
  where public.is_wallet_member(p_wallet_id) and s.transfer_wallet_id = p_wallet_id
  order by s.transfer_transaction_id
$$;
revoke execute on function public.settlement_transfer_links(uuid) from public, anon;
grant execute on function public.settlement_transfer_links(uuid) to authenticated;
