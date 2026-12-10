-- Receipts (spec section 9.7): photos or PDFs attached to a saved transaction, kept in a PRIVATE Storage bucket.
--
-- public.receipts is the record of each file; the file lives in storage bucket `receipts` at `{wallet_id}/{id}.{ext}`.
-- The record decides every file access, so the Storage policies below only ever look it up:
--   * read   (select / signed link): any current member of the record's wallet;
--   * upload (insert):  only the caller who created the record, while they may still manage the transaction and the
--                       wallet is not archived. No update policy: a stored file is never overwritten;
--   * remove (delete):  a member when the record is DETACHED (its transaction is gone); otherwise the wallet owner, or
--                       whoever may manage the transaction while the wallet is not archived.
-- Records are created only through add_receipt (limits, type, size, idempotent on the client id); clients may delete a
-- record only after its file is gone (receipt_can_remove), so a file never loses the record that authorizes it.
--
-- Deletes (spec 9.7 table):
--   * transaction deleted (any path)  -> transaction_id SET NULL: the receipt is detached; a member's client deletes the
--                                        file, then the record (the clean-up in the app);
--   * wallet deleted                  -> wallet_id ON DELETE RESTRICT: refused while any record remains, so the owner's
--                                        client removes every file and record first (also for delete_my_account);
--   * auth user deleted               -> uploaded_by SET NULL (delete_my_account needs no change).
--
-- The Storage parts are created only when the `storage` schema exists (always on Supabase). The PGlite suites that do
-- not stub Storage still run every migration; supabase/tests/receipts.rls.test.ts stubs it and tests the policies.

