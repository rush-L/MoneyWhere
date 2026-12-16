// Income categories (spec 11.1). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const C = '33333333-3333-4333-8333-333333333333' // outsider, owns WC
const F = '44444444-4444-4444-8444-444444444444' // member of WA who is later removed
const dir = new URL('../migrations/', import.meta.url)
const INCOME_DEFAULTS = ['Business', 'Freelance', 'Gifts', 'Interest', 'Other', 'Salary']
let db: PGlite
let WA: string
let WC: string
let accA: string
let accA2: string
let accC: string
let food: string // expense category of WA
let salary: string // income category of WA
let salaryC: string // income category of WC

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const createWallet = (uid: string, name: string) =>
  as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const catId = (wallet: string, name: string, kind: string) =>
  db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2 and kind = $3`, [wallet, name, kind]).then((r) => r.rows[0]!.id)
const addCat = (uid: string | null, wallet: string, name: string, kind: string | null = 'income', parent: string | null = null) =>
  as(uid, () =>
    kind === null
      ? db.query<{ id: string }>(`insert into public.categories (wallet_id, parent_id, name) values ($1, $2, $3) returning id`, [wallet, parent, name])
      : db.query<{ id: string }>(`insert into public.categories (wallet_id, parent_id, name, kind) values ($1, $2, $3, $4) returning id`, [wallet, parent, name, kind]),
  ).then((r) => r.rows[0]!.id)
const incomeNames = (uid: string | null, wallet: string) =>
  as(uid, () => db.query<{ name: string }>(`select name from public.categories where wallet_id = $1 and kind = 'income' order by name`, [wallet])).then((r) => r.rows.map((x) => x.name))

/** Direct client INSERT of a transaction. */
const addTx = (uid: string | null, type: string, category: string | null, account = accA) => {
  const id = crypto.randomUUID()
  return as(uid, () =>
    db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, $4, 50000, '2026-10-10')`, [id, account, category, type]),
  ).then(() => id)
}
const version = (id: string) => db.query<{ version: string }>(`select version from public.transactions where id = $1`, [id]).then((r) => Number(r.rows[0]!.version))
const payload = (o: Record<string, unknown>) => ({
  type: 'expense', account_id: accA, destination_account_id: null, category_id: food, amount_minor: 60000, date: '2026-10-10', note: null, ...o,
})
/** apply_transaction_mutation UPDATE with the row's current version (the online and offline-replay path). */
const edit = async (uid: string | null, id: string, p: Record<string, unknown>) => {
  const v = await version(id)
  return as(uid, () =>
    db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false) as r`, [crypto.randomUUID(), id, v, JSON.stringify(p)]),
  ).then((r) => r.rows[0]!.r)
}
const KIND_ERR = /category kind does not match/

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
  // Everything up to (not including) this migration, so "existing wallets" can be created first.
  const files = readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()
  const mine = files.indexOf('20261028000000_income_categories.sql')
  expect(mine).toBeGreaterThan(-1)
  for (const f of files.slice(0, mine)) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const u of [A, B, C, F]) await db.query(`insert into auth.users (id) values ($1)`, [u])

  // A wallet that EXISTS before the migration, with a legacy income row that points at an expense category.
  WA = await createWallet(A, 'Household')
  await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'member')`, [WA, B, F])
  const acc = (uid: string, w: string, n: string) =>
    as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, 'cash') returning id`, [w, n])).then((r) => r.rows[0]!.id)
  accA = await acc(A, WA, 'Cash')
  accA2 = await acc(A, WA, 'Bank')
  food = (await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = 'Groceries'`, [WA])).rows[0]!.id
  legacy = crypto.randomUUID()
  await db.query(
    `insert into public.transactions (id, account_id, category_id, type, amount_minor, date, created_by, paid_by_user_id)
     values ($1, $2, $3, 'income', 700, '2026-09-01', $4, $4)`,
    [legacy, accA, food, A],
  )
  legacyBefore = (await db.query(`select * from public.transactions where id = $1`, [legacy])).rows[0]

  await db.exec(readFileSync(new URL(files[mine]!, dir), 'utf8'))
  for (const f of files.slice(mine + 1)) await db.exec(readFileSync(new URL(f, dir), 'utf8'))

  WC = await createWallet(C, 'Private')
  accC = await acc(C, WC, 'C cash')
  salary = await catId(WA, 'Salary', 'income')
  salaryC = await catId(WC, 'Salary', 'income')
})
let legacy: string
let legacyBefore: unknown

