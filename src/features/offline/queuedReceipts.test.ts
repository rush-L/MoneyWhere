// Receipts kept on the device: the upload after the outbox, retry and backoff, and the cases that must never drop one (spec 9.7.2).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ReceiptError } from '../receipts/receiptService'
import type { ReceiptMime } from '../receipts/receipts'
import { createTransactionService } from '../transactions/transactionService'
import { RECEIPT_MAX_ATTEMPTS } from './receipts/receiptQueue'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { uploadQueuedReceipts } from './sync/uploadQueuedReceipts'
import { fakeServer, freshStores, queued } from './testing'

type Stores = Awaited<ReturnType<typeof freshStores>>
type Add = (txId: string, blob: Blob, mime: ReceiptMime, id: string) => Promise<void>

const keep = (s: Stores, text: string[], o: { user?: string; tx?: string } = {}) =>
  s.receipts.keep({ user_id: o.user ?? 'A', wallet_id: 'w1', transaction_id: o.tx ?? 't1', files: text.map((t) => { const blob = new Blob([t]); return { blob, mime: 'image/jpeg' as const, size: blob.size } }) })
const run = (s: Stores, add: Add, o: { open?: string[]; user?: string; current?: () => string | null } = {}) =>
  uploadQueuedReceipts({ queue: s.receipts, userId: o.user ?? 'A', currentUserId: o.current ?? (() => o.user ?? 'A'), openCreateIds: new Set(o.open ?? []), add })
const net = () => new ReceiptError('Could not reach the server. Check your connection and try again.', 'network')
const temp = () => new ReceiptError('Could not upload the receipt. Nothing was added. Please try again.', 'transient')
const refused = (m = 'This wallet has reached its 100 receipts.') => new ReceiptError(m, 'permanent')

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('upload after the transaction syncs', () => {
  it('waits while the queued create is in the outbox, then uploads with the stable id and the right bytes', async () => {
    const s = await freshStores()
    const server = fakeServer(() => 'A')
    await s.outbox.enqueue(queued('t1', 'A'))
    await keep(s, ['first', 'second'])
    const ids = (await s.receipts.list('A')).map((r) => r.id)
    const calls: { tx: string; text: string; mime: string; id: string }[] = []
    const add: Add = async (tx, blob, mime, id) => { calls.push({ tx, text: await blob.text(), mime, id }) }

    // The create is still open (any status): nothing is uploaded.
    expect(await run(s, add, { open: ['t1'] })).toEqual({ uploaded: 0, failed: 0, stoppedBy: null })
    expect(calls).toEqual([])
    expect(await s.receipts.list('A')).toHaveLength(2)

    const sync = await syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(createTransactionService(server.client), i) })
    expect(sync.synced).toBe(1)
    const open = new Set((await s.outbox.list('A')).filter((i) => i.op === 'CREATE').map((i) => i.id))
    expect(open.size).toBe(0)
    expect(await uploadQueuedReceipts({ queue: s.receipts, userId: 'A', currentUserId: () => 'A', openCreateIds: open, add })).toEqual({ uploaded: 2, failed: 0, stoppedBy: null })
    expect(calls).toEqual([
      { tx: 't1', text: 'first', mime: 'image/jpeg', id: ids[0] },
      { tx: 't1', text: 'second', mime: 'image/jpeg', id: ids[1] },
    ])
    expect(await s.receipts.list('A')).toEqual([])
  })
  it('a queued edit or delete of a saved transaction does not hold its receipts back (only creates do)', async () => {
    const s = await freshStores()
    await keep(s, ['a'])
    const add = vi.fn<Add>(async () => {})
    expect((await run(s, add, { open: [] })).uploaded).toBe(1)
  })
  it('uploads oldest first, and only the waiting ones', async () => {
    const s = await freshStores()
    await keep(s, ['a', 'b'], { tx: 't1' })
    await new Promise((r) => setTimeout(r, 5)) // created_at has millisecond precision: two saves in one tick would be ordered by id
    await keep(s, ['c'], { tx: 't2' })
    const [a] = await s.receipts.list('A')
    await s.receipts.markFailed('A', a!.id, 'refused')
    const seen: string[] = []
    await run(s, async (_t, blob) => { seen.push(await blob.text()) })
    expect(seen).toEqual(['b', 'c'])
    expect((await s.receipts.list('A')).map((r) => r.status)).toEqual(['FAILED'])
  })
})

