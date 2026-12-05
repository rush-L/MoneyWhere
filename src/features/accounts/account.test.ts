import { describe, expect, it } from 'vitest'
import { accountFromSummary, accountLock, accountUpdatePatch, ACCOUNT_TYPES, canManageAccounts, creditFormValues, groupAccounts, lockNote, isBelowZeroAsset, parseNewAccount, type AccountType } from './account'

const ok = { name: ' GCash ', type: 'e_wallet', openingBalance: '10000', holder: ' Russel ' }

describe('parseNewAccount', () => {
  it('trims, converts to minor units, normalizes empty holder to null', () => {
    expect(parseNewAccount(ok)).toEqual({ ok: true, value: { name: 'GCash', type: 'e_wallet', openingBalanceMinor: 1000000, holder: 'Russel', creditLimitMinor: null, dueDay: null } })
    expect(parseNewAccount({ ...ok, holder: '  ', openingBalance: '' })).toMatchObject({ ok: true, value: { holder: null, openingBalanceMinor: 0 } })
  })
  it('rejects bad name, type, amount, long holder', () => {
    expect(parseNewAccount({ ...ok, name: ' ' }).ok).toBe(false)
    expect(parseNewAccount({ ...ok, name: 'x'.repeat(51) }).ok).toBe(false)
    expect(parseNewAccount({ ...ok, type: 'crypto' }).ok).toBe(false)
    expect(parseNewAccount({ ...ok, openingBalance: '1.234' }).ok).toBe(false)
    expect(parseNewAccount({ ...ok, openingBalance: 'abc' }).ok).toBe(false)
    expect(parseNewAccount({ ...ok, holder: 'x'.repeat(51) }).ok).toBe(false)
  })
  it('only debt accounts may start negative', () => {
    expect(parseNewAccount({ ...ok, openingBalance: '-5' }).ok).toBe(false)
    expect(parseNewAccount({ ...ok, type: 'loan', openingBalance: '-5' })).toMatchObject({ ok: true, value: { openingBalanceMinor: -500 } })
  })
})

describe('parseNewAccount: credit limit and due day', () => {
  const card = { name: 'Visa', type: 'credit_card', openingBalance: '', holder: '' }
  it('a card takes a limit and a due day', () => {
    expect(parseNewAccount({ ...card, creditLimit: ' 50000 ', dueDay: '15' })).toMatchObject({ ok: true, value: { creditLimitMinor: 5000000, dueDay: 15 } })
    expect(parseNewAccount({ ...card, creditLimit: '250.50', dueDay: '31' })).toMatchObject({ ok: true, value: { creditLimitMinor: 25050, dueDay: 31 } })
  })
  it('both are optional', () => {
    expect(parseNewAccount({ ...card, creditLimit: '', dueDay: '' })).toMatchObject({ ok: true, value: { creditLimitMinor: null, dueDay: null } })
    expect(parseNewAccount(card)).toMatchObject({ ok: true, value: { creditLimitMinor: null, dueDay: null } })
  })
  it('a loan takes a due day but never a limit', () => {
    expect(parseNewAccount({ ...card, type: 'loan', creditLimit: '5000', dueDay: '5' })).toMatchObject({ ok: true, value: { creditLimitMinor: null, dueDay: 5 } })
  })
  it('asset types never keep either, even if the form still holds text', () => {
    for (const type of ['cash', 'e_wallet', 'bank']) {
      expect(parseNewAccount({ ...card, type, creditLimit: '5000', dueDay: '5' })).toMatchObject({ ok: true, value: { creditLimitMinor: null, dueDay: null } })
    }
  })
  it('rejects a limit of zero or less, bad text, and a due day outside 1 to 31', () => {
    for (const creditLimit of ['0', '-1', 'abc', '1.234', '0.00']) expect(parseNewAccount({ ...card, creditLimit }).ok).toBe(false)
    for (const dueDay of ['0', '32', '-1', '1.5', 'x', '100']) expect(parseNewAccount({ ...card, dueDay }).ok).toBe(false)
    expect(parseNewAccount({ ...card, dueDay: '1' }).ok).toBe(true)
  })
  it('refuses a limit beyond the safe-integer range', () => {
    expect(parseNewAccount({ ...card, creditLimit: '90071992547409.92' }).ok).toBe(false)
  })
})

