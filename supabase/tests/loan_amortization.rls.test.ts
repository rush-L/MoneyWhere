// Loan interest and amortization (spec section 9.5). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { amortizationSchedule, tryAmortizationSchedule } from '../../src/domain/finance/amortization'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only (outsider to WA)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const R = '66666666-6666-4666-8666-666666666666' // member of WA removed by the owner
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let card: string
let loan: string
let loanX: string
let interestCat: string
let interestX: string
let salary: string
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

type PlanRow = { id: string; wallet_id: string; account_id: string; principal_minor: number; payment_count: number; annual_rate_bp: number; interest_category_id: string | null; created_by: string | null }
type LoanOpts = { id?: string; account?: string; principal?: number; count?: number; first?: string; rate?: number; category?: string | null; payFrom?: string | null; note?: string | null }
const createLoan = (uid: string | null, o: LoanOpts = {}) => {
  const v = {
    id: o.id ?? crypto.randomUUID(), account: o.account ?? loan, principal: o.principal ?? 10_000_000, count: o.count ?? 12, first: o.first ?? '2026-12-15',
    rate: o.rate ?? 1200, category: o.category === undefined ? ((o.rate ?? 1200) > 0 ? interestCat : null) : o.category, payFrom: o.payFrom ?? null, note: o.note ?? null,
  }
  return as(uid, () =>
    db.query<PlanRow>(
      `select * from public.create_loan_schedule(p_plan_id => $1, p_account_id => $2, p_principal_minor => $3, p_payment_count => $4, p_first_payment_date => $5,
         p_annual_rate_bp => $6, p_interest_category_id => $7, p_pay_from_account_id => $8, p_note => $9)`,
      [v.id, v.account, v.principal, v.count, v.first, v.rate, v.category, v.payFrom, v.note],
    ),
  ).then((r) => ({ plan: r.rows[0]!, ...v }))
}
const updatePlan = (uid: string | null, id: string, set: string, args: unknown[] = []) =>
  as(uid, () => db.query(`update public.installment_plans set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows)

const confirm = (uid: string | null, planId: string | null, number: number | null, o: { id?: string; amount?: number; date?: string; dest?: string } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const cols: Record<string, unknown> = { id, account_id: cash, type: 'transfer', destination_account_id: o.dest ?? loan, amount_minor: o.amount ?? 888488, date: o.date ?? '2026-12-15' }
  if (planId !== null || number !== null) {
    cols.installment_plan_id = planId
    cols.installment_number = number
  }
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
type InterestRow = { id: string; account_id: string; category_id: string; type: string; amount_minor: number; date: string; note: string; created_by: string; paid_by_user_id: string; version: number }
const interestOf = (paymentId: string) =>
  db.query<InterestRow>(`select id, account_id, category_id, type, amount_minor, date::text, note, created_by, paid_by_user_id, version from public.transactions where interest_for_transaction_id = $1`, [paymentId]).then((r) => r.rows)
const version = (id: string) => db.query<{ version: number }>(`select version from public.transactions where id = $1`, [id]).then((r) => Number(r.rows[0]!.version))
const mutate = async (uid: string, op: 'UPDATE' | 'DELETE', id: string, payload: Record<string, unknown> | null = null) => {
  const v = await version(id)
  return as(uid, () =>
    db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, $2, $3, $4, $5::jsonb, false) as r`, [crypto.randomUUID(), op, id, v, payload && JSON.stringify(payload)]),
  ).then((r) => r.rows[0]!.r)
}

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
  for (const u of [A, B, C, X, L, R]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, R]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  card = await acc(A, WA, 'Visa', 'credit_card')
  loan = await acc(A, WA, 'Car loan', 'loan')
  loanX = await acc(X, WX, 'X loan', 'loan')
  food = await cat(WA, 'Groceries')
  salary = await cat(WA, 'Salary')
  interestCat = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Loan interest') returning id`, [WA])).then((r) => r.rows[0]!.id)
  interestX = await as(X, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Loan interest') returning id`, [WX])).then((r) => r.rows[0]!.id)
})

