// Loan follow-ups (spec section 9.5): add-on interest, extra and early payments, terms up to 360.
// Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { loanSchedule, tryLoanSchedule, type InterestMethod, type LoanExtra } from '../../src/domain/finance'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only (member of another wallet)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const R = '66666666-6666-4666-8666-666666666666' // member of WA removed by the owner
const Z = '77777777-7777-4777-8777-777777777777' // in no wallet at all
const D = '88888888-8888-4888-8888-888888888888' // member of WA who deletes their account
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let bank: string
let card: string
let loan: string
let loanX: string
let cashX: string
let interestCat: string
let interestX: string
let food: string

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query(`select ${call}`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const acc = (uid: string, w: string, n: string, type = 'cash') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, $3) returning id`, [w, n, type])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const count = (sql: string, args: unknown[] = []) => db.query<{ n: string }>(sql, args).then((r) => Number(r.rows[0]!.n))
const expenseCat = (uid: string, w: string, name: string) => as(uid, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, $2) returning id`, [w, name])).then((r) => r.rows[0]!.id)

type PlanRow = { id: string; wallet_id: string; account_id: string; principal_minor: number; payment_count: number; annual_rate_bp: number; interest_method: string; interest_category_id: string | null; created_by: string | null }
type LoanOpts = { id?: string; account?: string; principal?: number; count?: number; rate?: number; category?: string | null; method?: string | null; note?: string | null; payFrom?: string | null }
const createLoan = (uid: string | null, o: LoanOpts = {}) => {
  const rate = o.rate ?? 1200
  const v = {
    id: o.id ?? crypto.randomUUID(), account: o.account ?? loan, principal: o.principal ?? 10_000_000, count: o.count ?? 12, rate,
    category: o.category === undefined ? (rate > 0 ? interestCat : null) : o.category, method: o.method === undefined ? 'annuity' : o.method, note: o.note ?? null, payFrom: o.payFrom ?? null,
  }
  return as(uid, () =>
    db.query<PlanRow>(
      `select * from public.create_loan_schedule(p_plan_id => $1, p_account_id => $2, p_principal_minor => $3, p_payment_count => $4, p_first_payment_date => '2026-12-15',
         p_annual_rate_bp => $5, p_interest_category_id => $6, p_pay_from_account_id => $7, p_note => $8, p_interest_method => $9)`,
      [v.id, v.account, v.principal, v.count, v.rate, v.category, v.payFrom, v.note, v.method],
    ),
  ).then((r) => ({ plan: r.rows[0]!, ...v }))
}

