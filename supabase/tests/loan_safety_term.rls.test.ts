// Loan safety and shortening the term (spec section 9.5): shorten the term per extra payment, undo-payoff safety (MWL03).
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
let loan: string
let loanX: string
let cashX: string
let interestCat: string
let interestX: string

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

type ExtraRow = { id: string; wallet_id: string; plan_id: string; transaction_id: string; after_payment: number; amount_minor: number; term_mode: string; created_by: string | null }
type ExtraOpts = { id?: string; tx?: string; from?: string | null; amount?: number | null; date?: string | null; note?: string | null; mode?: string | null }
const extra = (uid: string | null, planId: string, o: ExtraOpts = {}) => {
  const v = { id: o.id ?? crypto.randomUUID(), tx: o.tx ?? crypto.randomUUID(), from: o.from === undefined ? cash : o.from, amount: o.amount === undefined ? 100_000 : o.amount, date: o.date === undefined ? '2026-12-20' : o.date, note: o.note ?? null }
  const withMode = o.mode !== undefined
  return as(uid, () =>
    db.query<ExtraRow>(
      `select * from public.record_loan_extra_payment(p_extra_id => $1, p_transaction_id => $2, p_plan_id => $3, p_from_account_id => $4, p_amount_minor => $5, p_date => $6, p_note => $7${withMode ? ', p_term_mode => $8' : ''})`,
      withMode ? [v.id, v.tx, planId, v.from, v.amount, v.date, v.note, o.mode] : [v.id, v.tx, planId, v.from, v.amount, v.date, v.note],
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
  loan = await acc(A, WA, 'Car loan', 'loan')
  cashX = await acc(X, WX, 'X cash')
  loanX = await acc(X, WX, 'X loan', 'loan')
  interestCat = await expenseCat(A, WA, 'Loan interest')
  interestX = await expenseCat(X, WX, 'Loan interest')
})

// ---------------------------------------------------------------------------------------------------------
const sh = (after: number, amount: number): LoanExtra => ({ after, amount, mode: 'shorten' })
const lo = (after: number, amount: number): LoanExtra => ({ after, amount, mode: 'lower' })
const modeArray = (xs: LoanExtra[]) => `{${xs.map((e) => e.mode ?? 'lower').join(',')}}`
const P0 = 10_000_000
const paidOff = (planId: string) => db.query<{ r: boolean }>(`select public.loan_plan_paid_off($1) as r`, [planId]).then((r) => r.rows[0]!.r)
const dev = (p: number, r: number, n: number, method: InterestMethod, extras: LoanExtra[]) => loanSchedule({ principal: p, rateBp: r, count: n, method, extras })

describe('the schedule with modes: device and server agree', () => {
  type Case = { p: number; r: number; n: number; method: InterestMethod; extras: LoanExtra[] }
  const kindOfDevice = (m: string) =>
    m.startsWith('After this extra payment') ? 'rest' : m.startsWith('The extra payment is more') ? 'extra_large' : m.includes('too small') ? 'small' : m.includes('too large') ? 'large' : 'invalid'
  const kindOfServer = (m: string) =>
    m.includes('rest cannot be spread') ? 'rest' : m.includes('more than the amount still owed') ? 'extra_large' : m.includes('too small') ? 'small' : m.includes('too large') ? 'large' : 'invalid'
  const cases: Case[] = []
  for (const p of [7, 100, 999, 10_000_000, 123_456_789, 9_007_199_254_740_991]) {
    for (const [r, method] of [[0, 'annuity'], [1, 'annuity'], [1200, 'annuity'], [10_000, 'annuity'], [1, 'add_on'], [1200, 'add_on'], [10_000, 'add_on']] as [number, InterestMethod][]) {
      for (const n of [2, 3, 12, 37, 360]) {
        if (n === 360 && p !== 123_456_789 && p !== 10_000_000) continue
        const base: Case = { p, r, n, method, extras: [] }
        const f = tryLoanSchedule({ principal: p, rateBp: r, count: n, method })
        const mid = Math.max(1, Math.floor(n / 2))
        const slice = (d: number) => Math.max(1, Math.floor(p / d))
        cases.push({ ...base, extras: [{ after: 0, amount: slice(3), mode: 'lower' }] }) // all lower = as before
        cases.push({ ...base, extras: [sh(0, slice(3))] })
        cases.push({ ...base, extras: [sh(1, slice(7))] })
        cases.push({ ...base, extras: [sh(0, slice(10)), sh(0, slice(20)), sh(n - 1, slice(50))] })
        cases.push({ ...base, extras: [lo(0, slice(10)), sh(0, slice(10))] })
        cases.push({ ...base, extras: [sh(0, slice(10)), lo(0, slice(10))] })
        cases.push({ ...base, extras: [lo(1, slice(10)), sh(Math.min(mid + 1, n - 1), slice(10))] })
        cases.push({ ...base, extras: [sh(1, slice(10)), lo(Math.min(mid + 1, n - 1), slice(10))] })
        cases.push({ ...base, extras: [sh(0, p)] }) // payoff with a mode
        cases.push({ ...base, extras: [sh(0, p + 1)] })
        cases.push({ ...base, extras: [sh(0, p - 1)] })
        if (f.ok && n > 3) {
          cases.push({ ...base, extras: [sh(0, slice(4)), sh(mid, f.value.rows[mid - 1]!.balance)] }) // balance of the unshortened plan: may or may not pay off
          const s1 = tryLoanSchedule({ principal: p, rateBp: r, count: n, method, extras: [sh(0, slice(4))] })
          if (s1.ok) {
            const k = Math.max(1, Math.min(s1.value.lastPayment - 1, mid))
            if (k < n) cases.push({ ...base, extras: [sh(0, slice(4)), sh(k, s1.value.rows[k - 1]!.balance)] }) // payoff after a shorten
            if (k < n) cases.push({ ...base, extras: [sh(0, slice(4)), sh(k, s1.value.rows[k - 1]!.balance), lo(Math.min(k + 1, n - 1), 1)] }) // refused after the payoff
          }
        }
      }
    }
  }

  it('every row matches (also with lower modes) and both refuse the same inputs the same way', async () => {
    let compared = 0
    let refused = 0
    let shortened = 0
    let paid = 0
    for (const c of cases) {
      const d = tryLoanSchedule({ principal: c.p, rateBp: c.r, count: c.n, method: c.method, extras: c.extras })
      const srv = await db
        .query<{ payment_number: number; payment_minor: string; interest_minor: string; principal_minor: string; balance_minor: string }>(
          `select payment_number, payment_minor::text, interest_minor::text, principal_minor::text, balance_minor::text
             from public.loan_schedule($1, $2, $3, $4, $5::integer[], $6::bigint[], $7::text[])`,
          [c.p, c.r, c.n, c.method, `{${c.extras.map((e) => e.after).join(',')}}`, `{${c.extras.map((e) => String(e.amount)).join(',')}}`, modeArray(c.extras)],
        )
        .then((x) => ({ ok: true as const, rows: x.rows }))
        .catch((e: { code?: string; message: string }) => ({ ok: false as const, code: e.code, message: e.message }))
      const label = JSON.stringify(c)
      expect(srv.ok, label).toBe(d.ok)
      if (!d.ok || !srv.ok) {
        if (!srv.ok && !d.ok) {
          expect(srv.code, label).toBe('MW006')
          expect(kindOfServer(srv.message), label).toBe(kindOfDevice(d.error))
        }
        refused++
        continue
      }
      expect(srv.rows.map((x) => [x.payment_number, Number(x.payment_minor), Number(x.interest_minor), Number(x.principal_minor), Number(x.balance_minor)]), label).toEqual(deviceRows(d.value))
      compared++
      if (d.value.lastPayment < c.n && !d.value.paidOff) shortened++
      if (d.value.paidOff) paid++
      // the lower-only variant equals the schedule without modes
      if (c.extras.every((e) => e.mode === 'lower')) {
        const srv6 = await db.query(`select payment_minor::text from public.loan_schedule($1, $2, $3, $4, $5::integer[], $6::bigint[])`, [c.p, c.r, c.n, c.method, `{${c.extras.map((e) => e.after).join(',')}}`, `{${c.extras.map((e) => String(e.amount)).join(',')}}`])
        expect(srv6.rows.map((x) => Object.values(x)[0])).toEqual(srv.rows.map((x) => x.payment_minor))
      }
    }
    expect(compared).toBeGreaterThan(400)
    expect(refused).toBeGreaterThan(30)
    expect(shortened).toBeGreaterThan(100)
    expect(paid).toBeGreaterThan(30)
  }, 900_000)

  it('mode arrays: empty or shorter-than-none means lower; a wrong length or an unknown value is MW006', async () => {
    const q = (modes: string) => db.query(`select payment_minor::text from public.loan_schedule(1000000, 1200, 12, 'annuity', '{2}'::integer[], '{100000}'::bigint[], ${modes})`)
    const plain = await q(`'{}'::text[]`)
    const lower = await q(`'{lower}'::text[]`)
    const nul = await q(`array[null]::text[]`)
    expect(lower.rows).toEqual(plain.rows)
    expect(nul.rows).toEqual(plain.rows)
    expect((await q(`'{shorten}'::text[]`)).rows).not.toEqual(plain.rows)
    await expect(q(`'{lower,lower}'::text[]`)).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/not valid/) })
    await expect(q(`'{sooner}'::text[]`)).rejects.toMatchObject({ code: 'MW006' })
  })

  it('the old 6-argument signature is gone but the call still resolves (the new one with defaults)', async () => {
    expect(await count(`select count(*) n from pg_proc where proname = 'loan_schedule'`)).toBe(1)
    expect(await count(`select count(*) n from public.loan_schedule(10000000, 1200, 12, 'annuity', '{}'::integer[], '{}'::bigint[])`)).toBe(12)
  })
})

