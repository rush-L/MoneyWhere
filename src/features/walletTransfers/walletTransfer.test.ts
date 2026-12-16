import { describe, expect, it } from 'vitest'
import { canDeleteLeg, canEditLeg, DELETE_NOTE, legLabel, lockedLegNote, parseWalletTransfer, recordError, type WalletTransferInfo } from './walletTransfer'

const names: Record<string, string> = { h1: 'GCash', c1: 'Visa' }
const ctx = { accountName: (id: string) => names[id] ?? 'Unknown account', creditIds: new Set(['c1']), recorderName: (id: string | null) => (id === 'me' ? 'You' : id === 'alice' ? 'Alice' : 'Former member') }
const info = (o: Partial<WalletTransferInfo> = {}): WalletTransferInfo => ({
  transaction_id: 'x', link_id: 'L', leg: 'out', state: 'both', other_wallet_id: 'w2', other_wallet_name: 'Trip', other_account_id: 't1', other_account_name: 'BPI', other_account_type: 'bank', can_manage: true, ...o,
})
const one = (o: Partial<WalletTransferInfo> = {}) => info({ state: 'one', other_wallet_id: null, other_wallet_name: null, other_account_id: null, other_account_name: null, other_account_type: null, can_manage: false, ...o })

describe('legLabel (spec 10.1, Shown as)', () => {
  it('a member of both: from → to accounts, then the other wallet', () => {
    expect(legLabel({ wallet_transfer_leg: 'out', account_id: 'h1', created_by: 'me' }, info(), ctx)).toEqual({ kind: 'Transfer out', text: 'Transfer out · GCash → BPI · Trip' })
    expect(legLabel({ wallet_transfer_leg: 'in', account_id: 'h1', created_by: 'me' }, info({ leg: 'in', other_account_name: 'Maya', other_wallet_name: 'Household' }), ctx)).toEqual({ kind: 'Transfer in', text: 'Transfer in · Maya → GCash · Household' })
  })
  it('into a credit account it is a Payment, on either side', () => {
    expect(legLabel({ wallet_transfer_leg: 'out', account_id: 'h1', created_by: 'me' }, info({ other_account_name: 'Visa', other_account_type: 'credit_card' }), ctx).text).toBe('Payment · GCash → Visa · Trip')
    expect(legLabel({ wallet_transfer_leg: 'in', account_id: 'c1', created_by: 'me' }, info({ leg: 'in', other_account_name: 'GCash', other_wallet_name: 'Household' }), ctx)).toEqual({ kind: 'Payment', text: 'Payment · GCash → Visa · Household' })
  })
  it('a loan or card as the source is still a plain Transfer out', () => {
    expect(legLabel({ wallet_transfer_leg: 'out', account_id: 'c1', created_by: 'me' }, info({ other_account_name: 'GCash' }), ctx).kind).toBe('Transfer out')
  })
  it('a member of only one wallet sees the recorder and nothing about the other wallet', () => {
    expect(legLabel({ wallet_transfer_leg: 'in', account_id: 'h1', created_by: 'alice' }, one({ leg: 'in' }), ctx).text).toBe('Transfer in · from Alice (another wallet)')
    expect(legLabel({ wallet_transfer_leg: 'out', account_id: 'h1', created_by: 'alice' }, one(), ctx).text).toBe('Transfer out · to another wallet · Alice')
    expect(legLabel({ wallet_transfer_leg: 'in', account_id: 'h1', created_by: null }, one({ leg: 'in' }), ctx).text).toBe('Transfer in · from Former member (another wallet)')
    expect(legLabel({ wallet_transfer_leg: 'in', account_id: 'c1', created_by: 'alice' }, one({ leg: 'in' }), ctx).kind).toBe('Payment')
    for (const l of ['in', 'out'] as const) expect(legLabel({ wallet_transfer_leg: l, account_id: 'h1', created_by: 'alice' }, one({ leg: l }), ctx).text).not.toMatch(/Trip|BPI|Household/)
  })
  it('after the other wallet was deleted', () => {
    expect(legLabel({ wallet_transfer_leg: 'in', account_id: 'h1', created_by: 'me' }, info({ leg: 'in', state: 'deleted' }), ctx).text).toBe('Transfer in · from a deleted wallet')
    expect(legLabel({ wallet_transfer_leg: 'out', account_id: 'h1', created_by: 'me' }, info({ state: 'deleted' }), ctx).text).toBe('Transfer out · to a deleted wallet')
  })
  it('without the link details (an old snapshot) it reads generically, with no name', () => {
    expect(legLabel({ wallet_transfer_leg: 'in', account_id: 'h1', created_by: 'alice' }, undefined, ctx).text).toBe('Transfer in · from another wallet')
    expect(legLabel({ wallet_transfer_leg: 'out', account_id: 'h1', created_by: 'alice' }, undefined, ctx).text).toBe('Transfer out · to another wallet')
  })
})

