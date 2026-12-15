// Card statements, minimum payment and interest (spec section 7.2). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only (outsider to WA)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const R = '66666666-6666-4666-8666-666666666666' // member of WA removed by the owner
const D = '77777777-7777-4777-8777-777777777777' // member of WA who deletes their account
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let cardX: string
let food: string
let salary: string

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const q = <T extends object>(uid: string | null, sql: string, args: unknown[] = []) => as(uid, () => db.query<T>(sql, args)).then((r) => r.rows)
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query(`select ${call}`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const account = (uid: string, w: string, type: string, dueDay: number | null = null) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type, due_day) values (gen_random_uuid(), $1, $2, $3, $4) returning id`, [w, `${type} ${Math.random()}`, type, dueDay])).then((r) => r.rows[0]!.id)
const card = (uid = A, w = WA) => account(uid, w, 'credit_card', 5)

const setTerms = (uid: string | null, acc: string, o: { day?: number; from?: string; rate?: number | null; pct?: number | null; min?: number | null } = {}) =>
  as(uid, () =>
    db.query(`insert into public.card_terms (account_id, statement_day, track_from, rate_bps, min_pct_bps, min_amount_minor) values ($1, $2, $3, $4, $5, $6)`, [acc, o.day ?? 15, o.from ?? '2026-11-15', o.rate === undefined ? 300 : o.rate, o.pct === undefined ? 300 : o.pct, o.min === undefined ? 50000 : o.min]),
  )
const terms = (acc: string) => db.query<{ wallet_id: string; statement_day: number; rate_bps: number | null }>(`select * from public.card_terms where account_id = $1`, [acc]).then((r) => r.rows[0])
const updateTerms = (uid: string | null, acc: string, set: string) => as(uid, () => db.query(`update public.card_terms set ${set} where account_id = $1`, [acc])).then((r) => r.affectedRows)
const deleteTerms = (uid: string | null, acc: string) => as(uid, () => db.query(`delete from public.card_terms where account_id = $1`, [acc])).then((r) => r.affectedRows)

/** Direct client INSERT of a transaction (the confirm path). */
const charge = (uid: string | null, acc: string, statement: string | null, o: { id?: string; type?: string; amount?: number } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'expense'
  return as(uid, () =>
    db.query(`insert into public.transactions (id, account_id, destination_account_id, category_id, type, amount_minor, date, interest_statement_date) values ($1, $2, $3, $4, $5, $6, '2026-12-15', $7)`, [
      id, acc, type === 'transfer' ? cash : null, type === 'expense' ? food : type === 'income' ? salary : null, type, o.amount ?? 3000, statement,
    ]),
  ).then(() => id)
}
const tx = (id: string) => db.query<{ version: string; account_id: string; amount_minor: string; interest_statement_date: string | null }>(`select version, account_id, amount_minor, interest_statement_date::text from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const edit = async (uid: string | null, id: string, p: Record<string, unknown>) => {
  const v = Number((await tx(id))!.version)
  return as(uid, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false) as r`, [crypto.randomUUID(), id, v, JSON.stringify(p)])).then((r) => r.rows[0]!.r)
}
const del = async (uid: string | null, id: string) => {
  const v = Number((await tx(id))!.version)
  return as(uid, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'DELETE', $2, $3, null, false) as r`, [crypto.randomUUID(), id, v])).then((r) => r.rows[0]!.r)
}
const skip = (uid: string | null, acc: string, date: string) => as(uid, () => db.query(`insert into public.card_interest_skips (account_id, statement_date) values ($1, $2)`, [acc, date]))
const unskip = (uid: string | null, acc: string, date: string) => as(uid, () => db.query(`delete from public.card_interest_skips where account_id = $1 and statement_date = $2`, [acc, date])).then((r) => r.affectedRows)
const skips = (acc: string) => db.query<{ statement_date: string; created_by: string | null; wallet_id: string }>(`select statement_date::text, created_by, wallet_id from public.card_interest_skips where account_id = $1 order by 1`, [acc]).then((r) => r.rows)
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error')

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
  for (const u of [A, B, X, L, R, D]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, L, R, D]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await account(A, WA, 'cash')
  cardX = await card(X, WX)
  const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
  food = await cat(WA, 'Groceries')
  salary = await cat(WA, 'Salary')
  await rpc(L, 'public.leave_wallet($1)', [WA])
  await rpc(A, 'public.remove_wallet_member($1, $2)', [WA, R])
})

