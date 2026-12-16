import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { WALLET_TRANSFER_MESSAGE } from '../offline/sync/errors'
import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import { CHOOSE_MESSAGE, CONFLICT_MESSAGE, createWalletTransferService, WalletTransferConflictError, WalletTransferError } from './walletTransferService'

const client = (data: unknown, error: { code?: string; message?: string } | null = null) => {
  const rpc = vi.fn(async () => ({ data, error }))
  return { rpc, svc: createWalletTransferService({ rpc } as unknown as SupabaseClient) }
}
const v = { id: 'L1', from_account_id: 'a', to_account_id: 'b', amount_minor: 5000, date: '2026-12-01', note: null }

describe('the wallet transfer service', () => {
  it('records with one call: the device-generated id, both accounts, amount, date and note', async () => {
    const { rpc, svc } = client({ link_id: 'L1' })
    expect(await svc.record(v)).toBe('L1')
    expect(rpc).toHaveBeenCalledWith('record_wallet_transfer', { p_link_id: 'L1', p_from_account_id: 'a', p_to_account_id: 'b', p_amount_minor: 5000, p_date: '2026-12-01', p_note: null })
  })
  it.each([
    ['MW002', 'wallet is archived', ARCHIVED_MESSAGE],
    ['MW025', 'x', WALLET_TRANSFER_MESSAGE],
    ['22023', 'choose one account of this wallet and one account of another wallet you belong to', CHOOSE_MESSAGE],
    ['22023', 'both wallets must use the same currency', 'Both wallets must use the same currency.'],
    ['22023', 'transfer id reused', 'This transfer was already recorded with different details. Start a new one.'],
    ['22023', 'the amount must be greater than zero', 'Check the amount, the date and the note.'],
    ['42501', 'not allowed', 'Only the person who recorded this transfer, while a member of both wallets, can change it.'],
    ['XX000', 'boom', 'Could not record the transfer. Please try again.'],
  ])('maps %s (%s) to a user-safe message', async (code, message, expected) => {
    const { svc } = client(null, { code, message })
    const e = await svc.record(v).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(WalletTransferError)
    expect((e as Error).message).toBe(expected)
  })
  it('the refusal for an unknown account never names another wallet', async () => {
    const { svc } = client(null, { code: '22023', message: 'choose one account of this wallet and one account of another wallet you belong to' })
    expect(await svc.record(v).catch((x: Error) => x.message)).toBe(CHOOSE_MESSAGE)
    expect(CHOOSE_MESSAGE).not.toMatch(/account of (?!this|another)/)
  })
  it('update and remove send the version the editor saw; a stale version is a conflict, not an overwrite', async () => {
    const ok = client({ status: 'APPLIED', version: 4 })
    await ok.svc.update('L1', 3, { amount_minor: 7000, date: '2026-12-02', note: 'x' })
    expect(ok.rpc).toHaveBeenCalledWith('update_wallet_transfer', { p_link_id: 'L1', p_expected_version: 3, p_amount_minor: 7000, p_date: '2026-12-02', p_note: 'x' })
    await ok.svc.remove('L1', 4)
    expect(ok.rpc).toHaveBeenLastCalledWith('delete_wallet_transfer', { p_link_id: 'L1', p_expected_version: 4 })
    const stale = client({ status: 'CONFLICT', version: 9 })
    const e1 = await stale.svc.update('L1', 3, { amount_minor: 1, date: '2026-12-02', note: null }).catch((x: unknown) => x)
    expect(e1).toBeInstanceOf(WalletTransferConflictError)
    expect((e1 as Error).message).toBe(CONFLICT_MESSAGE)
    expect(await stale.svc.remove('L1', 3).catch((x: unknown) => x)).toBeInstanceOf(WalletTransferConflictError)
  })
  it('a repeated delete after a lost response (ALREADY_GONE) is harmless', async () => {
    await expect(client({ status: 'ALREADY_GONE' }).svc.remove('L1', 1)).resolves.toBeUndefined()
  })
  it('info returns the rows, or nothing; a failure is a safe error', async () => {
    expect(await client([{ transaction_id: 'x' }]).svc.info('w1')).toEqual([{ transaction_id: 'x' }])
    expect(await client(null).svc.info('w1')).toEqual([])
    expect(await client(null, { code: 'XX', message: 'boom' }).svc.info('w1').catch((x: Error) => x.message)).toBe('Could not load the transfers between wallets. Please try again.')
  })
})
