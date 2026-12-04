import { describe, expect, it } from 'vitest'
import { clearLastAccounts, lastAccountKey, readLastAccount, writeLastAccount, type KeyValueStorage } from './lastUsed'

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
    key: (i) => [...data.keys()][i] ?? null,
    get length() { return data.size },
  }
}
const broken: KeyValueStorage = {
  getItem: () => { throw new Error('blocked') },
  setItem: () => { throw new Error('full') },
  removeItem: () => { throw new Error('blocked') },
  key: () => { throw new Error('blocked') },
  get length(): number { throw new Error('blocked') },
}

describe('last used account', () => {
  it('uses the documented key', () => {
    expect(lastAccountKey('u1', 'w1')).toBe('moneywhere.lastAccount.u1.w1')
  })
  it('round-trips an account that is still loaded', () => {
    const s = memory()
    writeLastAccount(s, 'u1', 'w1', 'a1')
    expect(s.data.get('moneywhere.lastAccount.u1.w1')).toBe('a1')
    expect(readLastAccount(s, 'u1', 'w1', ['a0', 'a1'])).toBe('a1')
  })
  it('ignores an id that is not among the loaded accounts', () => {
    const s = memory()
    writeLastAccount(s, 'u1', 'w1', 'gone')
    expect(readLastAccount(s, 'u1', 'w1', ['a1'])).toBe('')
  })
  it('is scoped per user and wallet', () => {
    const s = memory()
    writeLastAccount(s, 'u1', 'w1', 'a1')
    expect(readLastAccount(s, 'u2', 'w1', ['a1'])).toBe('')
    expect(readLastAccount(s, 'u1', 'w2', ['a1'])).toBe('')
  })
  it('does not write an empty id', () => {
    const s = memory()
    writeLastAccount(s, 'u1', 'w1', '')
    expect(s.data.size).toBe(0)
  })
  it('never throws when storage is missing or blocked', () => {
    expect(readLastAccount(null, 'u', 'w', ['a'])).toBe('')
    expect(() => writeLastAccount(null, 'u', 'w', 'a')).not.toThrow()
    expect(() => clearLastAccounts(null, 'u')).not.toThrow()
    expect(readLastAccount(broken, 'u', 'w', ['a'])).toBe('')
    expect(() => writeLastAccount(broken, 'u', 'w', 'a')).not.toThrow()
    expect(() => clearLastAccounts(broken, 'u')).not.toThrow()
  })
  it('clears only the departing user\'s keys', () => {
    const s = memory()
    writeLastAccount(s, 'u1', 'w1', 'a1')
    writeLastAccount(s, 'u1', 'w2', 'a2')
    writeLastAccount(s, 'u2', 'w1', 'a3')
    s.setItem('moneywhere.dashboardWallet', 'w1')
    clearLastAccounts(s, 'u1')
    expect([...s.data.keys()].sort()).toEqual(['moneywhere.dashboardWallet', 'moneywhere.lastAccount.u2.w1'])
  })
})
