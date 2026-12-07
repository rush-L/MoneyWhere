// Split template on recurring rules (spec sections 9.3 and 9.6). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner
const B = '22222222-2222-4222-8222-222222222222' // Bella: member
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of another wallet (outsider)
const L = '55555555-5555-4555-8555-555555555555' // member who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let W: string
let acc: string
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
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query(`select ${call}`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const account = (uid: string, w: string, n: string) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, 'cash') returning id`, [w, n])).then((r) => r.rows[0]!.id)

type Share = { user_id: string | null; amount_minor: number; percentage_bp?: number | null }
type Template = { method: 'equal' | 'exact' | 'percentage'; shares: Share[] }
const equal2 = (amount: number, u1: string, u2: string): Template => ({ method: 'equal', shares: [{ user_id: u1, amount_minor: Math.ceil(amount / 2) }, { user_id: u2, amount_minor: Math.floor(amount / 2) }] })

/** Direct client INSERT of a rule, like the app's service. */
const addRule = (uid: string, o: { type?: string; amount?: number; template?: unknown; id?: string; account?: string } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'expense'
  const cols: Record<string, unknown> = {
    id, account_id: o.account ?? acc, category_id: type === 'expense' ? food : type === 'income' ? salary : null, type,
    amount_minor: o.amount ?? 100001, frequency: 'monthly', interval_count: 1, start_date: '2026-10-01',
  }
  if (o.template !== undefined) cols.split_template = JSON.stringify(o.template)
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.recurring_rules (${keys.join(',')}) values (${keys.map((k, i) => (k === 'split_template' ? `$${i + 1}::jsonb` : `$${i + 1}`)).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
const template = (id: string) => db.query<{ split_template: Template | null }>(`select split_template from public.recurring_rules where id = $1`, [id]).then((r) => r.rows[0]!.split_template)
const update = (uid: string, id: string, set: string, args: unknown[] = []) =>
  as(uid, () => db.query(`update public.recurring_rules set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows)
const setTemplate = (uid: string, id: string, t: unknown) => update(uid, id, 'split_template = $2::jsonb', [t === null ? null : JSON.stringify(t)])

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
  for (const u of [A, B, C, X, L]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  W = await wallet(A, 'Household')
  for (const u of [B, C, L]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, u])
  acc = await account(A, W, 'Cash')
  const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
  food = await cat(W, 'Groceries')
  salary = await cat(W, 'Salary')
})

describe('template on create', () => {
  it('an expense rule stores the template exactly as sent; a rule without one has none', async () => {
    const t = equal2(100001, A, B)
    expect(await template(await addRule(A, { template: t }))).toEqual(t)
    expect(await template(await addRule(A))).toBeNull()
  })
  it('a JSON null is stored as no template', async () => {
    expect(await template(await addRule(A, { template: null }))).toBeNull()
  })
  it('a transfer rule with a template is refused (MW013); an income rule may carry one', async () => {
    await expect(addRule(A, { type: 'transfer', template: equal2(100001, A, B) })).rejects.toMatchObject({ code: 'MW013' })
    const t = equal2(100001, A, B)
    expect(await template(await addRule(A, { type: 'income', template: t }))).toEqual(t)
  })
  it('every participant must be a current member (MW011): a stranger and a former member', async () => {
    await expect(addRule(A, { template: equal2(100001, A, X) })).rejects.toMatchObject({ code: 'MW011' })
    await expect(addRule(A, { template: { method: 'equal', shares: [{ user_id: null, amount_minor: 100001 }] } })).rejects.toMatchObject({ code: 'MW011' })
    await rpc(L, 'public.leave_wallet($1)', [W])
    await expect(addRule(A, { template: equal2(100001, A, L) })).rejects.toMatchObject({ code: 'MW011' })
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L]) // back for later tests
  })
  it('the shares must add up to the amount, never be negative and percentages must be 100% (MW012)', async () => {
    await expect(addRule(A, { template: equal2(100000, A, B) })).rejects.toMatchObject({ code: 'MW012' })
    await expect(addRule(A, { template: { method: 'exact', shares: [{ user_id: A, amount_minor: 100002 }, { user_id: B, amount_minor: -1 }] } })).rejects.toMatchObject({ code: 'MW012' })
    await expect(addRule(A, { template: { method: 'percentage', shares: [{ user_id: A, amount_minor: 50001, percentage_bp: 5000 }, { user_id: B, amount_minor: 50000, percentage_bp: 4000 }] } })).rejects.toMatchObject({ code: 'MW012' })
    await expect(addRule(A, { template: { method: 'equal', shares: [{ user_id: A, amount_minor: 50000 }, { user_id: A, amount_minor: 50001 }] } })).rejects.toMatchObject({ code: 'MW012' })
    const pct: Template = { method: 'percentage', shares: [{ user_id: A, amount_minor: 60001, percentage_bp: 6000 }, { user_id: B, amount_minor: 40000, percentage_bp: 4000 }] }
    expect(await template(await addRule(A, { template: pct }))).toEqual(pct)
  })
  it('a non-member cannot create a rule in the wallet at all', async () => {
    await expect(addRule(X, { account: acc, template: equal2(100001, A, B) })).rejects.toThrow()
  })
})

