import { useMemo, useRef, useState, type FormEvent } from 'react'
import { formatMinor, walletTotals } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { Badge, type Tone } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Meter } from '../../ui/Meter'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'
import { CategoryPicker } from '../categories/CategoryPicker'
import { buildFunds, type FundView } from '../reserved/reserved'
import { projectAccounts } from '../offline/localFinance'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { describeSync, staleNote } from '../offline/syncLabels'
import { formatDay, todayLocal } from '../transactions/transaction'
import { participantLabel } from '../wallets/membership'
import { isArchived, type Wallet } from '../wallets/wallet'
import {
  askLaterDate, blankItem, blankPrice, canDeletePrice, linkTarget, MAX_LINK_LENGTH, MAX_PRICE_NOTE, parsePrice, priceAsTarget, priceSummary, boughtIds, canManageItem, capabilities, coversLeft, fundingChoices, hasLinked, HINT_COVERS, HINT_NOTE, itemFigures, itemStatus, itemToInput, linkedView, NEEDS_CONNECTION,
  parseItem, PRIVATE_LABEL, sectionItems, STATUS_LABEL, WAIT_LABEL, wishlistPrefill, withItemFund, workTime, workTimeText,
  type AskLaterDays, type PriceInput, type ItemInput, type ItemStatus, type QuickPrefill, type WaitChoice, type WishlistItem, type WishlistMode, type WishlistWalletData,
} from './wishlist'
import { createWishlistService, LINKED_MESSAGE } from './wishlistService'
import { useWishlistData } from './useWishlistData'
import { AskLaterDialog } from './AskLaterDialog'
import { wishlistAffordAmount } from '../reports/affordability'

const TONE: Record<ItemStatus, Tone> = { still_want: 'caution', waiting: 'info', planned: 'neutral', bought: 'good', cancelled: 'pending' }

interface Row {
  item: WishlistItem
  status: ItemStatus
  figures: ReturnType<typeof itemFigures>
  wd: WishlistWalletData | undefined
  totalBalance: number | null
  /** The item's linked reserved fund (spec 12.3), when the wallet's funds are known. */
  fund: FundView | undefined
}

/** What Can I afford this? (Reports, report 20) opens with: the item's target minus what is reserved in its fund, its wallet (null = private) and name. */
export interface AffordPrefill { amountMinor: number; walletId: string | null; name: string; reservedMinor: number }