describe('the schedule: device and server agree', () => {
  const grid: [number, number, number][] = []
  for (const p of [1, 7, 50, 999, 100_000, 10_000_000, 123_456_789, 5_000_000_000_00, 9_007_199_254_740_991])
    for (const r of [1, 99, 1200, 2475, 3650, 10_000]) for (const n of [2, 3, 12, 37, 60]) grid.push([p, r, n])

  it('every row matches, and both refuse the same inputs', async () => {
    let compared = 0
    for (const [p, r, n] of grid) {
      const dev = tryAmortizationSchedule(p, r, n)
      const srv = await db
        .query<{ payment_number: number; payment_minor: string; interest_minor: string; principal_minor: string; balance_minor: string }>(
          `select payment_number, payment_minor::text, interest_minor::text, principal_minor::text, balance_minor::text from public.loan_amortization_schedule($1, $2, $3)`,
          [p, r, n],
        )
        .then((x) => ({ ok: true as const, rows: x.rows }))
        .catch((e: { code?: string }) => ({ ok: false as const, code: e.code }))
      expect(srv.ok, `${p} ${r} ${n}`).toBe(dev.ok)
      if (!dev.ok || !srv.ok) {
        if (!srv.ok) expect(srv.code).toBe('MW006')
        continue
      }
      expect(srv.rows.map((x) => [x.payment_number, Number(x.payment_minor), Number(x.interest_minor), Number(x.principal_minor), Number(x.balance_minor)]), `${p} ${r} ${n}`).toEqual(
        dev.value.rows.map((x) => [x.number, x.payment, x.interest, x.principal, x.balance]),
      )
      compared++
    }
    expect(compared).toBeGreaterThan(150)
  })
  it('the worked example', async () => {
    const rows = await db.query<{ payment_minor: number }>(`select payment_minor from public.loan_amortization_schedule(10000000, 1200, 12)`).then((r) => r.rows.map((x) => Number(x.payment_minor)))
    expect(rows).toEqual([...Array(11).fill(888488), 888485])
  })
})

