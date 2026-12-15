import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { createAccountService } from '../accounts/accountService'
import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import type { Account } from '../accounts/account'
import { createInstallmentService, createMessage, extraMessage, InstallmentError } from './installmentService'
import { EXTRA_REST_TOO_SMALL, EXTRA_TOO_LARGE } from '../../domain/finance'
import { type NewPlan } from './installments'

type Result = { data?: unknown; error?: { code?: string; message?: string } | null }
function fakeClient(script: { tables?: Record<string, Result | ((op: string) => Result)>; rpc?: Result }) {
  const log: { table: string; op: string; args: unknown[] }[] = []
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = []
  const from = (table: string) => {
    let op = 'select'
    const run = () => {
      const r = script.tables?.[table]
      const res = typeof r === 'function' ? r(op) : (r ?? { data: [], error: null })
      return Promise.resolve({ data: res.data ?? null, error: res.error ?? null })
    }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'or', 'order', 'not', 'range']) b[m] = (...args: unknown[]) => (log.push({ table, op: m, args }), b)
    for (const m of ['insert', 'update', 'delete']) b[m] = (...args: unknown[]) => ((op = m), log.push({ table, op: m, args }), b)
    b.returns = run
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad)
    return b
  }
  const rpc = (fn: string, args: Record<string, unknown>) => (rpcCalls.push({ fn, args }), Promise.resolve({ data: script.rpc?.data ?? null, error: script.rpc?.error ?? null }))
  return { client: { from, rpc } as unknown as SupabaseClient, log, rpcCalls }
}

const NEW: NewPlan = {
  planId: 'plan-1', accountId: 'visa', payFromId: 'cash', principal: 1000000, fee: 30000, count: 3, firstDate: '2026-11-15', note: 'Laptop', existingPurchaseId: null,
  newPurchase: { id: 'buy-1', categoryId: 'c1', date: '2026-10-20', note: 'Laptop', paidBy: 'me' }, feeTransactionId: 'fee-1', feeCategoryId: 'c2', purchaseSplit: null, feeSplit: null,
}
const planRow = { id: 'plan-1', wallet_id: 'w1', account_id: 'visa', principal_minor: 1000000 }

