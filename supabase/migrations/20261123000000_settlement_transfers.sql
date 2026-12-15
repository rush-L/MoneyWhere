-- Settlements recorded with a same-wallet transfer (spec section 9.6, "Settlements with a transfer"). When a repayment moved money between
-- two accounts OF THE SAME WALLET, the settlement and that transfer are written by ONE server call and stay locked together.
-- Forward-only: one new column, one new RPC and two new triggers. No existing function is replaced (apply_transaction_mutation,
-- record_settlement and delete_my_account are untouched), and no existing row changes.
--
--   split_settlements.transfer_transaction_id   NULL for an ordinary settlement. Unique (one transfer, at most one settlement). A composite FK
--                         (wallet_id, transfer_transaction_id) -> transactions (wallet_id, id) pins the transfer to the settlement's own wallet;
--                         that needs transactions unique (wallet_id, id) (redundant with the primary key, only a FK target, like
--                         accounts_wallet_id_id_key). ON DELETE SET NULL (transfer_transaction_id) (Postgres 15+: only that column is nulled, wallet_id
--                         is NOT NULL) so a whole-wallet delete and delete_my_account's sole-owner delete work whatever the cascade order. The lock
--                         trigger below means the SET NULL can happen on no other path. The column has no client grant (split_settlements still has
--                         only select and delete).
--   record_settlement_with_transfer(...)   The only way to create a linked pair. SECURITY DEFINER, search_path '', revoked from public/anon.
--                         Same checks and same error codes as record_settlement (28000 / 42501 / 22023), then assert_wallet_writable (MW002 while
--                         archived), then both accounts. Returns jsonb {settlement_id, transfer_transaction_id}. The settlement id is generated
--                         on the device; the transfer id on the server (gen_random_uuid), so a retry returns the stored pair.
--   transactions_settlement_lock           BEFORE UPDATE OR DELETE on transactions. Additive: apply_transaction_mutation is NOT replaced, the
--                         trigger fires under every writer (RPC, direct DELETE, offline replay).
--   split_settlements_delete_transfer      AFTER DELETE on split_settlements (definer): deleting a settlement deletes its transfer in the same
--                         statement. AFTER, not BEFORE: the settlement row is already gone when the transfer is deleted, so the FK's SET NULL has
--                         nothing to update ("tuple already modified" is avoided) and the lock trigger no longer sees a link.
--
-- Error codes (new): MW024 a settlement's transfer cannot be edited or deleted on its own (a rule violation: the offline layer makes an
--                          outbox item BLOCKED, never retried). Also used: MW002 wallet archived, 42501 not allowed, 22023 invalid argument.
-- Account refusal: a missing, equal, unknown or foreign-wallet account is one generic 22023 ('choose two different accounts of this
--   wallet'), so another wallet's account is never revealed. The ordinary transfer rules (transactions triggers, section 10) still run on top.
--
-- The lock: an UPDATE that changes account_id, destination_account_id, type, amount_minor, date, note, category_id or paid_by_user_id of a
-- linked transfer is refused. Anything else passes: delete_my_account's anonymising created_by update, the version bump of those, updated_at.
-- A DELETE of a linked transfer is refused unless the WALLET ROW IS GONE (a whole-wallet delete or delete_my_account of a sole owner cascades
-- to transactions; the wallet row is already deleted by then and no client can fake that). It is not a client-settable flag.
-- delete_my_account anonymises the settlement and the transfer's creator as it does today; the link stays.

alter table public.transactions add constraint transactions_wallet_id_id_key unique (wallet_id, id);

alter table public.split_settlements add column transfer_transaction_id uuid;
alter table public.split_settlements add constraint split_settlements_transfer_key unique (transfer_transaction_id);
alter table public.split_settlements add constraint split_settlements_transfer_fkey
  foreign key (wallet_id, transfer_transaction_id) references public.transactions (wallet_id, id) on delete set null (transfer_transaction_id);

-- ---------------------------------------------------------------------------------------------------------
-- Record the settlement and its transfer together
-- ---------------------------------------------------------------------------------------------------------
create function public.record_settlement_with_transfer(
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
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_wallet_member(p_wallet_id) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_settlement_id is null then raise exception 'a settlement id is required' using errcode = '22023'; end if;
  if p_payer is null or p_receiver is null or p_payer = p_receiver then raise exception 'choose two different people' using errcode = '22023'; end if;
  if p_amount_minor is null or p_amount_minor < 1 or p_amount_minor > 9007199254740991 then raise exception 'the amount must be greater than zero' using errcode = '22023'; end if;
  if p_date is null then raise exception 'a date is required' using errcode = '22023'; end if;
  if v_note is not null and char_length(v_note) > 200 then raise exception 'the note is too long' using errcode = '22023'; end if;
  if not (v_uid = p_payer or v_uid = p_receiver or public.is_wallet_owner(p_wallet_id)) then
    raise exception 'you can only record a settlement you pay or receive' using errcode = '42501';
  end if;
  if not (public.is_settlement_party(p_wallet_id, p_payer) and public.is_settlement_party(p_wallet_id, p_receiver)) then
    raise exception 'both people must belong to the wallet' using errcode = '22023';
  end if;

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

  if p_from_account_id is null or p_to_account_id is null or p_from_account_id = p_to_account_id
     or (select count(*) from public.accounts a where a.wallet_id = p_wallet_id and a.id in (p_from_account_id, p_to_account_id)) <> 2 then
    raise exception 'choose two different accounts of this wallet' using errcode = '22023';
  end if;

  -- A normal INSERT, so every transaction trigger runs: created_by = auth.uid(), wallet from the account, transfer rules, archived guard.
  v_transfer := gen_random_uuid();
  insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date, note)
  values (v_transfer, p_from_account_id, p_to_account_id, 'transfer', p_amount_minor, p_date, v_note);

  insert into public.split_settlements (id, wallet_id, payer_user_id, receiver_user_id, amount_minor, date, note, created_by, transfer_transaction_id)
  values (p_settlement_id, p_wallet_id, p_payer, p_receiver, p_amount_minor, p_date, v_note, v_uid, v_transfer);

  return jsonb_build_object('settlement_id', p_settlement_id, 'transfer_transaction_id', v_transfer);
end $$;
revoke execute on function public.record_settlement_with_transfer(uuid, uuid, uuid, uuid, bigint, date, text, uuid, uuid) from public, anon;
grant execute on function public.record_settlement_with_transfer(uuid, uuid, uuid, uuid, bigint, date, text, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- The transfer is locked to its settlement
-- ---------------------------------------------------------------------------------------------------------
create function public.transactions_settlement_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.split_settlements where transfer_transaction_id = old.id) then
    return case tg_op when 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    -- Only a whole-wallet delete (the wallet row is already gone when the cascade reaches here) may remove it.
    if exists (select 1 from public.wallets where id = old.wallet_id) then
      raise exception 'this transfer belongs to a settlement' using errcode = 'MW024';
    end if;
    return old;
  end if;
  if (new.account_id, new.destination_account_id, new.type, new.amount_minor, new.date, new.note, new.category_id, new.paid_by_user_id)
     is distinct from
     (old.account_id, old.destination_account_id, old.type, old.amount_minor, old.date, old.note, old.category_id, old.paid_by_user_id) then
    raise exception 'this transfer belongs to a settlement' using errcode = 'MW024';
  end if;
  return new;
end $$;
revoke execute on function public.transactions_settlement_lock() from public, anon, authenticated;
create trigger transactions_settlement_lock before update or delete on public.transactions
  for each row execute function public.transactions_settlement_lock();

-- ---------------------------------------------------------------------------------------------------------
-- Deleting the settlement deletes its transfer (the statement already passed the settlement's delete policy)
-- ---------------------------------------------------------------------------------------------------------
create function public.split_settlements_delete_transfer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.transfer_transaction_id is null then return null; end if; -- a plain settlement: nothing else to delete, allowed while archived
  if not exists (select 1 from public.wallets where id = old.wallet_id) then return null; end if; -- whole-wallet delete: the cascade removes the transfer
  perform public.assert_wallet_writable(old.wallet_id); -- MW002: removing the transfer is a transaction write
  delete from public.transactions where id = old.transfer_transaction_id;
  return null;
end $$;
revoke execute on function public.split_settlements_delete_transfer() from public, anon, authenticated;
create trigger split_settlements_delete_transfer after delete on public.split_settlements
  for each row execute function public.split_settlements_delete_transfer();