describe('create_loan_schedule', () => {
  it('the owner and a member create a schedule with a rate', async () => {
    const a = await createLoan(A, { note: 'Car' })
    expect([a.plan.created_by, a.plan.wallet_id, a.plan.annual_rate_bp, a.plan.interest_category_id, Number(a.plan.principal_minor)]).toEqual([A, WA, 1200, interestCat, 10_000_000])
    const b = await createLoan(B, { rate: 725 })
    expect([b.plan.created_by, b.plan.annual_rate_bp]).toEqual([B, 725])
  })
  it('a schedule without a rate has no category and is a plain loan schedule', async () => {
    const z = await createLoan(C, { rate: 0 })
    expect([z.plan.annual_rate_bp, z.plan.interest_category_id]).toEqual([0, null])
  })
  it('is idempotent with the same inputs and refuses a reused id with other inputs', async () => {
    const first = await createLoan(B, { note: 'Retry' })
    const again = await createLoan(B, { id: first.id, note: 'Retry' })
    expect(again.plan.id).toBe(first.id)
    await expect(createLoan(B, { id: first.id, note: 'Retry', rate: 1300 })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createLoan(C, { id: first.id, note: 'Retry' })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('refuses a card account, a rate without a category, a category without a rate, too small and out-of-range inputs', async () => {
    await expect(createLoan(A, { account: card })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createLoan(A, { category: null })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createLoan(A, { rate: 0, category: interestCat })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createLoan(A, { principal: 1, count: 2 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/too small/) })
    await expect(createLoan(A, { principal: 9_007_199_254_740_000, count: 2, rate: 1 })).rejects.toMatchObject({ code: 'MW006', message: expect.stringMatching(/too large/) })
    await expect(createLoan(A, { rate: 10_001 })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createLoan(A, { rate: -1 })).rejects.toMatchObject({ code: '23514' })
  })
  it('refuses an income category and a category of another wallet', async () => {
    await expect(createLoan(A, { category: salary })).rejects.toMatchObject({ code: 'MW001' })
    await expect(createLoan(A, { category: interestX })).rejects.toMatchObject({ code: '23503' })
  })
  it('a rate on a card plan is refused even through the old RPC path (it never passes one) and directly (no insert grant)', async () => {
    await expect(
      as(A, () => db.query(`insert into public.installment_plans (id, account_id, principal_minor, payment_count, first_payment_date, annual_rate_bp, interest_category_id) values (gen_random_uuid(), $1, 1000, 3, '2026-12-01', 100, $2)`, [card, interestCat])),
    ).rejects.toThrow(/permission denied/)
  })
  it('non-member, anon, another wallet\'s loan, a former and a removed member are denied', async () => {
    await expect(createLoan(X)).rejects.toMatchObject({ code: '42501' })
    await expect(createLoan(null)).rejects.toThrow(/permission denied/)
    await expect(createLoan(A, { account: loanX, category: interestX })).rejects.toMatchObject({ code: '42501' })
    await rpc(L, 'public.leave_wallet($1)', [WA])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [WA, R])
    await expect(createLoan(L)).rejects.toMatchObject({ code: '42501' })
    await expect(createLoan(R)).rejects.toMatchObject({ code: '42501' })
  })
  it('is refused while the wallet is archived', async () => {
    const w = await wallet(A, 'Archived one')
    const l = await acc(A, w, 'Loan', 'loan')
    const c = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Interest x') returning id`, [w])).then((r) => r.rows[0]!.id)
    await rpc(A, 'public.archive_wallet($1)', [w])
    await expect(createLoan(A, { account: l, category: c })).rejects.toMatchObject({ code: 'MW002' })
  })
})

describe('changing a plan', () => {
  it('the rate can never change; the interest category changes by the creator or the owner only', async () => {
    const { id } = await createLoan(B)
    await expect(updatePlan(B, id, 'annual_rate_bp = 100')).rejects.toThrow(/permission denied/) // no column grant
    await expect(updatePlan(A, id, 'annual_rate_bp = 100')).rejects.toThrow(/permission denied/)
    const other = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Bank interest') returning id`, [WA])).then((r) => r.rows[0]!.id)
    expect(await updatePlan(C, id, 'interest_category_id = $2', [other])).toBe(0) // another member: RLS hides it
    expect(await updatePlan(X, id, 'interest_category_id = $2', [other])).toBe(0)
    expect(await updatePlan(B, id, 'interest_category_id = $2', [other])).toBe(1)
    expect(await updatePlan(A, id, 'interest_category_id = $2', [interestCat])).toBe(1)
    await expect(updatePlan(B, id, 'interest_category_id = $2', [salary])).rejects.toMatchObject({ code: 'MW001' })
    await expect(updatePlan(B, id, 'interest_category_id = null')).rejects.toMatchObject({ code: '23514' })
    await expect(updatePlan(A, id, 'interest_category_id = $2', [interestX])).rejects.toMatchObject({ code: '23503' })
  })
  it('a rate-0 plan cannot gain an interest category', async () => {
    const { id } = await createLoan(A, { rate: 0 })
    await expect(updatePlan(A, id, 'interest_category_id = $2', [interestCat])).rejects.toMatchObject({ code: '23514' })
  })
  it('a category a plan uses cannot be deleted', async () => {
    const c = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Used by plan') returning id`, [WA])).then((r) => r.rows[0]!.id)
    await createLoan(A, { category: c })
    await expect(as(A, () => db.query(`delete from public.categories where id = $1`, [c]))).rejects.toMatchObject({ code: '23503' })
  })
})

describe('confirming a payment records its interest', () => {
  it('a member confirms payment 1: the interest expense is recorded in the same insert, by and paid by the confirmer', async () => {
    const { id } = await createLoan(A)
    const pay = await confirm(C, id, 1, { date: '2026-12-16' })
    const rows = await interestOf(pay)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ account_id: loan, category_id: interestCat, type: 'expense', amount_minor: 100_000, date: '2026-12-16', note: 'Interest · payment 1 of 12', created_by: C, paid_by_user_id: C })
    // The loan moves by the principal part only: −payment + interest.
    const net = await count(`select coalesce(sum(case when type = 'expense' and account_id = $1 then -amount_minor when type = 'transfer' and destination_account_id = $1 then amount_minor else 0 end), 0) n from public.transactions where id = $2 or interest_for_transaction_id = $2`, [loan, pay])
    expect(net).toBe(888_488 - 100_000)
  })
  it('the interest is the scheduled one whatever amount is paid; the last payment carries its own interest', async () => {
    const { id } = await createLoan(A)
    const p2 = await confirm(A, id, 2, { amount: 1 })
    expect((await interestOf(p2))[0]!.amount_minor).toBe(amortizationSchedule(10_000_000, 1200, 12).rows[1]!.interest)
    const p12 = await confirm(A, id, 12)
    expect((await interestOf(p12))[0]!.amount_minor).toBe(8797)
  })
  it('a replay of the same transfer fails on its key and never records a second interest', async () => {
    const { id } = await createLoan(A)
    const pay = await confirm(B, id, 3)
    await expect(confirm(B, id, 3, { id: pay })).rejects.toMatchObject({ code: '23505' })
    await expect(confirm(C, id, 3)).rejects.toMatchObject({ code: '23505' }) // a second confirmation of the same payment
    expect(await interestOf(pay)).toHaveLength(1)
    expect(await count(`select count(*) n from public.transactions t join public.transactions p on p.id = t.interest_for_transaction_id where p.installment_plan_id = $1`, [id])).toBe(1)
  })
  it('no interest for a rate-0 plan, an unlinked transfer, or a plan deleted meanwhile', async () => {
    const z = await createLoan(A, { rate: 0 })
    expect(await interestOf(await confirm(A, z.id, 1))).toHaveLength(0)
    expect(await interestOf(await confirm(A, null, null))).toHaveLength(0)
    const d = await createLoan(A)
    await as(A, () => db.query(`delete from public.installment_plans where id = $1`, [d.id]))
    expect(await interestOf(await confirm(A, d.id, 1))).toHaveLength(0)
  })
  it('an ended plan still records the interest of a late confirmation', async () => {
    const { id } = await createLoan(A)
    await updatePlan(A, id, 'ended_at = now()')
    expect(await interestOf(await confirm(A, id, 1))).toHaveLength(1)
  })
  it('a client can never set the interest link', async () => {
    const pay = await confirm(A, null, null)
    await expect(
      as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, interest_for_transaction_id) values (gen_random_uuid(), $1, $2, 'expense', 5, '2026-12-01', $3)`, [loan, food, pay])),
    ).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`update public.transactions set interest_for_transaction_id = null where id = $1`, [pay]))).rejects.toThrow(/permission denied/)
  })
  it('editing the payment leaves its interest; deleting it deletes the interest in the same statement', async () => {
    const { id } = await createLoan(A)
    const pay = await confirm(B, id, 4)
    const [interest] = await interestOf(pay)
    const r = await mutate(B, 'UPDATE', pay, { account_id: cash, destination_account_id: loan, category_id: null, type: 'transfer', amount_minor: 900_000, date: '2026-12-20', note: 'more' })
    expect(r.status).toBe('APPLIED')
    expect((await interestOf(pay))[0]).toMatchObject({ id: interest!.id, amount_minor: interest!.amount_minor })
    expect((await mutate(B, 'DELETE', pay)).status).toBe('APPLIED')
    expect(await count(`select count(*) n from public.transactions where id = $1`, [interest!.id])).toBe(0)
  })
  it('the interest expense can be edited and deleted on its own by its creator; another member cannot', async () => {
    const { id } = await createLoan(A)
    const pay = await confirm(B, id, 5)
    const [interest] = await interestOf(pay)
    expect((await mutate(C, 'DELETE', interest!.id)).status).toBe('FORBIDDEN')
    const r = await mutate(B, 'UPDATE', interest!.id, { account_id: loan, destination_account_id: null, category_id: food, type: 'expense', amount_minor: 12_345, date: '2026-12-15', note: 'x' })
    expect(r.status).toBe('APPLIED')
    expect((await mutate(B, 'DELETE', interest!.id)).status).toBe('APPLIED')
    expect(await count(`select count(*) n from public.transactions where id = $1`, [pay])).toBe(1)
  })
  it('the interest expense cannot become a transfer or income', async () => {
    const { id } = await createLoan(A)
    const [interest] = await interestOf(await confirm(A, id, 6))
    await expect(mutate(A, 'UPDATE', interest!.id, { account_id: loan, destination_account_id: null, category_id: salary, type: 'income', amount_minor: 1, date: '2026-12-15', note: null })).rejects.toMatchObject({ code: '23514' })
  })
  it('a non-member, a former member and anon cannot confirm (no interest is recorded)', async () => {
    const { id } = await createLoan(A)
    await expect(confirm(X, id, 7)).rejects.toBeTruthy()
    await expect(confirm(L, id, 7)).rejects.toBeTruthy()
    await expect(confirm(null, id, 7)).rejects.toBeTruthy()
    expect(await count(`select count(*) n from public.transactions where installment_plan_id = $1`, [id])).toBe(0)
  })
  it('a payment for another wallet\'s plan is refused', async () => {
    const xp = await createLoan(X, { account: loanX, category: interestX })
    await expect(confirm(A, xp.id, 1)).rejects.toMatchObject({ code: '42501' })
  })
  it('archived wallet: confirming is refused, so no interest', async () => {
    const w = await wallet(A, 'Arch 2')
    const l = await acc(A, w, 'Loan', 'loan')
    const c2 = await acc(A, w, 'Cash')
    const ic = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Interest y') returning id`, [w])).then((r) => r.rows[0]!.id)
    const { id } = await createLoan(A, { account: l, category: ic })
    await rpc(A, 'public.archive_wallet($1)', [w])
    await expect(
      as(A, () => db.query(`insert into public.transactions (id, account_id, type, destination_account_id, amount_minor, date, installment_plan_id, installment_number) values (gen_random_uuid(), $1, 'transfer', $2, 5, '2026-12-01', $3, 1)`, [c2, l, id])),
    ).rejects.toMatchObject({ code: 'MW002' })
  })
  it('deleting the whole wallet removes plans, payments and interest', async () => {
    const w = await wallet(B, 'Temp')
    const l = await acc(B, w, 'Loan', 'loan')
    const c2 = await acc(B, w, 'Cash')
    const ic = await as(B, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Interest z') returning id`, [w])).then((r) => r.rows[0]!.id)
    const { id } = await createLoan(B, { account: l, category: ic })
    await as(B, () => db.query(`insert into public.transactions (id, account_id, type, destination_account_id, amount_minor, date, installment_plan_id, installment_number) values (gen_random_uuid(), $1, 'transfer', $2, 5, '2026-12-01', $3, 1)`, [c2, l, id]))
    await as(B, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect(await count(`select count(*) n from public.transactions where wallet_id = $1`, [w])).toBe(0)
  })
})
