import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatMinor, type Minor } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { todayLocal } from '../transactions/transaction'
import { parseSettlement } from './split'
import { parseMinorStrict } from './splitForm'
import { ARCHIVED_TOGGLE_NOTE, LINK_NONE_NOTE, parseTransferAccounts, TRANSFER_NOTE, TRANSFER_TOGGLE_LABEL } from './settlementTransfer'

export interface SettlePrefill {
  payer: string
  receiver: string
  amount: Minor
}

export interface SettleValues {
  payer: string
  receiver: string
  amount_minor: number
  date: string
  note: string | null
  /** A NEW transfer, when "Also move money between accounts" is on (spec 9.6). `id` is kept across retries of the same submit. Both accounts are of one wallet. */
  transfer?: { id: string; from_account_id: string; to_account_id: string }
  /** Or a transfer ALREADY RECORDED to link (spec 9.6); the settlement takes its date. Same id rule. */
  link?: { id: string; transfer_id: string }
}

export interface SettleAccount {
  id: string
  label: string
}

export interface SettleParty {
  id: string
  label: string
}

/** Another active wallet of the user, offered as the transfer's wallet (spec 9.6). */
export interface SettleWallet {
  id: string
  label: string
}

/** A transfer that can be linked, already filtered (spec 9.6), with a ready label (date, accounts, note). */
export interface LinkOption {
  id: string
  label: string
}

/** Loaders for the transfer's wallet, given only when the dialog may offer it. Each throws a user-safe message. */
export interface SettleLoaders {
  /** The accounts of another wallet of the user. */
  accounts: (walletId: string) => Promise<SettleAccount[]>
  /** The transfers of `walletId` ('' = this wallet) that can be linked for exactly `amount`. */
  linkable: (walletId: string, amount: number) => Promise<LinkOption[]>
}

/**
 * Settle up (spec 9.6): records that `payer` paid `receiver` outside the wallet's accounts. Prefilled from a suggested payment; the amount and
 * date can change (a larger amount turns the balance around). `parties`: who can be picked. A member who is neither side must be the owner:
 * that is checked here for the message, and by the database for real. `accounts`: this wallet's accounts for the optional transfer;
 * `wallets`: the user's OTHER active wallets that may hold the transfer instead; `load`: reads another wallet's accounts and the transfers that
 * can be linked. Without accounts and wallets there is no transfer option. `archived`: the option is not offered (it is a transaction write, spec 9.6).
 * `save` throws a SplitError with a user-safe message, shown in the dialog.
 */
export function SettleDialog({ open, onClose, prefill, parties, userId, isOwner, save, accounts, archived = false, wallets, load }: {
  open: boolean
  onClose: () => void
  prefill: SettlePrefill | null
  parties: readonly SettleParty[]
  userId: string
  isOwner: boolean
  save: (v: SettleValues) => Promise<void>
  accounts?: readonly SettleAccount[]
  archived?: boolean
  wallets?: readonly SettleWallet[]
  load?: SettleLoaders
}) {
  return (
    <Dialog open={open} onClose={onClose} sheet title="Settle up">
      {open && <SettleForm key={prefill ? `${prefill.payer}:${prefill.receiver}:${prefill.amount}` : 'new'} prefill={prefill} parties={parties} userId={userId} isOwner={isOwner} save={save} accounts={accounts} archived={archived} wallets={wallets} load={load} onDone={onClose} />}
    </Dialog>
  )
}

const THIS = '' // the settlement's own wallet in the Wallet picker