describe('creditFormValues', () => {
  it('formats for the form; empty when unset or missing in an old snapshot', () => {
    expect(creditFormValues({ creditLimitMinor: 5000000, dueDay: 7 })).toEqual({ creditLimit: '50000.00', dueDay: '7' })
    expect(creditFormValues({ creditLimitMinor: null, dueDay: null })).toEqual({ creditLimit: '', dueDay: '' })
    expect(creditFormValues({})).toEqual({ creditLimit: '', dueDay: '' })
  })
})

describe('accountFromSummary', () => {
  it('maps the server aggregate row; balances are taken as given', () => {
    const a = accountFromSummary({
      account_id: 'a', wallet_id: 'w', account_name: 'Cash', account_type: 'cash', holder: null, currency: 'PHP',
      opening_balance_minor: 12345, current_balance_minor: 20000, has_transactions: true, credit_limit_minor: null, due_day: null,
    })
    expect(a).toEqual({ id: 'a', walletId: 'w', name: 'Cash', type: 'cash', holder: null, currency: 'PHP', openingBalanceMinor: 12345, currentBalanceMinor: 20000, hasTransactions: true, creditLimitMinor: null, dueDay: null })
    const c = accountFromSummary({
      account_id: 'c', wallet_id: 'w', account_name: 'Visa', account_type: 'credit_card', holder: null, currency: 'PHP',
      opening_balance_minor: 0, current_balance_minor: -5000, has_transactions: false, credit_limit_minor: 9000000, due_day: 12,
    })
    expect(c).toMatchObject({ currentBalanceMinor: -5000, creditLimitMinor: 9000000, dueDay: 12 })
  })
})

describe('accountUpdatePatch', () => {
  const v = { name: 'N', type: 'bank' as const, openingBalanceMinor: 5, holder: null, creditLimitMinor: null, dueDay: null }
  it('sends every editable column before transactions', () => {
    expect(accountUpdatePatch({ hasTransactions: false }, v)).toEqual({ name: 'N', type: 'bank', opening_balance_minor: 5, holder: null, credit_limit_minor: null, due_day: null })
  })
  it('sends no type or opening balance once transactions exist', () => {
    expect(accountUpdatePatch({ hasTransactions: true }, v)).toEqual({ name: 'N', holder: null, credit_limit_minor: null, due_day: null })
  })
  it('credit limit and due day are editable after transactions exist (not part of the history lock)', () => {
    const card = { ...v, type: 'credit_card' as const, creditLimitMinor: 7500000, dueDay: 20 }
    expect(accountUpdatePatch({ hasTransactions: true }, card)).toEqual({ name: 'N', holder: null, credit_limit_minor: 7500000, due_day: 20 })
    expect(accountUpdatePatch({ hasTransactions: false }, card)).toMatchObject({ type: 'credit_card', credit_limit_minor: 7500000, due_day: 20 })
  })
})

const acc = (id: string, type: AccountType, currentBalanceMinor = 0, hasTransactions = false) => ({ id, type, currentBalanceMinor, hasTransactions })

describe('groupAccounts', () => {
  it('maps every account type to its group', () => {
    const groups = groupAccounts(ACCOUNT_TYPES.map((t) => acc(t, t)))
    expect(groups.map((g) => [g.label, g.accounts.map((a) => a.type)])).toEqual([
      ['Cash & bank', ['cash', 'e_wallet', 'bank']],
      ['Credit cards & loans', ['credit_card', 'loan']],
    ])
  })
  it('omits a group with no accounts', () => {
    expect(groupAccounts([acc('a', 'bank')]).map((g) => g.id)).toEqual(['cash_bank'])
    expect(groupAccounts([acc('a', 'loan')]).map((g) => g.id)).toEqual(['credit_loans'])
    expect(groupAccounts([])).toEqual([])
  })
  it('keeps the given (creation) order inside each group; it never sorts', () => {
    const input = [acc('z', 'loan'), acc('m', 'bank'), acc('b', 'credit_card'), acc('a', 'cash'), acc('k', 'e_wallet')]
    expect(groupAccounts(input).map((g) => g.accounts.map((a) => a.id))).toEqual([['m', 'a', 'k'], ['z', 'b']])
  })
  it('never drops an account, even one with an unexpected type', () => {
    const odd = acc('x', 'crypto' as AccountType)
    const groups = groupAccounts([acc('a', 'loan'), odd])
    expect(groups.flatMap((g) => g.accounts)).toHaveLength(2)
    expect(groups[0]!.accounts).toContain(odd)
  })
  it('adds up nothing: the groups carry only accounts', () => {
    expect(Object.keys(groupAccounts([acc('a', 'cash', 500)])[0]!).sort()).toEqual(['accounts', 'id', 'label'])
  })
})