describe('template on edit', () => {
  it('sets, changes and removes a template; a change is validated against current members', async () => {
    const id = await addRule(A)
    expect(await setTemplate(A, id, equal2(100001, A, B))).toBe(1)
    expect(await template(id)).toEqual(equal2(100001, A, B))
    expect(await setTemplate(A, id, equal2(100001, A, C))).toBe(1)
    await expect(setTemplate(A, id, equal2(100001, A, X))).rejects.toMatchObject({ code: 'MW011' })
    await expect(setTemplate(A, id, equal2(100000, A, C))).rejects.toMatchObject({ code: 'MW012' })
    expect(await setTemplate(A, id, null)).toBe(1)
    expect(await template(id)).toBeNull()
  })
  it('an unchanged template with a former participant is accepted when another field changes (also resent as the same document)', async () => {
    const id = await addRule(B, { template: equal2(100001, B, L) })
    await rpc(L, 'public.leave_wallet($1)', [W])
    expect(await update(B, id, `note = 'rent'`)).toBe(1)
    expect(await update(B, id, `paused_at = now()`)).toBe(1)
    // the same split written in another order / case still counts as unchanged
    const same = { method: 'equal', shares: [{ user_id: L.toUpperCase(), amount_minor: 50000 }, { user_id: B, amount_minor: 50001 }] }
    expect(await setTemplate(B, id, same)).toBe(1)
    // a real change must name current members only
    await expect(setTemplate(B, id, equal2(100001, B, L))).resolves.toBe(1) // identical to what is stored
    await expect(setTemplate(B, id, { method: 'exact', shares: [{ user_id: B, amount_minor: 1 }, { user_id: L, amount_minor: 100000 }] })).rejects.toMatchObject({ code: 'MW011' })
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
  })
  it('changing the amount while a template is present needs a template that adds up to the new amount', async () => {
    const id = await addRule(A, { template: equal2(100001, A, B) })
    await expect(update(A, id, 'amount_minor = 200000')).rejects.toMatchObject({ code: 'MW012' })
    expect(await update(A, id, 'amount_minor = 200000, split_template = $2::jsonb', [JSON.stringify(equal2(200000, A, B))])).toBe(1)
    expect(await template(id)).toEqual(equal2(200000, A, B))
  })
  it('an amount change on a rule without a template is unaffected', async () => {
    const id = await addRule(A)
    expect(await update(A, id, 'amount_minor = 5')).toBe(1)
  })
  it('changing the type to a transfer clears the template instead of failing; to income the client clears it', async () => {
    const id = await addRule(A, { template: equal2(100001, A, B) })
    expect(await update(A, id, `type = 'income', category_id = $2, split_template = null`, [salary])).toBe(1)
    expect(await template(id)).toBeNull()
    const id2 = await addRule(A, { template: equal2(100001, A, B) })
    expect(await update(A, id2, `type = 'transfer', category_id = null, destination_account_id = $2, paid_by_user_id = null`, [await account(A, W, 'Bank')])).toBe(1)
    expect(await template(id2)).toBeNull()
    // income -> expense does not bring one back; a transfer rule cannot be given one by an UPDATE (it is cleared)
    expect(await update(A, id, `type = 'expense', category_id = $2`, [food])).toBe(1)
    expect(await template(id)).toBeNull()
    expect(await update(A, id2, `split_template = $2::jsonb`, [JSON.stringify(equal2(100001, A, B))])).toBe(1)
    expect(await template(id2)).toBeNull()
  })
})

describe('who may change the template', () => {
  it('only who may edit the rule: its creator or the owner; another member and outsiders cannot', async () => {
    const id = await addRule(B, { template: equal2(100001, A, B) })
    expect(await setTemplate(C, id, equal2(100001, A, C))).toBe(0)
    expect(await setTemplate(X, id, null)).toBe(0)
    expect(await template(id)).toEqual(equal2(100001, A, B))
    expect(await setTemplate(B, id, equal2(100001, B, C))).toBe(1)
    expect(await setTemplate(A, id, equal2(100001, A, C))).toBe(1) // the owner may
  })
  it('a former member can no longer change it, and anon is denied', async () => {
    const id = await addRule(L, { template: equal2(100001, A, L) })
    await rpc(L, 'public.leave_wallet($1)', [W])
    expect(await setTemplate(L, id, null)).toBe(0)
    await expect(as(null, () => db.query(`update public.recurring_rules set split_template = null where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
  })
})

describe('account deletion', () => {
  it('turns the user into a null participant in retained templates, keeping order and every other field', async () => {
    const u = '88888888-8888-4888-8888-888888888888'
    await db.query(`insert into auth.users (id) values ($1)`, [u])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, u])
    const t: Template = { method: 'percentage', shares: [{ user_id: A, amount_minor: 60001, percentage_bp: 6000 }, { user_id: u, amount_minor: 40000, percentage_bp: 4000 }] }
    const mine = await addRule(u, { template: t })
    const others = await addRule(A, { template: equal2(100001, A, B) })
    const res = await rpc(u, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect(await template(mine)).toEqual({ method: 'percentage', shares: [{ user_id: A, amount_minor: 60001, percentage_bp: 6000 }, { user_id: null, amount_minor: 40000, percentage_bp: 4000 }] })
    expect(await template(others)).toEqual(equal2(100001, A, B))
    // the owner can still edit the anonymized rule, and an unchanged template (with its null participant) is accepted
    expect(await update(A, mine, `note = 'kept'`)).toBe(1)
    // but a new template cannot name a null participant
    await expect(setTemplate(A, mine, { method: 'equal', shares: [{ user_id: null, amount_minor: 100001 }] })).rejects.toMatchObject({ code: 'MW011' })
  })
})
