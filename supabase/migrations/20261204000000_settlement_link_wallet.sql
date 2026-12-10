-- Settlement transfer links also name the settlement's wallet (spec 9.6), so the transfer wallet's list can name the parties as that wallet does.
-- The wallet is null for a user who is not a member of it (like the parties), so nothing new is revealed. Columns before it keep their order and meaning.
drop function public.settlement_transfer_links(uuid);
create function public.settlement_transfer_links(p_wallet_id uuid)
returns table (transfer_transaction_id uuid, payer_user_id uuid, receiver_user_id uuid, other_wallet boolean, settlement_wallet_id uuid)
language sql stable security definer set search_path = '' as $$
  select s.transfer_transaction_id,
         case when public.is_wallet_member(s.wallet_id) then s.payer_user_id end,
         case when public.is_wallet_member(s.wallet_id) then s.receiver_user_id end,
         s.wallet_id <> s.transfer_wallet_id,
         case when public.is_wallet_member(s.wallet_id) then s.wallet_id end
  from public.split_settlements s
  where public.is_wallet_member(p_wallet_id) and s.transfer_wallet_id = p_wallet_id
  order by s.transfer_transaction_id
$$;
revoke execute on function public.settlement_transfer_links(uuid) from public, anon;
grant execute on function public.settlement_transfer_links(uuid) to authenticated;