describe('create', () => {
  it('is one RPC call with the ids from the device and every input, never separate inserts', async () => {
    const { client, rpcCalls, log } = fakeClient({ rpc: { data: planRow } })
    const plan = await createInstallmentService(client).create(NEW)
    expect(plan).toEqual(planRow)
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]).toEqual({
      fn: 'create_installment_plan',
      args: {
        p_plan_id: 'plan-1', p_account_id: 'visa', p_principal_minor: 1000000, p_payment_count: 3, p_first_payment_date: '2026-11-15', p_fee_minor: 30000, p_pay_from_account_id: 'cash', p_note: 'Laptop',
        p_existing_purchase_id: null, p_new_purchase_id: 'buy-1', p_purchase_category_id: 'c1', p_purchase_date: '2026-10-20', p_purchase_note: 'Laptop', p_purchase_paid_by: 'me', p_fee_transaction_id: 'fee-1', p_fee_category_id: 'c2', p_purchase_split: null, p_fee_split: null,
      },
    })
    expect(log).toEqual([]) // nothing is written through the tables, and nothing goes through the outbox
  })
  it('an existing expense and a loan schedule send their own shapes', async () => {
    const { client, rpcCalls } = fakeClient({ rpc: { data: planRow } })
    const svc = createInstallmentService(client)
    await svc.create({ ...NEW, principal: null, existingPurchaseId: 'tx-9', newPurchase: null })
    await svc.create({ ...NEW, accountId: 'car', fee: 0, feeTransactionId: null, feeCategoryId: null, newPurchase: null })
    expect(rpcCalls[0]!.args).toMatchObject({ p_principal_minor: null, p_existing_purchase_id: 'tx-9', p_new_purchase_id: null, p_purchase_category_id: null })
    expect(rpcCalls[1]!.args).toMatchObject({ p_account_id: 'car', p_fee_minor: 0, p_fee_transaction_id: null, p_new_purchase_id: null })
  })
  it('converting an existing expense passes the fee split (p_fee_split) with p_existing_purchase_id, and never a purchase split', async () => {
    const { client, rpcCalls } = fakeClient({ rpc: { data: planRow } })
    const feeSplit = { method: 'equal' as const, shares: [{ user_id: 'me', amount_minor: 15000 }, { user_id: 'bella', amount_minor: 15000 }] }
    await createInstallmentService(client).create({ ...NEW, principal: null, existingPurchaseId: 'tx-9', newPurchase: null, feeSplit })
    expect(rpcCalls[0]!.args).toMatchObject({ p_existing_purchase_id: 'tx-9', p_new_purchase_id: null, p_fee_split: feeSplit, p_purchase_split: null })
  })
  it('database refusals become plain messages and never raw text', async () => {
    const msg = async (error: { code?: string; message?: string }) => (await createInstallmentService(fakeClient({ rpc: { error } }).client).create(NEW).catch((e: unknown) => e)) as Error
    expect((await msg({ code: 'MW002', message: 'wallet archived' })).message).toBe(ARCHIVED_MESSAGE)
    expect((await msg({ code: 'MW006', message: 'this expense is already in an installment plan' })).message).toBe('This expense is already in an installment plan.')
    expect((await msg({ code: 'MW006', message: 'only an expense on this card can start a plan' })).message).toMatch(/Only an expense on this credit card/)
    expect((await msg({ code: 'MW001', message: 'x' })).message).toMatch(/expense category/)
    expect((await msg({ code: '42501', message: 'not allowed' })).message).toMatch(/members of the wallet/)
    const unknown = await msg({ code: 'XX000', message: 'secret internals' })
    expect(unknown).toBeInstanceOf(InstallmentError)
    expect(unknown.message).not.toContain('secret')
    expect(unknown.message).toMatch(/Nothing was saved/)
  })
  it('sends the purchase and fee splits as given, and a split refusal shows the split message with nothing saved', async () => {
    const purchaseSplit = { method: 'equal' as const, shares: [{ user_id: 'me', amount_minor: 1000000 }] }
    const feeSplit = { method: 'equal' as const, shares: [{ user_id: 'me', amount_minor: 30000 }] }
    const ok = fakeClient({ rpc: { data: planRow } })
    await createInstallmentService(ok.client).create({ ...NEW, purchaseSplit, feeSplit })
    expect(ok.rpcCalls[0]!.args).toMatchObject({ p_purchase_split: purchaseSplit, p_fee_split: feeSplit })
    const msg = (code: string) => createMessage({ code, message: 'x' })
    expect(msg('MW011')).toMatch(/^The split includes someone who is no longer a member\. Nothing was saved/)
    expect(msg('MW012')).toMatch(/shares do not add up/)
    expect(msg('MW013')).toMatch(/A transfer cannot be split/)
  })
  it('a network failure says plans need a connection', async () => {
    const e = (await createInstallmentService(fakeClient({ rpc: { error: { message: 'TypeError: Failed to fetch' } } }).client).create(NEW).catch((x: unknown) => x)) as Error
    expect(e.message).toMatch(/online/)
    expect(createMessage({ code: 'MW006', message: 'the first payment cannot be before the purchase' })).toMatch(/first payment/)
  })
})