function SettleForm({ prefill, parties, userId, isOwner, save, accounts, archived, wallets, load, onDone }: { prefill: SettlePrefill | null; parties: readonly SettleParty[]; userId: string; isOwner: boolean; save: (v: SettleValues) => Promise<void>; accounts?: readonly SettleAccount[]; archived: boolean; wallets?: readonly SettleWallet[]; load?: SettleLoaders; onDone: () => void }) {
  const settlementId = useRef(crypto.randomUUID()) // one id per opening of the form: a retry after a lost response records nothing twice
  const [withTransfer, setWithTransfer] = useState(false)
  const [transferWallet, setTransferWallet] = useState(THIS)
  const [mode, setMode] = useState<'new' | 'link'>('new')
  const [otherAccounts, setOtherAccounts] = useState<{ wallet: string; list: readonly SettleAccount[] } | null>(null)
  const [linkable, setLinkable] = useState<{ key: string; list: readonly LinkOption[] } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [linkId, setLinkId] = useState('')
  const [fromAccount, setFromAccount] = useState('')
  const [toAccount, setToAccount] = useState('')
  const [payer, setPayer] = useState(prefill?.payer ?? userId)
  const [receiver, setReceiver] = useState(prefill?.receiver ?? '')
  const [amount, setAmount] = useState(prefill ? formatMinor(prefill.amount) : '')
  const [date, setDate] = useState(todayLocal())
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const options = parties.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)
  const otherWallets = load ? (wallets ?? []) : []
  const offered = !archived && (!!accounts || otherWallets.length > 0)
  const linking = withTransfer && mode === 'link' && !!load
  const parsedAmount = parseMinorStrict(amount)
  const amountMinor = parsedAmount !== null && parsedAmount > 0 ? parsedAmount : null
  const linkKey = `${transferWallet}:${amountMinor ?? ''}`

  // Another wallet's accounts, loaded when it is picked.
  useEffect(() => {
    if (!withTransfer || transferWallet === THIS || !load || otherAccounts?.wallet === transferWallet) return
    let live = true
    load.accounts(transferWallet).then((list) => live && setOtherAccounts({ wallet: transferWallet, list }), (e: unknown) => live && setLoadError(e instanceof Error ? e.message : 'Could not load the accounts.'))
    return () => {
      live = false
    }
  }, [withTransfer, transferWallet, load, otherAccounts])
  // The transfers that can be linked, for the chosen wallet and exactly this amount.
  useEffect(() => {
    if (!linking || amountMinor === null || linkable?.key === linkKey) return
    let live = true
    load!.linkable(transferWallet, amountMinor).then((list) => live && setLinkable({ key: linkKey, list }), (e: unknown) => live && setLoadError(e instanceof Error ? e.message : 'Could not load the transfers.'))
    return () => {
      live = false
    }
  }, [linking, amountMinor, linkKey, transferWallet, load, linkable])

  const walletAccounts = transferWallet === THIS ? (accounts ?? []) : otherAccounts?.wallet === transferWallet ? otherAccounts.list : null
  const linkList = linkable?.key === linkKey ? linkable.list : null
  const pickWallet = (id: string) => {
    setTransferWallet(id)
    setFromAccount('')
    setToAccount('')
    setLinkId('')
    setLoadError(null)
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseSettlement({ payer, receiver, amount, date: linking ? todayLocal() : date, note })
    if (!parsed.ok) return setError(parsed.error)
    if (!isOwner && parsed.value.payer !== userId && parsed.value.receiver !== userId) return setError('You can only record a settlement you pay or receive. The wallet owner can record one between two other people.')
    if (withTransfer && !linking) {
      const t = parseTransferAccounts(fromAccount, toAccount)
      if (!t.ok) return setError(t.error)
    }
    if (linking && !linkList?.some((o) => o.id === linkId)) return setError('Choose the transfer to link.')
    setBusy(true)
    setError(null)
    try {
      await save(linking ? { ...parsed.value, link: { id: settlementId.current, transfer_id: linkId } } : withTransfer ? { ...parsed.value, transfer: { id: settlementId.current, from_account_id: fromAccount, to_account_id: toAccount } } : parsed.value)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <p className="note">{withTransfer ? TRANSFER_NOTE : "Records that money changed hands outside this wallet's accounts. It changes only the two people's balances: no account, budget or report moves."}</p>
      <Field label="Who pays">
        <select value={payer} onChange={(e) => setPayer(e.target.value)} disabled={busy}>
          <option value="">Choose…</option>
          {options}
        </select>
      </Field>
      <Field label="Who receives">
        <select value={receiver} onChange={(e) => setReceiver(e.target.value)} disabled={busy}>
          <option value="">Choose…</option>
          {options}
        </select>
      </Field>
      <Field label="Amount (₱)"><input className="amount-input" inputMode="decimal" enterKeyHint="done" value={amount} placeholder="0.00" onChange={(e) => setAmount(e.target.value)} disabled={busy} /></Field>
      {linking ? <p className="note">The settlement takes the linked transfer&apos;s date.</p> : <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} /></Field>}
      <Field label="Note (optional)"><input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} disabled={busy} /></Field>
      {offered && (
        <>
          <label className="check">
            <input type="checkbox" checked={withTransfer} disabled={busy} onChange={(e) => setWithTransfer(e.target.checked)} />
            <span>{TRANSFER_TOGGLE_LABEL}</span>
          </label>
          {withTransfer && (
            <>
              {otherWallets.length > 0 && (
                <Field label="Wallet">
                  <select value={transferWallet} onChange={(e) => pickWallet(e.target.value)} disabled={busy}>
                    <option value={THIS}>This wallet</option>
                    {otherWallets.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
                  </select>
                </Field>
              )}
              {load && (
                <Field label="Transfer">
                  <select value={mode} onChange={(e) => { setMode(e.target.value as 'new' | 'link'); setLinkId('') }} disabled={busy}>
                    <option value="new">New transfer</option>
                    <option value="link">Already recorded</option>
                  </select>
                </Field>
              )}
              {transferWallet !== THIS && <p className="note">The transfer is recorded in that wallet and follows its rules. Members of only one of the two wallets don&apos;t see the other wallet&apos;s accounts.</p>}
              {loadError && <p role="alert" className="error">{loadError}</p>}
              {linking ? (
                amountMinor === null ? <p className="note">Enter the amount to see the transfers that match it.</p>
                  : !linkList ? <p className="note">Loading transfers…</p>
                  : linkList.length === 0 ? <p className="note">{LINK_NONE_NOTE}</p>
                  : (
                    <Field label="Transfer to link">
                      <select value={linkId} onChange={(e) => setLinkId(e.target.value)} disabled={busy}>
                        <option value="">Choose…</option>
                        {linkList.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                      </select>
                    </Field>
                  )
              ) : !walletAccounts ? <p className="note">Loading accounts…</p> : (
                <>
                  <Field label="From account">
                    <select value={fromAccount} onChange={(e) => setFromAccount(e.target.value)} disabled={busy}>
                      <option value="">Choose…</option>
                      {walletAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                    </select>
                  </Field>
                  <Field label="To account">
                    <select value={toAccount} onChange={(e) => setToAccount(e.target.value)} disabled={busy}>
                      <option value="">Choose…</option>
                      {walletAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                    </select>
                  </Field>
                </>
              )}
            </>
          )}
        </>
      )}
      {(accounts || otherWallets.length > 0) && archived && <p className="note">{ARCHIVED_TOGGLE_NOTE}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record settlement'}</Button>
      </div>
    </form>
  )
}
