import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatPeso, pairBalances, suggestPayments } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { formatDate } from '../../ui/formatDate'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { createAccountService } from '../accounts/accountService'
import type { Account } from '../accounts/account'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import { pendingIds } from '../offline/localFinance'
import { staleNote } from '../offline/syncLabels'
import { createTransactionService } from '../transactions/transactionService'
import { useWalletMembers } from '../wallets/membersSnapshot'
import type { Wallet } from '../wallets/wallet'
import { PairsCard } from './PairsCard'
import { SettleDialog, type SettleLoaders, type SettlePrefill } from './SettleDialog'
import { deletesTransfer, KEPT_TRANSFER_NOTE, linkCandidates, settlementRouteText, transferRoute } from './settlementTransfer'
import { balanceRows, canDeleteSettlement, memberName, NEEDS_CONNECTION, paymentText, partyLabeler, PENDING_NOTE, projectBalances, SETTLE_OFFLINE, typedBaseline, type Settlement, type SplitBaseline } from './split'
import { createSplitService, SplitError } from './splitService'
import { useCategoryNames } from './useCategoryNames'

/**
 * The Balances view (spec 9.6): every member's net, the suggested payments with Settle up, what is open between each two people, and the settlement history (newest first).
 * Balances are server splits + settlements + live outbox items (the note says so). Offline it shows the saved baseline read-only: settlements
 * are never queued. `initial`: the Dashboard snapshot's baseline, so the view opens at once. `wallets`: all of the user's wallets: the other
 * active ones may hold a settlement's transfer, and their names and the user's roles label the history (spec 9.6).
 */