// ---------------------------------------------------------------------------------------------------------
describe('record_loan_extra_payment with a term choice', () => {
  it('the owner and a member record a shorten; term_mode is stored; the schedule equals the device', async () => {
    const a = await createLoan(A, { principal: P0, count: 12 })
    for (let i = 1; i <= 3; i++) await confirm(A, a.id, i)
    const r = await extra(A, a.id, { amount: 2_000_000, mode: 'shorten' })
    expect([r.row.term_mode, r.row.after_payment, r.row.created_by]).toEqual(['shorten', 3, A])
    expect(await serverRows(a.id)).toEqual(deviceRows(dev(P0, 1200, 12, 'annuity', [sh(3, 2_000_000)])))
    expect((await serverRows(a.id)).slice(10).every((x) => x[1] === 0)).toBe(true)
    const b = await createLoan(B, { principal: P0, count: 12 })
    const rb = await extra(B, b.id, { from: bank, amount: 1_000_000, mode: 'shorten' })
    expect([rb.row.term_mode, rb.row.created_by]).toEqual(['shorten', B])
    const rc = await extra(C, b.id, { amount: 500_000, mode: 'lower' })
    expect(rc.row.term_mode).toBe('lower')
    expect(await serverRows(b.id)).toEqual(deviceRows(dev(P0, 1200, 12, 'annuity', [sh(0, 1_000_000), lo(0, 500_000)])))
    expect((await extrasOf(b.id)).map((e) => e.term_mode)).toEqual(['shorten', 'lower'])
  })
  it('a non-member, another wallet\'s owner, a former member, a removed member and anon are denied with a mode too', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 1_000_000, count: 5 })
    await rpc(L, 'public.leave_wallet($1)', [WA])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [WA, R])
    for (const u of [Z, X, L, R]) await expect(extra(u, id, { mode: 'shorten' })).rejects.toMatchObject({ code: '42501' })
    await expect(extra(null, id, { mode: 'shorten' })).rejects.toThrow(/permission denied/)
    expect(await extrasOf(id)).toHaveLength(0)
  })
  it('an unknown term choice is 22023; null means lower; a payoff stores lower whatever was sent', async () => {
    const { id } = await createLoan(A, { rate: 1200, principal: 1_000_000, count: 6 })
    await expect(extra(A, id, { mode: 'later' })).rejects.toMatchObject({ code: '22023', message: expect.stringMatching(/unknown term choice/) })
    await expect(extra(A, id, { mode: '' })).rejects.toMatchObject({ code: '22023' })
    expect(await extrasOf(id)).toHaveLength(0)
    expect((await extra(A, id, { amount: 1000, mode: null })).row.term_mode).toBe('lower')
    const off = await extra(A, id, { amount: 1_000_000 - 1000, mode: 'shorten' })
    expect(off.row.term_mode).toBe('lower')
    expect(await paidOff(id)).toBe(true)
  })
  it('is idempotent with the same mode and refuses the same id with another mode', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const first = await extra(B, id, { amount: 1_000_000, mode: 'shorten' })
    const again = await extra(B, id, { id: first.id, tx: first.tx, amount: 1_000_000, mode: 'shorten' })
    expect(again.row.id).toBe(first.id)
    expect(again.row.term_mode).toBe('shorten')
    expect(await extrasOf(id)).toHaveLength(1)
    await expect(extra(B, id, { id: first.id, tx: first.tx, amount: 1_000_000, mode: 'lower' })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/already used/) })
    await expect(extra(B, id, { id: first.id, tx: first.tx, amount: 1_000_000 })).rejects.toMatchObject({ code: 'MW006' }) // default = lower
    expect(await extrasOf(id)).toHaveLength(1)
  })
  it('the old call with seven named arguments still works (lower)', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const r = await extra(A, id, { amount: 1_000_000 })
    expect(r.row.term_mode).toBe('lower')
    expect(await serverRows(id)).toEqual(deviceRows(dev(P0, 1200, 12, 'annuity', [{ after: 0, amount: 1_000_000 }])))
  })
  it('a shorten that cannot be spread (plain, principal below the count) is refused atomically', async () => {
    const { id } = await createLoan(A, { rate: 0, principal: 3, count: 5 })
    const tx = crypto.randomUUID()
    await expect(extra(A, id, { amount: 1, tx, mode: 'shorten' })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/rest cannot be spread/) })
    expect(await count(`select count(*) n from public.transactions where id = $1`, [tx])).toBe(0)
  })
  it('interest at confirm after a shorten uses the shortened schedule; a payment no longer needed is recorded with its link and no interest', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    for (let i = 1; i <= 3; i++) await confirm(A, id, i)
    await extra(A, id, { amount: 2_000_000, mode: 'shorten' })
    const sched = dev(P0, 1200, 12, 'annuity', [sh(3, 2_000_000)])
    expect(sched.lastPayment).toBe(10)
    const p4 = await confirm(B, id, 4)
    expect((await interestOf(p4)).map((x) => x.amount_minor)).toEqual([sched.rows[3]!.interest])
    for (let i = 5; i <= 9; i++) await confirm(B, id, i)
    const p10 = await confirm(B, id, 10)
    expect((await interestOf(p10)).map((x) => x.amount_minor)).toEqual([sched.rows[9]!.interest])
    const p11 = await confirm(C, id, 11, { amount: 5000 })
    expect(await interestOf(p11)).toEqual([])
    expect(await count(`select count(*) n from public.transactions where id = $1 and installment_plan_id = $2 and installment_number = 11`, [p11, id])).toBe(1)
  })
  it('an extra on a shortened plan whose remaining payments are all recorded is refused: the plan is completed', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    for (let i = 1; i <= 3; i++) await confirm(A, id, i)
    await extra(A, id, { amount: 2_000_000, mode: 'shorten' })
    for (let i = 4; i <= 10; i++) await confirm(A, id, i)
    expect(await paidOff(id)).toBe(false)
    await expect(extra(A, id, { amount: 1, mode: 'shorten' })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/the plan is completed/) })
    await expect(extra(A, id, { amount: 1 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/the plan is completed/) })
    // a plain completed plan still says completed, a paid-off one still says paid off
    const off = await createLoan(A, { principal: P0, count: 12 })
    await extra(A, off.id, { amount: P0 })
    await expect(extra(A, off.id, { amount: 1 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/already paid off/) })
  })
  it('loan_plan_paid_off: false without extras, after a partial or a shortening extra; true after a payoff; false again once the payoff is deleted', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    expect(await paidOff(id)).toBe(false)
    const e1 = await extra(A, id, { amount: 1_000_000, mode: 'shorten' })
    expect(await paidOff(id)).toBe(false)
    const e2 = await extra(A, id, { amount: 9_000_000 })
    expect(await paidOff(id)).toBe(true)
    expect((await mutate(A, 'DELETE', e2.tx)).status).toBe('APPLIED')
    expect(await paidOff(id)).toBe(false)
    expect((await mutate(A, 'DELETE', e1.tx)).status).toBe('APPLIED')
    expect(await paidOff(id)).toBe(false)
    expect(await paidOff(crypto.randomUUID())).toBe(false)
    await expect(as(A, () => db.query(`select public.loan_plan_paid_off($1)`, [id]))).rejects.toThrow(/permission denied/)
  })
  it('loan_extra_payments is still not writable by clients, term_mode included', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const r = await extra(A, id, { amount: 100_000, mode: 'shorten' })
    await expect(as(A, () => db.query(`update public.loan_extra_payments set term_mode = 'lower' where id = $1`, [r.id]))).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`insert into public.loan_extra_payments (id, wallet_id, plan_id, transaction_id, after_payment, amount_minor, term_mode) values (gen_random_uuid(), $1, $2, $3, 0, 1, 'shorten')`, [WA, id, r.tx]))).rejects.toThrow(/permission denied/)
    await expect(db.query(`update public.loan_extra_payments set term_mode = 'sooner' where id = $1`, [r.id])).rejects.toMatchObject({ code: '23514' })
    expect((await as(B, () => db.query<{ term_mode: string }>(`select term_mode from public.loan_extra_payments where id = $1`, [r.id]))).rows[0]!.term_mode).toBe('shorten')
    expect((await as(X, () => db.query(`select 1 from public.loan_extra_payments where id = $1`, [r.id]))).rows).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------------------------------------