describe('who may change a side', () => {
  it('edit: the recorder while a member of both; delete: also when only the other wallet is gone', () => {
    expect([canEditLeg(info()), canDeleteLeg(info())]).toEqual([true, true])
    expect([canEditLeg(info({ state: 'deleted' })), canDeleteLeg(info({ state: 'deleted' }))]).toEqual([false, true])
    expect([canEditLeg(info({ can_manage: false })), canDeleteLeg(info({ can_manage: false }))]).toEqual([false, false])
    expect([canEditLeg(one()), canDeleteLeg(one())]).toEqual([false, false])
    expect([canEditLeg(undefined), canDeleteLeg(undefined)]).toEqual([false, false])
  })
  it('the note under a side says why it cannot be changed', () => {
    expect(lockedLegNote(info(), false)).toBeNull()
    expect(lockedLegNote(info(), true)).toMatch(/archived/)
    expect(lockedLegNote(one(), false)).toBe('Only the person who recorded this transfer can edit or delete it.')
    expect(lockedLegNote(info({ state: 'deleted', can_manage: false }), false)).toMatch(/other wallet was deleted/)
    expect(lockedLegNote(undefined, false)).toBe('This transfer moves money between two wallets. Edit or delete it from its details, online.')
  })
})

describe('input', () => {
  it('parses amount, date and note like any transfer', () => {
    expect(parseWalletTransfer({ amount: '1250.50', date: '2026-12-01', note: '  Rent ' })).toEqual({ ok: true, value: { amount_minor: 125050, date: '2026-12-01', note: 'Rent' } })
    expect(parseWalletTransfer({ amount: '10', date: '2026-12-01', note: '' })).toMatchObject({ ok: true, value: { note: null } })
  })
  it('refuses a bad amount, date or note', () => {
    expect(parseWalletTransfer({ amount: 'abc', date: '2026-12-01', note: '' })).toMatchObject({ ok: false })
    expect(parseWalletTransfer({ amount: '0', date: '2026-12-01', note: '' })).toEqual({ ok: false, error: 'Amount must be greater than zero.' })
    expect(parseWalletTransfer({ amount: '1', date: '2026-02-30', note: '' })).toEqual({ ok: false, error: 'Choose the transaction date.' })
    expect(parseWalletTransfer({ amount: '1', date: '2026-12-01', note: 'x'.repeat(501) })).toEqual({ ok: false, error: 'Note must be 500 characters or fewer.' })
  })
  it('the form needs the wallet and both accounts', () => {
    expect(recordError('a', 'b', '')).toBe('Choose the wallet to transfer to.')
    expect(recordError('', 'b', 'w')).toBe('Choose the account to transfer from.')
    expect(recordError('a', '', 'w')).toBe('Choose the account to transfer to.')
    expect(recordError('a', 'b', 'w')).toBeNull()
  })
  it('the delete note names the other wallet', () => {
    expect(DELETE_NOTE('Trip')).toBe('This also removes the matching entry in Trip.')
  })
})