export function WishlistPage({ userId, onPrefill, onOpenProfile, onAfford }: { userId: string; onPrefill: (wallet: Wallet, prefill: QuickPrefill) => void; onOpenProfile: () => void; onAfford: (prefill: AffordPrefill) => void }) {
  const service = useMemo(() => (supabase ? createWishlistService(supabase) : null), [])
  const { online, items: outbox, fundEntryItems = NO_ENTRY_ITEMS, discardItem } = useOffline()
  const { data, stale, checking, error, reload } = useWishlistData(userId)
  const today = todayLocal()
  const [notice, setNotice] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<WishlistItem | null>(null)
  const [form, setForm] = useState<ItemInput>(blankItem)
  const [formError, setFormError] = useState<string | null>(null)
  const [formNote, setFormNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [askId, setAskId] = useState<string | null>(null)
  const [price, setPrice] = useState<PriceInput>(() => blankPrice(today))
  const [priceError, setPriceError] = useState<string | null>(null)
  const [priceBusy, setPriceBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  const view = useMemo(() => (data ? linkedView(data.linked, outbox) : null), [data, outbox])
  const rows = useMemo((): Row[] => {
    if (!data || !view) return []
    const bought = boughtIds(view)
    const totals = new Map<string, number>()
    const funds = new Map<string, FundView[]>()
    for (const wd of data.wallets) {
      totals.set(wd.wallet.id, walletTotals(projectAccounts({ accounts: wd.accounts, confirmed: wd.confirmed }, outbox, wd.wallet.id)).totalBalance)
      if (wd.funds) funds.set(wd.wallet.id, buildFunds(wd.funds, outbox, wd.wallet.id, fundEntryItems).funds)
    }
    return data.items.map((item) => {
      const wd = item.wallet_id ? data.wallets.find((w) => w.wallet.id === item.wallet_id) : undefined
      return { item, status: itemStatus(item, bought.has(item.id), today), figures: itemFigures(item, view.counted), wd, totalBalance: wd ? (totals.get(wd.wallet.id) ?? null) : null, fund: wd ? funds.get(wd.wallet.id)?.find((f) => f.fund.wishlist_item_id === item.id) : undefined }
    })
  }, [data, view, outbox, fundEntryItems, today])
  const sections = useMemo(() => sectionItems(rows), [rows])
  const declaration = data?.declaration ?? null
  const hasDeclaration = !!declaration?.net_monthly_income_minor

  const wallets = data?.wallets ?? []
  const activeWallets = wallets.filter((w) => !isArchived(w.wallet))
  const formWallet = wallets.find((w) => w.wallet.id === form.walletId)
  const blocked = !online ? NEEDS_CONNECTION : null

  function openAdd() {
    setEditing(null)
    setForm(blankItem())
    setFormError(null)
    setFormNote(null)
    setFormOpen(true)
  }
  function openEdit(item: WishlistItem, note: string | null = null, input: ItemInput = itemToInput(item)) {
    setEditing(item)
    setForm(input)
    setFormError(null)
    setFormNote(note)
    setFormOpen(true)
  }
  const closeForm = () => {
    setFormOpen(false)
    setEditing(null)
  }
  const set = (k: keyof ItemInput) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })

  async function save(ev: FormEvent) {
    ev.preventDefault()
    if (!service) return
    const parsed = parseItem(form, today)
    if (!parsed.ok) return setFormError(parsed.error)
    setBusy(true)
    setFormError(null)
    try {
      if (editing) await service.update(editing.id, parsed.value)
      else await service.create(parsed.value)
      setNotice(editing ? 'Saved' : 'Item added')
      closeForm()
      await reload()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not save the item.')
    } finally {
      setBusy(false)
    }
  }

  async function act(run: () => Promise<void>, done: string | null = null) {
    setNotice(null)
    try {
      await run()
      if (done) setNotice(done)
      await reload()
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Something went wrong.')
    }
  }

  function startMoney(r: Row, mode: WishlistMode) {
    if (!r.wd) return openEdit(r.item, 'Choose a wallet for this item first, then you can mark it bought.')
    onPrefill(r.wd.wallet, withItemFund(wishlistPrefill(r.item, mode, r.figures, today), r.fund?.fund))
  }

  const creatorLabel = (r: Row) =>
    r.item.wallet_id === null ? (r.item.created_by === userId || r.item.created_by === null ? 'You' : 'Another member') : participantLabel(r.item.created_by, userId, r.wd?.labels ? new Map(r.wd.labels) : null)

  function card(r: Row) {
    const { item, status, figures, wd } = r
    const archived = !!wd && isArchived(wd.wallet)
    const caps = capabilities(item, status, archived)
    const manage = canManageItem(item, userId, wd?.wallet.role === 'owner')
    const linked = !!view && hasLinked(item.id, view)
    const work = workTimeText(workTime(item.target_minor, declaration))
    const leftWork = figures.left > 0 && figures.left !== item.target_minor ? workTimeText(workTime(figures.left, declaration)) : null
    const hint = coversLeft(item, figures.left, r.totalBalance)
    const problem = !!view && view.listed.some((t) => t.wishlist_item_id === item.id && (t.sync === 'BLOCKED' || t.sync === 'CONFLICT'))
    const link = linkTarget(item.link)
    const prices = priceSummary(data?.prices, item.id)
    return (
      <li key={item.id} className="card wl">
        <div className="wl-head">
          <strong className="wl-name">{item.name}</strong>
          <Badge tone={TONE[status]}>{STATUS_LABEL[status]}</Badge>
        </div>
        <Meter percent={figures.percent} status="normal" label={`${item.name} funded`} />
        <div className="wl-figures">
          <span>Target <Money minor={item.target_minor} /></span>
          <span>{figures.complete ? <strong>Funded</strong> : <>Funded <Money minor={figures.funded} /> · {figures.percent}%</>}</span>
          <span>Left <Money minor={figures.left} /></span>
          {r.fund && <span>Reserved <Money minor={r.fund.reserved} /></span>}
        </div>
        {(work || hasDeclaration === false) && (
          <p className="wl-work">
            {hasDeclaration ? <>{work}{leftWork && figures.left > 0 && <> · {leftWork} left</>}</> : <>Add your income on <button type="button" className="link" onClick={onOpenProfile}>Profile</button> to see this in work time.</>}
          </p>
        )}
        {problem && <p role="status" className="note">A change to this item did not sync. Open Details to see why.</p>}
        {hint && <p className="wl-hint note info">{HINT_COVERS}. {HINT_NOTE}</p>}
        <p className="wl-meta">
          {item.target_date && <span>Target {formatDay(item.target_date)}</span>}
          {status === 'waiting' && item.wait_until && <span>Waiting until {formatDay(item.wait_until)}</span>}
          {status === 'still_want' && item.wait_until && <span>Waited until {formatDay(item.wait_until)}</span>}
          <span>{wd ? wd.wallet.name : PRIVATE_LABEL}{archived && ' (archived)'}</span>
          <span>Added by {creatorLabel(r)}</span>
        </p>
        {item.note && <p className="wl-note">{item.note}</p>}
        {(link || prices.latest) && (
          <p className="wl-meta wl-extra">
            {link && <a className="wl-link" href={link.href} target="_blank" rel="noopener noreferrer">Open link · {link.host}</a>}
            {prices.latest && <span>Latest price <Money minor={prices.latest.price_minor} /> ({formatDay(prices.latest.seen_on)})</span>}
            {prices.lowest !== null && <span>Lowest <Money minor={prices.lowest} /></span>}
          </p>
        )}
        {status === 'still_want' && (
          <div className="actions wl-decide">
            <Button disabled={!online} onClick={() => void act(() => service!.setDecision(item.id, 'planned'), 'Kept as planned')}>Keep</Button>
            <Button variant="secondary" disabled={!online} onClick={() => void act(() => service!.setDecision(item.id, 'cancelled'), 'Dropped')}>Drop</Button>
            <Button variant="ghost" disabled={!online} onClick={() => setAskId(item.id)}>Ask me later</Button>
          </div>
        )}
        <div className="actions wl-actions">
          {caps.fund && <Button onClick={() => startMoney(r, 'fund')}>Add funds</Button>}
          {caps.withdraw && <Button variant="secondary" onClick={() => startMoney(r, 'withdraw')}>Withdraw</Button>}
          {(caps.buy || caps.needsWallet) && <Button variant="secondary" onClick={() => startMoney(r, 'buy')}>Mark bought</Button>}
          {status === 'cancelled' && <Button variant="secondary" disabled={!online} onClick={() => void act(() => service!.setDecision(item.id, 'planned'), 'Reopened as planned')}>Reopen</Button>}
          {(status === 'still_want' || status === 'waiting' || status === 'planned') && (
            <Button variant="ghost" onClick={() => onAfford({ amountMinor: wishlistAffordAmount(item.target_minor, r.fund?.reserved ?? 0), walletId: item.wallet_id, name: item.name, reservedMinor: r.fund?.reserved ?? 0 })}>Can I afford this?</Button>
          )}
          <Button variant="ghost" onClick={() => openDetail(item.id)}>Details</Button>
          <Button variant="ghost" disabled={!online} onClick={() => openEdit(item)}>Edit</Button>
          {manage && item.wallet_id !== null && !linked && (
            <Button variant="ghost" disabled={!online} onClick={() => void act(() => service!.unassign(item.id), 'The item is private again')}>Make private</Button>
          )}
          {manage && (confirmDelete === item.id ? (
            <>
              <Button variant="danger" disabled={!online} onClick={() => { setConfirmDelete(null); void act(() => service!.remove(item.id), 'Item deleted') }}>Confirm delete</Button>
              <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
            </>
          ) : (
            <Button variant="ghost" className="text-danger" disabled={!online} onClick={() => setConfirmDelete(item.id)}>Delete</Button>
          ))}
        </div>
      </li>
    )
  }

  const group = (title: string, list: Row[], hint?: string) =>
    list.length > 0 && (
      <section className="section" aria-label={title}>
        <h2>{title} <span className="wl-count">{list.length}</span></h2>
        {hint && <p className="field-hint">{hint}</p>}
        <ul className="wl-list">{list.map(card)}</ul>
      </section>
    )

  const detail = rows.find((r) => r.item.id === detailId)
  const askRow = rows.find((r) => r.item.id === askId && r.status === 'still_want')
  function askLater(days: AskLaterDays) {
    if (!askRow) return
    const until = askLaterDate(today, days)
    setAskId(null)
    void act(() => service!.askLater(askRow.item.id, until), `We'll ask again on ${formatDay(until)}`)
  }
  function openDetail(id: string) {
    setPrice(blankPrice(today))
    setPriceError(null)
    setDetailId(id)
  }
  const detailPrices = detail ? priceSummary(data?.prices, detail.item.id) : null
  const detailManage = !!detail && canManageItem(detail.item, userId, detail.wd?.wallet.role === 'owner')
  const priceBy = (by: string | null) => {
    if (by === null) return 'Former member'
    if (by === userId) return 'You'
    const labels = detail?.wd?.labels
    return labels ? (new Map(labels).get(by) ?? 'Former member') : 'Another member' // member list unknown: never guess "former"
  }
  async function logPrice(ev: FormEvent) {
    ev.preventDefault()
    if (!service || !detail) return
    const parsed = parsePrice(detail.item.id, price, today)
    if (!parsed.ok) return setPriceError(parsed.error)
    setPriceBusy(true)
    setPriceError(null)
    try {
      await service.logPrice(parsed.value)
      setPrice(blankPrice(today))
      setNotice('Price logged')
      await reload()
    } catch (e) {
      setPriceError(e instanceof Error ? e.message : 'Could not save the price.')
    } finally {
      setPriceBusy(false)
    }
  }
  const detailTxs = detail && view ? view.listed.filter((t) => t.wishlist_item_id === detail.item.id) : []
  const accName = (id: string | null | undefined) => detail?.wd?.accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  const moveLocked = !!editing && !!view && hasLinked(editing.id, view)
  const canMove = !editing || canManageItem(editing, userId, wallets.find((w) => w.wallet.id === editing.wallet_id)?.wallet.role === 'owner')
  const walletOptions = editing?.wallet_id ? activeWallets.filter((w) => w.wallet.id !== editing.wallet_id) : activeWallets
  const currentWallet = editing?.wallet_id ? wallets.find((w) => w.wallet.id === editing.wallet_id) : undefined

  return (
    <>
      <PageHeader title="Wishlist" actions={data ? <Button className="add-desktop" disabled={!online} onClick={openAdd}>+ Add item</Button> : undefined} />
      {data && <button type="button" className="fab" aria-label="Add wishlist item" disabled={!online} onClick={openAdd}>+</button>}
      {error && !data && <State kind="error">{error}</State>}
      {!data && !error && <State kind="loading">Loading your wishlist…</State>}
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {blocked && data && <p role="status" className="note">{blocked}</p>}
      {notice && <p role="status" className="note info">{notice}</p>}
      {data && rows.length === 0 && <State kind="empty" action={<Button disabled={!online} onClick={openAdd}>Add your first item</Button>}>Nothing on your wishlist yet. Add something you want, wait before deciding, and fund it step by step.</State>}
      {group('Still want it?', sections.stillWant, 'Your waiting period is over. Keep it to plan it, or drop it.')}
      {group('Waiting', sections.waiting)}
      {group('Planned', sections.planned)}
      {sections.closed.length > 0 && (
        <details className="archived-section">
          <summary>Bought & cancelled ({sections.closed.length})</summary>
          <ul className="wl-list">{sections.closed.map(card)}</ul>
        </details>
      )}

      <Dialog open={formOpen} onClose={closeForm} dismissible={!busy} sheet initialFocusRef={nameRef} title={editing ? 'Edit item' : 'New wishlist item'}>
        <form onSubmit={(e) => void save(e)} noValidate>
          {formNote && <p role="status" className="note">{formNote}</p>}
          <Field label="Name"><input ref={nameRef} value={form.name} maxLength={80} onChange={set('name')} disabled={busy} /></Field>
          <Field label="Target amount (₱)"><input inputMode="decimal" value={form.target} placeholder="0.00" onChange={set('target')} disabled={busy} /></Field>
          <Field label="Wallet" hint={editing?.wallet_id ? (moveLocked ? LINKED_MESSAGE : canMove ? 'Moving keeps the item but clears its funding account and category.' : 'Only the person who added it, or the wallet owner, can move it.') : 'Private items are only visible to you and cannot be funded or bought.'}>
            <select value={form.walletId} onChange={(e) => setForm({ ...form, walletId: e.target.value, fundingAccountId: '', categoryId: '' })} disabled={busy || moveLocked || !canMove}>
              {!editing?.wallet_id && <option value="">{PRIVATE_LABEL}</option>}
              {currentWallet && <option value={currentWallet.wallet.id}>{currentWallet.wallet.name}</option>}
              {walletOptions.map((w) => <option key={w.wallet.id} value={w.wallet.id}>{w.wallet.name}</option>)}
            </select>
          </Field>
          {formWallet && (
            <>
              <Field label="Funding account (optional)" hint={moveLocked ? LINKED_MESSAGE : 'Cash, e-wallet or bank account where the money is set aside.'}>
                <select value={form.fundingAccountId} onChange={set('fundingAccountId')} disabled={busy || moveLocked}>
                  <option value="">None</option>
                  {fundingChoices(formWallet.accounts).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </Field>
              <CategoryPicker categories={formWallet.categories} kind="expense" value={form.categoryId} onChange={(categoryId) => setForm({ ...form, categoryId })} disabled={busy} />
            </>
          )}
          <Field label="Target date (optional)"><input type="date" value={form.targetDate} onChange={set('targetDate')} disabled={busy} /></Field>
          <Field label="Waiting period">
            <select value={form.wait} onChange={(e) => setForm({ ...form, wait: e.target.value as WaitChoice })} disabled={busy}>
              {editing && <option value="keep">Keep as it is</option>}
              {(Object.keys(WAIT_LABEL) as (keyof typeof WAIT_LABEL)[]).map((k) => <option key={k} value={k}>{WAIT_LABEL[k]}</option>)}
            </select>
          </Field>
          {form.wait === 'custom' && <Field label="Wait until"><input type="date" value={form.waitDate} min={today} onChange={set('waitDate')} disabled={busy} /></Field>}
          <Field label="Note (optional)"><input value={form.note} maxLength={500} onChange={set('note')} disabled={busy} /></Field>
          <Field label="Link (optional)" hint="A web address starting with https://. It opens in a new tab."><input type="url" inputMode="url" autoComplete="off" value={form.link} maxLength={MAX_LINK_LENGTH} placeholder="https://" onChange={set('link')} disabled={busy} /></Field>
          {formError && <p role="alert" className="error">{formError}</p>}
          <div className="sheet-actions">
            <Button type="submit" disabled={busy || !online}>{busy ? 'Saving…' : editing ? 'Save Changes' : 'Add Item'}</Button>
          </div>
        </form>
      </Dialog>

      <AskLaterDialog open={!!askRow} online={online} onClose={() => setAskId(null)} onPick={askLater} />

      <Dialog open={!!detail} onClose={() => setDetailId(null)} sheet title={detail ? detail.item.name : 'Item'}>
        {detail && (
          <div className="section">
            <p className="field-hint">Funding transfers and the purchase linked to this item. Edit or delete them in the wallet's transactions.</p>
            {detailTxs.length === 0 && <p>No transfers or purchase yet.</p>}
            <ul className="wl-tx">
              {detailTxs.map((t) => {
                const into = t.type === 'transfer' && t.destination_account_id === detail.item.funding_account_id
                const label = t.type === 'expense' ? 'Purchase' : into ? 'Added funds' : 'Withdrew'
                const d = t.sync ? describeSync(t.sync, (outbox.find((i) => i.id === t.id)?.attempt_count ?? 0) > 0, outbox.find((i) => i.id === t.id)?.last_error) : null
                return (
                  <li key={t.id}>
                    <span><strong>{label}</strong> · {formatDay(t.date)}</span>
                    <Money minor={t.amount_minor} />
                    <small>{t.type === 'transfer' ? `${accName(t.account_id)} → ${accName(t.destination_account_id)}` : accName(t.account_id)}</small>
                    {d && <small role="status" className={d.tone === 'error' ? 'error' : d.tone === 'warn' ? 'warn' : undefined}>{d.text}</small>}
                    {(t.sync === 'BLOCKED' || t.sync === 'CONFLICT') && (
                      <div className="actions"><Button variant="secondary" onClick={() => void discardItem(t.id).then(() => reload())}>{t.sync === 'CONFLICT' ? 'Keep server version' : 'Dismiss'}</Button></div>
                    )}
                  </li>
                )
              })}
            </ul>
            <p className="field-hint">Target {formatMinor(detail.item.target_minor)} · Funded {formatMinor(detail.figures.funded)} · Left {formatMinor(detail.figures.left)}</p>
            <section className="wl-prices" aria-label="Price history">
              <h3>Price history</h3>
              <p className="field-hint">Prices you or other members saw. Logging a price never changes the target.</p>
              {detailPrices && detailPrices.entries.length === 0 && <p>No prices logged yet.</p>}
              {detailPrices && detailPrices.lowest !== null && <p className="field-hint">Lowest <Money minor={detailPrices.lowest} /></p>}
              <ul className="wl-tx">
                {detailPrices?.entries.map((p) => (
                  <li key={p.id}>
                    <span><strong>{formatDay(p.seen_on)}</strong>{p.note && <> · {p.note}</>}</span>
                    <Money minor={p.price_minor} />
                    <small>Logged by {priceBy(p.created_by)}</small>
                    <div className="actions">
                      <Button variant="ghost" disabled={!online} onClick={() => { setDetailId(null); openEdit(detail.item, null, priceAsTarget(detail.item, p)) }}>Use as target</Button>
                      {canDeletePrice(p, userId, detailManage) && <Button variant="ghost" className="text-danger" disabled={!online} onClick={() => void act(() => service!.removePrice(p.id), 'Price deleted')}>Delete</Button>}
                    </div>
                  </li>
                ))}
              </ul>
              <form className="wl-price-form" onSubmit={(e) => void logPrice(e)} noValidate>
                <Field label="Price seen (₱)"><input inputMode="decimal" value={price.amount} placeholder="0.00" onChange={(e) => setPrice({ ...price, amount: e.target.value })} disabled={priceBusy} /></Field>
                <Field label="Date seen"><input type="date" value={price.seenOn} max={today} onChange={(e) => setPrice({ ...price, seenOn: e.target.value })} disabled={priceBusy} /></Field>
                <Field label="Note (optional)" hint="For example the shop."><input value={price.note} maxLength={MAX_PRICE_NOTE} onChange={(e) => setPrice({ ...price, note: e.target.value })} disabled={priceBusy} /></Field>
                {priceError && <p role="alert" className="error">{priceError}</p>}
                {!online && <p role="status" className="note">Logging a price needs an internet connection.</p>}
                <Button type="submit" disabled={priceBusy || !online}>{priceBusy ? 'Saving…' : 'Log price'}</Button>
              </form>
            </section>
          </div>
        )}
      </Dialog>
    </>
  )
}