describe('undo-payoff safety (MWL03)', () => {
  const direct = async (uid: string, txId: string) => {
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid])
    return db.query(`delete from public.transactions where id = $1`, [txId])
  }

  it('with E1 (partial) then E2 (payoff) at the same position, deleting E1 is refused three ways; E2 first, then E1, restores the schedule', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const e1 = await extra(B, id, { amount: 1_000_000, mode: 'shorten' })
    const e2 = await extra(B, id, { amount: 9_000_000 })
    expect(await paidOff(id)).toBe(true)
    await expect(mutate(B, 'DELETE', e1.tx)).rejects.toMatchObject({ code: 'MWL03', message: expect.stringMatching(/delete the payoff payment first/) })
    await expect(mutate(A, 'DELETE', e1.tx)).rejects.toMatchObject({ code: 'MWL03' })
    await expect(direct(A, e1.tx)).rejects.toMatchObject({ code: 'MWL03' })
    await expect(direct(B, e1.tx)).rejects.toMatchObject({ code: 'MWL03' })
    expect(await extrasOf(id)).toHaveLength(2)
    expect(await count(`select count(*) n from public.transactions where id = $1`, [e1.tx])).toBe(1)
    // the payoff itself can be deleted; the loan opens again
    expect((await mutate(B, 'DELETE', e2.tx)).status).toBe('APPLIED')
    expect(await paidOff(id)).toBe(false)
    expect(await serverRows(id)).toEqual(deviceRows(dev(P0, 1200, 12, 'annuity', [sh(0, 1_000_000)])))
    expect((await mutate(B, 'DELETE', e1.tx)).status).toBe('APPLIED')
    expect(await extrasOf(id)).toHaveLength(0)
    expect(await serverRows(id)).toEqual(deviceRows(dev(P0, 1200, 12, 'annuity', [])))
  })
  it('a payment recorded between two extras: MWL02 is reported first, the payoff can still go', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const e1 = await extra(A, id, { amount: 500_000 })
    await confirm(A, id, 1)
    const owed = dev(P0, 1200, 12, 'annuity', [{ after: 0, amount: 500_000 }]).rows[0]!.balance
    const e2 = await extra(A, id, { amount: owed })
    expect(await paidOff(id)).toBe(true)
    // payment 1 is recorded after E1's position 0, so MWL02 applies before MWL03
    await expect(mutate(A, 'DELETE', e1.tx)).rejects.toMatchObject({ code: 'MWL02' })
    expect((await mutate(A, 'DELETE', e2.tx)).status).toBe('APPLIED')
  })
  it('MWL02 still wins when a later payment is recorded; it is the payment that must go first', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const e1 = await extra(A, id, { amount: 1_000_000 })
    const p1 = await confirm(A, id, 1)
    await expect(mutate(A, 'DELETE', e1.tx)).rejects.toMatchObject({ code: 'MWL02' })
    expect((await mutate(A, 'DELETE', p1)).status).toBe('APPLIED')
    expect((await mutate(A, 'DELETE', e1.tx)).status).toBe('APPLIED')
  })
  it('while the loan is not paid off an earlier extra deletes fine, in either mode', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const e1 = await extra(A, id, { amount: 500_000, mode: 'shorten' })
    const e2 = await extra(A, id, { amount: 500_000, mode: 'lower' })
    expect(await paidOff(id)).toBe(false)
    expect((await mutate(A, 'DELETE', e1.tx)).status).toBe('APPLIED')
    expect(await serverRows(id)).toEqual(deviceRows(dev(P0, 1200, 12, 'annuity', [lo(0, 500_000)])))
    expect((await mutate(A, 'DELETE', e2.tx)).status).toBe('APPLIED')
  })
  it('the payoff of a shortened plan is the only extra deletable; both orders of a three-extra chain', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    for (let i = 1; i <= 3; i++) await confirm(A, id, i)
    const e1 = await extra(A, id, { amount: 2_000_000, mode: 'shorten' })
    const owed = dev(P0, 1200, 12, 'annuity', [sh(3, 2_000_000)]).rows[3]!.balance
    await confirm(A, id, 4)
    const e2 = await extra(A, id, { amount: owed })
    expect(await paidOff(id)).toBe(true)
    await expect(mutate(A, 'DELETE', e1.tx)).rejects.toMatchObject({ code: 'MWL02' }) // payment 4 is recorded after E1
    expect((await mutate(A, 'DELETE', e2.tx)).status).toBe('APPLIED')
    expect(await paidOff(id)).toBe(false)
  })
  it('deleting the plan and the whole wallet still work with a paid-off plan', async () => {
    const { id } = await createLoan(A, { principal: P0, count: 12 })
    const e1 = await extra(A, id, { amount: 1_000_000, mode: 'shorten' })
    const e2 = await extra(A, id, { amount: 9_000_000 })
    await as(A, () => db.query(`delete from public.installment_plans where id = $1`, [id]))
    expect(await extrasOf(id)).toHaveLength(0)
    expect(await count(`select count(*) n from public.transactions where id in ($1, $2)`, [e1.tx, e2.tx])).toBe(2)

    const w = await wallet(B, 'Paid-off wallet')
    const l = await acc(B, w, 'Loan', 'loan')
    const c2 = await acc(B, w, 'Cash')
    const p = await createLoan(B, { account: l, rate: 0, principal: 1000, count: 4 })
    const x1 = await extra(B, p.id, { from: c2, amount: 100, mode: 'shorten' })
    const x2 = await extra(B, p.id, { from: c2, amount: 900 })
    expect(await paidOff(p.id)).toBe(true)
    await as(B, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect(await count(`select count(*) n from public.loan_extra_payments where wallet_id = $1`, [w])).toBe(0)
    expect(await count(`select count(*) n from public.transactions where id in ($1, $2)`, [x1.tx, x2.tx])).toBe(0)
  })
  it('another wallet is unaffected and its owner can use shorten; WA members cannot touch it', async () => {
    const p = await createLoan(X, { account: loanX, category: interestX, rate: 1200, principal: 1_000_000, count: 6 })
    const r = await extra(X, p.id, { from: cashX, amount: 200_000, mode: 'shorten' })
    expect([r.row.wallet_id, r.row.term_mode]).toEqual([WX, 'shorten'])
    await expect(extra(A, p.id, { from: cashX, mode: 'shorten' })).rejects.toMatchObject({ code: '42501' })
    await expect(mutate(A, 'DELETE', r.tx)).resolves.toMatchObject({ status: expect.not.stringMatching(/^APPLIED$/) })
    expect(await extrasOf(p.id)).toHaveLength(1)
    expect((await mutate(X, 'DELETE', r.tx)).status).toBe('APPLIED')
  })
})
