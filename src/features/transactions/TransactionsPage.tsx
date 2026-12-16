import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { formatMinor, formatPeso, type Participant, type SplitExpense } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { isCreditType, type Account } from '../accounts/account'
import { createAccountService } from '../accounts/accountService'
import { activeCategories, colorOf, type Category, type CategoryColor } from '../categories/category'
import { CategoryPicker } from '../categories/CategoryPicker'
import { Swatch } from '../categories/Swatch'
import { createCategoryService } from '../categories/categoryService'
import { readThrough, walletKey, type ReadResult } from '../offline/db/cache'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import { countedPending, localBalances, mergeLocal, reconcile, type LocalTransaction } from '../offline/outbox/projection'
import { describeSync, staleNote } from '../offline/syncLabels'
import { confirmPayer, recurringMarker, withLink } from '../recurring/recurring'
import { templateSplitState } from '../recurring/recurringSplit'
import { ConvertToPlanDialog } from '../installments/ConvertToPlanDialog'
import { InstallmentFields } from '../installments/InstallmentFields'
import { feeSplitPreview, feeSplitState } from '../installments/installmentSplit'
import { createInstallmentService } from '../installments/installmentService'
import { canConvertToPlan, defaultFirstPayment, emptyPlanForm, installmentLinkError, installmentMarker, extraDeleteEffect, installmentPrefillNote, isInstallmentPrefill, planOfExtra, NEEDS_CONNECTION as INSTALLMENTS_NEED_CONNECTION, parsePlanForm, previewText, withInstallmentLink, type InstallmentPlan, type PlanFormInput } from '../installments/installments'
import { isRecurringPrefill, isWishlistPrefill, linkedTransferError, prefillNote, prefillTitle, wishlistMarker, withWishlistLink, type QuickPrefill } from '../wishlist/wishlist'
import { createWishlistService } from '../wishlist/wishlistService'
import { interestLinkError, interestMarker, interestPrefillNote, isInterestLocked, isInterestPrefill, withInterestLink } from '../cards/cards'
import { capMessage, fundMarker, fundPrefillNote, fundSpendError, isFundLocked, isFundPrefill, withFundLink } from '../reserved/reserved'
import { createReservedFundService } from '../reserved/reservedFundService'
import { participantLabel } from '../wallets/membership'
import { useMemberLabelsOf } from '../wallets/memberLabelsOf'
import { useWalletMembers } from '../wallets/membersSnapshot'
import { partyLabeler, projectSplits, memberName, splitsTyped } from '../split/split'
import { rulePlanHint } from '../incomePlans/incomePlans'
import { useTransactionPlans } from '../incomePlans/useTransactionPlans'
import { createSplitService } from '../split/splitService'
import { linkMap, lockedNote, settlementPaidLine, type SettlementLink } from '../split/settlementTransfer'
import { SplitSection } from '../split/SplitSection'
import { buildSplit, initialSplitState, parseMinorStrict, type SplitFormState } from '../split/splitForm'
import { isArchived, type Wallet } from '../wallets/wallet'
import { canDeleteLeg, canEditLeg, infoMap, isLeg, legLabel, lockedLegNote, NEEDS_CONNECTION as WALLET_TRANSFER_NEEDS_CONNECTION, OFFLINE_SAVE as WALLET_TRANSFER_OFFLINE_SAVE, OFFLINE_ACTION as WALLET_TRANSFER_OFFLINE_ACTION, recordError, type WalletTransferInfo } from '../walletTransfers/walletTransfer'
import { createWalletTransferService } from '../walletTransfers/walletTransferService'
import { DeleteWalletTransferDialog, EditWalletTransferDialog } from '../walletTransfers/WalletTransferDialogs'
import { canManage, categoryAfterTypeChange, categoryKindError, editableCategoryId, formatDay, parseTransaction, hasFormerPayer, isPayment, resolvePayer, todayLocal, type NewTransaction, type TransactionRow } from './transaction'
import { ANONYMIZED_PAYER, applyFilters, categoryFilterOptions, EMPTY_FILTERS, hasFilters, TYPE_LABEL, type TxFilters } from './transactionFilter'
import { createTransactionService, TransactionConflictError } from './transactionService'
import { defaultStorage, readLastAccount, writeLastAccount } from './lastUsed'
import { recentCategories } from './recentCategories'
import { useSpeech } from './useSpeech'
import { parseVoice } from './voiceEntry'
import { Badge } from '../../ui/Badge'
import { eventLinks, eventRows, useEventData } from '../events/eventData'
import { adjustmentState, choiceBase, choiceHint, choiceOps, choicePayload, currentChoice, dateEventFor, effectiveChoice, finishEventChoice, nowEventOf, showEventChoice, type EventChoice } from '../events/eventChoice'
import { EventChoiceField } from '../events/EventChoiceField'
import { eventTags, type EventTx } from '../events/events'
import { MSG as RECEIPT_MSG, deleteNote as receiptDeleteNote } from '../receipts/receipts'
import { ReceiptsPanel } from '../receipts/ReceiptsPanel'
import { PickReceipts } from '../receipts/PickReceipts'
import { addOutcomeNotice, deviceDeleteNote, deviceReceiptsLine, uploadPicked, type PickedReceipt } from '../receipts/pendingReceipts'
import { QueuedReceiptsPanel } from '../receipts/QueuedReceiptsPanel'
import type { QueuedReceiptView } from '../offline/receipts/receiptQueue'
import { useReceipts } from '../receipts/useReceipts'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'

/** A native checkbox group: any number of values, combined with OR by the filter. */
function CheckGroup({ legend, options, selected, onChange }: { legend: string; options: { value: string; label: string; color?: CategoryColor | null; swatch?: boolean }[]; selected: string[]; onChange: (v: string[]) => void }) {
  if (options.length === 0) return null
  return (
    <fieldset className="filter-group">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="check">
          <input type="checkbox" checked={selected.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value))} />
          {o.swatch && <Swatch color={o.color} />}
          {o.label}
        </label>
      ))}
    </fieldset>
  )
}

const SAVED = 'Saved'
const NO_RECEIPTS: readonly QueuedReceiptView[] = Object.freeze([])
/** `wishlist`: item names of this wallet, to label linked transactions. Absent in a snapshot saved before the Wishlist existed. */
/** `plans`: the wallet's installment plans, to label linked transactions and offer "Pay in installments". Absent in a snapshot saved before installments existed. */
/** `funds`: fund names of the wallet, to label expenses spent from a fund. Absent in a snapshot saved before reserved funds existed. */
/** `splits`: the wallet's split expenses (spec 9.6), to mark them and to edit a split. Absent in a snapshot saved before Split mode: a split is then unknown, never "not split". */
type TxSnapshot = { list: TransactionRow[]; accs: Account[]; cats: Category[]; wishlist?: Record<string, string>; plans?: InstallmentPlan[]; funds?: Record<string, string>; splits?: SplitExpense[]; settlementLinks?: SettlementLink[]; walletTransfers?: WalletTransferInfo[] }
// paidByUserId '' = the signed-in user. A new entry keeps the last type and account (see lastUsed.ts); amount, note, category and destination start empty and the date is today.
const blank = (type = 'expense', accountId = '') => ({ type, accountId, destinationAccountId: '', categoryId: '', amount: '', date: todayLocal(), note: '', paidByUserId: '', keepFormer: false })