const confirm = (uid: string | null, planId: string, number: number, o: { id?: string; amount?: number; from?: string; to?: string } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  return as(uid, () =>
    db.query(
      `insert into public.transactions (id, account_id, type, destination_account_id, amount_minor, date, installment_plan_id, installment_number) values ($1, $2, 'transfer', $3, $4, '2026-12-15', $5, $6)`,
      [id, o.from ?? cash, o.to ?? loan, o.amount ?? 1000, planId, number],
    ),
  ).then(() => id)
}
type InterestRow = { id: string; amount_minor: number; note: string }
const interestOf = (paymentId: string) => db.query<InterestRow>(`select id, amount_minor, note from public.transactions where interest_for_transaction_id = $1`, [paymentId]).then((r) => r.rows)
const version = (id: string) => db.query<{ version: number }>(`select version from public.transactions where id = $1`, [id]).then((r) => Number(r.rows[0]!.version))
const mutate = async (uid: string, op: 'UPDATE' | 'DELETE', id: string, payload: Record<string, unknown> | null = null) => {
  const v = await version(id)
  return as(uid, () =>
    db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, $2, $3, $4, $5::jsonb, false) as r`, [crypto.randomUUID(), op, id, v, payload && JSON.stringify(payload)]),
  ).then((r) => r.rows[0]!.r)
}

type ExtraRow = { id: string; wallet_id: string; plan_id: string; transaction_id: string; after_payment: number; amount_minor: number; created_by: string | null }
type ExtraOpts = { id?: string; tx?: string; from?: string | null; amount?: number | null; date?: string | null; note?: string | null }
const extra = (uid: string | null, planId: string, o: ExtraOpts = {}) => {
  const v = { id: o.id ?? crypto.randomUUID(), tx: o.tx ?? crypto.randomUUID(), from: o.from === undefined ? cash : o.from, amount: o.amount === undefined ? 100_000 : o.amount, date: o.date === undefined ? '2026-12-20' : o.date, note: o.note ?? null }
  return as(uid, () =>
    db.query<ExtraRow>(
      `select * from public.record_loan_extra_payment(p_extra_id => $1, p_transaction_id => $2, p_plan_id => $3, p_from_account_id => $4, p_amount_minor => $5, p_date => $6, p_note => $7)`,
      [v.id, v.tx, planId, v.from, v.amount, v.date, v.note],
    ),
  ).then((r) => ({ row: r.rows[0]!, ...v }))
}
const extrasOf = (planId: string) => db.query<ExtraRow>(`select * from public.loan_extra_payments where plan_id = $1 order by created_at, id`, [planId]).then((r) => r.rows)
const serverRows = (planId: string) =>
  db.query<{ n: number; p: string; i: string; q: string; b: string }>(`select payment_number n, payment_minor::text p, interest_minor::text i, principal_minor::text q, balance_minor::text b from public.loan_plan_schedule($1)`, [planId])
    .then((r) => r.rows.map((x) => [x.n, Number(x.p), Number(x.i), Number(x.q), Number(x.b)]))
const deviceRows = (s: ReturnType<typeof loanSchedule>) => s.rows.map((x) => [x.number, x.payment, x.interest, x.principal, x.balance])

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema realtime; create table realtime.messages (topic text, extension text); alter table realtime.messages enable row level security;
    create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language sql as $$ select 1 $$;
    grant usage on schema realtime to authenticated; grant select on realtime.messages to authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated, public;
  `)
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const u of [A, B, C, X, L, R, Z, D]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, R, D]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  bank = await acc(A, WA, 'Bank', 'bank')
  card = await acc(A, WA, 'Visa', 'credit_card')
  loan = await acc(A, WA, 'Car loan', 'loan')
  cashX = await acc(X, WX, 'X cash')
  loanX = await acc(X, WX, 'X loan', 'loan')
  food = await cat(WA, 'Groceries')
  interestCat = await expenseCat(A, WA, 'Loan interest')
  interestX = await expenseCat(X, WX, 'Loan interest')
})

