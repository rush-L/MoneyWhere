import { useEffect, useRef, useState } from 'react'
import { AuthProvider, useAuth } from '../features/auth/AuthProvider'
import { OfflineProvider } from '../features/offline/hooks/OfflineProvider'
import { departedUserId } from '../features/auth/authState'
import { purgeUserSnapshots } from '../features/offline/db/cache'
import { clearLastAccounts, defaultStorage } from '../features/transactions/lastUsed'
import type { Wallet } from '../features/wallets/wallet'
import type { QuickPrefill } from '../features/wishlist/wishlist'
import { WishlistPage } from '../features/wishlist/WishlistPage'
import { SyncStatus } from '../features/offline/SyncStatus'
import { NotificationCenter } from '../features/notifications/NotificationCenter'
import type { Notice } from '../features/notifications/notifications'
import { AuthScreen } from '../features/auth/components/AuthScreen'
import { ResetPasswordScreen } from '../features/auth/components/ResetPasswordScreen'
import { DashboardPage } from '../features/dashboard/DashboardPage'
import { Button } from '../ui/Button'
import { State } from '../ui/State'
import { ProfilePage } from '../features/profile/ProfilePage'
import { dashboardAffordPrefill } from '../features/reports/affordability'
import { ReportsPage, type AffordTarget } from '../features/reports/ReportsPage'
import { WalletsPage } from '../features/wallets/WalletsPage'
import { JoinInvitation } from '../features/wallets/JoinInvitation'
import { parseInviteHash } from '../features/wallets/membership'
import { PrivacyPolicyPage } from '../features/legal/PrivacyPolicyPage'
import { TermsOfServicePage } from '../features/legal/TermsOfServicePage'
import { Logo } from '../ui/Logo'
import { BackGuard } from '../features/navigation/BackGuard'