describe('card terms', () => {
  it('the owner sets them; wallet_id comes from the account; every member reads them', async () => {
    const c = await card()
    await setTerms(A, c)
    expect((await terms(c))!.wallet_id).toBe(WA)
    for (const u of [A, B]) expect(await q(u, 'select account_id from public.card_terms where account_id = $1', [c])).toHaveLength(1)
  })
  it('a member, a non-member, former members and anon cannot set, change, remove or (outsiders) read them', async () => {
    const c = await card()
    for (const u of [B, X, L, R]) await expect(setTerms(u, c)).rejects.toThrow()
    await expect(setTerms(null, c)).rejects.toThrow(/permission denied/)
    await setTerms(A, c)
    for (const u of [B, X, L, R]) {
      expect(await updateTerms(u, c, 'rate_bps = 999')).toBe(0)
      expect(await deleteTerms(u, c)).toBe(0)
    }
    for (const u of [X, L, R]) expect(await q(u, 'select account_id from public.card_terms where account_id = $1', [c])).toEqual([])
    await expect(q(null, 'select account_id from public.card_terms')).rejects.toThrow(/permission denied/)
    expect((await terms(c))!.rate_bps).toBe(300)
    // An owner of another wallet cannot attach terms to this wallet's card either.
    await expect(setTerms(X, c)).rejects.toThrow()
  })
  it('a client cannot supply wallet_id', async () => {
    const c = await card()
    await expect(as(A, () => db.query(`insert into public.card_terms (account_id, wallet_id, statement_day, track_from) values ($1, $2, 15, '2026-11-15')`, [c, WX]))).rejects.toThrow(/permission denied/)
  })
  it('only a Credit Card with a due day; a Loan, an asset account and a card without a due day are refused', async () => {
    expect(await code(setTerms(A, await account(A, WA, 'loan', 5)))).toBe('MWC01')
    expect(await code(setTerms(A, await account(A, WA, 'bank')))).toBe('MWC01')
    expect(await code(setTerms(A, await account(A, WA, 'credit_card')))).toBe('MWC01')
  })
  it('validates the fields', async () => {
    const c = await card()
    for (const o of [{ day: 0 }, { day: 32 }, { from: '1999-12-31' }, { rate: 0 }, { rate: 1001 }, { pct: 0 }, { pct: 10001 }, { min: -1 }]) expect(await code(setTerms(A, c, o))).toBe('23514')
    await setTerms(A, c, { day: 31, rate: 1000, pct: 10000, min: 0 })
    await deleteTerms(A, c)
    await setTerms(A, c, { rate: null, pct: null, min: null })
  })
  it('the owner changes and removes them, also after the card has transactions', async () => {
    const c = await card()
    await setTerms(A, c)
    await charge(A, c, null, { amount: 100 })
    expect(await updateTerms(A, c, 'statement_day = 20, rate_bps = 250')).toBe(1)
    expect(await deleteTerms(A, c)).toBe(1)
  })
  it('clearing the due day is refused while terms exist; a type change away from Credit Card removes them', async () => {
    const c = await card()
    await setTerms(A, c)
    expect(await code(as(A, () => db.query(`update public.accounts set due_day = null where id = $1`, [c])))).toBe('MWC01')
    await as(A, () => db.query(`update public.accounts set due_day = 20 where id = $1`, [c]))
    await as(A, () => db.query(`update public.accounts set type = 'loan' where id = $1`, [c]))
    expect(await terms(c)).toBeUndefined()
    const d = await card()
    await setTerms(A, d)
    await as(A, () => db.query(`update public.accounts set type = 'cash' where id = $1`, [d]))
    expect(await terms(d)).toBeUndefined()
  })
  it('deleting the card removes its terms and marks', async () => {
    const c = await card()
    await setTerms(A, c)
    await skip(B, c, '2026-11-15')
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [c]))
    expect(await terms(c)).toBeUndefined()
    expect(await skips(c)).toEqual([])
  })
})