// ---------------------------------------------------------------------------------------------------------
describe('the schedule: device and server agree', () => {
  type Case = { p: number; r: number; n: number; method: InterestMethod; extras: LoanExtra[] }
  const kindOfDevice = (m: string) =>
    m.startsWith('After this extra payment') ? 'rest' : m.startsWith('The extra payment is more') ? 'extra_large' : m.includes('too small') ? 'small' : m.includes('too large') ? 'large' : 'invalid'
  const kindOfServer = (m: string) =>
    m.includes('rest cannot be spread') ? 'rest' : m.includes('more than the amount still owed') ? 'extra_large' : m.includes('too small') ? 'small' : m.includes('too large') ? 'large' : 'invalid'

  const cases: Case[] = []
  for (const p of [7, 15, 100, 999, 10_000_000, 123_456_789, 9_007_199_254_740_991]) {
    for (const [r, method] of [[0, 'annuity'], [1, 'annuity'], [1200, 'annuity'], [10_000, 'annuity'], [1, 'add_on'], [1200, 'add_on'], [10_000, 'add_on']] as [number, InterestMethod][]) {
      for (const n of [2, 3, 10, 12, 37, 360]) {
        const big = n === 360
        // 360 payments: the plain/annuity/add-on schedule alone for every principal, with extras for one principal only (keeps the run short)
        const withExtras = !big || p === 123_456_789
        const base: Case = { p, r, n, method, extras: [] }
        cases.push(base)
        if (!withExtras) continue
        const f = tryLoanSchedule({ principal: p, rateBp: r, count: n, method })
        const mid = Math.floor(n / 2)
        cases.push({ ...base, extras: [{ after: 1, amount: Math.max(1, Math.floor(p / 7)) }] })
        cases.push({ ...base, extras: [{ after: 0, amount: Math.max(1, Math.floor(p / 10)) }, { after: 0, amount: Math.max(1, Math.floor(p / 20)) }, { after: n - 1, amount: Math.max(1, Math.floor(p / 50)) }] })
        cases.push({ ...base, extras: [{ after: 0, amount: p }] })
        cases.push({ ...base, extras: [{ after: 0, amount: p + 1 }] })
        cases.push({ ...base, extras: [{ after: 0, amount: p - 1 }] })
        if (f.ok) {
          cases.push({ ...base, extras: [{ after: mid, amount: f.value.rows[mid - 1]!.balance }] }) // payoff in the middle
          cases.push({ ...base, extras: [{ after: n - 1, amount: f.value.rows[n - 2]!.balance }] }) // payoff before the last payment
          cases.push({ ...base, extras: [{ after: mid, amount: f.value.rows[mid - 1]!.balance }, { after: mid + 1 < n ? mid + 1 : n - 1, amount: 1 }] }) // an extra after the payoff
        }
      }
    }
  }

  it('every row matches and both refuse the same inputs the same way', async () => {
    let compared = 0
    let refused = 0
    let payoffs = 0
    for (const c of cases) {
      const dev = tryLoanSchedule({ principal: c.p, rateBp: c.r, count: c.n, method: c.method, extras: c.extras })
      const srv = await db
        .query<{ payment_number: number; payment_minor: string; interest_minor: string; principal_minor: string; balance_minor: string }>(
          `select payment_number, payment_minor::text, interest_minor::text, principal_minor::text, balance_minor::text
             from public.loan_schedule($1, $2, $3, $4, $5::integer[], $6::bigint[])`,
          [c.p, c.r, c.n, c.method, `{${c.extras.map((e) => e.after).join(',')}}`, `{${c.extras.map((e) => String(e.amount)).join(',')}}`],
        )
        .then((x) => ({ ok: true as const, rows: x.rows }))
        .catch((e: { code?: string; message: string }) => ({ ok: false as const, code: e.code, message: e.message }))
      const label = JSON.stringify(c)
      expect(srv.ok, label).toBe(dev.ok)
      if (!dev.ok || !srv.ok) {
        if (!srv.ok && !dev.ok) {
          expect(srv.code, label).toBe('MW006')
          expect(kindOfServer(srv.message), label).toBe(kindOfDevice(dev.error))
        }
        refused++
        continue
      }
      expect(srv.rows.map((x) => [x.payment_number, Number(x.payment_minor), Number(x.interest_minor), Number(x.principal_minor), Number(x.balance_minor)]), label).toEqual(deviceRows(dev.value))
      compared++
      if (dev.value.rows.some((r) => r.payment === 0 && r.balance === 0 && r.number > 1)) payoffs++
    }
    expect(compared).toBeGreaterThan(400)
    expect(refused).toBeGreaterThan(50)
    expect(payoffs).toBeGreaterThan(30)
  }, 600_000)

  it('the add-on worked example: 100,000.00 at 12% in 12 payments', async () => {
    const rows = await db.query<{ payment_minor: number }>(`select payment_minor from public.loan_schedule(10000000, 1200, 12, 'add_on')`).then((r) => r.rows.map((x) => Number(x.payment_minor)))
    expect(rows).toEqual([...Array(11).fill(933_333), 933_337])
    expect(rows.reduce((a, b) => a + b, 0)).toBe(11_200_000)
  })
  it('the old function is untouched and the new one agrees with it without extras', async () => {
    const o = await db.query<{ p: string }>(`select payment_minor::text p from public.loan_amortization_schedule(10000000, 1200, 12)`).then((r) => r.rows.map((x) => x.p))
    const n = await db.query<{ p: string }>(`select payment_minor::text p from public.loan_schedule(10000000, 1200, 12)`).then((r) => r.rows.map((x) => x.p))
    expect(n).toEqual(o)
  })
  it('add-on parts add up to P and T exactly (T = 100 over 10 payments of 1000)', async () => {
    const ok = await db.query<{ i: string; q: string }>(`select interest_minor::text i, principal_minor::text q from public.loan_schedule(1000, 1200, 10, 'add_on')`).then((r) => r.rows)
    expect(ok.reduce((a, x) => a + Number(x.q), 0)).toBe(1000)
    expect(ok.reduce((a, x) => a + Number(x.i), 0)).toBe(100)
    // the remainder case: 15 at 12% for 10 months gives T = 2 (1.5 rounded half up), all of it on the last payment
    const t = await db.query<{ i: string }>(`select interest_minor::text i from public.loan_schedule(15, 1200, 10, 'add_on')`).then((r) => r.rows.map((x) => Number(x.i)))
    expect(t).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 2])
  })
})