const NAV = {
  dashboard: { label: 'Dashboard', icon: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z' },
  wallets: { label: 'Wallets', icon: 'M3 7a2 2 0 0 1 2-2h13v4M3 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1H5a2 2 0 0 1-2-1zM16 14h2' },
  wishlist: { label: 'Wishlist', icon: 'M12 20.5s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.8a4.3 4.3 0 0 1 7.5 2.7c0 5.4-7.5 10-7.5 10z' },
  reports: { label: 'Reports', icon: 'M5 20V11M12 20V4M19 20v-6' },
  profile: { label: 'Profile', icon: 'M20 21a8 8 0 0 0-16 0M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z' },
} as const

// UI gating only; Supabase Auth + RLS are the real security boundary.
function Shell() {
  const { state, service } = useAuth()
  const [signOutError, setSignOutError] = useState<string | null>(null)
  const [page, setPage] = useState<'dashboard' | 'wallets' | 'wishlist' | 'reports' | 'profile'>('dashboard')
  // Sign-out privacy: whenever a user leaves this device (any sign-out path, another tab, expiry), drop their cached
  // snapshots. Their outbox is kept: unsynced changes are never discarded and resume on their next sign-in.
  const [quickAdd, setQuickAdd] = useState<Wallet | null>(null) // Dashboard "+ Add transaction": the wallet whose add form should open
  const [confirm, setConfirm] = useState<QuickPrefill | null>(null) // ...pre-filled from a recurring occurrence (Dashboard "Upcoming & due" > Confirm) or a wishlist item (Add funds, Withdraw, Mark bought)
  // Notification centre (spec 16): where a tapped notification opens. `n` remounts the page so the target applies even when it is already open.
  // Where a saved wishlist funding or purchase returns to (spec 9.4): the Wishlist tab, or the Dashboard on the wallet whose card started it.
  const [wishlistBack, setWishlistBack] = useState<{ page: 'wishlist' } | { page: 'dashboard'; walletId: string }>({ page: 'wishlist' })
  const [dashTarget, setDashTarget] = useState<{ walletId: string; n: number; reserved?: boolean; balances?: boolean; eventId?: string } | null>(null)
  // Wishlist > Can I afford this?: what Reports opens with (spec 13.1 report 20). `n` re-applies it when Reports is opened again.
  const [affordTarget, setAffordTarget] = useState<AffordTarget | null>(null)
  const [walletView, setWalletView] = useState<{ wallet: Wallet; n: number } | null>(null)
  const nonce = useRef(0)
  const prevAuth = useRef(state)
  useEffect(() => {
    const departed = departedUserId(prevAuth.current, state)
    prevAuth.current = state
    if (departed) clearLastAccounts(defaultStorage(), departed) // remembered accounts are per user: drop them with the snapshots
    if (departed) purgeUserSnapshots(departed).catch((e) => console.error('[offline] cache purge on sign-out', e))
    if (departed) {
      // A tapped notification's target belongs to the user who tapped it: never reopen it (Reserved, Balances, an event) for the next user.
      setDashTarget(null)
      setWalletView(null)
      setAffordTarget(null)
    }
  }, [state])
  // Invitation link (#/join/<token>). Kept in memory and the URL fragment only; cleared once handled.
  const [inviteToken, setInviteToken] = useState(() => parseInviteHash(window.location.hash))
  useEffect(() => {
    const onHash = () => setInviteToken(parseInviteHash(window.location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const openNotice = (note: Notice) => {
    if (inviteToken) closeInvite(false)
    setQuickAdd(null)
    setConfirm(null)
    if (note.target === 'wishlist') setPage('wishlist')
    else if (note.target === 'log') setPage('wallets') // the log reminder: where transactions are added (spec 16)
    else if ((note.target === 'dashboard' || note.target === 'reserved' || note.target === 'balances' || note.target === 'event') && note.wallet) {
      // 'reserved': the same Reserved view a tap on the Dashboard's Reserved figure opens (spec 16)
      setDashTarget({ walletId: note.wallet.id, n: ++nonce.current, reserved: note.target === 'reserved', balances: note.target === 'balances', eventId: note.target === 'event' ? note.eventId : undefined }) // 'event': that event's page (spec 16)
      setPage('dashboard')
    } else if (note.target === 'transactions' && note.wallet) {
      setWalletView({ wallet: note.wallet, n: ++nonce.current })
      setPage('wallets')
    }
  }
  const closeInvite = (toWallets: boolean) => {
    history.replaceState(history.state, '', window.location.pathname + window.location.search) // keeps the Back guard's state
    setInviteToken(null)
    if (toWallets) setPage('wallets')
  }

  // A main-tab change from the nav bar or the system Back button.
  const navigate = (p: typeof page) => { if (inviteToken) closeInvite(false); setQuickAdd(null); setConfirm(null); if (p !== page) { setDashTarget(null); setWalletView(null) } setAffordTarget(null); setPage(p) }

  if (state.status === 'LOADING') return <main className="auth"><State kind="loading">Loading…</State></main>
  // key: remount the screen when a notice or link error arrives so its initial mode/notice apply.
  if (state.status === 'UNAUTHENTICATED') {
    return (
      <>
        {inviteToken && <p role="status" className="note info">Sign in or create an account to accept your wallet invitation.</p>}
        <AuthScreen key={state.linkError ?? state.notice ?? ''} />
      </>
    )
  }
  if (state.status === 'RECOVERY') return <ResetPasswordScreen />

  const { user } = state.session
  return (
    <OfflineProvider key={user.id} userId={user.id}>
      <BackGuard page={page} onNavigate={(p) => navigate(p as typeof page)} inviteOpen={!!inviteToken} onCloseInvite={() => closeInvite(false)} />
      <div className="app-shell">
        <nav className="main-nav" aria-label="Main">
          <strong className="brand nav-brand"><Logo wordmark /></strong>
          {(['dashboard', 'wallets', 'wishlist', 'reports', 'profile'] as const).map((p) => (
            <button key={p} type="button" aria-current={page === p ? 'page' : undefined} onClick={() => navigate(p)}>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={NAV[p].icon} /></svg>
              {NAV[p].label}
            </button>
          ))}
        </nav>
        <div className="app-body">
          <header className="app-header">
            <strong className="brand"><Logo wordmark /></strong>
            <SyncStatus />
            <NotificationCenter userId={user.id} onNavigate={openNotice} />
            <Button variant="ghost" onClick={() => service!.signOut().catch((e: Error) => setSignOutError(e.message))}>
              Sign out
            </Button>
          </header>
          <main className={`page${(page === 'dashboard' || page === 'reports') && !inviteToken ? ' page-wide' : ''}`}>
            {signOutError && <p role="alert" className="error">{signOutError}</p>}
            {inviteToken && <JoinInvitation token={inviteToken} onClose={closeInvite} />}
            {!inviteToken && page === 'dashboard' && <DashboardPage key={dashTarget?.n ?? 0} userId={user.id} initialWalletId={dashTarget?.walletId} initialReserved={dashTarget?.reserved} initialBalances={dashTarget?.balances} initialEventId={dashTarget?.eventId} onQuickAdd={(w, c) => { setQuickAdd(w); setConfirm(c ?? null); setPage('wallets') }} onWishlist={() => { setDashTarget(null); setQuickAdd(null); setConfirm(null); setPage('wishlist') }} onWishlistPrefill={(w, p) => { setQuickAdd(w); setConfirm(p); setWishlistBack({ page: 'dashboard', walletId: w.id }); setPage('wallets') }} onAfford={(walletId) => { setAffordTarget({ ...dashboardAffordPrefill(walletId), n: ++nonce.current }); setPage('reports') }} />}
            {!inviteToken && page === 'wallets' && <WalletsPage key={walletView?.n ?? 0} userId={user.id} openWallet={walletView?.wallet} quickAdd={quickAdd} confirm={confirm} onQuickAddHandled={() => { setQuickAdd(null); setConfirm(null) }} onWishlistSaved={() => { if (wishlistBack.page === 'dashboard') setDashTarget({ walletId: wishlistBack.walletId, n: ++nonce.current }); setPage(wishlistBack.page) }} />}
            {!inviteToken && page === 'wishlist' && <WishlistPage userId={user.id} onPrefill={(w, p) => { setQuickAdd(w); setConfirm(p); setWishlistBack({ page: 'wishlist' }); setPage('wallets') }} onOpenProfile={() => setPage('profile')} onAfford={(p) => { setAffordTarget({ ...p, n: ++nonce.current }); setPage('reports') }} />}
            {!inviteToken && page === 'reports' && <ReportsPage userId={user.id} afford={affordTarget ?? undefined} />}
            {!inviteToken && page === 'profile' && <ProfilePage userId={user.id} email={user.email} />}
          </main>
        </div>
      </div>
    </OfflineProvider>
  )
}

// Public pages (spec 17): plain pathname check, no router. Rendered before AuthProvider so they
// never depend on sign-in state; "back" is a full navigation back to the app, not app routing.
export function App() {
  const path = window.location.pathname
  const back = () => window.location.assign('/')
  if (path === '/privacy') return <PrivacyPolicyPage onBack={back} />
  if (path === '/terms') return <TermsOfServicePage onBack={back} />
  return (
    <AuthProvider>
      <Shell />
    </AuthProvider>
  )
}
