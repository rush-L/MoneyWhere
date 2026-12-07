import { useMemo } from 'react'
import { Badge, type Tone } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Meter } from '../../ui/Meter'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { formatDay, todayLocal } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import { STATUS_LABEL, wishlistCard, type ItemStatus } from './wishlist'
import { useWishlistData } from './useWishlistData'

const TONE: Record<ItemStatus, Tone> = { still_want: 'caution', waiting: 'info', planned: 'neutral', bought: 'good', cancelled: 'pending' }

/**
 * Dashboard card (spec 13): the selected wallet's open wishlist items, read-only, with a link to the Wishlist tab. Shown from the
 * saved snapshot when offline, and silent while loading, on a failed load without data, and when there is nothing open.
 */
export function WishlistCard({ wallet, userId, onOpen }: { wallet: Wallet; userId: string; onOpen: () => void }) {
  const { items } = useOffline()
  const { data } = useWishlistData(userId)
  const today = todayLocal()
  const card = useMemo(() => (data ? wishlistCard(data, items, wallet.id, today) : null), [data, items, wallet.id, today])
  if (!card) return null
  return (
    <div className="card wl-card" data-testid="wishlist-card">
      <Section title="Wishlist" actions={<Button variant="secondary" onClick={onOpen}>View wishlist</Button>}>
        <p className="wl-summary">{card.count} open {card.count === 1 ? 'item' : 'items'} · <Money minor={card.totalLeft} /> left to fund</p>
        <ul className="wl-card-list">
          {card.shown.map(({ item, status, figures }) => {
            const funded = figures.complete && status !== 'still_want' // a pending decision is shown first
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
            </li>
            )
          })}
        </ul>
        {card.more > 0 && <p className="field-hint">+{card.more} more on your wishlist</p>}
      </Section>
    </div>
  )
}
