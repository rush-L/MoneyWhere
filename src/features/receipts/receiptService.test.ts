import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MSG } from './receipts'
import { createReceiptService, isReceiptsBlock, ReceiptError } from './receiptService'

type Res = { data: unknown; error: unknown }
interface Script {
  list?: Res
  rpc?: Res
  upload?: Res
  remove?: Res
  rowDelete?: (ids: string[]) => Res
  sign?: Res
  download?: Res
}

/** A stand-in for supabase-js: the receipts table, the add_receipt rpc and the Storage bucket. Records every call in order. */
function fake(s: Script) {
  const calls: unknown[][] = []
  const table = () => {
    let op = 'select'
    let ids: string[] = []
    const b: Record<string, unknown> = {
      select: (...a: unknown[]) => { calls.push([op === 'delete' ? 'delete.select' : 'select', ...a]); return b },
      eq: (...a: unknown[]) => { calls.push(['eq', ...a]); if (a[0] === 'id') ids = [a[1] as string]; return b },
      in: (...a: unknown[]) => { calls.push(['in', ...a]); ids = a[1] as string[]; return b },
      order: () => b,
      not: (...a: unknown[]) => { calls.push(['not', ...a]); return b },
      delete: () => { op = 'delete'; calls.push(['row.delete']); return b },
      then: (res: (v: Res) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(op === 'delete' ? (s.rowDelete?.(ids) ?? { data: ids.map((id) => ({ id })), error: null }) : (s.list ?? { data: [], error: null })).then(res, rej),
    }
    return b
  }
  const client = {
    from: (t: string) => { calls.push(['from', t]); return table() },
    rpc: (fn: string, args: unknown) => { calls.push(['rpc', fn, args]); return Promise.resolve(s.rpc ?? { data: { path: 'w/r.jpg' }, error: null }) },
    storage: {
      from: (bucket: string) => ({
        upload: (path: string, _b: Blob, o: unknown) => { calls.push(['upload', bucket, path, o]); return Promise.resolve(s.upload ?? { data: {}, error: null }) },
        remove: (paths: string[]) => { calls.push(['remove', bucket, paths]); return Promise.resolve(s.remove ?? { data: [], error: null }) },
        download: (path: string) => { calls.push(['download', bucket, path]); return Promise.resolve(s.download ?? { data: new Blob(['x']), error: null }) },
        createSignedUrl: (path: string, secs: number) => { calls.push(['sign', bucket, path, secs]); return Promise.resolve(s.sign ?? { data: { signedUrl: 'https://x.supabase.co/s' }, error: null }) },
      }),
    },
  }
  return { client: client as never, calls }
}
const row = (id: string, tx: string | null) => ({ id, transaction_id: tx, path: `w/${id}.jpg`, mime_type: 'image/jpeg', size_bytes: 10, created_at: '2026-12-09T00:00:00Z' })

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('add', () => {
  it('creates the record, then uploads to the path the server chose, never overwriting', async () => {
    const { client, calls } = fake({})
    await createReceiptService(client).add('t1', new Blob(['abc']), 'image/jpeg')
    const rpc = calls.find((c) => c[0] === 'rpc')!
    expect(rpc[1]).toBe('add_receipt')
    expect(rpc[2]).toMatchObject({ p_transaction_id: 't1', p_mime_type: 'image/jpeg', p_size_bytes: 3 })
    expect(calls.find((c) => c[0] === 'upload')).toEqual(['upload', 'receipts', 'w/r.jpg', { contentType: 'image/jpeg', upsert: false, cacheControl: '3600' }])
  })
  it('maps the server refusals to plain messages and uploads nothing', async () => {
    const cases: [string, string][] = [['MWR01', MSG.type], ['MWR02', MSG.size], ['MWR03', MSG.perTx], ['MWR04', MSG.perWallet], ['MW002', MSG.archived], ['42501', MSG.notAllowed]]
    for (const [code, message] of cases) {
      const { client, calls } = fake({ rpc: { data: null, error: { code, message: 'internal' } } })
      await expect(createReceiptService(client).add('t', new Blob(['a']), 'image/jpeg')).rejects.toThrow(message)
      expect(calls.some((c) => c[0] === 'upload')).toBe(false)
    }
  })
  it('a failed upload removes the empty record again and says nothing was added', async () => {
    const { client, calls } = fake({ upload: { data: null, error: { statusCode: '500', message: 'boom' } } })
    await expect(createReceiptService(client).add('t', new Blob(['a']), 'application/pdf')).rejects.toThrow(/Nothing was added/)
    expect(calls).toContainEqual(['row.delete'])
  })
  it('a 413 from Storage is the size message', async () => {
    const { client } = fake({ upload: { data: null, error: { statusCode: '413', message: 'The object exceeded the maximum allowed size' } } })
    await expect(createReceiptService(client).add('t', new Blob(['a']), 'application/pdf')).rejects.toThrow(MSG.size)
  })
})

describe('add with a stable id (queued receipts, spec 9.7.2)', () => {
  it('passes the given id as p_id and a default one otherwise', async () => {
    const { client, calls } = fake({})
    await createReceiptService(client).add('t1', new Blob(['abc']), 'image/jpeg', '11111111-1111-4111-8111-111111111111')
    expect(calls.find((c) => c[0] === 'rpc')![2]).toMatchObject({ p_id: '11111111-1111-4111-8111-111111111111' })
    const other = fake({})
    await createReceiptService(other.client).add('t1', new Blob(['abc']), 'image/jpeg')
    expect((other.calls.find((c) => c[0] === 'rpc')![2] as { p_id: string }).p_id).toMatch(/^[0-9a-f-]{36}$/)
  })
  it('a 409 / already exists answer from Storage means an earlier attempt stored the file: success, record kept', async () => {
    for (const upload of [{ statusCode: '409', message: 'The resource already exists', error: 'Duplicate' }, { message: 'Duplicate' }]) {
      const { client, calls } = fake({ upload: { data: null, error: upload } })
      await expect(createReceiptService(client).add('t', new Blob(['a']), 'application/pdf', 'rid')).resolves.toBeUndefined()
      expect(calls).not.toContainEqual(['row.delete'])
    }
  })
  it('classifies errors: network, transient and permanent', async () => {
    const kind = async (s: Script) => ((await createReceiptService(fake(s).client).add('t', new Blob(['a']), 'image/jpeg').catch((e) => e)) as ReceiptError).kind
    for (const code of ['MWR01', 'MWR02', 'MWR03', 'MWR04', 'MWR05', 'MW002', '42501', '23505']) expect(await kind({ rpc: { data: null, error: { code, message: 'x' } } })).toBe('permanent')
    expect(await kind({ rpc: { data: null, error: { message: 'TypeError: Failed to fetch', status: 0 } } })).toBe('network')
    expect(await kind({ rpc: { data: null, error: { code: '57014', message: 'timeout', status: 500 } } })).toBe('transient')
    expect(await kind({ rpc: { data: null, error: { code: 'PGRST301', message: 'jwt expired', status: 401 } } })).toBe('transient')
    expect(await kind({ rpc: { data: null, error: { code: 'ZZ999', message: 'who knows' } } })).toBe('transient')
    expect(await kind({ upload: { data: null, error: { statusCode: '413', message: 'too large' } } })).toBe('permanent')
    expect(await kind({ upload: { data: null, error: { statusCode: '415', message: 'mime type' } } })).toBe('permanent')
    expect(await kind({ upload: { data: null, error: { statusCode: '500', message: 'boom' } } })).toBe('transient')
    expect(await kind({ upload: { data: null, error: { message: 'TypeError: Failed to fetch', status: 0 } } })).toBe('network')
  })
  it('an error made without a kind is permanent (existing behaviour)', () => {
    expect(new ReceiptError('x').kind).toBe('permanent')
  })
})

describe('remove', () => {
  it('deletes the file before the record', async () => {
    const { client, calls } = fake({})
    const r = { id: 'r', transactionId: 't', path: 'w/r.jpg', mimeType: 'image/jpeg' as const, sizeBytes: 1, createdAt: '' }
    await createReceiptService(client).remove(r)
    const order = calls.map((c) => c[0]).filter((k) => k === 'remove' || k === 'row.delete')
    expect(order).toEqual(['remove', 'row.delete'])
  })
  it('no record deleted = not allowed, never success', async () => {
    const { client } = fake({ rowDelete: () => ({ data: [], error: null }) })
    const r = { id: 'r', transactionId: 't', path: 'w/r.jpg', mimeType: 'image/jpeg' as const, sizeBytes: 1, createdAt: '' }
    await expect(createReceiptService(client).remove(r)).rejects.toThrow(MSG.notAllowed)
  })
  it('a Storage failure stops before the record', async () => {
    const { client, calls } = fake({ remove: { data: null, error: { statusCode: '500', message: 'x' } } })
    const r = { id: 'r', transactionId: 't', path: 'w/r.jpg', mimeType: 'image/jpeg' as const, sizeBytes: 1, createdAt: '' }
    await expect(createReceiptService(client).remove(r)).rejects.toBeInstanceOf(ReceiptError)
    expect(calls).not.toContainEqual(['row.delete'])
  })
})

describe('clean-up and wallet delete', () => {
  it('cleans up only detached receipts and never throws', async () => {
    const { client, calls } = fake({ list: { data: [row('a', 't'), row('b', null)], error: null } })
    expect(await createReceiptService(client).cleanUpDetached('w')).toBe(1)
    expect(calls).toContainEqual(['remove', 'receipts', ['w/b.jpg']])
    const broken = fake({ list: { data: null, error: { message: 'down' } } })
    expect(await createReceiptService(broken.client).cleanUpDetached('w')).toBe(0)
  })
  it('clearWallet removes every file and record and fails unless all are gone', async () => {
    const all = fake({ list: { data: [row('a', 't'), row('b', null)], error: null } })
    await createReceiptService(all.client).clearWallet('w')
    expect(all.calls).toContainEqual(['remove', 'receipts', ['w/a.jpg', 'w/b.jpg']])
    const partial = fake({ list: { data: [row('a', 't'), row('b', null)], error: null }, rowDelete: () => ({ data: [{ id: 'a' }], error: null }) })
    await expect(createReceiptService(partial.client).clearWallet('w')).rejects.toBeInstanceOf(ReceiptError)
    const none = fake({ list: { data: [], error: null } })
    await createReceiptService(none.client).clearWallet('w')
    expect(none.calls.some((c) => c[0] === 'remove')).toBe(false)
  })
  it('opens a receipt with a 60-second signed link', async () => {
    const { client, calls } = fake({})
    expect(await createReceiptService(client).link('w/a.jpg')).toBe('https://x.supabase.co/s')
    expect(calls).toContainEqual(['sign', 'receipts', 'w/a.jpg', 60])
  })
})

describe('isReceiptsBlock', () => {
  it('recognises the receipts FK refusal by its constraint, under either code; nothing else', () => {
    const m = 'update or delete on table "wallets" violates foreign key constraint "receipts_wallet_id_fkey" on table "receipts"'
    expect(isReceiptsBlock({ code: '23503', message: m })).toBe(true)
    expect(isReceiptsBlock({ code: '23001', message: m })).toBe(true)
    expect(isReceiptsBlock({ code: '23503', message: 'violates foreign key constraint "budgets_category_id_fkey"' })).toBe(false)
    expect(isReceiptsBlock({ code: '42501', message: m })).toBe(false)
    expect(isReceiptsBlock(null)).toBe(false)
  })
})

describe('listForExport and download (spec 17.1)', () => {
  it('reads the attached receipts of a wallet with the uploader and drops detached or odd rows', async () => {
    const { client, calls } = fake({ list: { data: [{ ...row('r1', 't1'), uploaded_by: 'u1' }, row('r2', 't2'), row('r3', null), { ...row('r4', 't4'), mime_type: 'text/html' }], error: null } })
    const out = await createReceiptService(client).listForExport('w1')
    expect(out.map((r) => [r.id, r.transactionId, r.uploadedBy])).toEqual([['r1', 't1', 'u1'], ['r2', 't2', null]])
    expect(calls).toContainEqual(['select', 'id, transaction_id, path, mime_type, size_bytes, created_at, uploaded_by'])
    expect(calls).toContainEqual(['eq', 'wallet_id', 'w1'])
    expect(calls).toContainEqual(['not', 'transaction_id', 'is', null])
  })
  it('fails with a safe message when the list cannot be read', async () => {
    const { client } = fake({ list: { data: null, error: { code: 'XX', message: 'secret detail' } } })
    await expect(createReceiptService(client).listForExport('w1')).rejects.toThrow('Could not load the receipts.')
  })
  it('downloads a file from the receipts bucket', async () => {
    const { client, calls } = fake({})
    const blob = await createReceiptService(client).download('w/r.jpg')
    expect(blob.size).toBe(1)
    expect(calls).toContainEqual(['download', 'receipts', 'w/r.jpg'])
  })
  it('wraps a download error in a safe message', async () => {
    const { client } = fake({ download: { data: null, error: { message: 'Object not found at https://x' } } })
    const err = await createReceiptService(client).download('w/r.jpg').catch((e) => e)
    expect(err).toBeInstanceOf(ReceiptError)
    expect(err.message).toBe('Could not download the receipt.')
  })
})
