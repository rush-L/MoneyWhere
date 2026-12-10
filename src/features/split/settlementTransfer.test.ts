// Settlements recorded with a transfer (spec 9.6): the pure helpers and the service calls. Made-up names only.
import { describe, expect, it, vi } from 'vitest'
import { linkMap, parseTransferAccounts, settlementPaidText, transferRoute } from './settlementTransfer'
import { createSplitService, SplitError } from './splitService'

vi.spyOn(console, 'error').mockImplementation(() => {})

describe('helpers', () => {
  it('maps transfer ids to their settlement; unknown stays empty', () => {
    const m = linkMap([{ transfer_transaction_id: 't1', payer_user_id: 'a', receiver_user_id: 'b' }])
    expect(m.get('t1')).toMatchObject({ payer_user_id: 'a' })
    expect(m.get('t2')).toBeUndefined()
    expect(linkMap(undefined).size).toBe(0)
  })
  it('names the route, or nothing when an account is unknown', () => {
    const names: Record<string, string> = { g: 'GCash', b: 'BPI' }
    expect(transferRoute({ from: 'g', to: 'b' }, (id) => names[id])).toBe('GCash → BPI')
    expect(transferRoute({ from: 'g', to: 'x' }, (id) => names[id])).toBeNull()
    expect(transferRoute(undefined, (id) => names[id])).toBeNull()
  })
  it('says who paid whom', () => {
    const who = (id: string | null) => (id === 'a' ? 'Alice' : id === null ? 'Former member' : 'Bella')
    expect(settlementPaidText({ transfer_transaction_id: 't', payer_user_id: 'a', receiver_user_id: 'b' }, who)).toBe('Alice paid Bella')
    expect(settlementPaidText({ transfer_transaction_id: 't', payer_user_id: null, receiver_user_id: 'b' }, who)).toBe('Former member paid Bella')
    expect(settlementPaidText({ transfer_transaction_id: 't', payer_user_id: 'b', receiver_user_id: 'me' }, (id) => (id === 'me' ? 'You' : 'Bella'))).toBe('Bella paid you')
  })
  it('blocks a missing or repeated account', () => {
    expect(parseTransferAccounts('', 'b').ok).toBe(false)
    expect(parseTransferAccounts('a', '')).toMatchObject({ ok: false })
    expect(parseTransferAccounts('a', 'a')).toEqual({ ok: false, error: 'Choose two different accounts.' })
    expect(parseTransferAccounts('a', 'b')).toEqual({ ok: true })
  })
})

const v = { id: 's1', payer: 'b', receiver: 'a', amount_minor: 5000, date: '2026-11-03', note: 'Dinner', from_account_id: 'g', to_account_id: 'p' }
const rpcClient = (error: { code?: string; message?: string } | null) => {
  const rpc = vi.fn().mockResolvedValue({ data: error ? null : {}, error })
  return { client: { rpc } as never, rpc }
}

describe('recordWithTransfer', () => {
  it('sends one RPC with the client id, both parties, the amount and both accounts', async () => {
    const { client, rpc } = rpcClient(null)
    await createSplitService(client).recordWithTransfer('w1', v)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('record_settlement_with_transfer', {
      p_settlement_id: 's1', p_wallet_id: 'w1', p_payer: 'b', p_receiver: 'a', p_amount_minor: 5000, p_date: '2026-11-03', p_note: 'Dinner', p_from_account_id: 'g', p_to_account_id: 'p',
    })
  })
  it.each([
    [{ code: 'MW002', message: 'wallet is archived' }, 'This wallet is archived. Unarchive it to record or delete a settlement with a transfer.'],
    [{ code: 'MW024', message: 'x' }, 'This transfer belongs to a settlement. Delete the settlement in Balances instead.'],
    [{ code: '22023', message: 'choose two different accounts of this wallet' }, 'Choose two different accounts of one wallet you belong to.'],
    [{ code: '22023', message: 'the note is too long' }, 'Check the settlement: two different people of this wallet, an amount above zero, and a note of up to 200 characters.'],
    [{ code: '42501', message: 'not allowed' }, 'You can only record a settlement you pay or receive, unless you are the wallet owner.'],
    [{ code: '500', message: 'boom' }, 'Could not record the settlement. Please try again.'],
  ])('maps %j to a safe message', async (err, message) => {
    const { client } = rpcClient(err)
    const e = await createSplitService(client).recordWithTransfer('w1', v).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(SplitError)
    expect((e as Error).message).toBe(message)
  })
})

describe('removing a settlement that has a transfer', () => {
  const del = (result: { data: unknown; error: unknown }) => ({ from: () => ({ delete: () => ({ eq: () => ({ select: async () => result }) }) }) }) as never
  it('says the wallet is archived when the database answers MW002', async () => {
    const e = await createSplitService(del({ data: null, error: { code: 'MW002', message: 'wallet is archived' } })).remove('s1').catch((x: unknown) => x)
    expect((e as Error).message).toBe('This wallet is archived. Unarchive it to record or delete a settlement with a transfer.')
  })
  it('keeps the other messages', async () => {
    const e = await createSplitService(del({ data: [], error: null })).remove('s1').catch((x: unknown) => x)
    expect((e as Error).message).toMatch(/Only the person who recorded/)
  })
})

describe('transferRoutes and transferLinks', () => {
  it('reads each transfer\'s two accounts in chunks of 100 ids', async () => {
    const calls: string[][] = []
    const client = {
      from: () => ({
        select: () => ({
          in: (_c: string, ids: string[]) => ({ returns: async () => (calls.push(ids), { data: ids.map((id) => ({ id, account_id: 'g', destination_account_id: 'p' })), error: null }) }),
        }),
      }),
    } as never
    const ids = Array.from({ length: 150 }, (_, i) => `t${i}`)
    const r = await createSplitService(client).transferRoutes(ids)
    expect(calls.map((c) => c.length)).toEqual([100, 50])
    expect(r.t149).toEqual({ from: 'g', to: 'p' })
  })
  it('a failed read yields no routes instead of an error', async () => {
    const client = { from: () => ({ select: () => ({ in: () => ({ returns: async () => ({ data: null, error: { message: 'x' } }) }) }) }) } as never
    expect(await createSplitService(client).transferRoutes(['t1'])).toEqual({})
  })
  it('reads the transfers of this wallet that belong to a settlement of any wallet, through the links function', async () => {
    const calls: unknown[][] = []
    const b: Record<string, unknown> = {}
    b.range = (...a: unknown[]) => (calls.push(['range', ...a]), b)
    b.then = (res: (x: unknown) => unknown) => Promise.resolve({ data: [{ transfer_transaction_id: 't1', payer_user_id: null, receiver_user_id: null, other_wallet: true }], error: null }).then(res)
    const out = await createSplitService({ rpc: (...a: unknown[]) => (calls.push(['rpc', ...a]), b) } as never).transferLinks('w1')
    expect(out).toEqual([{ transfer_transaction_id: 't1', payer_user_id: null, receiver_user_id: null, other_wallet: true }])
    expect(calls).toContainEqual(['rpc', 'settlement_transfer_links', { p_wallet_id: 'w1' }])
  })
})