describe('load, update, end, delete', () => {
  it('loads plans and the payment links together, or fails as a whole', async () => {
    const ok = fakeClient({ tables: { installment_plans: { data: [planRow] }, transactions: { data: [{ installment_plan_id: 'plan-1', installment_number: 1 }] } } })
    expect(await createInstallmentService(ok.client).load('w1')).toEqual({ plans: [{ ...planRow, extras: [] }], planLinks: [{ installment_plan_id: 'plan-1', installment_number: 1 }] })
    const bad = fakeClient({ tables: { installment_plans: { data: [planRow] }, transactions: { error: { code: 'x' } } } })
    await expect(createInstallmentService(bad.client).load('w1')).rejects.toBeInstanceOf(InstallmentError)
  })
  it('only note and Pay from are sent on update; no row updated is a permission message', async () => {
    const { client, log } = fakeClient({ tables: { installment_plans: { data: [{ id: 'plan-1' }] } } })
    await createInstallmentService(client).update('plan-1', { note: 'x', pay_from_account_id: null })
    expect(log.find((l) => l.op === 'update')!.args[0]).toEqual({ note: 'x', pay_from_account_id: null })
    const none = fakeClient({ tables: { installment_plans: { data: [] } } })
    await expect(createInstallmentService(none.client).update('plan-1', { note: null, pay_from_account_id: null })).rejects.toThrow(/created this plan, or the wallet owner/)
    await expect(createInstallmentService(none.client).setEnded('plan-1', true)).rejects.toThrow(/created this plan/)
    await expect(createInstallmentService(none.client).remove('plan-1')).rejects.toThrow(/created this plan/)
  })
  it('End plan stamps a time and Resume plan clears it', async () => {
    const { client, log } = fakeClient({ tables: { installment_plans: { data: [{ id: 'plan-1' }] } } })
    const svc = createInstallmentService(client)
    await svc.setEnded('plan-1', true)
    await svc.setEnded('plan-1', false)
    const updates = log.filter((l) => l.op === 'update').map((l) => (l.args[0] as { ended_at: string | null }).ended_at)
    expect(typeof updates[0]).toBe('string')
    expect(updates[1]).toBeNull()
  })
})

describe('accounts in use', () => {
  it('the in-use message names the plan', async () => {
    const { client } = fakeClient({ tables: { installment_plans: { data: [{ note: 'Laptop' }] } } })
    expect(await createInstallmentService(client).inUseMessage('visa')).toBe('This account is used by the installment plan "Laptop". Change or delete it first.')
    expect(await createInstallmentService(fakeClient({ tables: { installment_plans: { data: [] } } }).client).inUseMessage('visa')).toBeNull()
    expect(await createInstallmentService(fakeClient({ tables: { installment_plans: { error: { code: 'x' } } } }).client).inUseMessage('visa')).toBeNull()
  })
  it('deleting an account a plan uses (foreign key refusal) names the plan', async () => {
    const account = { id: 'car' } as Account
    const { client } = fakeClient({ tables: { accounts: { error: { code: '23503' } }, recurring_rules: { data: [] }, installment_plans: { data: [{ note: 'Car' }] } } })
    await expect(createAccountService(client).remove(account)).rejects.toThrow('"Car"')
  })
  it('a type change refused because a plan uses the account says so', async () => {
    const account = { id: 'car', name: 'Car', type: 'loan', openingBalanceMinor: 0, holder: null, hasTransactions: false } as unknown as Account
    const { client } = fakeClient({ tables: { accounts: { error: { code: 'MW007' } } } })
    await expect(createAccountService(client).update(account, { name: 'Car', type: 'cash', openingBalanceMinor: 0, holder: null, creditLimitMinor: null, dueDay: null })).rejects.toThrow(/installment plan uses this account/)
  })
})