describe('seed', () => {
  it('a wallet that existed before the migration got the six income defaults, and kept its expense set', async () => {
    expect(await incomeNames(A, WA)).toEqual(INCOME_DEFAULTS)
    const kinds = (await db.query<{ n: number }>(`select count(*)::int n from public.categories where wallet_id = $1 and kind = 'expense'`, [WA])).rows[0]!.n
    expect(kinds).toBe(17)
  })
  it('a new wallet gets the six income defaults, flat, plus the 17 expense ones', async () => {
    expect(await incomeNames(C, WC)).toEqual(INCOME_DEFAULTS)
    const r = (await db.query<{ n: number; p: number }>(`select count(*)::int n, count(parent_id)::int p from public.categories where wallet_id = $1 and kind = 'income'`, [WC])).rows[0]!
    expect(r).toEqual({ n: 6, p: 0 })
    expect((await db.query<{ n: number }>(`select count(*)::int n from public.categories where wallet_id = $1`, [WC])).rows[0]!.n).toBe(23)
  })
  it('the seed functions are not callable by clients', async () => {
    await expect(as(A, () => db.query(`select public.seed_income_categories($1)`, [WA]))).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`select public.seed_default_categories($1)`, [WA]))).rejects.toThrow(/permission denied/)
  })
  it('the legacy income row (with an expense category) was not touched and can still be edited', async () => {
    expect((await db.query(`select * from public.transactions where id = $1`, [legacy])).rows[0]).toEqual({ ...(legacyBefore as object), recurring_rule_id: null, occurrence_date: null, wishlist_item_id: null, installment_plan_id: null, installment_number: null, reserved_fund_id: null, split_rev: 0, split_input: null, interest_for_transaction_id: null, interest_statement_date: null, wallet_transfer_id: null, wallet_transfer_leg: null }) // columns added by the later recurring, wishlist, installment, reserved-fund, split, loan-interest and card-statement migrations
    expect((await edit(A, legacy, payload({ type: 'income', category_id: food, amount_minor: 900 }))).status).toBe('APPLIED')
    // ...but changing it to an expense that uses an income category is refused
    await expect(edit(A, legacy, payload({ type: 'expense', category_id: salary }))).rejects.toThrow(KIND_ERR)
  })
})

describe('income category management (owner only)', () => {
  it('the owner creates, renames and deletes an income category', async () => {
    const id = await addCat(A, WA, 'Dividends')
    expect(await incomeNames(A, WA)).toContain('Dividends')
    expect((await as(A, () => db.query(`update public.categories set name = 'Dividend' where id = $1`, [id]))).affectedRows).toBe(1)
    expect((await as(A, () => db.query(`delete from public.categories where id = $1`, [id]))).affectedRows).toBe(1)
  })
  it('a member reads income categories but cannot create, rename or delete one', async () => {
    expect(await incomeNames(B, WA)).toEqual(INCOME_DEFAULTS)
    await expect(addCat(B, WA, 'Nope')).rejects.toThrow(/row-level security/)
    expect((await as(B, () => db.query(`update public.categories set name = 'hacked' where id = $1`, [salary]))).affectedRows).toBe(0)
    expect((await as(B, () => db.query(`delete from public.categories where id = $1`, [salary]))).affectedRows).toBe(0)
  })
  it('a non-member cannot read or write income categories of another wallet', async () => {
    expect(await incomeNames(C, WA)).toEqual([])
    await expect(addCat(C, WA, 'Nope')).rejects.toThrow(/row-level security/)
    expect((await as(C, () => db.query(`delete from public.categories where id = $1`, [salary]))).affectedRows).toBe(0)
  })
  it('kind is immutable: not updatable by anyone, including the owner', async () => {
    await expect(as(A, () => db.query(`update public.categories set kind = 'expense' where id = $1`, [salary]))).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`update public.categories set kind = 'income' where id = $1`, [food]))).rejects.toThrow(/permission denied/)
  })
  it('kind is limited to expense / income', async () => {
    await expect(addCat(A, WA, 'Weird', 'other')).rejects.toThrow(/check constraint/)
  })
  it('a client that sends no kind still creates an expense category (stale cached app)', async () => {
    const id = await addCat(A, WA, 'Legacy client cat', null)
    expect((await db.query<{ kind: string }>(`select kind from public.categories where id = $1`, [id])).rows[0]!.kind).toBe('expense')
  })
})

describe('names are unique per kind', () => {
  it('the same name is allowed once per kind, and not twice within a kind', async () => {
    await addCat(A, WA, 'Hobby money', 'income')
    await addCat(A, WA, 'Hobby money', 'expense') // same name, other kind
    await expect(addCat(A, WA, ' hobby MONEY ', 'income')).rejects.toThrow(/duplicate key/)
    await expect(addCat(A, WA, 'hobby money', 'expense')).rejects.toThrow(/duplicate key/)
  })
  it('an income "Other" next to an expense "Other" is fine; renaming onto a same-kind name is not', async () => {
    await addCat(A, WA, 'Other', 'expense')
    await expect(as(A, () => db.query(`update public.categories set name = 'Gifts' where id = $1`, [salary]))).rejects.toThrow(/duplicate key/)
  })
})

describe('income categories are flat', () => {
  it('an income category cannot have a parent', async () => {
    await expect(addCat(A, WA, 'Sub', 'income', await catId(WA, 'Food', 'expense'))).rejects.toThrow(/income categories cannot have subcategories/)
    await expect(addCat(A, WA, 'Sub2', 'income', salary)).rejects.toThrow(/income categories cannot have subcategories/)
  })
  it('nothing can use an income category as its parent', async () => {
    await expect(addCat(A, WA, 'Sub3', 'expense', salary)).rejects.toThrow(/income categories cannot have subcategories/)
  })
})

