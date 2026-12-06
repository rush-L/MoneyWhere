import { describe, expect, it } from 'vitest'
import { activeWallets, ARCHIVE_OFFLINE_MESSAGE, ARCHIVE_PENDING_MESSAGE, archiveBlockReason, ARCHIVED_MESSAGE, hasPendingForWallet, isArchived, parseWalletName, splitByArchive, walletFromRow } from './wallet'

describe('hasPendingForWallet', () => {
  it('any queued item of this wallet blocks, in any status', () => {
    for (const status of ['PENDING', 'SYNCING', 'FAILED', 'BLOCKED', 'CONFLICT']) expect(hasPendingForWallet([{ wallet_id: 'w1', status }], 'w1')).toBe(true)
  })
  it('items of other wallets and an empty queue do not', () => {
    expect(hasPendingForWallet([{ wallet_id: 'w2' }], 'w1')).toBe(false)
    expect(hasPendingForWallet([], 'w1')).toBe(false)
  })
})

describe('walletFromRow', () => {
  const row = { id: 'w', name: 'Home', currency: 'PHP', mode: 'shared_log', created_at: 'c' }
  it('maps owner and member roles', () => {
    expect(walletFromRow({ ...row, wallet_members: [{ role: 'owner' }] })).toEqual({
      id: 'w', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: 'c', archivedAt: null,
    })
    expect(walletFromRow({ ...row, wallet_members: [{ role: 'member' }] }).role).toBe('member')
  })
  it('reads the Split mode; anything else (or a snapshot from before Split mode) is Shared Log', () => {
    expect(walletFromRow({ ...row, mode: 'split', wallet_members: [{ role: 'owner' }] }).mode).toBe('split')
    expect(walletFromRow({ ...row, mode: 'weird', wallet_members: [{ role: 'owner' }] }).mode).toBe('shared_log')
  })
  it('defaults to the least-privileged role when membership is missing', () => {
    expect(walletFromRow({ ...row, wallet_members: [] }).role).toBe('member')
  })
})

describe('parseWalletName', () => {
  it('trims', () => expect(parseWalletName('  Home ')).toEqual({ ok: true, name: 'Home' }))
  it('rejects empty and over-long', () => {
    expect(parseWalletName('   ').ok).toBe(false)
    expect(parseWalletName('x'.repeat(51)).ok).toBe(false)
    expect(parseWalletName('x'.repeat(50)).ok).toBe(true)
  })
})

describe('archive helpers', () => {
  const a = { id: 'a', archivedAt: null }, b = { id: 'b', archivedAt: '2026-10-01T00:00:00Z' }, legacy = { id: 'c', archivedAt: undefined }
  it('maps archived_at, and a row without it is active', () => {
    const row = { id: 'w', name: 'Home', currency: 'PHP', mode: 'shared_log', created_at: 'c', wallet_members: [{ role: 'owner' }] }
    expect(walletFromRow({ ...row, archived_at: '2026-10-01T00:00:00Z' }).archivedAt).toBe('2026-10-01T00:00:00Z')
    expect(walletFromRow(row).archivedAt).toBeNull()
  })
  it('isArchived / activeWallets / splitByArchive; a cached wallet lacking archivedAt is active', () => {
    expect(isArchived(a)).toBe(false)
    expect(isArchived(b)).toBe(true)
    expect(isArchived(legacy)).toBe(false)
    expect(activeWallets([a, b, legacy])).toEqual([a, legacy])
    expect(splitByArchive([a, b, legacy])).toEqual({ active: [a, legacy], archived: [b] })
  })
  it('archiving is blocked offline and by any outbox item of that wallet only', () => {
    expect(archiveBlockReason(false, [], 'w1')).toBe(ARCHIVE_OFFLINE_MESSAGE)
    expect(archiveBlockReason(true, [{ wallet_id: 'w1' }], 'w1')).toBe(ARCHIVE_PENDING_MESSAGE)
    expect(archiveBlockReason(true, [{ wallet_id: 'w2' }], 'w1')).toBeNull()
  })
  it('the user-facing message is the spec text', () => {
    expect(ARCHIVED_MESSAGE).toBe('This wallet is archived. The owner can unarchive it to add or change transactions.')
  })
})