describe('loan schedules with a rate (spec 9.5)', () => {
  const LOAN: NewPlan = { ...NEW, accountId: 'car', fee: 0, feeTransactionId: null, feeCategoryId: null, newPurchase: null, rateBp: 1250, interestCategoryId: 'int' }
  it('go through create_loan_schedule with the rate and interest category, and only the loan fields', async () => {
    const { client, rpcCalls } = fakeClient({ rpc: { data: planRow } })
    await createInstallmentService(client).create(LOAN)
    await createInstallmentService(client).create({ ...LOAN, rateBp: 0, interestCategoryId: null })
    expect(rpcCalls[0]).toEqual({
      fn: 'create_loan_schedule',
      args: { p_plan_id: 'plan-1', p_account_id: 'car', p_principal_minor: 1000000, p_payment_count: 3, p_first_payment_date: '2026-11-15', p_annual_rate_bp: 1250, p_interest_category_id: 'int', p_pay_from_account_id: 'cash', p_note: 'Laptop', p_interest_method: 'annuity' },
    })
    expect(rpcCalls[1]!.args).toMatchObject({ p_annual_rate_bp: 0, p_interest_category_id: null })
    await createInstallmentService(client).create({ ...LOAN, interestMethod: 'add_on' })
    expect(rpcCalls[2]!.args).toMatchObject({ p_interest_method: 'add_on' })
  })
  it('refusals become plain messages', () => {
    expect(createMessage({ code: 'MW006', message: 'the amount is too small for this rate and number of payments' })).toBe('The amount is too small for this rate and number of payments.')
    expect(createMessage({ code: 'MW006', message: 'the total of the payments is too large' })).toBe('The total of the payments is too large.')
    expect(createMessage({ code: 'MW006', message: 'a loan schedule needs a loan account' })).toBe('A loan schedule is for a Loan account.')
    expect(createMessage({ code: 'MW006', message: 'an interest rate needs an interest category' })).toMatch(/needs an interest category/)
    expect(createMessage({ code: '23503', message: 'fk' })).toMatch(/expense category of this wallet/)
  })
  it('the interest category is sent on update only when given, and a wrong one says so', async () => {
    const { client, log } = fakeClient({ tables: { installment_plans: { data: [{ id: 'plan-1' }] } } })
    await createInstallmentService(client).update('plan-1', { note: null, pay_from_account_id: null, interest_category_id: 'int2' })
    expect(log.find((l) => l.op === 'update')!.args[0]).toEqual({ note: null, pay_from_account_id: null, interest_category_id: 'int2' })
    const bad = fakeClient({ tables: { installment_plans: { error: { code: 'MW001' } } } })
    await expect(createInstallmentService(bad.client).update('plan-1', { note: null, pay_from_account_id: null, interest_category_id: 'inc' })).rejects.toThrow(/expense category of this wallet/)
  })
  it('a category used as a plan\'s interest category names the plan when it cannot be deleted', async () => {
    const { client } = fakeClient({ tables: { installment_plans: { data: [{ note: 'Car' }] } } })
    expect(await createInstallmentService(client).categoryInUseMessage('int')).toBe('This category is the interest category of the loan schedule "Car". Change its interest category first.')
    expect(await createInstallmentService(fakeClient({ tables: { installment_plans: { data: [] } } }).client).categoryInUseMessage('int')).toBeNull()
  })
})

