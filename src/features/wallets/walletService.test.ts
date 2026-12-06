import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createWalletService, WalletError } from './walletService'

vi.spyOn(console, 'error').mockImplementation(() => {})

/** Fake of `from('wallets').update(patch).eq('id', id).select('id')`. */
const client = (res: { data?: unknown[] | null; error?: unknown }) => {
  const select = vi.fn().mockResolvedValue({ data: [], error: null, ...res })
  const eq = vi.fn(() => ({ select }))
  const update = vi.fn(() => ({ eq }))
  const from = vi.fn(() => ({ update }))
  return { from, update, eq, svc: createWalletService({ from } as unknown as SupabaseClient) }
}

/** Fake of `from('wallets').delete().eq('id', id).select('id')`. */
const delClient = (res: { data?: unknown[] | null; error?: unknown }) => {
  const select = vi.fn().mockResolvedValue({ data: [], error: null, ...res })
  const eq = vi.fn(() => ({ select }))
  const del = vi.fn(() => ({ eq }))
  const from = vi.fn(() => ({ delete: del }))
  return { from, del, eq, svc: createWalletService({ from } as unknown as SupabaseClient) }
}

describe('wallet delete', () => {
  it('deletes only the given wallet', async () => {
    const c = delClient({ data: [{ id: 'w1' }] })
    await c.svc.remove('w1')
    expect(c.from).toHaveBeenCalledWith('wallets')
    expect(c.eq).toHaveBeenCalledWith('id', 'w1')
  })
  it('no row deleted (RLS: not the owner, or already gone) is an error, never a silent success', async () => {
    await expect(delClient({ data: [] }).svc.remove('w1')).rejects.toBeInstanceOf(WalletError)
    await expect(delClient({ data: [] }).svc.remove('w1')).rejects.toThrow('Only the wallet owner')
  })
  it('a server error becomes a user-safe message without the raw error', async () => {
    const err = delClient({ error: { message: 'secret db detail', code: 'XX000' } }).svc.remove('w1')
    await expect(err).rejects.toBeInstanceOf(WalletError)
    await expect(err).rejects.not.toThrow(/secret/)
  })
})

describe('wallet rename', () => {
  it('updates only the name of the given wallet', async () => {
    const c = client({ data: [{ id: 'w1' }] })
    await c.svc.rename('w1', 'Home')
    expect(c.from).toHaveBeenCalledWith('wallets')
    expect(c.update).toHaveBeenCalledWith({ name: 'Home' })
    expect(c.eq).toHaveBeenCalledWith('id', 'w1')
  })
  it('no row updated (RLS: not the owner) is an error, never a silent success', async () => {
    await expect(client({ data: [] }).svc.rename('w1', 'Home')).rejects.toBeInstanceOf(WalletError)
    await expect(client({ data: [] }).svc.rename('w1', 'Home')).rejects.toThrow('Only the wallet owner')
  })
  it('a server error becomes a user-safe message without the raw error', async () => {
    const err = client({ error: { message: 'secret db detail', code: 'XX000' } }).svc.rename('w1', 'Home')
    await expect(err).rejects.toBeInstanceOf(WalletError)
    await expect(err).rejects.not.toThrow(/secret/)
  })
})

/** Fake of `rpc(name, args)`. */
const rpcClient = (res: { error?: unknown }) => {
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null, ...res })
  return { rpc, svc: createWalletService({ rpc } as unknown as SupabaseClient) }
}

describe('wallet archive / unarchive', () => {
  it('call the matching RPC with only the wallet id', async () => {
    const c = rpcClient({})
    await c.svc.archive('w1')
    await c.svc.unarchive('w1')
    expect(c.rpc).toHaveBeenNthCalledWith(1, 'archive_wallet', { p_wallet_id: 'w1' })
    expect(c.rpc).toHaveBeenNthCalledWith(2, 'unarchive_wallet', { p_wallet_id: 'w1' })
  })
  it('a non-owner refusal and any other error become user-safe messages without the raw error', async () => {
    const denied = rpcClient({ error: { code: '42501', message: 'secret' } }).svc
    await expect(denied.archive('w1')).rejects.toBeInstanceOf(WalletError)
    await expect(denied.archive('w1')).rejects.toThrow('Only the wallet owner')
    await expect(denied.unarchive('w1')).rejects.toThrow('Only the wallet owner')
    const other = rpcClient({ error: { code: 'XX000', message: 'secret db detail' } }).svc
    await expect(other.archive('w1')).rejects.toThrow('Nothing was changed')
    await expect(other.unarchive('w1')).rejects.not.toThrow(/secret/)
  })
})

describe('wallet mode (spec section 5)', () => {
  const rpcClient = (error: { code?: string } | null) => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error })
    return { rpc, svc: createWalletService({ rpc } as unknown as SupabaseClient) }
  }
  it('calls the owner-only RPC with the wallet and the mode', async () => {
    const c = rpcClient(null)
    await c.svc.setMode('w1', 'split')
    expect(c.rpc).toHaveBeenCalledWith('set_wallet_mode', { p_wallet_id: 'w1', p_mode: 'split' })
  })
  it('names why it was refused: not the owner, or archived', async () => {
    await expect(rpcClient({ code: '42501' }).svc.setMode('w1', 'split')).rejects.toThrow('Only the wallet owner can change the mode.')
    await expect(rpcClient({ code: 'MW002' }).svc.setMode('w1', 'split')).rejects.toThrow('This wallet is archived. Unarchive it to change its mode.')
    await expect(rpcClient({ code: 'XX000' }).svc.setMode('w1', 'shared_log')).rejects.toBeInstanceOf(WalletError)
  })
})