describe('isBelowZeroAsset', () => {
  it('flags only a negative cash, e-wallet or bank balance', () => {
    expect(isBelowZeroAsset(acc('a', 'cash', -1))).toBe(true)
    expect(isBelowZeroAsset(acc('a', 'e_wallet', -50000))).toBe(true)
    expect(isBelowZeroAsset(acc('a', 'bank', -1))).toBe(true)
  })
  it('never flags zero or a positive balance', () => {
    expect(isBelowZeroAsset(acc('a', 'cash', 0))).toBe(false)
    expect(isBelowZeroAsset(acc('a', 'bank', 1))).toBe(false)
  })
  it('never flags a credit card or loan, whatever its balance', () => {
    expect(isBelowZeroAsset(acc('a', 'credit_card', -500000))).toBe(false)
    expect(isBelowZeroAsset(acc('a', 'loan', -1))).toBe(false)
  })
})

describe('accountLock (server transactions plus pending ones)', () => {
  const none = new Set<string>()
  it('an unused account is editable and deletable', () => {
    expect(accountLock(acc('a', 'cash'), none)).toEqual({ locked: false, pendingOnly: false, canDelete: true })
  })
  it('server transactions lock type and opening balance and block delete (existing rule)', () => {
    expect(accountLock(acc('a', 'cash', 0, true), none)).toEqual({ locked: true, pendingOnly: false, canDelete: false })
  })
  it('an account used only by pending transactions is locked and cannot be deleted', () => {
    expect(accountLock(acc('a', 'cash'), new Set(['a']))).toEqual({ locked: true, pendingOnly: true, canDelete: false })
  })
  it('pending use of another account changes nothing', () => {
    expect(accountLock(acc('a', 'cash'), new Set(['b']))).toEqual({ locked: false, pendingOnly: false, canDelete: true })
  })
  it('server and pending together is not "pending only"', () => {
    expect(accountLock(acc('a', 'cash', 0, true), new Set(['a']))).toEqual({ locked: true, pendingOnly: false, canDelete: false })
  })
  it('a locked account still sends no type or opening balance', () => {
    const v = { name: 'N', type: 'bank' as const, openingBalanceMinor: 5, holder: null, creditLimitMinor: null, dueDay: null }
    const locked = accountLock(acc('a', 'cash'), new Set(['a'])).locked
    expect(accountUpdatePatch({ hasTransactions: locked }, v)).toEqual({ name: 'N', holder: null, credit_limit_minor: null, due_day: null })
  })
})

describe('canManageAccounts', () => {
  it('owners manage accounts when the data is live', () => expect(canManageAccounts('owner', false)).toBe(true))
  it('owners are offered nothing while showing a saved snapshot', () => expect(canManageAccounts('owner', true)).toBe(false))
  it('members never manage accounts', () => {
    expect(canManageAccounts('member', false)).toBe(false)
    expect(canManageAccounts('member', true)).toBe(false)
  })
})

describe('lock explanations', () => {
  it('say why, and the two reasons stay distinct', () => {
    expect(lockNote(false)).toBe('Account type and opening balance are locked because this account has transactions.')
    expect(lockNote(true)).toBe('Account type and opening balance are locked until pending transactions sync.')
  })
  it('match the lock the rules report', () => {
    const none = new Set<string>()
    expect(lockNote(accountLock(acc('a', 'cash', 0, true), none).pendingOnly)).toBe(lockNote(false))
    expect(lockNote(accountLock(acc('a', 'cash'), new Set(['a'])).pendingOnly)).toBe(lockNote(true))
  })
})