describe('failure, retry and backoff', () => {
  it('a lost connection keeps it waiting (attempt 1) and stops the run; the next run uploads both', async () => {
    const s = await freshStores()
    await keep(s, ['a', 'b'])
    const add = vi.fn<Add>().mockRejectedValueOnce(net())
    const r = await run(s, add)
    expect(r).toEqual({ uploaded: 0, failed: 0, stoppedBy: 'network' })
    expect(add).toHaveBeenCalledTimes(1) // the second receipt was not attempted
    expect(await s.receipts.list('A')).toMatchObject([{ status: 'WAITING', attempt_count: 1 }, { status: 'WAITING', attempt_count: 0 }])
    add.mockResolvedValue(undefined)
    expect(await run(s, add)).toEqual({ uploaded: 2, failed: 0, stoppedBy: null })
    expect(await s.receipts.list('A')).toEqual([])
  })
  it('a temporary server error five times becomes Not uploaded, then the run no longer touches it', async () => {
    const s = await freshStores()
    await keep(s, ['a'])
    const add = vi.fn<Add>().mockRejectedValue(temp())
    for (let i = 1; i < RECEIPT_MAX_ATTEMPTS; i++) {
      expect(await run(s, add)).toEqual({ uploaded: 0, failed: 0, stoppedBy: 'transient' })
      expect((await s.receipts.list('A'))[0]).toMatchObject({ status: 'WAITING', attempt_count: i })
    }
    expect(await run(s, add)).toEqual({ uploaded: 0, failed: 1, stoppedBy: 'transient' })
    expect((await s.receipts.list('A'))[0]).toMatchObject({ status: 'FAILED', attempt_count: RECEIPT_MAX_ATTEMPTS, last_error: temp().message })
    expect(add).toHaveBeenCalledTimes(RECEIPT_MAX_ATTEMPTS)
    expect(await run(s, add)).toEqual({ uploaded: 0, failed: 0, stoppedBy: null })
    expect(add).toHaveBeenCalledTimes(RECEIPT_MAX_ATTEMPTS)
  })
  it('a refusal makes it Not uploaded at once with the reason, and the next receipt is still tried', async () => {
    const s = await freshStores()
    await keep(s, ['a', 'b'])
    const add = vi.fn<Add>().mockRejectedValueOnce(refused()).mockResolvedValue(undefined)
    expect(await run(s, add)).toEqual({ uploaded: 1, failed: 1, stoppedBy: null })
    expect(await s.receipts.list('A')).toMatchObject([{ status: 'FAILED', attempt_count: 0, last_error: 'This wallet has reached its 100 receipts.' }])
  })
  it('an error that is not a ReceiptError counts like a temporary one, with a safe message', async () => {
    const s = await freshStores()
    await keep(s, ['a'])
    expect((await run(s, async () => { throw new Error('secret internals') })).stoppedBy).toBe('transient')
    expect((await s.receipts.list('A'))[0]!.last_error).toBe('Could not upload the receipt. Please try again.')
  })
  it('Retry puts it back to Waiting with attempts reset, and it uploads', async () => {
    const s = await freshStores()
    await keep(s, ['a'])
    await run(s, async () => { throw refused() })
    const [r] = await s.receipts.list('A')
    expect(r!.status).toBe('FAILED')
    await s.receipts.retry('A', r!.id)
    expect((await s.receipts.list('A'))[0]).toMatchObject({ status: 'WAITING', attempt_count: 0, last_error: null })
    const add = vi.fn<Add>(async () => {})
    expect((await run(s, add)).uploaded).toBe(1)
    expect(await s.receipts.list('A')).toEqual([])
  })
  it('a lost response then a retry sends the SAME receipt id (the server adds it once)', async () => {
    const s = await freshStores()
    await keep(s, ['a'])
    const ids: string[] = []
    const add: Add = async (_t, _b, _m, id) => { ids.push(id); if (ids.length === 1) throw net() }
    await run(s, add)
    await run(s, add)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
  })
})

