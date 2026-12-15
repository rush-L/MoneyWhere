// Card interest (spec 7.2), offline layer: the link rides on the outbox CREATE and survives an edit of the unsent item, a second
// confirmation of the same charge and a card that lost its terms are BLOCKED with plain messages (never retried, dropped or
// rewritten), and an edit that changes the account or type of an interest expense is refused.
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { handledInterest, withInterestLink } from '../cards/cards'
import { createTransactionService } from '../transactions/transactionService'
import type { NewTransaction } from '../transactions/transaction'
import { CARD_TERMS_GONE_MESSAGE, classifyFailure, INTEREST_LOCKED_MESSAGE, INTEREST_TAKEN_MESSAGE, InterestLockedError, InterestTakenError, CardTermsGoneError } from './sync/errors'
import { syncOutbox } from './sync/syncEngine'
import { freshStores, queued } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const base: NewTransaction = { type: 'expense', account_id: 'visa', destination_account_id: null, category_id: 'fees', amount_minor: 30000, date: '2026-12-15', note: null }
const charge = (statement = '2026-11-15') => withInterestLink(base, { statementDate: statement })
const refusing = (error: { code: string; message: string; details?: string }) =>
  createTransactionService({ from: () => ({ insert: async () => ({ error, status: 409 }) }), rpc: async () => ({ data: null, error, status: 400 }) } as never)
const DUPLICATE = { code: '23505', message: 'duplicate key value violates unique constraint "transactions_card_interest_key"', details: 'Key (account_id, interest_statement_date)=(visa, 2026-11-15) already exists.' }

describe('confirming interest through the outbox', () => {
  it('queues an expense CREATE with the link that counts as handled at once', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', charge()))
    const items = await s.outbox.list('A')
    expect(items[0]).toMatchObject({ op: 'CREATE', payload: { type: 'expense', account_id: 'visa', interest_statement_date: '2026-11-15' } })
    expect(handledInterest({ txs: [], skips: [] }, items).has('visa|2026-11-15')).toBe(true)
  })
  it('editing an unsent confirmation keeps its link; the edit payload itself never carries one', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', charge()))
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 0, payload: { ...base, amount_minor: 29000, interest_statement_date: '2026-01-15' }, base: { id: 't1', ...base } as never })
    const [i] = await s.outbox.list('A')
    expect(i!.payload).toMatchObject({ amount_minor: 29000, interest_statement_date: '2026-11-15' })
  })
})

describe('refusals', () => {
  it('a second confirmation of the same charge is BLOCKED with the plain message and never retried', async () => {
    expect(classifyFailure(new InterestTakenError())).toBe('permanent')
    const s = await freshStores()
    const svc = refusing(DUPLICATE)
    let sends = 0
    await s.outbox.enqueue(queued('mine', 'A', charge()))
    const sync = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => { sends++; return svc.send(i.id, i.user_id, i.payload!) } })
    expect(await sync()).toMatchObject({ synced: 0, stoppedBy: null })
    expect(await sync()).toMatchObject({ synced: 0 })
    expect(sends).toBe(1)
    const [i] = await s.outbox.list('A')
    expect(i).toMatchObject({ status: 'BLOCKED', payload: charge(), last_error: INTEREST_TAKEN_MESSAGE })
    expect(INTEREST_TAKEN_MESSAGE).toBe('This interest charge was already recorded.')
  })
  it('a card that lost its terms is BLOCKED with its own message', async () => {
    expect(classifyFailure(new CardTermsGoneError())).toBe('permanent')
    const s = await freshStores()
    const svc = refusing({ code: 'MWC01', message: 'this card no longer has card terms' })
    await s.outbox.enqueue(queued('mine', 'A', charge()))
    await syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => svc.send(i.id, i.user_id, i.payload!) })
    expect((await s.outbox.list('A'))[0]).toMatchObject({ status: 'BLOCKED', last_error: CARD_TERMS_GONE_MESSAGE })
  })
  it('an online confirmation that loses the race is refused with the same message', async () => {
    await expect(refusing(DUPLICATE).send('x', 'A', charge())).rejects.toThrow(INTEREST_TAKEN_MESSAGE)
  })
  it('an edit that changes the account or type is refused with a plain message', async () => {
    const svc = refusing({ code: 'MWC03', message: 'locked' })
    await expect(svc.mutate({ mutationId: 'm', op: 'UPDATE', id: 't1', expectedVersion: 1, payload: base, ownOnly: true })).rejects.toBeInstanceOf(InterestLockedError)
    expect(classifyFailure(new InterestLockedError())).toBe('permanent')
    await expect(svc.update('t1', 1, base)).rejects.toThrow(INTEREST_LOCKED_MESSAGE)
  })
})