export function BalancesView({ wallet, userId, initial, confirmed, onBack, wallets = [] }: { wallet: Wallet; userId: string; initial?: SplitBaseline; confirmed: readonly string[]; onBack: () => void; wallets?: readonly Wallet[] }) {
  const service = useMemo(() => (supabase ? createSplitService(supabase) : null), [])
  const { items, online, syncedTick } = useOffline()
  useWatchWallet(wallet.id)
  const { members, labels } = useWalletMembers(wallet.id, userId, syncedTick)
  const [baseline, setBaseline] = useState<SplitBaseline | undefined>(typedBaseline(initial))
  const [serverIds, setServerIds] = useState<readonly string[]>(confirmed)
  const [stale, setStale] = useState(!online || !!initial)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [settle, setSettle] = useState<SettlePrefill | 'new' | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [accountList, setAccountList] = useState<Account[]>([]) // this wallet's accounts: the optional transfer of a settlement (spec 9.6)
  const [routes, setRoutes] = useState<Record<string, { from: string; to: string; wallet_id?: string; created_by?: string | null }>>({})
  const [otherAccounts, setOtherAccounts] = useState<Account[]>([]) // accounts of the user's other wallets that hold a settlement's transfer
  const seq = useRef(0)
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const isOwner = wallet.role === 'owner'
  const categoryNames = useCategoryNames(userId, wallet.id)

  const load = useCallback(async () => {
    if (!service || !supabase) return
    const n = ++seq.current
    try {
      const [b, ids] = await Promise.all([service.baseline(wallet.id), createTransactionService(supabase).existingIds(pendingIds(itemsRef.current, wallet.id))])
      if (n !== seq.current) return
      setBaseline(b)
      setServerIds(ids)
      setStale(false)
      setError(null)
    } catch (e) {
      if (n === seq.current) setError(e instanceof Error ? e.message : 'Could not load balances. Please try again.')
    }
  }, [service, wallet.id])
  useEffect(() => {
    if (online) void load()
  }, [load, online, syncedTick])

  const transferIds = useMemo(() => (baseline?.settlements ?? []).flatMap((s) => (s.transfer_transaction_id ? [s.transfer_transaction_id] : [])), [baseline])
  const transferKey = transferIds.join(',')
  const walletById = useMemo(() => new Map(wallets.map((w) => [w.id, w])), [wallets])
  const otherTransferWallets = useMemo(() => [...new Set((baseline?.settlements ?? []).flatMap((s) => (s.transfer_wallet_id && s.transfer_wallet_id !== wallet.id && walletById.has(s.transfer_wallet_id) ? [s.transfer_wallet_id] : [])))].sort(), [baseline, wallet.id, walletById])
  const otherKey = otherTransferWallets.join(',')
  useEffect(() => {
    if (!online || !supabase) return
    let live = true
    void (async () => {
      try {
        const accounts = createAccountService(supabase)
        const [accs, r, others] = await Promise.all([
          accounts.list(wallet.id),
          transferIds.length > 0 ? service!.transferRoutes(transferIds) : Promise.resolve({}),
          Promise.all(otherTransferWallets.map((id) => accounts.list(id).catch(() => [] as Account[]))),
        ])
        if (live) {
          setAccountList(accs)
          setRoutes(r)
          setOtherAccounts(others.flat())
        }
      } catch {
        // names stay unknown: the history shows no accounts and the transfer option is not offered
      }
    })()
    return () => {
      live = false
    }
  }, [online, wallet.id, service, transferKey, otherKey, syncedTick]) // eslint-disable-line react-hooks/exhaustive-deps -- transferKey and otherKey stand for their lists

  const view = useMemo(() => (baseline ? projectBalances(baseline, serverIds.map((id) => ({ id })), items, wallet.id) : null), [baseline, serverIds, items, wallet.id])
  const pairs = useMemo(() => (view ? pairBalances(view.expenses, baseline!.settlements) : []), [view, baseline])
  const canWrite = online && !stale
  const act = async (fn: () => Promise<void>) => {
    setBusy(true)
    setNotice(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof SplitError || e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const header = <PageHeader title={`${wallet.name} · Balances`} onBack={onBack} backLabel="Dashboard" />
  if (!baseline || !view) return <>{header}{error && online ? <State kind="error" action={<Button onClick={() => void load()}>Retry</Button>}>{error}</State> : <State kind={online ? 'loading' : 'empty'}>{online ? 'Loading balances…' : `${NEEDS_CONNECTION}. Connect to the internet to load them.`}</State>}</>

  const current = labels ?? new Map<string, string>()
  const nets = view.nets
  const ids = [...nets.keys(), ...baseline.settlements.flatMap((s) => [s.payer_user_id, s.receiver_user_id, s.created_by])]
  const label = partyLabeler(ids, labels)
  const nameOf = (id: string) => (members?.find((m) => m.userId === id) ? memberName(members.find((m) => m.userId === id)!) : label(id))
  const rows = members ? balanceRows(nets, members, current, userId, label) : []
  const payments = suggestPayments(nets, nameOf)
  const parties = [...(members ?? []).map((m) => ({ id: m.userId, label: current.get(m.userId) ?? memberName(m) })), ...rows.filter((r) => r.kind === 'former' && r.id).map((r) => ({ id: r.id!, label: r.label }))]
  const fmt = formatPeso
  const accountName = (id: string) => accountList.find((a) => a.id === id)?.name ?? otherAccounts.find((a) => a.id === id)?.name
  const routeOf = (s: { transfer_transaction_id?: string | null; transfer_wallet_id?: string | null }) =>
    settlementRouteText(s, wallet.id, s.transfer_transaction_id ? transferRoute(routes[s.transfer_transaction_id], accountName) : null, (id) => walletById.get(id)?.name)
  const otherWallet = (s: { transfer_wallet_id?: string | null }) => !!s.transfer_wallet_id && s.transfer_wallet_id !== wallet.id
  /** The confirmation's line about the transfer (spec 9.6): deleted with it, or kept where the user may not delete it. */
  const deleteNote = (s: Settlement) => {
    const tw = s.transfer_wallet_id ?? wallet.id
    const role = tw === wallet.id ? wallet.role : walletById.get(tw)?.role
    const deletes = deletesTransfer(role, s.transfer_transaction_id ? routes[s.transfer_transaction_id]?.created_by : undefined, userId)
    const route = routeOf(s)
    if (deletes === false) return otherWallet(s) ? KEPT_TRANSFER_NOTE : 'The transfer is kept as an ordinary transfer: you cannot delete it.'
    if (deletes === undefined) return <>This also deletes the settlement&apos;s transfer if you may delete it; otherwise it is kept as an ordinary transfer.</>
    return route ? <>This also deletes the transfer {route} <Money minor={s.amount_minor} /></> : <>This also deletes the settlement&apos;s transfer.</>
  }
  const activeOthers = wallets.filter((w) => w.id !== wallet.id && !w.archivedAt)
  const loaders: SettleLoaders | undefined = supabase && service ? {
    accounts: async (id) => (await createAccountService(supabase!).list(id)).map((a) => ({ id: a.id, label: a.name })),
    linkable: async (id, amount) => {
      const tw = id || wallet.id
      const role = tw === wallet.id ? wallet.role : walletById.get(tw)?.role
      const [{ rows, linked }, accs] = await Promise.all([service.linkable(tw, amount), tw === wallet.id && accountList.length > 0 ? Promise.resolve(accountList) : createAccountService(supabase!).list(tw)])
      const name = (a: string | null) => accs.find((x) => x.id === a)?.name ?? 'Account'
      return linkCandidates(rows, { amount, userId, isOwner: role === 'owner', linked, pending: new Set(items.filter((i) => i.wallet_id === tw).map((i) => i.id)) }) // any outbox item, BLOCKED included
        .map((t) => ({ id: t.id, label: `${formatDate(t.date)} · ${name(t.account_id)} → ${name(t.destination_account_id)}${t.note ? ` · ${t.note}` : ''}` }))
    },
  } : undefined

  return (
    <>
      {header}
      {stale && <p role="status" className="note">{staleNote(false)}</p>}
      {view.pending && <p role="status" className="note">{PENDING_NOTE}</p>}
      {notice && <p role="status" className="note good">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {!canWrite && <p role="status" className="note">{SETTLE_OFFLINE}</p>}
      <div className="card">
        <Section title="Balances" actions={<Button variant="secondary" disabled={!canWrite || !members} onClick={() => setSettle('new')}>Record a payment</Button>}>
          {!members ? <State kind="empty">{`${NEEDS_CONNECTION}. The member list isn't saved on this device yet.`}</State> : (
            <ul className="balance-list">
              {rows.map((r) => (
                <li key={r.id ?? 'deleted'} className="balance-row">
                  <span className="balance-name">{r.label}{r.kind !== 'member' && <> <Badge tone="neutral">{r.kind === 'former' ? 'Left the wallet' : 'Anonymized'}</Badge></>}</span>
                  <span className={`balance-net${r.net < 0 ? ' owes' : r.net > 0 ? ' owed' : ''}`}>
                    {r.net === 0 ? 'Settled' : r.net < 0 ? <>owes <Money minor={-r.net} /></> : <>is owed <Money minor={r.net} /></>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      <div className="card">
        <Section title="Suggested payments">
          {payments.length === 0 ? <State kind="empty">All settled up</State> : (
            <ul className="balance-list">
              {payments.map((p) => (
                <li key={`${p.from}-${p.to}`} className="balance-row">
                  <span className="balance-name">{paymentText(p, (id) => label(id), userId, fmt)}</span>
                  {(isOwner || p.from === userId || p.to === userId) && <Button variant="secondary" disabled={!canWrite || busy} onClick={() => setSettle({ payer: p.from, receiver: p.to, amount: p.amount })}>Settle up</Button>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      {members && <PairsCard pairs={pairs} expenses={view.expenses} settlements={baseline.settlements} userId={userId} isOwner={isOwner} canWrite={canWrite} busy={busy} label={label} categoryNames={categoryNames} onSettle={setSettle} />}
      <div className="card">
        <Section title="Settlements">
          {baseline.settlements.length === 0 ? <State kind="empty">No settlements yet.</State> : (
            <ul className="balance-list">
              {baseline.settlements.map((s) => (
                <li key={s.id} className="balance-row">
                  <span className="balance-name">
                    {s.payer_user_id === userId ? 'You' : label(s.payer_user_id)} paid {s.receiver_user_id === userId ? 'you' : label(s.receiver_user_id)} <Money minor={s.amount_minor} />
                    <small className="tx-meta">{formatDate(s.date)}{s.note ? ` · ${s.note}` : ''}</small>
                    {routeOf(s) && <small className="tx-meta">{routeOf(s)}</small>}
                  </span>
                  {canDeleteSettlement(s, isOwner, userId) && (
                    deleting === s.id ? (
                      <span className="actions">
                        {s.transfer_transaction_id && <span className="note">{deleteNote(s)}</span>}
                        <Button variant="danger" disabled={!canWrite || busy} onClick={() => void act(async () => { await service!.remove(s.id); setDeleting(null); setNotice('Settlement deleted.'); await load() })}>Confirm delete</Button>
                        <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
                      </span>
                    ) : <Button variant="ghost" className="text-danger" disabled={!canWrite || busy} aria-label={`Delete the settlement of ${fmt(s.amount_minor)} on ${s.date}`} onClick={() => setDeleting(s.id)}>Delete</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      <SettleDialog
        open={settle !== null}
        onClose={() => setSettle(null)}
        prefill={settle && settle !== 'new' ? settle : null}
        parties={parties}
        userId={userId}
        isOwner={isOwner}
        accounts={accountList.length > 0 ? accountList.map((a) => ({ id: a.id, label: a.name })) : undefined}
        archived={!!wallet.archivedAt}
        wallets={activeOthers.map((w) => ({ id: w.id, label: w.name }))}
        load={loaders}
        save={async (v) => {
          if (v.link) await service!.link(wallet.id, { id: v.link.id, payer: v.payer, receiver: v.receiver, amount_minor: v.amount_minor, note: v.note, transfer_id: v.link.transfer_id })
          else if (v.transfer) await service!.recordWithTransfer(wallet.id, { id: v.transfer.id, payer: v.payer, receiver: v.receiver, amount_minor: v.amount_minor, date: v.date, note: v.note, from_account_id: v.transfer.from_account_id, to_account_id: v.transfer.to_account_id })
          else await service!.record(wallet.id, v)
          setNotice('Settlement recorded.')
          await load()
        }}
      />
    </>
  )
}