describe('extra payments (spec 9.5, Loan follow-ups)', () => {
  const extraRows = [
    { id: 'x1', plan_id: 'plan-1', transaction_id: 't1', after_payment: 2, amount_minor: 5000, created_at: '2026-12-01T00:00:00+00:00', created_by: 'me' },
    { id: 'x2', plan_id: 'other', transaction_id: 't2', after_payment: 0, amount_minor: 100, created_at: '2026-12-01T00:00:00+00:00', created_by: null },
  ]
  it('list reads only the allowed columns of loan_extra_payments and attaches them to their plans (without plan_id)', async () => {
    const { client, log } = fakeClient({ tables: { installment_plans: { data: [planRow, { ...planRow, id: 'plan-2' }] }, loan_extra_payments: { data: extraRows.slice(0, 1) } } })
    const plans = await createInstallmentService(client).list('w1')
    expect(plans[0]!.extras).toEqual([{ id: 'x1', transaction_id: 't1', after_payment: 2, amount_minor: 5000, created_at: '2026-12-01T00:00:00+00:00', created_by: 'me', term_mode: 'lower' }])
    expect(plans[1]!.extras).toEqual([])
    const sel = log.find((l) => l.table === 'loan_extra_payments' && l.op === 'select')!
    expect(sel.args[0]).toBe('id, plan_id, transaction_id, after_payment, amount_minor, term_mode, created_at, created_by')
  })
  it('load fails as a whole when the extras cannot be read', async () => {
    const bad = fakeClient({ tables: { installment_plans: { data: [planRow] }, transactions: { data: [] }, loan_extra_payments: { error: { code: 'x' } } } })
    await expect(createInstallmentService(bad.client).load('w1')).rejects.toBeInstanceOf(InstallmentError)
  })
  const CALL = { extraId: 'e1', transactionId: 'tx1', planId: 'plan-1', fromAccountId: 'cash', amount: 250000, date: '2026-12-10', note: null, termMode: 'lower' as const }
  it('recordExtra is one RPC call with the ids from the device; a retry sends the same ids', async () => {
    const { client, rpcCalls, log } = fakeClient({ rpc: { data: { id: 'e1' } } })
    const svc = createInstallmentService(client)
    await svc.recordExtra(CALL)
    await svc.recordExtra(CALL)
    expect(rpcCalls).toHaveLength(2)
    expect(rpcCalls[0]).toEqual({ fn: 'record_loan_extra_payment', args: { p_extra_id: 'e1', p_transaction_id: 'tx1', p_plan_id: 'plan-1', p_from_account_id: 'cash', p_amount_minor: 250000, p_date: '2026-12-10', p_note: null, p_term_mode: 'lower' } })
    expect(rpcCalls[1]).toEqual(rpcCalls[0])
    expect(log).toEqual([])
  })
  it('refusals become plain messages', () => {
    const m = (code: string, message: string) => extraMessage({ code, message })
    expect(m('MW002', 'wallet archived')).toBe(ARCHIVED_MESSAGE)
    expect(m('42501', 'not allowed')).toBe('Only current members of the wallet can record an extra payment.')
    expect(m('MW006', 'record payment 4 first')).toBe('Record payment 4 first.')
    expect(m('MW006', 'the extra payment is more than the amount still owed')).toBe(EXTRA_TOO_LARGE)
    expect(m('MW006', 'the rest cannot be spread over the remaining payments')).toBe(EXTRA_REST_TOO_SMALL)
    expect(m('MW006', 'the loan is already paid off')).toBe('This loan is already paid off.')
    expect(m('MW006', 'the plan is ended')).toBe('This plan has ended.')
    expect(m('22023', 'unknown term choice')).toBe('Choose Lower the payment or Shorten the term.')
    expect(m('MW006', 'the plan is completed')).toBe('Every payment of this plan is already recorded.')
    expect(m('MW006', 'extra payments are for loan schedules')).toBe('Extra payments are only for loan schedules.')
    expect(m('22023', 'choose a cash, e-wallet or bank account of this wallet')).toBe('Pay from must be a cash, e-wallet or bank account of this wallet.')
    expect(m('XX000', 'secret internals')).toMatch(/Nothing was saved/)
    expect(m('XX000', 'secret internals')).not.toContain('secret')
  })
  it('a network failure says it needs a connection; errors are InstallmentError', async () => {
    const net = (await createInstallmentService(fakeClient({ rpc: { error: { message: 'TypeError: Failed to fetch' } } }).client).recordExtra(CALL).catch((x: unknown) => x)) as Error
    expect(net).toBeInstanceOf(InstallmentError)
    expect(net.message).toMatch(/internet connection/)
    const refused = (await createInstallmentService(fakeClient({ rpc: { error: { code: 'MW006', message: 'record payment 2 first' } } }).client).recordExtra(CALL).catch((x: unknown) => x)) as Error
    expect(refused.message).toBe('Record payment 2 first.')
  })
  it('createMessage knows the new count and add-on refusals', () => {
    expect(createMessage({ code: 'MW006', message: 'payments must be 2 to 60 for a card' })).toMatch(/2 to 60/)
    expect(createMessage({ code: 'MW006', message: 'add-on interest needs an interest rate' })).toMatch(/needs an interest rate/)
    expect(createMessage({ code: '23514', message: 'x' })).toMatch(/2 to 60 payments for a card, 2 to 360 for a loan/)
  })
})