describe('transaction category kind (server side, every write path)', () => {
  it('allowed: expense + expense category; income + income category; income + none', async () => {
    await addTx(A, 'expense', food)
    await addTx(A, 'income', salary)
    await addTx(A, 'income', null)
  })
  it('a member may create the same', async () => {
    await addTx(B, 'expense', food)
    await addTx(B, 'income', salary)
    await addTx(B, 'income', null)
  })
  it('denied on insert: expense + income category; income + expense category; expense without a category', async () => {
    await expect(addTx(A, 'expense', salary)).rejects.toThrow(KIND_ERR)
    await expect(addTx(A, 'income', food)).rejects.toThrow(KIND_ERR)
    await expect(addTx(A, 'expense', null)).rejects.toThrow(/check constraint/)
  })
  it('uses a distinct errcode (MW001) the client can recognise', async () => {
    await expect(addTx(A, 'income', food)).rejects.toMatchObject({ code: 'MW001' })
  })
  it('denied: an income with another wallet\'s income category', async () => {
    await expect(addTx(A, 'income', salaryC)).rejects.toThrow(/foreign key/)
  })
  it('denied: a transfer with a category of either kind', async () => {
    for (const c of [food, salary]) {
      await expect(
        as(A, () => db.query(`insert into public.transactions (id, account_id, destination_account_id, category_id, type, amount_minor, date) values (gen_random_uuid(), $1, $2, $3, 'transfer', 100, '2026-10-10')`, [accA, accA2, c])),
      ).rejects.toThrow(/check constraint/)
    }
  })
  it('updates through apply_transaction_mutation are checked too', async () => {
    const inc = await addTx(A, 'income', salary)
    expect((await edit(A, inc, payload({ type: 'income', category_id: null }))).status).toBe('APPLIED')
    expect((await edit(A, inc, payload({ type: 'income', category_id: salary }))).status).toBe('APPLIED')
    await expect(edit(A, inc, payload({ type: 'income', category_id: food }))).rejects.toThrow(KIND_ERR)
    await expect(edit(A, inc, payload({ type: 'expense', category_id: salary }))).rejects.toThrow(KIND_ERR)
    expect((await edit(A, inc, payload({ type: 'expense', category_id: food }))).status).toBe('APPLIED')
    const exp = await addTx(A, 'expense', food)
    await expect(edit(A, exp, payload({ type: 'expense', category_id: salary }))).rejects.toThrow(KIND_ERR)
    expect((await edit(A, exp, payload({ type: 'income', category_id: salary }))).status).toBe('APPLIED')
    // a rejected edit changed nothing
    expect((await db.query<{ category_id: string }>(`select category_id from public.transactions where id = $1`, [exp])).rows[0]!.category_id).toBe(salary)
  })
  it('a cross-wallet income category on update is refused', async () => {
    const inc = await addTx(A, 'income', salary)
    await expect(edit(A, inc, payload({ type: 'income', category_id: salaryC }))).rejects.toThrow(/foreign key/)
  })
  it('a non-member cannot write a transaction with an income category, or read it', async () => {
    await expect(addTx(C, 'income', salary)).rejects.toThrow(/row-level security|payer must be|foreign key/)
    await expect(addTx(C, 'income', salary, accC)).rejects.toThrow() // C's account, WA's category: wallet mismatch
    expect(await as(C, () => db.query(`select 1 from public.transactions where category_id = $1`, [salary])).then((r) => r.rows.length)).toBe(0)
  })
  it('deleting an income category that a transaction uses is refused', async () => {
    const id = await addCat(A, WA, 'Used income')
    await addTx(A, 'income', id)
    await expect(as(A, () => db.query(`delete from public.categories where id = $1`, [id]))).rejects.toThrow(/foreign key/)
  })
})

describe('former members', () => {
  it('lose read access to income categories and cannot write a transaction with one', async () => {
    expect(await incomeNames(F, WA)).toEqual(expect.arrayContaining(['Salary']))
    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [WA, F])
    expect(await incomeNames(F, WA)).toEqual([])
    await expect(addTx(F, 'income', salary)).rejects.toThrow(/row-level security|payer must be/)
    await expect(addCat(F, WA, 'Nope')).rejects.toThrow(/row-level security/)
  })
})

describe('budgets', () => {
  const addBudget = (uid: string, wallet: string, category: string) =>
    as(uid, () => db.query(`insert into public.budgets (wallet_id, category_id, month, amount_minor) values ($1, $2, '2026-10-01', 1000)`, [wallet, category]))
  it('a budget cannot use an income category', async () => {
    await expect(addBudget(A, WA, salary)).rejects.toThrow(/expense category/)
  })
  it('a budget on a top-level expense category still works', async () => {
    await addBudget(A, WA, await catId(WA, 'Food', 'expense'))
  })
  it('deleting an income category does not touch any balance-related data (income categories carry no budgets)', async () => {
    expect((await db.query<{ n: number }>(`select count(*)::int n from public.budgets b join public.categories c on c.id = b.category_id where c.kind = 'income'`)).rows[0]!.n).toBe(0)
  })
})
