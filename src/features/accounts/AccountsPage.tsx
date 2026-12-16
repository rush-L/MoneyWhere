import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { formatMinor } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import type { ReadResult } from '../offline/db/cache'
import { loadAccounts, pendingAccountUse, projectAccounts, type AccountsSnapshot } from '../offline/localFinance'
import { staleNote, syncCounts } from '../offline/syncLabels'
import { handledPayments, installmentsLeftByAccount } from '../installments/installments'
import { planSnapshot } from '../recurring/recurring'
import { buildFunds } from '../reserved/reserved'
import { useFundsBaseline } from '../reserved/reservedData'
import { useRecurringData } from '../recurring/useRecurringData'
import { createTransactionService } from '../transactions/transactionService'
import type { Wallet } from '../wallets/wallet'
import { ACCOUNT_TYPES, ACCOUNT_TYPE_LABELS, accountLock, allowsCreditLimit, allowsDueDay, canManageAccounts, creditFormValues, CREDIT_GROUP_NOTE, DELETE_NOTE, lockNote, ACCOUNT_GROUP_LABELS, groupAccounts, isCreditType, parseNewAccount, type Account, type AccountType } from './account'
import { AccountCard } from './AccountCard'
import { CardStatementPanel } from '../cards/CardStatementPanel'
import { cardViews, planStatementDay } from '../cards/cards'
import { createCardService } from '../cards/cardService'
import { todayLocal } from '../transactions/transaction'
import { createAccountService } from './accountService'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'

const EMPTY = { name: '', type: 'cash', openingBalance: '', holder: '', creditLimit: '', dueDay: '', statementDay: '' }

