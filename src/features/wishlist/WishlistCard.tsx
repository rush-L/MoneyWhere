import { useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Badge, type Tone } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Meter } from '../../ui/Meter'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { buildFunds } from '../reserved/reserved'
import { formatDay, todayLocal } from '../transactions/transaction'
import { isArchived, type Wallet } from '../wallets/wallet'
import { AskLaterDialog } from './AskLaterDialog'
import { askLaterDate, cardActions, STATUS_LABEL, wishlistCard, wishlistPrefill, withItemFund, type AskLaterDays, type CardRow, type Decision, type ItemStatus, type QuickPrefill, type WishlistMode } from './wishlist'
import { createWishlistService } from './wishlistService'
import { useWishlistData } from './useWishlistData'

const TONE: Record<ItemStatus, Tone> = { still_want: 'caution', waiting: 'info', planned: 'neutral', bought: 'good', cancelled: 'pending' }

/**
 * Dashboard card (spec 9.4, 13): the selected wallet's open wishlist items with Keep / Drop / Ask me later (online) on a Still
 * want it? item and Add funds / Mark bought (offline too, through the same prefilled form as the tab) on the others. Shown from
 * the saved snapshot when offline, and silent while loading, on a failed load without data, and when there is nothing open.
 */
export function WishlistCard({ wallet, userId, onOpen, onPrefill }: { wallet: Wallet; userId: string; onOpen: () => void; /** Add funds / Mark bought: open the transaction form with this prefill. */ onPrefill: (prefill: QuickPrefill) => void }) {
  const service = useMemo(() => (supabase ? createWishlistService(supabase) : null), [])
  const { items, online } = useOffline()
  const { data, reload } = useWishlistData(userId)
  const today = todayLocal()
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [askId, setAskId] = useState<string | null>(null)
  const card = useMemo(() => (data ? wishlistCard(data, items, wallet.id, today) : null), [data, items, wallet.id, today])
  const fund = useMemo(() => {
    const wd = data?.wallets.find((w) => w.wallet.id === wallet.id)
    return wd?.funds ? buildFunds(wd.funds, items, wallet.id).funds : []
  }, [data, items, wallet.id])
  if (!card) return null
  const archived = isArchived(wallet)

  async function act(run: () => Promise<void>, done: string) {
    setNotice(null)
    setBusy(true)
    try {
      await run()
      setNotice(done)
      await reload()
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }
  const decide = (id: string, decision: Decision, done: string) => service && void act(() => service.setDecision(id, decision), done)
  function askLater(days: AskLaterDays) {
    const id = askId
    setAskId(null)
    if (!id || !service) return
    const until = askLaterDate(today, days)
    void act(() => service.askLater(id, until), `We'll ask again on ${formatDay(until)}`)
  }
  const money = (r: CardRow, mode: WishlistMode) =>
    onPrefill(withItemFund(wishlistPrefill(r.item, mode, r.figures, today), fund.find((f) => f.fund.wishlist_item_id === r.item.id)?.fund))

  return (
    <div className="card wl-card" data-testid="wishlist-card">
      <Section title="Wishlist" actions={<Button variant="secondary" onClick={onOpen}>View wishlist</Button>}>
        <p className="wl-summary">{card.count} open {card.count === 1 ? 'item' : 'items'} · <Money minor={card.totalLeft} /> left to fund</p>
        {notice && <p role="status" className="note info">{notice}</p>}
        <ul className="wl-card-list">
          {card.shown.map((r) => {
            const { item, status, figures } = r
            const funded = figures.complete && status !== 'still_want' // a pending decision is shown first
            const a = cardActions(item, status, archived)
            return (
              <li key={item.id} className="wl-card-item">
                <div className="wl-head">
                  <strong className="wl-name">{item.name}</strong>
                  <Badge tone={funded ? 'good' : TONE[status]}>{funded ? 'Funded' : STATUS_LABEL[status]}</Badge>
                </div>
                <Meter percent={figures.percent} status="normal" label={`${item.name} funded`} />
                <div className="wl-figures">
                  <span>Funded <Money minor={figures.funded} /> of <Money minor={item.target_minor} /></span>
                </div>
                {item.target_date && <p className="wl-meta"><span>Target {formatDay(item.target_date)}</span></p>}
                {a.decide && (
                  <div className="actions wl-card-actions" aria-label={`${item.name}: still want it?`}>
                    <Button disabled={!online || busy} onClick={() => decide(item.id, 'planned', 'Kept as planned')}>Keep</Button>
                    <Button variant="secondary" disabled={!online || busy} onClick={() => decide(item.id, 'cancelled', 'Dropped')}>Drop</Button>
                    <Button variant="ghost" disabled={!online || busy} onClick={() => setAskId(item.id)}>Ask me later</Button>
                  </div>
                )}
                {(a.fund || a.buy) && (
                  <div className="actions wl-card-actions">
                    {a.fund && <Button variant="secondary" onClick={() => money(r, 'fund')}>Add funds</Button>}
                    {a.buy && <Button variant="secondary" onClick={() => money(r, 'buy')}>Mark bought</Button>}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        {!online && card.shown.some((r) => r.status === 'still_want') && <p className="field-hint">Keep, Drop and Ask me later need an internet connection.</p>}
        {card.more > 0 && <p className="field-hint">+{card.more} more on your wishlist</p>}
      </Section>
      <AskLaterDialog open={!!askId && card.shown.some((r) => r.item.id === askId && r.status === 'still_want')} online={online} onClose={() => setAskId(null)} onPick={askLater} />
    </div>
  )
}