export function TransactionsPage({ wallet, userId, voice = false, onVoiceHandled, quickAdd = false, confirm = null, onQuickAddHandled, onWishlistSaved, wallets = [] }: { wallet: Wallet; userId: string; /** All of the user's wallets: names a settlement's wallet in the transfer's list. */ wallets?: readonly Wallet[]; voice?: boolean; onVoiceHandled?: () => void; quickAdd?: boolean; confirm?: QuickPrefill | null; onQuickAddHandled?: () => void; onWishlistSaved?: () => void }) {
  const txService = useMemo(() => (supabase ? createTransactionService(supabase) : null), [])
  const walletTransferService = useMemo(() => (supabase ? createWalletTransferService(supabase) : null), [])
  const archived = isArchived(wallet) // read-only for everyone (UX only; the server refuses the writes with MW002)
  const { online, items, syncedTick, cache, saveTransaction, editTransaction, deleteTransaction, discardItem, setEventChoice: sendEventChoice, queuedReceipts = NO_RECEIPTS, receiptsAvailable = false, keepReceipts, retryReceipt, discardReceipt } = useOffline()
  useWatchWallet(wallet.id)
  const seq = useRef(0) // newest load wins
  const [stale, setStale] = useState(false) // showing the last saved snapshot because the server is unreachable
  const [checking, setChecking] = useState(false) // ...and a background refresh is under way
  const tick0 = useRef(syncedTick) // the first load may show the snapshot while revalidating; reloads after a sync may not
  const [notice, setNotice] = useState<string | null>(null)
  const [txs, setTxs] = useState<TransactionRow[] | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [wishlistNames, setWishlistNames] = useState<Record<string, string> | undefined>(undefined)
  const [plans, setPlans] = useState<InstallmentPlan[] | undefined>(undefined)
  const [fundNames, setFundNames] = useState<Record<string, string> | undefined>(undefined)
  const [txSplits, setTxSplits] = useState<SplitExpense[] | undefined>(undefined)
  const [eventChoice, setEventChoice] = useState<EventChoice | null>(null) // the form's Event choice (spec 12.2); null = untouched: starts from the expense's current state
  const [walletTransfers, setWalletTransfers] = useState<WalletTransferInfo[] | undefined>(undefined) // the sides of transfers to another wallet (spec 10.1): what this viewer may know about the other side; unknown (old snapshot, load failed) = generic wording
  const [toWalletId, setToWalletId] = useState('') // the form's To wallet (spec 10.1): '' = this wallet
  const [otherAccounts, setOtherAccounts] = useState<Account[] | null>(null) // the chosen other wallet's accounts; null = not loaded
  const [otherError, setOtherError] = useState<string | null>(null)
  const [linkId, setLinkId] = useState(() => crypto.randomUUID()) // one per form opening: a retry after a lost response finds the pair
  const [editLeg, setEditLeg] = useState<TransactionRow | null>(null)
  const [deleteLeg, setDeleteLeg] = useState<TransactionRow | null>(null)
  const [settlementLinks, setSettlementLinks] = useState<SettlementLink[] | undefined>(undefined) // which transfers belong to a settlement (spec 9.6); unknown (old snapshot, load failed) = behave as before
  const [splitState, setSplitState] = useState<SplitFormState | null>(null) // null = untouched: the section shows its starting state, derived from the member list as it loads
  const [payInst, setPayInst] = useState(false) // the add form's "Pay in installments" switch (spec 9.5)
  const [instRaw, setInstRaw] = useState<PlanFormInput>(emptyPlanForm)
  const [instIds, setInstIds] = useState(() => ({ plan: crypto.randomUUID(), purchase: crypto.randomUUID(), fee: crypto.randomUUID() })) // one set per form opening: a retry after a lost response finds the plan
  const [convertTx, setConvertTx] = useState<TransactionRow | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [form, setForm] = useState(blank)
  const [editing, setEditing] = useState<TransactionRow | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [filters, setFilters] = useState<TxFilters>(EMPTY_FILTERS) // local only: not persisted, reset on wallet change and reload
  const [filterWallet, setFilterWallet] = useState(wallet.id)
  if (filterWallet !== wallet.id) {
    setFilterWallet(wallet.id)
    setFilters(EMPTY_FILTERS)
  }
  const [formOpen, setFormOpen] = useState(false) // dialog visibility only; the form state above stays on this page
  const [link, setLink] = useState<QuickPrefill | null>(null) // set while the form confirms a recurring occurrence (spec 9.3) or funds / withdraws / buys a wishlist item (spec 9.4): the transaction is created with its link
  const [formError, setFormError] = useState<string | null>(null)
  const amountRef = useRef<HTMLInputElement>(null) // focused when the add form opens
  const lastType = useRef('expense') // the type of the last saved new transaction, kept for the next open
  const isOwner = wallet.role === 'owner' // UX only; RLS enforces it

  const itemsRef = useRef(items)
  const expectedRef = useRef<Map<string, number> | null>(null) // balances we displayed with pending items included
  useEffect(() => {
    itemsRef.current = items
  }, [items])

  useEffect(() => {
    if (notice !== SAVED) return
    const t = setTimeout(() => setNotice((n) => (n === SAVED ? null : n)), 3000)
    return () => clearTimeout(t)
  }, [notice])

  const load = useCallback(
    (initial = false) => {
      const n = ++seq.current
      const apply = ({ data, stale, revalidating }: ReadResult<TxSnapshot>) => {
        if (n !== seq.current) return
        // Server aggregate is authoritative once synced; a mismatch with what we showed is logged, not "fixed".
        if (!stale && expectedRef.current && countedPending(data.list, itemsRef.current, wallet.id).length === 0) {
          const diff = reconcile(expectedRef.current, data.accs)
          if (diff.length) console.warn('[offline] balance reconciliation mismatch (server value kept)', diff)
          expectedRef.current = null
        }
        setTxs(data.list)
        setAccounts(data.accs)
        setCategories(data.cats)
        setWishlistNames(data.wishlist)
        setPlans(data.plans)
        setFundNames(data.funds)
        setTxSplits(data.splits && splitsTyped(data.splits) ? data.splits : undefined) // saved before split incomes (no type): unknown, never "not split"
        setSettlementLinks(data.settlementLinks)
        setWalletTransfers(data.walletTransfers)
        setStale(stale)
        setChecking(!!revalidating)
        setLoadError(null)
      }
      return txService &&
      readThrough<TxSnapshot>(cache, walletKey(userId, wallet.id), async () => {
        const [list, accs, cats, wishlist, planList, funds, splits, settlementLinks, walletTransfers] = await Promise.all([
          txService.list(wallet.id),
          createAccountService(supabase!).list(wallet.id),
          createCategoryService(supabase!).list(wallet.id),
          createWishlistService(supabase!).names(wallet.id).catch(() => undefined), // only labels: never fails the list
          createInstallmentService(supabase!).list(wallet.id).catch(() => undefined), // labels and the convert action only
          createReservedFundService(supabase!).names(wallet.id).catch(() => undefined), // only labels: never fails the list
          createSplitService(supabase!).expenses(wallet.id).catch(() => undefined), // unknown splits are never shown as "not split"
          (async () => createSplitService(supabase!).transferLinks(wallet.id))().catch(() => undefined), // only labels and the lock note: never fails the list (unknown = behave as before)
          createWalletTransferService(supabase!).info(wallet.id).catch(() => undefined), // only labels and the edit rights: never fails the list
        ])
        return { list, accs, cats, wishlist, plans: planList, funds, splits, settlementLinks, walletTransfers }
      }, initial ? apply : undefined).then(
        apply,
        (e: Error) => n === seq.current && setLoadError(e.message),
      )
    },
    [txService, wallet.id, userId, cache],
  )

  useEffect(() => {
    void load(syncedTick === tick0.current)
  }, [load, syncedTick]) // syncedTick: a queued transaction just synced, so refresh server balances

  // Local view = server baseline + unsynced items (domain accountBalance replays only the pending rows).
  const shown = useMemo(() => (txs ? mergeLocal(txs, items, wallet.id) : null), [txs, items, wallet.id])
  const localAccounts = useMemo(() => (txs ? localBalances(accounts, txs, items, wallet.id) : accounts), [accounts, txs, items, wallet.id])
  useEffect(() => {
    expectedRef.current = txs && countedPending(txs, items, wallet.id).length ? new Map(localAccounts.map((a) => [a.id, a.currentBalanceMinor])) : null
  }, [localAccounts, txs, items, wallet.id])

  // Current members of this wallet (null until loaded, or offline): the only source of names. Someone not in it is a former member.
  // A member list saved on this device (offline) is used only for the Split section; names elsewhere stay "Another member" until the server answers.
  const { members, labels: memberLabelMap, fromSnapshot } = useWalletMembers(wallet.id, userId, syncedTick)
  // Receipts (spec 9.7): online only; null counts = unknown, so no receipt UI. Each load also cleans up receipts of deleted transactions.
  const receipts = useReceipts(wallet.id, online, syncedTick)
  const [receiptsFor, setReceiptsFor] = useState<TransactionRow | null>(null)
  // Receipts picked in the add form (spec 9.7.1): in memory only, uploaded after an online save, cleared after a save or a dismissed confirmation.
  const [picked, setPicked] = useState<PickedReceipt[]>([])
  // Files still being prepared: Save waits (disabled). A clear bumps the key, so late files are dropped instead of joining the next transaction.
  const [preparingReceipts, setPreparingReceipts] = useState(false)
  const [receiptReset, setReceiptReset] = useState(0)
  const clearPicked = () => {
    setPicked([])
    setReceiptReset((n) => n + 1)
  }
  const [uploadingReceipts, setUploadingReceipts] = useState(false)
  const labels = fromSnapshot ? null : memberLabelMap
  const settlementWalletIds = useMemo(() => (settlementLinks ?? []).flatMap((l) => (l.other_wallet && l.settlement_wallet_id ? [l.settlement_wallet_id] : [])), [settlementLinks])
  const settlementWalletLabels = useMemberLabelsOf(settlementWalletIds, userId, syncedTick)
  const people = useMemo<Participant[] | null>(() => (members ? members.map((m) => ({ id: m.userId, name: memberName(m) })) : null), [members])
  // Event: Trip (spec 12.2): which event each expense counts toward, from the events snapshot (nothing is written to a transaction).
  const { data: eventData, serverAdjustments, reload: reloadEvents } = useEventData(wallet.id, userId)
  const eventTagById = useMemo(
    () => (eventData && shown && eventData.events.length > 0 ? eventTags(eventData.events, eventData.adjustments, shown as unknown as EventTx[], eventData.categories) : new Map<string, { name: string; added: boolean }>()),
    [eventData, shown],
  )
  const splitById = useMemo(() => new Map(projectSplits(txSplits ?? [], txs ?? [], items, wallet.id).expenses.map((x) => [x.id, x])), [txSplits, txs, items, wallet.id])
  const splitsKnown = txSplits !== undefined
  const planUi = useTransactionPlans({ wallet, userId, categories, fundNames, accounts: localAccounts, onNotice: setNotice }) // income plans (spec 12.4): marker, Plan this income, Edit plan, Remove plan

  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  const categoryName = (id: string | null) => (id ? (categories.find((c) => c.id === id)?.name ?? 'Unknown category') : '—')
  // Search and filters run over `shown` (server rows + pending offline rows), before the day grouping below. Names are the ones displayed:
  // offline, a payer other than "You" is "Another member", and that is what a search matches.
  const lookup = {
    accountName,
    categoryName: (id: string) => categoryName(id),
    parentCategoryName: (id: string) => {
      const parent = categories.find((c) => c.id === id)?.parentId
      return parent ? (categories.find((c) => c.id === parent)?.name ?? null) : null
    },
    parentCategoryId: (id: string) => categories.find((c) => c.id === id)?.parentId ?? null,
    payerLabel: (id: string | null) => participantLabel(id, userId, labels),
  }
  const filtered = shown ? applyFilters(shown, filters, lookup) : null // cheap enough to run per render
  const filtersOn = hasFilters(filters)
  const patch = (p: Partial<TxFilters>) => setFilters({ ...filters, ...p })
  const typeOptions = Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))
  const accountOptionsF = accounts.map((a) => ({ value: a.id, label: a.name }))
  const categoryOptionsF = categoryFilterOptions(categories) // labelled by kind when both kinds exist (the same name can be in both)
  const payerOptions = (() => {
    const seen = [...new Set([userId, ...(labels?.keys() ?? []), ...(shown ?? []).map((t) => t.paid_by_user_id).filter((x): x is string => !!x)])]
    // Anonymized income/expense rows (payer null) get one shared option, labelled and numbered like any other Former member.
    if ((shown ?? []).some(hasFormerPayer)) seen.push(ANONYMIZED_PAYER)
    const labelOf = (id: string) => (id === ANONYMIZED_PAYER ? participantLabel(null, userId, labels) : participantLabel(id, userId, labels))
    let former = 0
    const formerCount = seen.filter((id) => labelOf(id) === 'Former member').length
    return seen.map((id) => {
      const label = labelOf(id)
      return { value: id, label: label === 'Former member' && formerCount > 1 ? `Former member ${++former}` : label }
    })
  })()
  const set = (k: keyof ReturnType<typeof blank>) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })

  // Who Paid / Received by: current members only (the server enforces it). An edited row whose payer has since left keeps
  // that value as "Former member" so saving does not silently reassign it; offline (no member list) only "You" is offered.
  // An anonymized payer (null) is kept as "Former member (unchanged)" until a member is explicitly chosen; it is never reassigned to the editor.
  // (keepFormer lives in the form state, set by startEdit; the helper is memoized because the React compiler lint rejects a bare call here.)
  const keepFormer = form.keepFormer
  // Confirming a recurring occurrence: the rule's payer is the default while still a current member, else the person confirming.
  const defaultPayer = useMemo(() => (link && isRecurringPrefill(link) ? confirmPayer(link.rulePayer, labels ? new Set(labels.keys()) : null) : '') || userId, [link, labels, userId])
  const payerId = useMemo(() => resolvePayer(keepFormer, form.paidByUserId, defaultPayer), [keepFormer, form.paidByUserId, defaultPayer])
  const payerIds = [...new Set([userId, ...(labels?.keys() ?? []), payerId])].filter(Boolean)

  // Voice entry: only PREFILLS the form; the user reviews and presses Add. English or Tagalog (the parser understands both; lang is the recognizer's).
  const [lang, setLang] = useState('en-PH')
  const [heard, setHeard] = useState<string | null>(null)
  const onHeard = useCallback(
    (text: string) => {
      setHeard(text)
      const fill = parseVoice(text, accounts, activeCategories(categories)) // an archived category is not a voice match (spec 11.2)
      setForm((f) => ({ ...f, ...fill, date: f.date }))
    },
    [accounts, categories],
  )
  const speech = useSpeech(onHeard)
  const voiceStarted = useRef(false)
  useEffect(() => {
    // Launched from the "Voice add" shortcut (?add=voice): open the form and try the mic once accounts are loaded.
    if (!voice || archived || voiceStarted.current || accounts.length === 0 || editing) return
    voiceStarted.current = true
    setFormOpen(true)
    if (speech.supported) speech.start(lang)
    onVoiceHandled?.()
  }, [voice, archived, accounts.length, editing, speech, lang, onVoiceHandled])

  const quickHandled = useRef(false)
  useEffect(() => {
    // Launched from the Dashboard's "+ Add transaction": open the empty add form once this wallet's data has loaded.
    if (!quickAdd || quickHandled.current || txs === null) return
    // A saved snapshot can predate this wallet's accounts: wait for the background refresh before deciding there are none.
    if (accounts.length === 0 && checking && !loadError) return
    quickHandled.current = true
    if (accounts.length > 0 && !editing && !archived) {
      if (confirm) openConfirm(confirm)
      else openAdd()
    }
    onQuickAddHandled?.()
  })

  // "Pay in installments" (spec 9.5): offered for a NEW expense on a Credit Card, and only while online (the plan and its purchase are one server call, never queued).
  const formAccount = accounts.find((a) => a.id === form.accountId)
  const instAvailable = !editing && !link && form.type === 'expense' && formAccount?.type === 'credit_card'
  const instOn = instAvailable && payInst && online
  const instEffective: PlanFormInput = { ...instRaw, feeCategoryId: instRaw.feeCategoryId || form.categoryId, firstDate: instRaw.firstDate || defaultFirstPayment(form.date, formAccount?.dueDay) }
  const planFor = (principal: number, note: string | null, paidBy: string | null) =>
    parsePlanForm(instEffective, { planId: instIds.plan, feeId: instIds.fee, accountId: form.accountId, principal, purchaseDate: form.date, existingPurchaseId: null, newPurchase: { id: instIds.purchase, categoryId: form.categoryId, date: form.date, note, paidBy } })
  const instTx = instOn ? parseTransaction({ ...form, paidByUserId: payerId }) : null
  const instPlan = instTx?.ok ? planFor(instTx.value.amount_minor, instTx.value.note, instTx.value.paid_by_user_id ?? null) : null
  const instPreview = instTx?.ok && instPlan?.ok ? previewText(instTx.value.amount_minor, instPlan.value.fee, instPlan.value.count, formatPeso) : null

  // Split (spec 9.6): only for an expense or an income, in a Split wallet or when editing one that already has a split. Changing the type drops the stored split: the form then starts from the new type's default (a new expense equal, anything else Not split). Of the linked entries a recurring confirmation (spec 9.3), Mark bought and Spend from fund show it (wishlist funding and installment payments are transfers); a new card purchase paid in installments shows it too (its fee follows the purchase).
  const existingSplit = editing && form.type === editing.type ? (splitById.get(editing.id) ?? null) : null
  const splitVisible = (form.type === 'expense' || form.type === 'income') && (!link || isRecurringPrefill(link) || isWishlistPrefill(link) || isFundPrefill(link) || isInterestPrefill(link)) && (wallet.mode === 'split' || !!existingSplit) && (!editing || splitsKnown)
  // Confirming a rule: the split starts from the rule's template against the current members (a participant who left is dropped, with a note).
  const templateStart = !editing && link && isRecurringPrefill(link) ? templateSplitState(link.splitTemplate, people) : null
  const splitEffective = splitState ?? templateStart?.state ?? initialSplitState({ defaultEqual: wallet.mode === 'split' && form.type === 'expense' && !editing && !(link && isRecurringPrefill(link)), existing: existingSplit, people })
  const amountMinor = parseMinorStrict(form.amount)
  const payerForSplit = payerId || null

  // Event choice (spec 12.2, 14): one call sent after the transaction reached the server, or queued after a queued transaction (see finishEventChoice).
  // `eventData.adjustments` include this device's waiting choices (the form starts from them); the base sent is the server's state.
  const eventKey = `${formOpen}|${editing?.id ?? ''}|${form.type}`
  const [eventKeySeen, setEventKeySeen] = useState(eventKey)
  if (eventKeySeen !== eventKey) { setEventKeySeen(eventKey); setEventChoice(null) } // a form opening, closing, another expense or a type change starts the choice again
  const evShown = !!eventData && showEventChoice({ type: form.type, role: wallet.role, userId, adjusters: eventData.adjusters, comparable: eventData.comparable, archived, eventsCount: eventData.events.length, installment: instOn })
  const evDate = eventData && evShown ? dateEventFor(eventData.events, { date: form.date, account_id: form.accountId, category_id: form.categoryId || null }, eventData.categories) : null
  const evStart: EventChoice = eventData && editing ? currentChoice(editing.id, eventData.adjustments, dateEventFor(eventData.events, editing, eventData.categories), eventData.events) : { kind: 'date' }
  const evChoice = effectiveChoice(eventChoice ?? evStart, evDate)
  const evNow = useMemo(() => (eventData && evShown && editing ? nowEventOf(editing.id, eventLinks(eventData, eventRows(eventData, items, wallet.id))) : null), [eventData, evShown, editing, items, wallet.id])

  // Receipts kept on this device for queued transactions of this wallet (spec 9.7.2): a row line, a delete note and the Not uploaded panel.
  const deviceCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of queuedReceipts) if (r.wallet_id === wallet.id) m.set(r.transaction_id, (m.get(r.transaction_id) ?? 0) + 1)
    return m
  }, [queuedReceipts, wallet.id])
  const waitingCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of queuedReceipts) if (r.wallet_id === wallet.id && r.status === 'WAITING') m.set(r.transaction_id, (m.get(r.transaction_id) ?? 0) + 1)
    return m
  }, [queuedReceipts, wallet.id])
  const failedReceipts = useMemo(() => queuedReceipts.filter((r) => r.wallet_id === wallet.id && r.status === 'FAILED'), [queuedReceipts, wallet.id])
  const createQueued = (txId: string) => items.some((i) => i.id === txId && i.op === 'CREATE')

  // Uploads the picked receipts to a transaction the server has, or keeps them on this device for a queued one (never throws),
  // and returns the notice that says how it went.
  async function uploadAndNotice(savedNotice: string, result: 'synced' | 'queued', txId: string, files: PickedReceipt[]): Promise<string> {
    let outcome: { added: number; firstError: string | null; kept?: number; keepError?: string | null } = { added: 0, firstError: null }
    if (result === 'queued') {
      const k = keepReceipts ? await keepReceipts(wallet.id, txId, files) : { kept: 0, error: null }
      outcome = { added: 0, firstError: null, kept: k.kept, keepError: k.error }
    }
    if (result === 'synced') {
      setUploadingReceipts(true)
      try {
        outcome = receipts.service ? await uploadPicked(receipts.service.add, txId, files) : { added: 0, firstError: 'Receipts are not available right now.' }
      } finally {
        setUploadingReceipts(false)
      }
      void receipts.reload()
    }
    return addOutcomeNotice({ savedNotice, result, picked: files.length, ...outcome })
  }

  async function save(ev: FormEvent) {
    ev.preventDefault()
    if (!editing && preparingReceipts) return setFormError('Wait until the receipts are ready, then save.') // Save is disabled meanwhile; Enter in a field still submits
    const parsed = parseTransaction({ ...form, paidByUserId: payerId })
    if (!parsed.ok) return setFormError(parsed.error)
    const kindError = categoryKindError(parsed.value.type, parsed.value.category_id ?? '', categories) // the server enforces it too
    if (kindError) return setFormError(kindError)
    if (toOther) return void saveWalletTransfer(parsed.value)
    if (instAvailable && payInst) {
      if (!online || !supabase) return setFormError(INSTALLMENTS_NEED_CONNECTION)
      const p = planFor(parsed.value.amount_minor, parsed.value.note, parsed.value.paid_by_user_id ?? null)
      if (!p.ok) return setFormError(p.error)
      let plan = p.value
      if (splitVisible) {
        // The purchase's split, and the fee's, which follows it (spec 9.5): both are checked here, and the server validates each again.
        const bp = buildSplit(splitEffective, parsed.value.amount_minor, payerForSplit, people ?? [], null)
        if (!bp.ok) return setFormError(bp.error)
        const bf = plan.fee > 0 ? buildSplit(feeSplitState(splitEffective), plan.fee, payerForSplit, people ?? [], null) : null
        if (bf && !bf.ok) return setFormError(bf.error)
        plan = { ...plan, purchaseSplit: bp.split, feeSplit: bf?.ok ? bf.split : null }
      }
      setBusy(true)
      setFormError(null)
      setNotice(null)
      try {
        const purchaseId = instIds.purchase // captured before the ids are renewed
        const toUpload = picked
        await createInstallmentService(supabase).create(plan) // purchase, fee and plan: all or nothing
        writeLastAccount(defaultStorage(), userId, wallet.id, parsed.value.account_id)
        lastType.current = parsed.value.type
        setForm(blank(parsed.value.type, parsed.value.account_id))
        setPayInst(false)
        setInstRaw(emptyPlanForm())
        setInstIds({ plan: crypto.randomUUID(), purchase: crypto.randomUUID(), fee: crypto.randomUUID() })
        clearPicked()
        const planNotice = 'Installment plan created. The purchase is on the card now and the payments are scheduled.'
        // Receipts go to the purchase, after the plan exists; a failed one never undoes the plan (spec 9.7.1).
        setNotice(toUpload.length ? await uploadAndNotice(planNotice, 'synced', purchaseId, toUpload) : planNotice)
        setFormOpen(false)
        await load()
      } catch (e) {
        setFormError(e instanceof Error ? e.message : 'Could not create the installment plan.')
      } finally {
        setBusy(false)
      }
      return
    }
    const wishlistLink = !editing && link && isWishlistPrefill(link) ? link : null
    const installmentLink = !editing && link && isInstallmentPrefill(link) ? link : null
    const fundLink = !editing && link && isFundPrefill(link) ? link : null
    const interestLink = !editing && link && isInterestPrefill(link) ? link : null
    // Mark bought on an item with a fund: the expense carries the fund link when it is on the fund's account. "Spend from fund" of such a fund also caps the amount.
    const itemFundId = wishlistLink?.reservedFundId && wishlistLink.mode === 'buy' && parsed.value.type === 'expense' && parsed.value.account_id === wishlistLink.fundAccountId ? wishlistLink.reservedFundId : null
    const linkError = wishlistLink ? linkedTransferError(wishlistLink, parsed.value) : installmentLink ? installmentLinkError(installmentLink, parsed.value) : fundLink ? fundSpendError(fundLink, parsed.value) : interestLink ? interestLinkError(interestLink, parsed.value) : null
    if (linkError) return setFormError(linkError)
    if (wishlistLink?.capMinor !== undefined) {
      if (!itemFundId) return setFormError(`Spending from "${wishlistLink.fundName ?? 'the fund'}" records an expense from the fund's account.`)
      if (parsed.value.amount_minor > wishlistLink.capMinor) return setFormError(capMessage('spend', wishlistLink.capMinor))
    }
    let value = parsed.value
    if (splitVisible) {
      const b = buildSplit(splitEffective, parsed.value.amount_minor, payerForSplit, people ?? [], existingSplit)
      if (!b.ok) return setFormError(b.error)
      if (editing) value = { ...value, split: b.split } // null removes it
      else if (b.split) value = { ...value, split: b.split }
    } else if (editing && !splitsKnown && editing.type !== 'transfer' && parsed.value.type === editing.type && parsed.value.amount_minor !== editing.amount_minor) {
      return setFormError(`This device doesn't have the ${editing.type}'s split details yet, so its amount can't change. Connect to the internet and try again.`)
    }
    setBusy(true)
    setFormError(null)
    setNotice(null)
    const newId = crypto.randomUUID()
    const evTxId = editing?.id ?? newId
    const evChanged = !!(evShown && eventData && eventChoice) && choiceOps(adjustmentState(evTxId, eventData.adjustments, eventData.events), evChoice, evDate?.id ?? null).length > 0
    const evBase = choiceBase(adjustmentState(evTxId, serverAdjustments ?? [], eventData?.events ?? []))
    const afterSave = async (result: 'synced' | 'queued', txId: string) => {
      const send = () => sendEventChoice(wallet.id, { transactionId: txId, payload: choicePayload(evChoice, evDate?.id ?? null), base: evBase }, result)
      const done = await finishEventChoice({ changed: evChanged, send, savedNotice: result === 'queued' ? 'Saved to device · Pending sync' : SAVED })
      if (done.reload) void reloadEvents()
      return done.notice
    }
    try {
      if (editing) {
        setNotice(await afterSave(await editTransaction(wallet.id, editing, value), editing.id))
        setForm(blank(lastType.current))
      } else {
        // Not an optimistic row: the server stays the source of truth and load() below reconciles. A queued item already shows via `shown`.
        const toUpload = picked
        const result = await saveTransaction(wallet.id, wishlistLink ? (itemFundId ? withFundLink(withWishlistLink(value, wishlistLink), itemFundId) : withWishlistLink(value, wishlistLink)) : fundLink ? withFundLink(value, fundLink.reservedFundId) : installmentLink ? withInstallmentLink(parsed.value, installmentLink) : interestLink ? withInterestLink(value, interestLink) : link && isRecurringPrefill(link) ? withLink(value, link) : value, newId)
        const savedNotice = await afterSave(result, newId)
        clearPicked()
        // Receipts: uploaded when the server has the transaction, otherwise kept on this device until it syncs (spec 9.7.1, 9.7.2).
        setNotice(toUpload.length ? await uploadAndNotice(savedNotice, result, newId, toUpload) : savedNotice)
        writeLastAccount(defaultStorage(), userId, wallet.id, parsed.value.account_id)
        if (!link) lastType.current = parsed.value.type
        setSplitState(null)
        setForm(blank(link ? lastType.current : parsed.value.type, parsed.value.account_id)) // keep type and account for the next one
        setLink(null)
        if (wishlistLink) onWishlistSaved?.() // back to the Wishlist tab, where Funded and the status already include this item
      }
      setEditing(null)
      setFormOpen(false)
      await load() // offline this falls back to the saved snapshot; the queued item is merged in by `shown`
    } catch (e) {
      if (e instanceof TransactionConflictError) {
        // The row changed under us. Close and reset the edit (an edit that lost `editing` but kept its dialog and values
        // would submit as a new transaction); the persistent notice explains, and Edit reopens on the latest version.
        cancelEdit()
        setNotice(e.message)
        void load()
      } else setFormError(e instanceof Error ? e.message : 'Could not save the transaction.')
    } finally {
      setBusy(false)
    }
  }

  // A transfer to another wallet (spec 10.1): one server call writes both sides and the link; needs a connection, never queued. The link id was made when the form opened, so a retry after a lost response records nothing twice.
  async function saveWalletTransfer(v: NewTransaction) {
    const missing = recordError(v.account_id, v.destination_account_id ?? '', toWalletId)
    if (missing) return setFormError(missing)
    if (!online || !supabase) return setFormError(WALLET_TRANSFER_OFFLINE_SAVE)
    setBusy(true)
    setFormError(null)
    setNotice(null)
    try {
      await createWalletTransferService(supabase).record({ id: linkId, from_account_id: v.account_id, to_account_id: v.destination_account_id!, amount_minor: v.amount_minor, date: v.date, note: v.note })
      writeLastAccount(defaultStorage(), userId, wallet.id, v.account_id)
      lastType.current = 'transfer'
      setLinkId(crypto.randomUUID())
      setNotice(`Transfer recorded in this wallet and ${otherWallets.find((w) => w.id === toWalletId)?.name ?? 'the other wallet'}.`)
      setForm(blank('transfer', v.account_id))
      setFormOpen(false)
      await load()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not record the transfer.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(t: TransactionRow) {
    setConfirmDelete(null)
    try {
      if ((await deleteTransaction(wallet.id, t)) === 'queued') setNotice('Deleted on this device · Pending sync')
      if (editing?.id === t.id) cancelEdit()
      await load()
      void receipts.reload()
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not delete the transaction.')
      if (e instanceof TransactionConflictError) void load()
    }
  }

  function openAdd() {
    setFormError(null)
    setSplitState(null)
    if (!editing) {
      // Pre-fill the remembered account only if this wallet still has it; the destination of a transfer is never pre-filled.
      const ids = accounts.map((a) => a.id)
      setForm((f) => (f.accountId && ids.includes(f.accountId) ? f : { ...f, accountId: readLastAccount(defaultStorage(), userId, wallet.id, ids) }))
    }
    setFormOpen(true)
  }

  // Confirm on the Dashboard: the add form pre-filled from the rule. The type is fixed; amount, date, account, category, payer and note can change.
  function openConfirm(c: QuickPrefill) {
    setEditing(null)
    setFormError(null)
    setLink(c)
    setSplitState(null)
    setForm({ type: c.type, accountId: c.accountId, destinationAccountId: c.destinationAccountId, categoryId: c.categoryId, amount: c.amount, date: c.date, note: c.note, paidByUserId: '', keepFormer: false })
    setFormOpen(true)
  }

  function startEdit(t: TransactionRow) {
    setLink(null)
    setSplitState(null)
    setEditing(t)
    setFormError(null)
    setFormOpen(true)
    setForm({ type: t.type, accountId: t.account_id, destinationAccountId: t.destination_account_id ?? '', categoryId: editableCategoryId(t, categories), amount: formatMinor(t.amount_minor), date: t.date, note: t.note ?? '', paidByUserId: t.paid_by_user_id ?? '', keepFormer: hasFormerPayer(t) })
  }
  function cancelEdit() {
    setLink(null)
    setSplitState(null)
    setEditing(null)
    setFormError(null)
    setForm(blank(lastType.current))
    setFormOpen(false)
  }
  // Closing the dialog cancels an edit (as Cancel did); a half-typed new transaction is kept, as the inline form kept it.
  function closeForm() {
    if (editing) cancelEdit()
    else if (link) {
      setLink(null) // a confirmation that was not saved leaves nothing behind: the next new transaction must not carry its link
      setSplitState(null)
      clearPicked()
      setForm(blank(lastType.current))
      setFormOpen(false)
    } else setFormOpen(false)
  }

  const recent = useMemo(() => recentCategories(shown ?? [], categories, form.type), [shown, categories, form.type])
  const transfer = form.type === 'transfer'
  // To wallet (spec 10.1): offered for a new plain transfer, only when the user has another active wallet of the same currency. Online only, never queued.
  const otherWallets = useMemo(() => wallets.filter((w) => w.id !== wallet.id && !isArchived(w) && w.currency === wallet.currency), [wallets, wallet.id, wallet.currency])
  const walletChoice = transfer && !editing && !link && !archived && otherWallets.length > 0
  const toOther = walletChoice && !!toWalletId && otherWallets.some((w) => w.id === toWalletId)
  const walletKeyNow = `${formOpen}|${form.type}|${wallet.id}|${editing?.id ?? ''}`
  const [walletKeySeen, setWalletKeySeen] = useState(walletKeyNow)
  if (walletKeySeen !== walletKeyNow) { setWalletKeySeen(walletKeyNow); setToWalletId(''); setOtherAccounts(null); setOtherError(null) } // a form opening, closing, another wallet or a type change starts again
  useEffect(() => {
    if (!toOther || !online || !supabase) return
    let cancelled = false
    createAccountService(supabase).list(toWalletId).then(
      (a) => { if (!cancelled) { setOtherAccounts(a); setOtherError(null) } },
      () => { if (!cancelled) { setOtherAccounts(null); setOtherError("Couldn't load that wallet's accounts. Try again.") } },
    )
    return () => { cancelled = true }
  }, [toOther, toWalletId, online])
  const fundLocked = !!editing && isFundLocked(editing) // type and account of an expense spent from a fund are locked (spec 12.3)
  const interestLocked = !!editing && isInterestLocked(editing) // and of an interest charge (spec 7.2)
  // The other side's account is left out so the same account cannot be picked twice.
  const accountOptions = (exclude: string) =>
    localAccounts.filter((a) => !transfer || a.id !== exclude).map((a) => (
      <option key={a.id} value={a.id}>{a.name} ({formatPeso(a.currentBalanceMinor)})</option>
    ))
  // Online: owner any, member own (the server enforces it). Offline: own transactions only, and the row needs its version
  // (a pending create has none yet). Owner edits of other members' transactions stay online-only.
  const offlineEditable = (t: LocalTransaction) => canManage(isOwner, t, userId) && (online || (t.created_by === userId && (t.version !== undefined || !!t.sync)))
  const syncEditable = (t: LocalTransaction) => !!t.sync && describeSync(t.sync, (items.find((i) => i.id === t.id)?.attempt_count ?? 0) > 0).editable
  const paidBy = (t: TransactionRow) => participantLabel(t.paid_by_user_id, userId, labels)

  // A transfer into a credit account reads as a Payment; it stays a transfer in every other respect (filters, figures, form).
  const creditIds = useMemo(() => new Set(accounts.filter((a) => isCreditType(a.type)).map((a) => a.id)), [accounts])
  const settleLinks = useMemo(() => linkMap(settlementLinks), [settlementLinks])
  // The interest expense the server recorded with a loan payment (spec 9.5), by payment id: deleting the payment deletes it too.
  const interestByPayment = useMemo(() => new Map((shown ?? []).filter((t) => t.interest_for_transaction_id).map((t) => [t.interest_for_transaction_id!, t])), [shown])
  const interestOf = (paymentId: string) => interestByPayment.get(paymentId)
  /** The effect of deleting an extra payment's transfer (spec 9.5, Loan safety), or null for any other transaction. UX only; the server decides. */
  const extraDelete = (txId: string) => {
    const plan = planOfExtra(plans, txId)
    return plan ? extraDeleteEffect(plan, txId, formatPeso) : null
  }
  const linkOf = (t: TransactionRow) => (t.type === 'transfer' ? settleLinks.get(t.id) : undefined)
  const legInfo = useMemo(() => infoMap(walletTransfers), [walletTransfers])
  // One side of a transfer to another wallet (spec 10.1): the label depends on what this viewer may know about the other wallet.
  const legOf = (t: TransactionRow) => (isLeg(t) ? legLabel(t, walletTransfers ? legInfo.get(t.id) : undefined, { accountName, creditIds, recorderName: (id) => participantLabel(id, userId, labels) }) : null)
  const typeLabel = (t: TransactionRow) => (legOf(t) ? legOf(t)!.kind : linkOf(t) ? 'Settlement' : isPayment(t, creditIds) ? 'Payment' : t.type === 'transfer' ? 'Transfer' : t.type === 'income' ? 'Income' : 'Expense')
  const typeSign = (t: TransactionRow) => (t.type === 'transfer' ? '↔' : t.type === 'income' ? '+' : '−')
  const typeTone = (t: TransactionRow) => (t.type === 'transfer' ? 'info' : t.type === 'income' ? 'good' : 'neutral')
  const typeIcon = (t: TransactionRow) => (t.type === 'transfer' ? '⇄' : t.type === 'income' ? '↓' : '↑')
  // Row text only rearranges what the row already showed: the note leads when there is one, else the category (or the transfer route).
  const route = (t: TransactionRow) => `${accountName(t.account_id)} → ${accountName(t.destination_account_id ?? '')}`
  const marker = (t: TransactionRow) => wishlistMarker(t, wishlistNames)
  const fundMark = (t: TransactionRow) => fundMarker(t, fundNames)
  const rowTitle = (t: TransactionRow) => t.note?.trim() || (legOf(t) ? legOf(t)!.text : t.type === 'transfer' ? (marker(t) ?? (linkOf(t) ? `Settlement · ${route(t)}` : isPayment(t, creditIds) ? `Payment · ${route(t)}` : route(t))) : t.type === 'income' && !t.category_id ? 'Income' : categoryName(t.category_id))
  // The swatch always sits beside the category's name: in the title when the title is the category, else in the meta line.
  const catOf = (t: TransactionRow) => (t.type !== 'transfer' && t.category_id ? categories.find((c) => c.id === t.category_id) : undefined)
  const catSwatch = (t: TransactionRow) => { const c = catOf(t); return c ? <Swatch color={colorOf(c, categories)} /> : null }
  const rowMeta = (t: TransactionRow): ReactNode =>
    legOf(t)
      ? (t.note?.trim() ? legOf(t)!.text : null) // the label leads the row when there is no note; with a note it moves here
      : t.type === 'transfer'
      ? linkOf(t) ? <>{route(t)} · {settlementPaidLine(linkOf(t)!, { userId, vLabels: labels, wLabels: settlementWalletLabels.get(linkOf(t)!.settlement_wallet_id ?? ''), walletName: wallets.find((w) => w.id === linkOf(t)!.settlement_wallet_id)?.name })}</> : t.note?.trim() || marker(t) ? route(t) : null
      : <>{accountName(t.account_id)}{t.category_id && t.note?.trim() ? <> · <span className="with-swatch">{catSwatch(t)}{categoryName(t.category_id)}</span></> : null} · {t.type === 'income' ? 'Received by' : 'Paid by'}: {paidBy(t)}</>
  // Presentation only: consecutive rows with the same date share a heading; order and content of `shown` are untouched.
  const days: { date: string; rows: LocalTransaction[] }[] = []
  for (const t of filtered ?? []) {
    const last = days[days.length - 1]
    if (last && last.date === t.date) last.rows.push(t)
    else days.push({ date: t.date, rows: [t] })
  }

  return (
    <>
      <PageHeader
        title="Transactions"
        level={2}
        actions={accounts.length > 0 && !archived ? <Button className="add-desktop" onClick={openAdd}>+ Add</Button> : undefined}
      />
      {accounts.length > 0 && !archived && <button type="button" className="fab" aria-label="Add transaction" onClick={openAdd}>+</button>}
      {loadError && <State kind="error">{loadError}</State>}
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {notice && <p role="status" className="note info">{notice}</p>}
      <QueuedReceiptsPanel receipts={failedReceipts} onRetry={retryReceipt ?? (() => {})} onDiscard={discardReceipt ?? (() => {})} />
      {!shown && !loadError && <State kind="loading">Loading transactions…</State>}
      {shown?.length === 0 && <State kind="empty" action={accounts.length > 0 && !archived ? <Button onClick={openAdd}>Add your first transaction</Button> : undefined}>No transactions yet.</State>}
      {shown && shown.length > 0 && (
        <div className="filters">
          <Field label="Search">
            <input type="search" value={filters.search} placeholder="Note, account, category, who paid, type" onChange={(e) => patch({ search: e.target.value })} />
          </Field>
          <details className="filter-panel">
            <summary>Filters{filtersOn && <Badge tone="info">On</Badge>}</summary>
            <div className="filter-body">
              <div className="filter-dates">
                <Field label="From"><input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => patch({ from: e.target.value })} /></Field>
                <Field label="To"><input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => patch({ to: e.target.value })} /></Field>
              </div>
              <CheckGroup legend="Type" options={typeOptions} selected={filters.types} onChange={(types) => patch({ types })} />
              <CheckGroup legend="Account" options={accountOptionsF} selected={filters.accountIds} onChange={(accountIds) => patch({ accountIds })} />
              <CheckGroup legend="Category" options={categoryOptionsF} selected={filters.categoryIds} onChange={(categoryIds) => patch({ categoryIds })} />
              <CheckGroup legend="Who paid / Received by" options={payerOptions} selected={filters.payerIds} onChange={(payerIds) => patch({ payerIds })} />
            </div>
          </details>
          {filtersOn && <div className="actions"><Button variant="ghost" onClick={() => setFilters(EMPTY_FILTERS)}>Clear filters</Button></div>}
        </div>
      )}
      {shown && shown.length > 0 && filtered?.length === 0 && <State kind="empty">No matching transactions</State>}
      {days.map((day, i) => (
        <section key={`${day.date}-${i}`} className="tx-day">
          <h3 className="tx-date"><time dateTime={day.date}>{formatDay(day.date)}</time></h3>
          <ul className="tx-list">
            {day.rows.map((t) => (
              <li key={t.id} className={`card tx tx-${t.type}${t.sync ? ' pending' : ''}`}>
                <div className="tx-top">
                  <span className="tx-icon" aria-hidden="true">{typeIcon(t)}</span>
                  <div className="tx-body">
                    <strong className="tx-title with-swatch">{!t.note?.trim() && catSwatch(t)}{rowTitle(t)}</strong>
                    {rowMeta(t) && <small className="tx-meta">{rowMeta(t)}</small>}
                    {splitById.get(t.id) && <SplitDetails split={splitById.get(t.id)!} labeler={partyLabeler([...splitById.get(t.id)!.shares.map((x) => x.user_id), splitById.get(t.id)!.payer], memberLabelMap && !fromSnapshot ? memberLabelMap : null)} />}
                    {waitingCounts.get(t.id) && <small className="tx-meta">{deviceReceiptsLine(waitingCounts.get(t.id)!, createQueued(t.id))}</small>}
                    {eventTagById.get(t.id) && <small className="tx-meta tx-event">Event: {eventTagById.get(t.id)!.name}{eventTagById.get(t.id)!.added ? ' (added)' : ''}</small>}
                    <span className="tx-badges"><Badge tone={typeTone(t)}>{typeLabel(t)}</Badge>{recurringMarker(t) && <Badge tone="pending">{recurringMarker(t)}</Badge>}{installmentMarker(t, plans, accounts) && <Badge tone="info">{installmentMarker(t, plans, accounts)}</Badge>}{marker(t) && <Badge tone="info">{marker(t)}</Badge>}{fundMark(t) && <Badge tone="info">{fundMark(t)}</Badge>}{interestMarker(t) && <Badge tone="info">{interestMarker(t)}</Badge>}{planUi.badge(t) && <Badge tone="info">{planUi.badge(t)}</Badge>}</span>
                  </div>
                  <strong className="tx-amount"><Money minor={t.amount_minor} prefix={typeSign(t)} /></strong>
                </div>
                {t.sync && (() => {
                  const q = items.find((i) => i.id === t.id)
                  const d = describeSync(t.sync, (q?.attempt_count ?? 0) > 0, q?.last_error)
                  return (
                    <>
                      <small role="status" className={d.tone === 'error' ? 'error' : d.tone === 'warn' ? 'warn' : undefined}>{d.text}</small>
                      {(t.sync === 'CONFLICT' || t.sync === 'BLOCKED') && (
                        <div className="actions">
                          <Button variant="secondary" onClick={() => void discardItem(t.id).then(() => load())}>{t.sync === 'CONFLICT' ? 'Keep server version' : 'Dismiss'}</Button>
                        </div>
                      )}
                    </>
                  )
                })()}
                {linkOf(t) && <small className="note">{lockedNote(linkOf(t)!)}</small>}
                {isLeg(t) && !t.sync && (
                  <>
                    {lockedLegNote(legInfo.get(t.id), archived) && <small className="note">{lockedLegNote(legInfo.get(t.id), archived)}</small>}
                    {!archived && (canEditLeg(legInfo.get(t.id)) || canDeleteLeg(legInfo.get(t.id))) && (
                      <div className="actions">
                        {canEditLeg(legInfo.get(t.id)) && <Button variant="secondary" disabled={!online} onClick={() => setEditLeg(t)}>Edit</Button>}
                        {canDeleteLeg(legInfo.get(t.id)) && <Button variant="ghost" className="text-danger" disabled={!online} onClick={() => setDeleteLeg(t)}>Delete</Button>}
                        {!online && <small className="field-hint">{WALLET_TRANSFER_OFFLINE_ACTION}</small>}
                      </div>
                    )}
                  </>
                )}
                {!t.sync && (receipts.counts?.get(t.id) ?? 0) > 0 && (
                  <div className="actions">
                    <Button variant="secondary" onClick={() => setReceiptsFor(t)}>Receipts · {receipts.counts!.get(t.id)}</Button>
                  </div>
                )}
                {!archived && !linkOf(t) && !isLeg(t) && (!t.sync || syncEditable(t)) && offlineEditable(t) && (
                  <div className="actions">
                    <Button variant="secondary" onClick={() => startEdit(t)}>Edit</Button>
                    {confirmDelete === t.id ? (
                      <>
                        {!extraDelete(t.id)?.blocked && <Button variant="danger" onClick={() => void remove(t)}>Confirm delete</Button>}
                        <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                        {receiptDeleteNote(receipts.counts?.get(t.id)) && <small role="status" className="field-hint">{receiptDeleteNote(receipts.counts?.get(t.id))}</small>}
                        {deviceDeleteNote(deviceCounts.get(t.id)) && <small role="status" className="field-hint">{deviceDeleteNote(deviceCounts.get(t.id))}</small>}
                      </>
                    ) : (
                      <Button variant="ghost" className="text-danger" onClick={() => setConfirmDelete(t.id)}>Delete</Button>
                    )}
                  </div>
                )}
                {confirmDelete === t.id && interestOf(t.id) && <small className="note" role="status">Its interest expense of {formatPeso(interestOf(t.id)!.amount_minor)} is deleted with it.</small>}
                {confirmDelete === t.id && extraDelete(t.id) && (extraDelete(t.id)!.blocked ? <small className="error" role="alert">{extraDelete(t.id)!.blocked}</small> : <small className="note" role="status">{extraDelete(t.id)!.text}</small>)}
                {planUi.actions(t) && <div className="actions">{planUi.actions(t)}</div>}
                {!archived && online && canConvertToPlan(t, plans, accounts) && (
                  <div className="actions">
                    <Button variant="secondary" onClick={() => setConvertTx(t)}>Pay in installments</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {planUi.dialogs}
      <ConvertToPlanDialog expense={convertTx} accounts={accounts} categories={categories} online={online} split={{ mode: wallet.mode, existing: splitsKnown ? (convertTx ? (splitById.get(convertTx.id) ?? null) : null) : undefined, people, labels: memberLabelMap, userId }} onClose={() => setConvertTx(null)} onDone={(m) => { setConvertTx(null); setNotice(m); void load() }} />
      {accounts.length === 0 ? (
        txs && <State kind="empty">Add an account first (owner), then record transactions here.</State>
      ) : (
        <Dialog open={formOpen} onClose={closeForm} dismissible={!busy} sheet initialFocusRef={editing ? undefined : amountRef} title={editing ? 'Edit transaction' : link && isFundPrefill(link) ? 'Spend from fund' : link && isWishlistPrefill(link) ? prefillTitle(link) : link && isInstallmentPrefill(link) ? 'Confirm installment payment' : link && isInterestPrefill(link) ? 'Confirm interest charge' : link ? 'Confirm recurring transaction' : transfer ? 'New transfer' : 'New transaction'}>
          <form onSubmit={(e) => void save(e)} noValidate>
            {!editing && !link && speech.supported && (
              <div className="actions">
                <Button variant="secondary" onClick={() => (speech.listening ? speech.stop() : speech.start(lang))} disabled={busy}>
                  {speech.listening ? '■ Stop' : '🎤 Speak'}
                </Button>
                <select aria-label="Voice language" value={lang} onChange={(e) => setLang(e.target.value)} disabled={busy || speech.listening}>
                  <option value="en-PH">English</option>
                  <option value="fil-PH">Tagalog</option>
                </select>
              </div>
            )}
            {speech.listening && <p role="status" className="note">Listening… e.g. “coffee 120 cash”</p>}
            {heard && !speech.listening && <p role="status" className="note">Heard: “{heard}” · check the fields below.</p>}
            {speech.error && <p role="alert" className="error">{speech.error}</p>}
            {link && isWishlistPrefill(link) && <p role="status" className="note">{prefillNote(link)}{link.reservedFundId && link.mode === 'buy' && <> {link.capMinor !== undefined ? `Spent from the fund "${link.fundName}".` : `If you pay from the fund's account, it is spent from the fund "${link.fundName}".`}</>}</p>}
            {link && isFundPrefill(link) && <p role="status" className="note">{fundPrefillNote(link)}</p>}
            {fundLocked && <p role="status" className="note">This expense was spent from a reserved fund, so its account and type can&apos;t change.</p>}
            {link && isInstallmentPrefill(link) && <p role="status" className="note">{installmentPrefillNote(link, formatPeso)}</p>}
            {link && isInterestPrefill(link) && <p role="status" className="note">{interestPrefillNote(link)}</p>}
            {interestLocked && <p role="status" className="note">This expense is an interest charge, so its account and type can&apos;t change.</p>}
            {link && isRecurringPrefill(link) && <p role="status" className="note">Confirming a recurring occurrence. Change the amount, date, account, category, who paid or the note if this one differs.</p>}
            {link && isRecurringPrefill(link) && link.incomePlanId && <p className="note info">{rulePlanHint(planUi.planName(link.incomePlanId))}</p>}
            {splitVisible && templateStart?.notes.map((n) => <p key={n} role="status" className="note">{n}</p>)}
            <fieldset className="segmented" disabled={busy || !!link || fundLocked || interestLocked}>
              <legend>Type</legend>
              {(['expense', 'income', 'transfer'] as const).map((v) => (
                <label key={v} className={`seg-${v}`}>
                  <input type="radio" name="tx-type" value={v} checked={form.type === v} onChange={(e) => { setSplitState(null); setForm({ ...form, type: e.target.value, categoryId: categoryAfterTypeChange(form.type, e.target.value, form.categoryId) }) }} />
                  <span>{TYPE_LABEL[v]}</span>
                </label>
              ))}
            </fieldset>
            <Field label="Amount (₱)">
              <input ref={amountRef} className="amount-input" inputMode="decimal" enterKeyHint="done" value={form.amount} placeholder="0.00" onChange={set('amount')} disabled={busy} />
            </Field>
            <Field label={transfer ? 'From Account' : 'Account'}>
              <select value={form.accountId} onChange={set('accountId')} disabled={busy || fundLocked || interestLocked || (!editing && !!link && (isFundPrefill(link) || isInterestPrefill(link)))}>
                <option value="">Choose…</option>
                {accountOptions(toOther ? '' : form.destinationAccountId)}
              </select>
            </Field>
            {walletChoice && (
              <Field label="To wallet">
                <select value={toOther ? toWalletId : ''} onChange={(e) => { setToWalletId(e.target.value); setPicked([]); setOtherAccounts(null); setOtherError(null); setForm({ ...form, destinationAccountId: '' }) }} disabled={busy}>
                  <option value="">This wallet</option>
                  {otherWallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </Field>
            )}
            {transfer && (
              <Field label="To Account">
                <select value={form.destinationAccountId} onChange={set('destinationAccountId')} disabled={busy || (toOther && !otherAccounts)}>
                  <option value="">Choose…</option>
                  {toOther ? (otherAccounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>) : accountOptions(form.accountId)}
                </select>
              </Field>
            )}
            {toOther && <p role="status" className="note">{WALLET_TRANSFER_NEEDS_CONNECTION}</p>}
            {toOther && !online && <p role="status" className="note warn">{WALLET_TRANSFER_OFFLINE_SAVE}</p>}
            {otherError && toOther && <p role="alert" className="error">{otherError}</p>}
            {form.type !== 'transfer' && recent.length > 0 && (
              <div className="chips" role="group" aria-label="Recent categories">
                {recent.map((c) => (
                  <button key={c.id} type="button" className="chip" aria-pressed={form.categoryId === c.id} disabled={busy} onClick={() => setForm({ ...form, categoryId: c.id })}><Swatch color={colorOf(c, categories)} />{c.name}</button>
                ))}
              </div>
            )}
            {form.type !== 'transfer' && <CategoryPicker categories={categories} kind={form.type === 'income' ? 'income' : 'expense'} value={form.categoryId} onChange={(categoryId) => setForm({ ...form, categoryId })} disabled={busy} />}
            <Field label="Transaction Date">
              <input type="date" value={form.date} onChange={set('date')} disabled={busy} />
            </Field>
            <Field label="Note (optional)"><input value={form.note} maxLength={500} onChange={set('note')} disabled={busy} /></Field>
            {!transfer && (
              <Field label={form.type === 'income' ? 'Received by' : 'Who Paid'}>
                <select value={payerId} onChange={set('paidByUserId')} disabled={busy}>
                  {form.keepFormer ? <option value="">Former member (unchanged)</option> : null}
                  {payerIds.map((id) => <option key={id} value={id}>{participantLabel(id, userId, labels)}</option>)}
                </select>
              </Field>
            )}
            {splitVisible && <SplitSection state={splitEffective} onChange={setSplitState} amount={amountMinor} payerId={payerForSplit} people={people} labels={memberLabelMap} existing={existingSplit} disabled={busy} income={form.type === 'income'} />}
            {evShown && eventData && <EventChoiceField events={eventData.events} dateEvent={evDate} value={evChoice} hint={choiceHint({ choice: evChoice, dateEvent: evDate, events: eventData.events, nowEventId: evNow })} disabled={busy} onChange={setEventChoice} />}
            {editing && editing.type !== 'transfer' && form.type === editing.type && !splitsKnown && <p role="status" className="note">Split details aren&apos;t saved on this device yet, so this {editing.type}&apos;s split is kept as it is and its amount can&apos;t change. Connect to the internet to change it.</p>}
            {instAvailable && (
              <fieldset className="inst-box" disabled={busy}>
                <legend>Installments</legend>
                <label className="check">
                  <input type="checkbox" checked={payInst && online} onChange={(e) => setPayInst(e.target.checked)} disabled={busy || !online} />
                  Pay in installments
                </label>
                {!online && <small className="field-hint">{INSTALLMENTS_NEED_CONNECTION}</small>}
                {instOn && (
                  <InstallmentFields value={instEffective} onChange={(p) => setInstRaw({ ...instRaw, ...p })} accounts={accounts} categories={categories} preview={instPreview} feeSplitNote={splitVisible && instPlan?.ok ? feeSplitPreview(splitEffective, instPlan.value.fee) : null} firstDateValid={instPlan?.ok ? instPlan.value.firstDate : null} disabled={busy} />
                )}
              </fieldset>
            )}
            {editing && (
              <ReceiptsPanel
                service={receipts.service}
                transactionId={editing.id}
                receipts={receipts.receipts}
                canChange={canManage(isOwner, editing, userId) && !archived}
                blocked={!online ? RECEIPT_MSG.offline : items.some((i) => i.id === editing.id) ? RECEIPT_MSG.pending : null}
                onChanged={receipts.reload}
              />
            )}
            {!editing && !toOther && receipts.service && !archived && <PickReceipts picked={picked} onChange={setPicked} online={online} busy={busy} canKeep={receiptsAvailable && !!keepReceipts} onPreparing={setPreparingReceipts} resetKey={receiptReset} />}
            {formError && <p role="alert" className="error">{formError}</p>}
            <div className="sheet-actions">
              <Button type="submit" disabled={busy || (!editing && preparingReceipts) || (toOther && (!online || !otherAccounts))}>{busy ? (uploadingReceipts ? 'Adding receipts…' : 'Saving…') : !editing && preparingReceipts ? 'Preparing receipts…' : editing ? 'Save Changes' : instOn ? 'Add and create plan' : transfer ? 'Add Transfer' : 'Add Transaction'}</Button>
            </div>
          </form>
        </Dialog>
      )}
      <EditWalletTransferDialog leg={editLeg} info={editLeg ? legInfo.get(editLeg.id) : undefined} accountName={editLeg ? accountName(editLeg.account_id) : ''} service={walletTransferService} online={online} onClose={() => setEditLeg(null)} onDone={(n, reload) => { setEditLeg(null); setNotice(n); if (reload) void load() }} />
      <DeleteWalletTransferDialog leg={deleteLeg} info={deleteLeg ? legInfo.get(deleteLeg.id) : undefined} accountName={deleteLeg ? accountName(deleteLeg.account_id) : ''} service={walletTransferService} online={online} onClose={() => setDeleteLeg(null)} onDone={(n, reload) => { setDeleteLeg(null); setNotice(n); if (reload) void load() }} />
      {receiptsFor && (
        <Dialog open onClose={() => setReceiptsFor(null)} sheet title="Receipts">
          <ReceiptsPanel
            service={receipts.service}
            transactionId={receiptsFor.id}
            receipts={receipts.receipts}
            canChange={canManage(isOwner, receiptsFor, userId) && !archived}
            blocked={!online ? RECEIPT_MSG.offline : null}
            readOnlyNote={archived ? RECEIPT_MSG.archived : null}
            onChanged={receipts.reload}
          />
        </Dialog>
      )}
    </>
  )
}

/** "Split · 3 people": the marker on a split expense; opened, it lists each participant's share (spec 9.6). */
function SplitDetails({ split, labeler }: { split: SplitExpense; labeler: (id: string | null) => string }) {
  const n = split.shares.length
  return (
    <details className="split-details">
      <summary>Split · {n} {n === 1 ? 'person' : 'people'}</summary>
      <ul>
        {split.shares.map((s, i) => (
          <li key={`${s.user_id ?? 'deleted'}-${i}`}><span>{labeler(s.user_id)}</span><b>{formatPeso(s.amount_minor)}</b></li>
        ))}
      </ul>
    </details>
  )
}