// ---------------------------------------------------------------------------------------------------------
describe('plans: terms, method and creation', () => {
  it('a loan with 360 payments is accepted (with and without a rate); a confirmation may have number 360', async () => {
    const plain = await createLoan(A, { count: 360, rate: 0, principal: 3_600_000 })
    expect(Number(plain.plan.payment_count)).toBe(360)
    const rated = await createLoan(A, { count: 360, rate: 1200, principal: 10_000_000 })
    expect(Number(rated.plan.payment_count)).toBe(360)
    const id = await confirm(A, plain.id, 360)
    expect(await count(`select count(*) n from public.transactions where id = $1 and installment_number = 360`, [id])).toBe(1)
    await expect(confirm(A, plain.id, 361)).rejects.toMatchObject({ code: '23514' })
    await expect(createLoan(A, { count: 361, rate: 0 })).rejects.toMatchObject({ code: '23514' })
    await expect(createLoan(A, { count: 361, rate: 1200 })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('a card plan above 60 payments is refused (MW006), 60 still works', async () => {
    const mk = (n: number) =>
      as(A, () =>
        db.query(
          `select * from public.create_installment_plan(p_plan_id => gen_random_uuid(), p_account_id => $1, p_principal_minor => 1000000, p_payment_count => $2, p_first_payment_date => '2026-12-15',
             p_new_purchase_id => gen_random_uuid(), p_purchase_category_id => $3, p_purchase_date => '2026-12-01')`,
          [card, n, food],
        ),
      )
    await expect(mk(61)).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/2 to 60 for a card/) })
    expect((await mk(60)).rows).toHaveLength(1)
  })
  it('creates an add-on plan; the method is stored and fixed', async () => {
    const p = await createLoan(B, { method: 'add_on' })
    expect([p.plan.interest_method, p.plan.annual_rate_bp]).toEqual(['add_on', 1200])
    expect((await createLoan(A)).plan.interest_method).toBe('annuity')
    expect((await createLoan(A, { rate: 0 })).plan.interest_method).toBe('annuity')
    await expect(as(A, () => db.query(`update public.installment_plans set interest_method = 'annuity' where id = $1`, [p.id]))).rejects.toThrow(/permission denied/)
    // Even with every grant (the table owner), the guard refuses it.
    await expect(db.query(`update public.installment_plans set interest_method = 'annuity' where id = $1`, [p.id])).rejects.toMatchObject({ code: '42501' })
  })
  it('add-on without a rate, an unknown method and an add-on principal below the count are refused', async () => {
    await expect(createLoan(A, { method: 'add_on', rate: 0 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/needs an interest rate/) })
    await expect(createLoan(A, { method: 'compound' })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createLoan(A, { method: 'add_on', principal: 9, count: 10 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/too small/) })
    // The table constraint holds when the RPC is bypassed (table owner insert, caller identity set).
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [A])
    await expect(
      db.query(`insert into public.installment_plans (id, account_id, principal_minor, payment_count, first_payment_date, interest_method) values (gen_random_uuid(), $1, 100000, 4, '2026-12-01', 'add_on')`, [loan]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'installment_plans_interest_method_rate_check' })
  })
  it('the old nine-argument call still works and gives a declining-balance plan', async () => {
    const id = crypto.randomUUID()
    const r = await as(A, () =>
      db.query<PlanRow>(`select * from public.create_loan_schedule($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, loan, 5_000_000, 6, '2026-12-15', 800, interestCat, null, 'old call']),
    )
    expect([r.rows[0]!.interest_method, r.rows[0]!.annual_rate_bp]).toEqual(['annuity', 800])
  })
  it('is idempotent with the same inputs including the method; another method is a reused id', async () => {
    const first = await createLoan(B, { method: 'add_on', note: 'retry' })
    expect((await createLoan(B, { id: first.id, method: 'add_on', note: 'retry' })).plan.id).toBe(first.id)
    await expect(createLoan(B, { id: first.id, method: 'annuity', note: 'retry' })).rejects.toMatchObject({ code: 'MW006' })
  })
})

// ---------------------------------------------------------------------------------------------------------
describe('interest at confirm follows the plan\'s schedule', () => {
  it('add-on: each payment records its scheduled interest, the last carries the remainder', async () => {
    const { id } = await createLoan(A, { method: 'add_on', principal: 10_000_000, count: 12 })
    expect((await interestOf(await confirm(A, id, 1)))[0]!.amount_minor).toBe(100_000)
    expect((await interestOf(await confirm(A, id, 12)))[0]!.amount_minor).toBe(100_000)
    const odd = await createLoan(A, { method: 'add_on', principal: 1000, count: 7, rate: 1234 }) // T = 1000*1234*7/120000 = 71.98 -> 72
    expect((await interestOf(await confirm(A, odd.id, 1)))[0]!.amount_minor).toBe(10)
    expect((await interestOf(await confirm(A, odd.id, 7)))[0]!.amount_minor).toBe(12)
  })
  it('after an extra payment the interest of the next confirmation comes from the recalculated schedule', async () => {
    const { id } = await createLoan(A, { principal: 10_000_000, count: 12, rate: 1200 })
    await confirm(B, id, 1)
    const before = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 })
    await extra(B, id, { amount: 2_000_000 })
    const after = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 1, amount: 2_000_000 }] })
    const pay2 = await confirm(C, id, 2, { amount: 1 })
    const got = (await interestOf(pay2))[0]!.amount_minor
    expect(got).toBe(after.rows[1]!.interest)
    expect(got).not.toBe(before.rows[1]!.interest)
    expect(await serverRows(id)).toEqual(deviceRows(after))
  })
  it('after a payoff a late confirmation is recorded with its link and no interest', async () => {
    const { id } = await createLoan(A, { principal: 5_000_000, count: 6, rate: 1200 })
    await extra(A, id, { amount: 5_000_000 })
    const pay = await confirm(B, id, 1, { amount: 777 })
    expect(await interestOf(pay)).toHaveLength(0)
    const row = await db.query<{ installment_plan_id: string; installment_number: number; amount_minor: number }>(`select installment_plan_id, installment_number, amount_minor from public.transactions where id = $1`, [pay])
    expect(row.rows[0]).toMatchObject({ installment_plan_id: id, installment_number: 1, amount_minor: 777 })
  })
  it('a plan without a rate records no interest, also after an extra', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 4 })
    await extra(A, id, { amount: 100_000 })
    expect(await interestOf(await confirm(A, id, 1))).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------------------------------------
describe('record_loan_extra_payment', () => {
  it('the owner and a member record one: the transfer and the record, in one call', async () => {
    const a = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    const r = await extra(A, a.id, { amount: 150_000, note: 'Bonus' })
    expect([r.row.plan_id, r.row.wallet_id, r.row.after_payment, Number(r.row.amount_minor), r.row.created_by, r.row.transaction_id]).toEqual([a.id, WA, 0, 150_000, A, r.tx])
    const tx = await db.query<Record<string, unknown>>(`select account_id, destination_account_id, type, amount_minor, date::text, note, created_by, paid_by_user_id, installment_plan_id from public.transactions where id = $1`, [r.tx])
    expect(tx.rows[0]).toMatchObject({ account_id: cash, destination_account_id: loan, type: 'transfer', amount_minor: 150_000, date: '2026-12-20', note: 'Bonus', created_by: A, paid_by_user_id: null, installment_plan_id: null })
    const b = await createLoan(B, { rate: 1200, principal: 1_000_000, count: 5 })
    await confirm(B, b.id, 1)
    const rb = await extra(B, b.id, { from: bank, amount: 1, note: '  ' })
    expect([rb.row.after_payment, rb.row.created_by]).toEqual([1, B])
    expect((await db.query<{ note: string; created_by: string; paid_by_user_id: string }>(`select note, created_by, paid_by_user_id from public.transactions where id = $1`, [rb.tx])).rows[0]).toEqual({ note: 'Extra payment', created_by: B, paid_by_user_id: null })
    // Another member records one on the owner's plan.
    const rc = await extra(C, a.id, { amount: 10 })
    expect([rc.row.after_payment, rc.row.created_by]).toEqual([0, C])
    expect(await serverRows(a.id)).toEqual(deviceRows(loanSchedule({ principal: 1_000_000, rateBp: 0, count: 5, extras: [{ after: 0, amount: 150_000 }, { after: 0, amount: 10 }] })))
  })
  it('a non-member, a member of another wallet, a former member, a removed member and anon are denied', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    await rpc(L, 'public.leave_wallet($1)', [WA])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [WA, R])
    for (const u of [Z, X, L, R]) await expect(extra(u, id)).rejects.toMatchObject({ code: '42501' })
    await expect(extra(null, id)).rejects.toThrow(/permission denied/)
    expect(await extrasOf(id)).toHaveLength(0)
    // an unknown plan is "not allowed" too
    await expect(extra(A, crypto.randomUUID())).rejects.toMatchObject({ code: '42501' })
  })
  it('an ended plan, a completed plan, a paid-off plan and a card plan are refused', async () => {
    const ended = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    await as(A, () => db.query(`update public.installment_plans set ended_at = now() where id = $1`, [ended.id]))
    await expect(extra(A, ended.id)).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/ended/) })

    const done = await createLoan(A, { rate: 0, principal: 1000, count: 2 })
    await confirm(A, done.id, 1)
    await confirm(A, done.id, 2)
    await expect(extra(A, done.id, { amount: 1 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/completed/) })

    const off = await createLoan(A, { rate: 1200, principal: 1_000_000, count: 5 })
    await extra(A, off.id, { amount: 1_000_000 })
    await expect(extra(A, off.id, { amount: 1 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/already paid off/) })
    // Still paid off after a late confirmation of payment 1.
    await confirm(A, off.id, 1)
    await expect(extra(A, off.id, { amount: 1 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/already paid off/) })

    const cp = await as(A, () =>
      db.query<{ id: string }>(
        `select * from public.create_installment_plan(p_plan_id => gen_random_uuid(), p_account_id => $1, p_principal_minor => 1000000, p_payment_count => 3, p_first_payment_date => '2026-12-15',
           p_new_purchase_id => gen_random_uuid(), p_purchase_category_id => $2, p_purchase_date => '2026-12-01')`,
        [card, food],
      ),
    ).then((r) => r.rows[0]!.id)
    await expect(extra(A, cp)).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/loan schedules/) })
  })
  it('payments must be recorded contiguously: "record payment 2 first"', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 6 })
    await confirm(A, id, 1)
    await confirm(A, id, 3)
    await expect(extra(A, id)).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/record payment 2 first/) })
    await confirm(A, id, 2)
    expect((await extra(A, id)).row.after_payment).toBe(3)
  })
  it('refuses more than the amount still owed (extras at the same position count), and a rest that cannot be spread, atomically', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1000, count: 4 })
    await expect(extra(A, id, { amount: 1001 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/more than the amount still owed/) })
    await extra(A, id, { amount: 600 })
    await expect(extra(A, id, { amount: 401 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/more than the amount still owed/) })
    // 400 left over 4 payments; 397 would leave 3 for 4 payments
    const tx = crypto.randomUUID()
    const exId = crypto.randomUUID()
    await expect(extra(A, id, { amount: 397, tx, id: exId })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/rest cannot be spread/) })
    expect(await count(`select count(*) n from public.transactions where id = $1`, [tx])).toBe(0) // the transfer was rolled back too
    expect(await count(`select count(*) n from public.loan_extra_payments where id = $1`, [exId])).toBe(0)
    expect((await extra(A, id, { amount: 396 })).row.after_payment).toBe(0) // 4 left, 1 each
    // after one payment, the balance counts what is still owed after it
    const q = await createLoan(A, { rate: 1200, principal: 1_000_000, count: 6 })
    await confirm(A, q.id, 1)
    const owed = loanSchedule({ principal: 1_000_000, rateBp: 1200, count: 6 }).rows[0]!.balance
    await expect(extra(A, q.id, { amount: owed + 1 })).rejects.toMatchObject({ code: 'MW006' })
    expect((await extra(A, q.id, { amount: owed })).row.after_payment).toBe(1) // the early payoff
    expect((await serverRows(q.id)).slice(1).every((r) => r[1] === 0 && r[4] === 0)).toBe(true)
  })
  it('is refused in an archived wallet', async () => {
    const w = await wallet(A, 'Archived plans')
    const l = await acc(A, w, 'Loan', 'loan')
    const c2 = await acc(A, w, 'Cash')
    const { id } = await createLoan(A, { account: l, rate: 0, principal: 1000, count: 4 })
    await rpc(A, 'public.archive_wallet($1)', [w])
    await expect(extra(A, id, { from: c2, amount: 10 })).rejects.toMatchObject({ code: 'MW002' })
  })
  it('is idempotent with the same ids and refuses a reused id with other data', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    const first = await extra(B, id, { amount: 5000 })
    const again = await extra(B, id, { id: first.id, tx: first.tx, amount: 5000 })
    expect(again.row.id).toBe(first.id)
    expect(await extrasOf(id)).toHaveLength(1)
    expect(await count(`select count(*) n from public.transactions where destination_account_id = $1 and amount_minor = 5000`, [loan])).toBeGreaterThanOrEqual(1)
    expect(await count(`select count(*) n from public.transactions where id = $1`, [first.tx])).toBe(1)
    await expect(extra(B, id, { id: first.id, tx: first.tx, amount: 5001 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/already used/) })
    await expect(extra(B, id, { id: first.id, amount: 5000 })).rejects.toMatchObject({ code: 'MW006' })
    await expect(extra(C, id, { id: first.id, tx: first.tx, amount: 5000 })).rejects.toMatchObject({ code: 'MW006' })
    expect(await extrasOf(id)).toHaveLength(1)
  })
  it('refuses invalid input', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    await expect(extra(A, id, { amount: 0 })).rejects.toMatchObject({ code: '22023' })
    await expect(extra(A, id, { amount: null })).rejects.toMatchObject({ code: '22023' })
    await expect(extra(A, id, { amount: 9_007_199_254_740_992 })).rejects.toMatchObject({ code: '22023' })
    await expect(extra(A, id, { date: null })).rejects.toMatchObject({ code: '22023' })
    await expect(extra(A, id, { note: 'x'.repeat(201) })).rejects.toMatchObject({ code: '22023' })
    for (const bad of [loan, card, cashX, null, crypto.randomUUID()]) await expect(extra(A, id, { from: bad })).rejects.toMatchObject({ code: '22023' })
    expect(await extrasOf(id)).toHaveLength(0)
  })
  it('loan_extra_payments: members select it, outsiders see nothing, nobody writes it directly', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    const r = await extra(A, id)
    const sel = (u: string | null) => as(u, () => db.query(`select id from public.loan_extra_payments where plan_id = $1`, [id])).then((x) => x.rows.length)
    expect(await sel(A)).toBe(1)
    expect(await sel(B)).toBe(1)
    expect(await sel(X)).toBe(0)
    expect(await sel(Z)).toBe(0)
    expect(await sel(L)).toBe(0) // left the wallet in an earlier test
    await expect(sel(null)).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`insert into public.loan_extra_payments (id, wallet_id, plan_id, transaction_id, after_payment, amount_minor) values (gen_random_uuid(), $1, $2, $3, 0, 1)`, [WA, id, r.tx]))).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`update public.loan_extra_payments set amount_minor = 1 where id = $1`, [r.id]))).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`delete from public.loan_extra_payments where id = $1`, [r.id]))).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`select * from public.loan_plan_schedule($1)`, [id]))).rejects.toThrow(/permission denied/)
  })
})

// ---------------------------------------------------------------------------------------------------------
describe('the transfer of an extra payment is locked', () => {
  const payload = (o: Record<string, unknown> = {}) => ({ account_id: cash, destination_account_id: loan, category_id: null, type: 'transfer', amount_minor: 100_000, date: '2026-12-20', note: 'Extra payment', ...o })

  it('amount, accounts, type and date edits are refused (MWL01) through the mutation RPC; a note edit works', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    const r = await extra(B, id)
    for (const change of [{ amount_minor: 100_001 }, { account_id: bank }, { date: '2026-12-21' }, { destination_account_id: cash, account_id: bank }, { type: 'expense', destination_account_id: null, category_id: food }])
      await expect(mutate(B, 'UPDATE', r.tx, payload(change)), JSON.stringify(change)).rejects.toMatchObject({ code: 'MWL01' })
    expect((await mutate(B, 'UPDATE', r.tx, payload({ note: 'Changed note' }))).status).toBe('APPLIED')
    expect((await db.query<{ note: string }>(`select note from public.transactions where id = $1`, [r.tx])).rows[0]!.note).toBe('Changed note')
    expect(await count(`select count(*) n from public.loan_extra_payments where id = $1`, [r.id])).toBe(1)
  })
  it('deleting it removes the record and the schedule goes back; refused while a later payment is recorded', async () => {
    const { id } = await createLoan(A, { rate: 1200, principal: 10_000_000, count: 12 })
    const p1 = await confirm(B, id, 1)
    const r = await extra(B, id, { amount: 1_000_000 })
    const base = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 })
    expect(await serverRows(id)).not.toEqual(deviceRows(base))
    const p2 = await confirm(B, id, 2)
    await expect(mutate(B, 'DELETE', r.tx)).rejects.toMatchObject({ code: 'MWL02' })
    expect(await extrasOf(id)).toHaveLength(1)
    expect((await mutate(B, 'DELETE', p2)).status).toBe('APPLIED') // the later payment first
    expect((await mutate(B, 'DELETE', r.tx)).status).toBe('APPLIED')
    expect(await extrasOf(id)).toHaveLength(0)
    expect(await serverRows(id)).toEqual(deviceRows(base))
    expect(await count(`select count(*) n from public.transactions where id = $1`, [p1])).toBe(1) // an earlier payment never blocks
  })
  it('a payment recorded before the extra does not block deleting it; another member cannot delete it', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    await confirm(A, id, 1)
    const r = await extra(B, id)
    expect((await mutate(C, 'DELETE', r.tx)).status).toBe('FORBIDDEN') // a member deletes only their own
    expect((await mutate(B, 'DELETE', r.tx)).status).toBe('APPLIED')
    expect(await extrasOf(id)).toHaveLength(0)
  })
  it('the owner can delete a member\'s extra payment', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    const r = await extra(B, id)
    expect((await mutate(A, 'DELETE', r.tx)).status).toBe('APPLIED')
    expect(await extrasOf(id)).toHaveLength(0)
  })
  it('deleting the plan removes its extra payments and keeps the transfers', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    const r = await extra(A, id)
    await as(A, () => db.query(`delete from public.installment_plans where id = $1`, [id]))
    expect(await extrasOf(id)).toHaveLength(0)
    expect(await count(`select count(*) n from public.transactions where id = $1`, [r.tx])).toBe(1)
    // Now a plain transfer: it can be edited and deleted freely.
    expect((await mutate(A, 'UPDATE', r.tx, payload({ amount_minor: 5 }))).status).toBe('APPLIED')
    expect((await mutate(A, 'DELETE', r.tx)).status).toBe('APPLIED')
  })
  it('deleting the whole wallet removes the extra payments and their transfers', async () => {
    const w = await wallet(B, 'Temp wallet')
    const l = await acc(B, w, 'Loan', 'loan')
    const c2 = await acc(B, w, 'Cash')
    const { id } = await createLoan(B, { account: l, rate: 0, principal: 1000, count: 4 })
    const r = await extra(B, id, { from: c2, amount: 10 })
    await as(B, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect(await count(`select count(*) n from public.loan_extra_payments where wallet_id = $1`, [w])).toBe(0)
    expect(await count(`select count(*) n from public.transactions where id = $1`, [r.tx])).toBe(0)
  })
  it('delete_my_account still works: a member who recorded one becomes a former member; the extra stays', async () => {
    const w = await wallet(A, 'With D')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, D])
    const l = await acc(A, w, 'Loan', 'loan')
    const c2 = await acc(A, w, 'Cash')
    const { id } = await createLoan(A, { account: l, rate: 0, principal: 1000, count: 4 })
    const r = await extra(D, id, { from: c2, amount: 10 })
    expect(r.row.created_by).toBe(D)
    const res = await as(D, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account('{}'::uuid[]) as r`))
    expect(res.rows[0]!.r.ok).toBe(true)
    const e = await extrasOf(id)
    expect(e).toHaveLength(1)
    expect(e[0]!.created_by).toBeNull()
    expect((await db.query<{ created_by: string | null }>(`select created_by from public.transactions where id = $1`, [r.tx])).rows[0]!.created_by).toBeNull()
    // And a sole member's account deletion removes the wallet with its plan, transfer and extra.
    const sw = await wallet(Z, 'Z wallet')
    const zl = await acc(Z, sw, 'Loan', 'loan')
    const zc = await acc(Z, sw, 'Cash')
    const zp = await createLoan(Z, { account: zl, rate: 0, principal: 1000, count: 4 })
    await extra(Z, zp.id, { from: zc, amount: 10 })
    const del = await as(Z, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account($1::uuid[]) as r`, [`{${sw}}`]))
    expect(del.rows[0]!.r.ok).toBe(true)
    expect(await count(`select count(*) n from public.loan_extra_payments where wallet_id = $1`, [sw])).toBe(0)
  })
  it('another wallet\'s loan (loanX) is unaffected by WA\'s extras and its owner can record one', async () => {
    const p = await createLoan(X, { account: loanX, category: interestX, rate: 1200, principal: 1_000_000, count: 6 })
    const r = await extra(X, p.id, { from: cashX, amount: 5000 })
    expect(r.row.wallet_id).toBe(WX)
    await expect(extra(A, p.id, { from: cashX })).rejects.toMatchObject({ code: '42501' })
    await expect(extra(X, p.id, { from: cash })).rejects.toMatchObject({ code: '22023' }) // an account of another wallet
  })
})