create table public.receipts (
  id uuid primary key,
  wallet_id uuid not null references public.wallets (id) on delete restrict,
  transaction_id uuid references public.transactions (id) on delete set null,
  path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer not null check (size_bytes between 1 and 2097152),
  uploaded_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index receipts_wallet_idx on public.receipts (wallet_id);
create index receipts_transaction_idx on public.receipts (transaction_id);

alter table public.receipts enable row level security;
revoke all on public.receipts from anon, authenticated;
grant select, delete on public.receipts to authenticated;

-- May the caller add or remove a receipt of this (attached) transaction? Follows the transaction's rules (section 6.1).
create function public.receipt_can_change(p_transaction_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_wallet uuid;
  v_creator uuid;
begin
  select t.wallet_id, t.created_by into v_wallet, v_creator from public.transactions t where t.id = p_transaction_id;
  if not found then return false; end if;
  return public.can_manage_transaction(v_wallet, v_creator)
    and not exists (select 1 from public.wallets w where w.id = v_wallet and w.archived_at is not null);
end $$;

-- A record's file may be removed by: a member when detached; the wallet owner (always, also archived: wallet delete);
-- whoever may change the receipt otherwise.
create function public.receipt_file_removable(p_wallet_id uuid, p_transaction_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_wallet_member(p_wallet_id) then return false; end if;
  return p_transaction_id is null or public.is_wallet_owner(p_wallet_id) or public.receipt_can_change(p_transaction_id);
end $$;

-- Does the record's file still exist? False when Storage is not installed (PGlite suites without the stub).
create function public.receipt_file_exists(p_path text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v boolean;
begin
  if to_regclass('storage.objects') is null then return false; end if;
  execute 'select exists (select 1 from storage.objects where bucket_id = ''receipts'' and name = $1)' into v using p_path;
  return v;
end $$;

-- Record delete (RLS): only once its file is gone, and only by someone who could remove that file.
create function public.receipt_can_remove(p_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  r public.receipts;
begin
  select * into r from public.receipts where id = p_id;
  if not found then return false; end if;
  return public.receipt_file_removable(r.wallet_id, r.transaction_id) and not public.receipt_file_exists(r.path);
end $$;

create policy receipts_select_member on public.receipts for select using (public.is_wallet_member(wallet_id));
create policy receipts_delete on public.receipts for delete using (public.receipt_can_remove(id));

-- Storage policy helpers: the object's name is the record's path.
create function public.receipt_object_readable(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.receipts r where r.path = p_name and public.is_wallet_member(r.wallet_id))
$$;

create function public.receipt_object_uploadable(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.receipts r
    where r.path = p_name and r.transaction_id is not null and r.uploaded_by = auth.uid()
      and public.receipt_can_change(r.transaction_id))
$$;

create function public.receipt_object_removable(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.receipts r where r.path = p_name and public.receipt_file_removable(r.wallet_id, r.transaction_id))
$$;

-- The only way to create a record. Returns {id, path}; the client then uploads the file to that path.
-- Errors: 42501 not allowed, MW002 archived, MWR01 type, MWR02 size, MWR03 5 per transaction, MWR04 100 per wallet,
-- MWR05 transaction not found (or not visible), 23505 id reused for something else.
create function public.add_receipt(p_id uuid, p_transaction_id uuid, p_mime_type text, p_size_bytes integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_wallet uuid;
  v_creator uuid;
  v_prev public.receipts;
  v_path text;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if p_id is null or p_transaction_id is null then raise exception 'id and transaction required' using errcode = '22023'; end if;
  if p_mime_type is null or p_mime_type not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'receipt type not allowed' using errcode = 'MWR01';
  end if;
  if p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > 2097152 then
    raise exception 'receipt too large' using errcode = 'MWR02';
  end if;

  -- Locks the transaction: concurrent adds to it are serialized, so the per-transaction cap holds.
  select t.wallet_id, t.created_by into v_wallet, v_creator from public.transactions t
    where t.id = p_transaction_id and public.is_wallet_member(t.wallet_id) for update;
  if not found then raise exception 'transaction not found' using errcode = 'MWR05'; end if;

  select * into v_prev from public.receipts where id = p_id;
  if found then
    if v_prev.transaction_id is distinct from p_transaction_id or v_prev.uploaded_by is distinct from v_uid then
      raise exception 'receipt id reused' using errcode = '23505';
    end if;
    return jsonb_build_object('id', v_prev.id, 'path', v_prev.path); -- a retry after a lost response
  end if;

  if not public.can_manage_transaction(v_wallet, v_creator) then
    raise exception 'not allowed to change this transaction' using errcode = '42501';
  end if;
  perform public.assert_wallet_writable(v_wallet);

  if (select count(*) from public.receipts where transaction_id = p_transaction_id) >= 5 then
    raise exception 'this transaction already has 5 receipts' using errcode = 'MWR03';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('receipts:' || v_wallet::text, 0)); -- the per-wallet cap
  if (select count(*) from public.receipts where wallet_id = v_wallet) >= 100 then
    raise exception 'this wallet has 100 receipts' using errcode = 'MWR04';
  end if;

  v_path := v_wallet::text || '/' || p_id::text || '.' ||
    case p_mime_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/webp' then 'webp' else 'pdf' end;
  insert into public.receipts (id, wallet_id, transaction_id, path, mime_type, size_bytes, uploaded_by)
  values (p_id, v_wallet, p_transaction_id, v_path, p_mime_type, p_size_bytes, v_uid);
  return jsonb_build_object('id', p_id, 'path', v_path);
end $$;

revoke execute on function public.receipt_can_change(uuid), public.receipt_file_removable(uuid, uuid), public.receipt_file_exists(text),
  public.receipt_can_remove(uuid), public.receipt_object_readable(text), public.receipt_object_uploadable(text),
  public.receipt_object_removable(text), public.add_receipt(uuid, uuid, text, integer) from public, anon;
grant execute on function public.receipt_can_change(uuid), public.receipt_file_removable(uuid, uuid), public.receipt_file_exists(text),
  public.receipt_can_remove(uuid), public.receipt_object_readable(text), public.receipt_object_uploadable(text),
  public.receipt_object_removable(text), public.add_receipt(uuid, uuid, text, integer) to authenticated;

-- Storage: the private bucket (2 MB, the four types) and its object policies.
do $$
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then return; end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('receipts', 'receipts', false, 2097152, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

  create policy mw_receipts_read on storage.objects for select to authenticated
    using (bucket_id = 'receipts' and public.receipt_object_readable(name));
  create policy mw_receipts_upload on storage.objects for insert to authenticated
    with check (bucket_id = 'receipts' and public.receipt_object_uploadable(name));
  create policy mw_receipts_remove on storage.objects for delete to authenticated
    using (bucket_id = 'receipts' and public.receipt_object_removable(name));
end $$;
