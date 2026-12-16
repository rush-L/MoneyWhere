import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { ARCHIVED_MESSAGE, DEFAULT_CURRENCY, isArchived, parseWalletName, splitByArchive, type Wallet } from './wallet'
import { AccountsPage } from '../accounts/AccountsPage'
import { BudgetsPage } from '../budgets/BudgetsPage'
import { CategoriesPage } from '../categories/CategoriesPage'
import { RecurringPage } from '../recurring/RecurringPage'
import type { QuickPrefill } from '../wishlist/wishlist'
import { TransactionsPage } from '../transactions/TransactionsPage'
import { readThrough, walletsKey, type ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { MembersPanel } from './MembersPanel'
import { createWalletService } from './walletService'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { PageHeader } from '../../ui/PageHeader'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'

// "Voice add" app shortcut opens /?add=voice. Read once; never guesses a wallet: with several, the user picks, then the mic starts.
const VOICE_LAUNCH = typeof location !== 'undefined' && new URLSearchParams(location.search).get('add') === 'voice'

const SECTIONS = [
  ['transactions', 'Transactions'],
  ['accounts', 'Accounts'],
  ['categories', 'Categories'],
  ['budgets', 'Budgets'],
  ['recurring', 'Recurring'],
  ['members', 'Members'],
] as const

export function WalletsPage({ userId, openWallet = null, quickAdd = null, confirm = null, onQuickAddHandled, onWishlistSaved }: { userId: string; /** Open straight to this wallet's Transactions without opening the add form (a tapped Activity notification, spec 16). */ openWallet?: Wallet | null; quickAdd?: Wallet | null; confirm?: QuickPrefill | null; onQuickAddHandled?: () => void; onWishlistSaved?: () => void }) {
  const service = useMemo(() => (supabase ? createWalletService(supabase) : null), [])
  const { cache, online } = useOffline()
  const [wallets, setWallets] = useState<Wallet[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameName, setRenameName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [spend, setSpend] = useState<QuickPrefill | null>(null) // "Spend from fund" (spec 12.3): the add form opens on Transactions with the fund's prefill
  const [selected, setSelected] = useState<{ wallet: Wallet; page: 'accounts' | 'categories' | 'transactions' | 'budgets' | 'recurring' | 'members' } | null>(() => { const start = quickAdd ?? openWallet; return start ? { wallet: start, page: 'transactions' } : null }) // Dashboard "+ Add transaction": straight to that wallet's Transactions

  const load = useCallback(
    (initial = false) => {
      if (!service) return
      const apply = (r: ReadResult<Wallet[]>) => {
        setWallets(r.data) // offline: last saved list, so a queued transaction stays reachable
        setLoadError(null)
      }
      // first load: snapshot at once, server list replaces it; after create/delete the server list is required
      return readThrough(cache, walletsKey(userId), () => service.list(userId), initial ? apply : undefined).then(apply, (e: Error) => setLoadError(e.message))
    },
    [service, userId, cache],
  )

  useEffect(() => {
    void load(true)
  }, [load])

  const [voice, setVoice] = useState(VOICE_LAUNCH)
  const voiceDone = useCallback(() => {
    setVoice(false)
    history.replaceState(history.state, '', location.pathname) // a reload must not re-trigger the mic
  }, [])
  const activeForVoice = wallets ? splitByArchive(wallets).active : []
  if (voice && !selected && activeForVoice.length === 1 && activeForVoice[0]) setSelected({ wallet: activeForVoice[0], page: 'transactions' }) // only an ACTIVE wallet is auto-picked; archived ones are never offered for voice add. Set during render, as TransactionsPage does for filters

  async function create(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseWalletName(name)
    if (!parsed.ok) return setFormError(parsed.error)
    setCreating(true)
    setFormError(null)
    try {
      await service!.create(parsed.name)
      setName('')
      await load()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not create the wallet.')
    } finally {
      setCreating(false)
    }
  }

  function openRename(w: Wallet) {
    setRenameName(w.name)
    setRenameError(null)
    setRenameOpen(true)
  }

  async function rename(ev: FormEvent, w: Wallet) {
    ev.preventDefault()
    const parsed = parseWalletName(renameName)
    if (!parsed.ok) return setRenameError(parsed.error)
    setRenaming(true)
    setRenameError(null)
    try {
      await service!.rename(w.id, parsed.name)
      setSelected((s) => (s ? { ...s, wallet: { ...s.wallet, name: parsed.name } } : s))
      setRenameOpen(false)
      void load()
    } catch (e) {
      setRenameError(e instanceof Error ? e.message : 'Could not rename the wallet.')
    } finally {
      setRenaming(false)
    }
  }

  if (selected) {
    const back = () => { setSelected(null); voiceDone() }
    // Presentation only: exactly one section is mounted at a time, so switching tabs remounts and reloads it like before.
    const { wallet } = selected
    const section =
      selected.page === 'transactions' ? <TransactionsPage wallet={wallet} userId={userId} wallets={wallets ?? []} voice={voice} onVoiceHandled={voiceDone} quickAdd={!!quickAdd || !!spend} confirm={spend ?? confirm} onQuickAddHandled={() => { setSpend(null); onQuickAddHandled?.() }} onWishlistSaved={onWishlistSaved} />
      : selected.page === 'budgets' ? <BudgetsPage wallet={wallet} userId={userId} onSpend={(p) => { setSpend(p); setSelected({ wallet, page: 'transactions' }) }} />
      : selected.page === 'recurring' ? <RecurringPage wallet={wallet} userId={userId} />
      : selected.page === 'accounts' ? <AccountsPage wallet={wallet} userId={userId} />
      : selected.page === 'members' ? <MembersPanel wallet={wallet} userId={userId} onLeft={() => { setSelected(null); void load() }} onDeleted={() => { setSelected(null); void load() }} onTransferred={() => { setSelected({ wallet: { ...wallet, role: 'member' }, page: 'members' }); void load() }} onArchiveChanged={(archived) => { setSelected({ wallet: { ...wallet, archivedAt: archived ? new Date().toISOString() : null }, page: 'members' }); void load() }} onModeChanged={(mode) => { setSelected({ wallet: { ...wallet, mode }, page: 'members' }); void load() }} />
      : <CategoriesPage wallet={wallet} userId={userId} />
    return (
      <div className="wallet-shell">
        <PageHeader title={wallet.name} onBack={back} backLabel="Wallets" actions={wallet.role === 'owner' && online ? <Button variant="secondary" onClick={() => openRename(wallet)}>Rename</Button> : undefined} />
        <Dialog open={renameOpen} onClose={() => setRenameOpen(false)} dismissible={!renaming} title="Rename wallet">
          <form onSubmit={(ev) => void rename(ev, wallet)} noValidate>
            <Field label="Wallet name" error={renameError}>
              <input value={renameName} maxLength={50} onChange={(e) => setRenameName(e.target.value)} disabled={renaming} />
            </Field>
            <Button type="submit" disabled={renaming}>{renaming ? 'Saving…' : 'Save'}</Button>
          </form>
        </Dialog>
        {isArchived(wallet) && <p role="status" className="note"><Badge tone="info">Archived</Badge> {ARCHIVED_MESSAGE}</p>}
        <nav className="tabs" aria-label={`${wallet.name} sections`}>
          {SECTIONS.map(([page, label]) => (
            <button key={page} type="button" aria-current={selected.page === page ? 'page' : undefined} onClick={() => selected.page !== page && setSelected({ wallet, page })}>
              {label}
            </button>
          ))}
        </nav>
        {section}
      </div>
    )
  }

  const { active, archived } = splitByArchive(wallets ?? [])
  const walletRow = (w: Wallet) => (
    <li key={w.id} className="card wallet-row">
      <div className="wallet-id">
        <strong>{w.name}</strong>
        <span className="wallet-meta">
          <Badge>{w.currency}</Badge>
          <Badge tone={w.role === 'owner' ? 'info' : 'neutral'}>{w.role === 'owner' ? 'Owner' : 'Member'}</Badge>
          {isArchived(w) && <Badge tone="info">Archived</Badge>}
        </span>
      </div>
      <Button onClick={() => setSelected({ wallet: w, page: 'transactions' })} aria-label={`Open ${w.name}`}>Open</Button>
    </li>
  )

  return (
    <>
      <PageHeader title="Wallets" />
      {loadError && <State kind="error">{loadError}</State>}
      {!wallets && !loadError && <State kind="loading">Loading wallets…</State>}
      {wallets?.length === 0 && <State kind="empty">No wallets yet. Create your first one below.</State>}
      {wallets && wallets.length > 0 && (
        <>
          {active.length > 0 ? <ul className="wallet-list">{active.map((w) => walletRow(w))}</ul> : <State kind="empty">All your wallets are archived. Create a new one below, or open an archived wallet to unarchive it.</State>}
          {archived.length > 0 && !voice && ( // the voice-add picker offers active wallets only
            <details className="filter-panel">
              <summary>Archived ({archived.length})</summary>
              <ul className="wallet-list">{archived.map((w) => walletRow(w))}</ul>
            </details>
          )}
        </>
      )}
      <div className="card">
        <Section title="New wallet">
          <form onSubmit={create} noValidate>
            <Field label="Wallet name" error={formError} hint={`Currency: ${DEFAULT_CURRENCY} (one currency per wallet)`}>
              <input value={name} maxLength={50} onChange={(e) => setName(e.target.value)} disabled={creating} />
            </Field>
            <Button type="submit" disabled={creating}>{creating ? 'Creating…' : 'Create Wallet'}</Button>
          </form>
        </Section>
      </div>
    </>
  )
}