export function AccountsPage({ wallet, userId }: { wallet: Wallet; userId: string }) {
  const service = useMemo(() => (supabase ? createAccountService(supabase) : null), [])
  const txService = useMemo(() => (supabase ? createTransactionService(supabase) : null), [])
  const cardService = useMemo(() => (supabase ? createCardService(supabase) : null), [])
  const { items, fundEntryItems = NO_ENTRY_ITEMS, syncedTick, cache, online } = useOffline()
  useWatchWallet(wallet.id)
  // "Installments: ₱X left" under a credit account with an active plan (spec 9.5): the recurring snapshot, plus this device's outbox. Nothing shown while plans are unknown.
  const { data: recurring, reload: reloadRecurring } = useRecurringData(wallet.id, userId)
  const today = useMemo(() => todayLocal(), [])
  const installmentsLeft = useMemo(() => {
    const s = recurring ? planSnapshot(recurring) : null
    return s ? installmentsLeftByAccount(s.plans, handledPayments(s.planLinks, items.filter((i) => i.wallet_id === wallet.id))) : new Map<string, number>()
  }, [recurring, items, wallet.id])
  // "₱X reserved" under an asset account that holds a fund (spec 12.3): nothing shown while the funds are unknown.
  const { data: fundsData } = useFundsBaseline(wallet.id, userId)
  const reservedOn = useMemo(() => (fundsData ? buildFunds(fundsData, items, wallet.id, fundEntryItems).byAccount : new Map<string, number>()), [fundsData, items, fundEntryItems, wallet.id])
  const seq = useRef(0) // newest load wins
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const [snap, setSnap] = useState<AccountsSnapshot | null>(null)
  const [stale, setStale] = useState(false) // showing the last saved snapshot because the server is unreachable
  const [checking, setChecking] = useState(false) // ...and a background refresh is under way
  const tick0 = useRef(syncedTick) // the first load may show the snapshot while revalidating; reloads after a sync may not
  const [loadError, setLoadError] = useState<string | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [editing, setEditing] = useState<Account | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [creating, setCreating] = useState(false) // true while saving (create or edit)
  const [formError, setFormError] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false) // dialog visibility only; the form state above stays on this page
  const isOwner = canManageAccounts(wallet.role, stale) // UX only; RLS enforces it. Never offered from an unconfirmed snapshot

  const load = useCallback(
    (initial = false) => {
      const n = ++seq.current
      const apply = (r: ReadResult<AccountsSnapshot>) => {
        if (n !== seq.current) return
        setSnap(r.data)
        setStale(r.stale)
        setChecking(!!r.revalidating)
        setLoadError(null)
      }
      return (
        service &&
        txService &&
        loadAccounts(cache, { accounts: service, tx: txService }, userId, wallet.id, itemsRef.current, initial ? apply : undefined).then(
          apply,
          (e: Error) => n === seq.current && setLoadError(e.message),
        )
      )
    },
    [service, txService, cache, userId, wallet.id],
  )

  useEffect(() => {
    void load(syncedTick === tick0.current)
  }, [load, syncedTick]) // syncedTick: a queued transaction just synced, so the server is the baseline now
  // Server baseline + pending outbox items (the same projection the Dashboard and Transactions use).
  const accounts = useMemo(() => (snap ? projectAccounts(snap, items, wallet.id) : null), [snap, items, wallet.id])

  // Card statements (spec 7.2): the card terms from the recurring snapshot, the cards' server rows plus this device's outbox. Unknown until loaded.
  const views = useMemo(() => (recurring?.cards && accounts ? cardViews(recurring.cards, accounts, items, wallet.id, today) : []), [recurring, accounts, items, wallet.id, today])

  // Accounts that queued transactions use. They count as used, so type/opening balance stay locked and delete is off.
  const pendingUse = useMemo(() => (snap ? pendingAccountUse(snap, items, wallet.id) : new Set<string>()), [snap, items, wallet.id])
  const unsynced = syncCounts(items, wallet.id).counted // already inside the balances above

  function openAdd() {
    setFormError(null)
    setFormOpen(true)
  }

  async function save(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseNewAccount(form)
    if (!parsed.ok) return setFormError(parsed.error)
    // Statement day (spec 7.2): card terms with that day, saved after the account (terms need the due day saved first).
    const terms = editing ? recurring?.cards?.terms.find((t) => t.account_id === editing.id) : undefined
    if (editing && parsed.value.type === 'credit_card' && form.statementDay.trim() && !recurring?.cards) return setFormError('Card terms are still loading. Try again in a moment.')
    const plan = planStatementDay(form.statementDay, parsed.value.type, parsed.value.dueDay, terms, today)
    if (!plan.ok) return setFormError(plan.error)
    setCreating(true)
    setFormError(null)
    try {
      let id: string
      if (editing) {
        await service!.update({ ...editing, hasTransactions: accountLock(editing, pendingUse).locked }, parsed.value) // same payload rules; pending use counts as used
        id = editing.id
      } else id = await service!.create(wallet.id, parsed.value)
      setEditing(null)
      setForm(EMPTY)
      setFormOpen(false)
      if (plan.action !== 'none') {
        try {
          await cardService!.save(id, plan.value, plan.action === 'update')
          void reloadRecurring()
        } catch (e) {
          setLoadError(`The account was saved, but the statement day was not: ${e instanceof Error ? e.message : 'please try again.'}`)
        }
      }
      await load()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not save the account.')
    } finally {
      setCreating(false)
    }
  }

  function startEdit(a: Account) {
    setEditing(a)
    setFormError(null)
    setFormOpen(true)
    const terms = recurring?.cards?.terms.find((t) => t.account_id === a.id)
    setForm({ name: a.name, type: a.type, openingBalance: formatMinor(a.openingBalanceMinor), holder: a.holder ?? '', ...creditFormValues(a), statementDay: terms ? String(terms.statement_day) : '' })
  }
  function cancelEdit() {
    setEditing(null)
    setFormError(null)
    setForm(EMPTY)
    setFormOpen(false)
  }
  // Closing the dialog cancels an edit (as Cancel did); a half-typed new account is kept, as the inline form kept it.
  function closeForm() {
    if (editing) cancelEdit()
    else setFormOpen(false)
  }
  async function remove(a: Account) {
    setConfirmDelete(null)
    // Checked again at click time against the latest queue: a transaction may have been queued since the button rendered.
    const now = snap ? pendingAccountUse(snap, itemsRef.current, wallet.id) : new Set<string>()
    if (accountLock(a, now).pendingOnly) {
      setLoadError("This account can't be deleted yet: transactions waiting to sync use it.")
      return
    }
    try {
      await service!.remove(a)
      if (editing?.id === a.id) cancelEdit()
      await load()
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not delete the account.')
    }
  }

  const lock = editing ? accountLock(editing, pendingUse) : null
  const locked = lock?.locked ?? false
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })

  function card(a: Account) {
    const l = accountLock(a, pendingUse)
    return (
      <AccountCard key={a.id} account={a} statementDay={recurring?.cards?.terms.find((t) => t.account_id === a.id)?.statement_day ?? null} pendingOnly={l.pendingOnly} installmentsLeft={installmentsLeft.get(a.id)} reserved={reservedOn.get(a.id)}>
        {a.type === 'credit_card' && (
          <CardStatementPanel
            account={a}
            dueDay={a.dueDay ?? null}
            view={views.find((v) => v.account.id === a.id)}
            known={!!recurring?.cards}
            isOwner={isOwner}
            online={online}
            today={today}
            onChanged={() => void reloadRecurring()}
          />
        )}
        {isOwner && l.locked && (
          <small>{lockNote(l.pendingOnly)} {l.pendingOnly ? DELETE_NOTE.pending : DELETE_NOTE.server}</small>
        )}
        {isOwner && (
          <div className="actions">
            <Button variant="secondary" onClick={() => startEdit(a)}>Edit</Button>
            {l.canDelete &&
              (confirmDelete === a.id ? (
                <>
                  <Button variant="danger" onClick={() => void remove(a)}>Confirm delete</Button>
                  <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                </>
              ) : (
                <Button variant="ghost" className="text-danger" onClick={() => setConfirmDelete(a.id)}>Delete</Button>
              ))}
          </div>
        )}
      </AccountCard>
    )
  }

  return (
    <>
      <PageHeader
        title="Accounts"
        level={2}
        actions={isOwner ? <Button className="add-desktop" onClick={openAdd}>+ Add account</Button> : undefined}
      />
      {isOwner && <button type="button" className="fab" aria-label="Add account" onClick={openAdd}>+</button>}
      {loadError && <State kind="error">{loadError}</State>}
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {!accounts && !loadError && <State kind="loading">Loading accounts…</State>}
      {accounts?.length === 0 && (
        <State kind="empty" action={isOwner ? <Button onClick={openAdd}>Add your first account</Button> : undefined}>No accounts yet.</State>
      )}
      {accounts && accounts.length > 0 && (
        <>
          {unsynced > 0 && <p role="status" className="note info">Balances include {unsynced} transaction change{unsynced === 1 ? '' : 's'} not yet saved to the server.</p>}
          <div className="account-groups">
            {groupAccounts(accounts).map((g) => (
              <section key={g.id} className="account-group" aria-label={g.label}>
                <h3 className="group-head">{g.label} <small>· {g.accounts.length} account{g.accounts.length === 1 ? '' : 's'}</small></h3>
                {g.id === 'credit_loans' && <p className="group-note">{CREDIT_GROUP_NOTE}</p>}
                <ul className="account-list">{g.accounts.map(card)}</ul>
              </section>
            ))}
          </div>
        </>
      )}
      {isOwner ? (
        <Dialog open={formOpen} onClose={closeForm} dismissible={!creating} title={editing ? `Edit ${editing.name}` : 'New account'}>
          <form onSubmit={(e) => void save(e)} noValidate>
            <Field label="Account name"><input value={form.name} maxLength={50} onChange={set('name')} disabled={creating} /></Field>
            <Field label="Type">
              <select value={form.type} onChange={set('type')} disabled={creating || locked}>
                <optgroup label={ACCOUNT_GROUP_LABELS.cash_bank}>
                  {ACCOUNT_TYPES.filter((t) => !isCreditType(t)).map((t) => <option key={t} value={t}>{ACCOUNT_TYPE_LABELS[t]}</option>)}
                </optgroup>
                <optgroup label={ACCOUNT_GROUP_LABELS.credit_loans}>
                  {ACCOUNT_TYPES.filter(isCreditType).map((t) => <option key={t} value={t}>{ACCOUNT_TYPE_LABELS[t]}</option>)}
                </optgroup>
              </select>
            </Field>
            <Field label="Opening balance (₱)">
              <input className="amount-input" inputMode="decimal" value={form.openingBalance} placeholder="0.00" onChange={set('openingBalance')} disabled={creating || locked} />
            </Field>
            <Field label="Holder (optional)"><input value={form.holder} maxLength={50} onChange={set('holder')} disabled={creating} /></Field>
            {allowsCreditLimit(form.type as AccountType) && (
              <Field label="Credit limit (₱, optional)">
                <input className="amount-input" inputMode="decimal" value={form.creditLimit} placeholder="e.g. 50000" onChange={set('creditLimit')} disabled={creating} />
              </Field>
            )}
            {allowsDueDay(form.type as AccountType) && (
              <Field label="Due day of the month (1 to 31, optional)">
                <input className="amount-input" inputMode="numeric" value={form.dueDay} maxLength={2} placeholder="e.g. 15" onChange={set('dueDay')} disabled={creating} />
              </Field>
            )}
            {form.type === 'credit_card' && (
              <Field label="Statement day of the month (1 to 31, optional)" hint="The day the statement closes. Needs a due day. Rate and minimum payment are in Card terms.">
                <input className="amount-input" inputMode="numeric" value={form.statementDay} maxLength={2} placeholder="e.g. 20" onChange={set('statementDay')} disabled={creating} />
              </Field>
            )}
            <small>Currency: {wallet.currency} (same as the wallet)</small>
            {locked && <small>{lockNote(!!lock?.pendingOnly)} Name and holder{isCreditType(form.type as AccountType) ? ' (and the credit limit and due day)' : ''} can still be changed.</small>}
            {formError && <p role="alert" className="error">{formError}</p>}
            <Button type="submit" disabled={creating}>{creating ? 'Saving…' : editing ? 'Save Changes' : 'Create Account'}</Button>
          </form>
        </Dialog>
      ) : stale ? null : (
        <p className="note info">Only the wallet owner can add accounts.</p>
      )}
    </>
  )
}