describe('a transaction that is blocked, never saved or deleted first', () => {
  it('a BLOCKED create keeps its receipts waiting (not uploaded) until it is dismissed', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A'))
    await s.outbox.markBlocked('t1', 'rejected')
    await keep(s, ['a'])
    const add = vi.fn<Add>(async () => {})
    const open = new Set((await s.outbox.list('A')).filter((i) => i.op === 'CREATE').map((i) => i.id))
    expect(await uploadQueuedReceipts({ queue: s.receipts, userId: 'A', currentUserId: () => 'A', openCreateIds: open, add })).toEqual({ uploaded: 0, failed: 0, stoppedBy: null })
    expect(add).not.toHaveBeenCalled()
    expect((await s.receipts.list('A'))[0]!.status).toBe('WAITING')
  })
  it('dismissing it turns its receipts Not uploaded with the reason; retry and discard stay possible', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A'))
    await s.outbox.markBlocked('t1', 'rejected')
    await keep(s, ['a', 'b'])
    await s.outbox.discard('t1')
    await s.receipts.failForTransaction('A', 't1', 'The transaction was not saved, so this receipt could not be added.')
    const list = await s.receipts.list('A')
    expect(list.map((r) => [r.status, r.last_error])).toEqual(Array(2).fill(['FAILED', 'The transaction was not saved, so this receipt could not be added.']))
    await s.receipts.discard('A', list[0]!.id)
    expect(await s.receipts.list('A')).toHaveLength(1)
  })
  it('deleting an unsent create removes it from the outbox and its receipts from the device; nothing is uploaded', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A'))
    await keep(s, ['a', 'b'])
    await s.outbox.remove({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: null, base: null })
    expect(await s.receipts.removeForTransaction('A', 't1')).toBe(2)
    const add = vi.fn<Add>(async () => {})
    expect(await run(s, add)).toEqual({ uploaded: 0, failed: 0, stoppedBy: null })
    expect(add).not.toHaveBeenCalled()
    expect(await s.outbox.list('A')).toEqual([])
    expect(await s.receipts.hasAny('A')).toBe(false)
  })
})

describe('users', () => {
  it("the run for user B never lists, uploads or touches user A's receipts", async () => {
    const s = await freshStores()
    await keep(s, ['a'], { user: 'A' })
    const add = vi.fn<Add>(async () => {})
    expect(await run(s, add, { user: 'B' })).toEqual({ uploaded: 0, failed: 0, stoppedBy: null })
    expect(add).not.toHaveBeenCalled()
    expect(await s.receipts.list('A')).toHaveLength(1)
    expect(await s.receipts.list('B')).toEqual([])
  })
  it('stops when the signed-in user changes mid-run, keeping the rest', async () => {
    const s = await freshStores()
    await keep(s, ['a', 'b'])
    let me: string | null = 'A'
    const add = vi.fn<Add>(async () => { me = 'B' })
    expect(await run(s, add, { current: () => me })).toEqual({ uploaded: 1, failed: 0, stoppedBy: 'user-changed' })
    expect(add).toHaveBeenCalledTimes(1)
    expect(await s.receipts.list('A')).toHaveLength(1)
  })
  it('does not upload at all when nobody (or someone else) is signed in', async () => {
    const s = await freshStores()
    await keep(s, ['a'])
    const add = vi.fn<Add>(async () => {})
    expect((await run(s, add, { current: () => null })).stoppedBy).toBe('user-changed')
    expect(add).not.toHaveBeenCalled()
  })
})