describe('interest link', () => {
  it('any current member records it on a card with terms; a second one for the same statement is refused', async () => {
    const c = await card()
    await setTerms(A, c)
    const id = await charge(B, c, '2026-11-15')
    expect((await tx(id))!.interest_statement_date).toBe('2026-11-15')
    await expect(charge(A, c, '2026-11-15')).rejects.toThrow(/transactions_card_interest_key/)
    await charge(A, c, '2026-10-15') // another statement is fine
  })
  it('refused on an income or a transfer, on a non-card account and on a card without terms', async () => {
    const c = await card()
    await setTerms(A, c)
    expect(await code(charge(A, c, '2026-11-15', { type: 'income' }))).toBe('23514')
    expect(await code(charge(A, c, '2026-11-15', { type: 'transfer' }))).toBe('23514')
    expect(await code(charge(A, cash, '2026-11-15'))).toBe('MWC01')
    expect(await code(charge(A, await card(), '2026-11-15'))).toBe('MWC01')
  })
  it('a non-member, a former member and anon cannot record one; another wallet’s card is out of reach', async () => {
    const c = await card()
    await setTerms(A, c)
    for (const u of [X, L, R]) await expect(charge(u, c, '2026-11-15')).rejects.toThrow()
    await expect(charge(null, c, '2026-11-15')).rejects.toThrow()
    await setTerms(X, cardX)
    await expect(charge(A, cardX, '2026-11-15')).rejects.toThrow()
  })
  it('a same-id replay after the terms were removed is a duplicate id, never a terms error', async () => {
    const c = await card()
    await setTerms(A, c)
    const id = await charge(A, c, '2026-11-15')
    await deleteTerms(A, c)
    await expect(charge(A, c, '2026-11-15', { id })).rejects.toThrow(/transactions_pkey/)
  })
  it('the link never changes; the account and type of a linked expense are locked; amount, date and note change', async () => {
    const c = await card()
    await setTerms(A, c)
    const id = await charge(B, c, '2026-11-15')
    const base = { account_id: c, destination_account_id: null, category_id: food, type: 'expense', amount_minor: 2900, date: '2026-12-16', note: 'bank said so' }
    expect((await edit(B, id, base)).status).toBe('APPLIED')
    expect(Number((await tx(id))!.amount_minor)).toBe(2900)
    expect(await code(edit(B, id, { ...base, account_id: cash }))).toBe('MWC03')
    expect(await code(edit(B, id, { ...base, type: 'income', category_id: salary }))).toBe('MWC03')
    await expect(as(B, () => db.query(`update public.transactions set interest_statement_date = '2026-10-15' where id = $1`, [id]))).rejects.toThrow()
    expect((await tx(id))!.interest_statement_date).toBe('2026-11-15')
    // An unlinked expense cannot gain a link by an edit either.
    const plain = await charge(B, c, null)
    await edit(B, plain, { ...base, interest_statement_date: '2026-09-15' })
    expect((await tx(plain))!.interest_statement_date).toBeNull()
  })
  it('deleting the expense frees the statement for a new confirmation', async () => {
    const c = await card()
    await setTerms(A, c)
    const id = await charge(B, c, '2026-11-15')
    expect((await del(B, id)).status).toBe('APPLIED')
    await charge(A, c, '2026-11-15')
  })
})

describe('Not charged', () => {
  it('any current member marks and undoes it; wallet_id and created_by come from the database', async () => {
    const c = await card()
    await setTerms(A, c)
    await skip(B, c, '2026-11-15')
    expect(await skips(c)).toEqual([{ statement_date: '2026-11-15', created_by: B, wallet_id: WA }])
    for (const u of [A, B]) expect(await q(u, 'select account_id from public.card_interest_skips where account_id = $1', [c])).toHaveLength(1)
    expect(await unskip(A, c, '2026-11-15')).toBe(1)
    expect(await skips(c)).toEqual([])
  })
  it('a non-member, former members, anon and another wallet cannot read, mark or undo', async () => {
    const c = await card()
    await setTerms(A, c)
    await skip(A, c, '2026-11-15')
    for (const u of [X, L, R]) {
      expect(await q(u, 'select account_id from public.card_interest_skips where account_id = $1', [c])).toEqual([])
      await expect(skip(u, c, '2026-10-15')).rejects.toThrow()
      expect(await unskip(u, c, '2026-11-15')).toBe(0)
    }
    await expect(skip(null, c, '2026-10-15')).rejects.toThrow()
    await expect(skip(A, cardX, '2026-11-15')).rejects.toThrow()
    expect(await skips(c)).toHaveLength(1)
  })
  it('refused when an interest expense is linked; a confirmation removes the mark', async () => {
    const c = await card()
    await setTerms(A, c)
    await charge(A, c, '2026-11-15')
    expect(await code(skip(B, c, '2026-11-15'))).toBe('MWC02')
    await skip(B, c, '2026-10-15')
    await charge(B, c, '2026-10-15') // queued offline before the mark: the expense wins
    expect(await skips(c)).toEqual([])
  })
  it('refused while the wallet is archived, like confirming', async () => {
    const w = await wallet(A, 'Archived')
    const c = await card(A, w)
    await setTerms(A, c)
    await skip(A, c, '2026-10-15')
    await rpc(A, 'public.archive_wallet($1)', [w])
    expect(await code(skip(A, c, '2026-11-15'))).toBe('MW002')
    expect(await code(as(A, () => db.query(`delete from public.card_interest_skips where account_id = $1`, [c])))).toBe('MW002')
    expect(await code(charge(A, c, '2026-11-15'))).toBe('MW002')
    // card terms follow the account rules: the owner may still change them
    expect(await updateTerms(A, c, 'rate_bps = 200')).toBe(1)
  })
  it('a member who deletes their account leaves the mark with no creator', async () => {
    const c = await card()
    await setTerms(A, c)
    await skip(D, c, '2026-11-15')
    const res = await rpc(D, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect(await skips(c)).toEqual([{ statement_date: '2026-11-15', created_by: null, wallet_id: WA }])
  })
})
