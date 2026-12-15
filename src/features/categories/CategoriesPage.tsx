import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { readThrough, type ReadResult } from '../offline/db/cache'
import { BUDGET_PENDING_CATEGORY_MESSAGE, budgetItemUsesCategory } from '../budgets/budgetProjection'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { categoriesKey, pendingCategoryUse } from '../offline/localFinance'
import { staleNote } from '../offline/syncLabels'
import type { Wallet } from '../wallets/wallet'
import { archiveAction, archivedListing, categoriesOfKind, categoryCounts, colorOf, countLine, groupCategories, incomeCategories, parseCategoryName, pendingDeleteBlock, PENDING_DELETE_MESSAGE, type Category, type CategoryColor, type CategoryKind } from './category'
import { archiveBlock } from './categoryArchive'
import { CategoryCard } from './CategoryCard'
import { ColorPicker } from './ColorPicker'
import { createCategoryService } from './categoryService'
import { Swatch } from './Swatch'
import { createBudgetService } from '../budgets/budgetService'
import { createRecurringService } from '../recurring/recurringService'
import { todayLocal } from '../transactions/transaction'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'

export function CategoriesPage({ wallet, userId }: { wallet: Wallet; userId: string }) {
  const service = useMemo(() => (supabase ? createCategoryService(supabase) : null), [])
  const { online, cache, items, budgetItems } = useOffline()
  const seq = useRef(0) // newest load wins
  const itemsRef = useRef(items) // the latest queue, read at click time
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const budgetItemsRef = useRef(budgetItems)
  useEffect(() => {
    budgetItemsRef.current = budgetItems
  }, [budgetItems])
  const initial = useRef(true) // first load may show the saved snapshot while revalidating; reloads after a write may not
  const [stale, setStale] = useState(false) // showing the saved snapshot (not confirmed by the server)
  const [checking, setChecking] = useState(false)
  const [categories, setCategories] = useState<Category[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [parentId, setParentId] = useState('')
  const [kind, setKind] = useState<CategoryKind>('expense') // chosen when adding; never changes afterwards
  const [newColor, setNewColor] = useState<CategoryColor | null>(null) // top-level categories only
  const [coloring, setColoring] = useState<string | null>(null) // the category whose colour picker is open
  const [renaming, setRenaming] = useState<Category | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<{ id: string; text: string } | null>(null) // why a delete was refused, shown on that card
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false) // dialog visibility only; the add form state above stays on this page
  const isOwner = wallet.role === 'owner' && !stale // UX only; RLS enforces it. Never edit from an unconfirmed snapshot

  const load = useCallback(
    (swr = false) => {
      if (!service) return
      const n = ++seq.current
      const apply = (r: ReadResult<Category[]>) => {
        if (n !== seq.current) return
        setCategories(r.data)
        setStale(r.stale)
        setChecking(!!r.revalidating)
        setLoadError(null)
      }
      return readThrough(cache, categoriesKey(userId, wallet.id), () => service.list(wallet.id), swr ? apply : undefined).then(
        apply,
        (e: Error) => n === seq.current && setLoadError(e.message),
      )
    },
    [service, wallet.id, userId, cache],
  )

  useEffect(() => {
    // offline: readThrough answers from the snapshot without a request, or fails at once when there is none
    void load(initial.current)
    initial.current = false
  }, [load, online])

  /** Runs a write, then reloads. Errors show next to the forms. */
  async function run(action: () => Promise<void>, after: () => void) {
    setBusy(true)
    setFormError(null)
    try {
      await action()
      after()
      await load()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  function openAdd(parent = '', k: CategoryKind = 'expense') {
    setFormError(null)
    setParentId(parent)
    setKind(k)
    setAddOpen(true)
  }

  function add(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseCategoryName(name)
    if (!parsed.ok) return setFormError(parsed.error)
    const top = kind === 'income' || !parentId
    void run(() => service!.create(wallet.id, parsed.name, kind === 'expense' ? parentId || null : null, kind, top ? newColor : null), () => { setName(''); setParentId(''); setKind('expense'); setNewColor(null); setAddOpen(false) })
  }

  function saveRename(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseCategoryName(renameValue)
    if (!parsed.ok) return setFormError(parsed.error)
    void run(() => service!.rename(renaming!, parsed.name), () => setRenaming(null))
  }

  /**
   * Archive or unarchive (owner, online only, never queued). Archiving is checked here first against the loaded budgets and rules
   * using the device's local day; the server checks again with its own date. The reason is shown on the card.
   */
  async function toggleArchive(c: Category, archive: boolean) {
    setFormError(null)
    setBlocked(null)
    setConfirmDelete(null)
    if (!online) return setBlocked({ id: c.id, text: 'Archiving needs an internet connection.' })
    setBusy(true)
    try {
      if (archive) {
        const [budgets, rules] = await Promise.all([createBudgetService(supabase!).listAll(wallet.id), createRecurringService(supabase!).list(wallet.id)])
        const why = archiveBlock(c, categories ?? [], budgets, rules, todayLocal())
        if (why) return setBlocked({ id: c.id, text: why })
      }
      await service!.setArchived(c, archive)
      await load()
    } catch (e) {
      setBlocked({ id: c.id, text: e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      setBusy(false)
    }
  }

  async function saveColor(c: Category, color: CategoryColor | null) {
    setFormError(null)
    setBlocked(null)
    if (!online) return setBlocked({ id: c.id, text: 'Changing the colour needs an internet connection.' })
    setBusy(true)
    try {
      await service!.setColor(c, color)
      await load()
    } catch (e) {
      setBlocked({ id: c.id, text: e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      setBusy(false)
    }
  }

  function startRename(c: Category) {
    setRenaming(c)
    setRenameValue(c.name)
    setFormError(null)
    setConfirmDelete(null)
    setBlocked(null)
  }

  /**
   * Whether a queued expense on this device stops the delete. Reads the latest queue (not the one from the last render),
   * so an expense queued after the page drew cannot slip through. It cannot see other devices' queues.
   */
  function pendingBlockFor(c: Category) {
    const used = pendingCategoryUse({ confirmed: [] }, itemsRef.current, wallet.id)
    const why = pendingDeleteBlock(c, categories ?? [], used)
    if (why) return PENDING_DELETE_MESSAGE[why]
    const removed = [c.id, ...(categories ?? []).filter((x) => x.parentId === c.id).map((x) => x.id)] // what the delete would remove
    return budgetItemUsesCategory(budgetItemsRef.current, wallet.id, removed) ? BUDGET_PENDING_CATEGORY_MESSAGE : null
  }

  function requestDelete(c: Category) {
    setFormError(null)
    const text = pendingBlockFor(c)
    if (text) {
      setConfirmDelete(null)
      return setBlocked({ id: c.id, text })
    }
    setBlocked(null)
    setConfirmDelete(c.id)
  }

  function confirmRemove(c: Category) {
    const text = pendingBlockFor(c) // checked again at the moment of deletion
    if (text) {
      setConfirmDelete(null)
      return setBlocked({ id: c.id, text })
    }
    void run(() => service!.remove(c), () => setConfirmDelete(null))
  }

  const renameForm = (c: Category) => (
    <form onSubmit={saveRename} noValidate>
      <Field label={`Rename ${c.name}`}>
        <input value={renameValue} maxLength={50} onChange={(e) => setRenameValue(e.target.value)} disabled={busy} />
      </Field>
      <div className="actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        <Button variant="ghost" onClick={() => setRenaming(null)} disabled={busy}>Cancel</Button>
      </div>
    </form>
  )

  /** Owner actions for one category or subcategory: Rename / Delete, or the delete confirmation, or why delete was refused. */
  function actionsFor(c: Category, childCount = 0) {
    const list = categories ?? []
    const archiveStep = archiveAction(c, list)
    const parentOf = list.find((p) => p.id === c.parentId)?.name
    if (!isOwner || renaming?.id === c.id) return null
    if (confirmDelete === c.id) {
      return (
        <>
          <small>{childCount > 0 ? `Also deletes its ${childCount} ${childCount === 1 ? 'subcategory' : 'subcategories'}. ` : ''}A category with transactions, a budget or an event limit can't be deleted. Delete?</small>
          <div className="actions">
            <Button variant="danger" onClick={() => confirmRemove(c)}>Confirm delete</Button>
            <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
          </div>
        </>
      )
    }
    return (
      <>
        {blocked?.id === c.id && <small role="alert" className="error cat-blocked">{blocked.text}</small>}
        {coloring === c.id && c.parentId === null && (
          <ColorPicker legend={`Colour for ${c.name}`} name={`color-${c.id}`} value={colorOf(c, list)} onChange={(color) => void saveColor(c, color)} disabled={busy} />
        )}
        <div className="actions">
          <Button variant="secondary" onClick={() => startRename(c)}>Rename</Button>
          {c.parentId === null && <Button variant="secondary" aria-expanded={coloring === c.id} onClick={() => setColoring(coloring === c.id ? null : c.id)}>Colour</Button>}
          {archiveStep === 'unarchive-parent-first' ? (
            <small className="cat-meta">Unarchive {parentOf ?? 'its parent'} first.</small>
          ) : (
            <Button variant="secondary" disabled={busy} onClick={() => void toggleArchive(c, archiveStep === 'archive')}>{archiveStep === 'archive' ? 'Archive' : 'Unarchive'}</Button>
          )}
          <Button variant="ghost" className="text-danger" onClick={() => requestDelete(c)}>Delete</Button>
        </div>
      </>
    )
  }

  const all = categories ?? []
  const everyGroup = groupCategories(all) // expense: two levels
  const groups = everyGroup.filter((g) => !g.category.archivedAt).map((g) => ({ category: g.category, children: g.children.filter((c) => !c.archivedAt) })) // active only
  const income = incomeCategories(all).filter((c) => !c.archivedAt) // income: flat
  const listing = archivedListing(all)
  const counts = categories ? categoryCounts(categoriesOfKind(groups.flatMap((g) => [g.category, ...g.children]), 'expense')) : null
  const parentName = groups.find((g) => g.category.id === parentId)?.category.name
  const nameNode = (c: Category) => <strong className="with-swatch"><Swatch color={colorOf(c, all)} />{c.name}</strong>
  const titleOf = (c: Category) => (renaming?.id === c.id ? renameForm(c) : nameNode(c))
  const subCount = (n: number) => `${n} ${n === 1 ? 'subcategory' : 'subcategories'}`

  return (
    <>
      <PageHeader
        title="Categories"
        level={2}
        actions={isOwner ? <Button className="add-desktop" onClick={() => openAdd()}>+ Add category</Button> : undefined}
      />
      {isOwner && <button type="button" className="fab" aria-label="Add category" onClick={() => openAdd()}>+</button>}
      {loadError && online && <State kind="error">{loadError}</State>}
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {!online && !categories && <State kind="empty">Categories aren't available offline yet. Connect to the internet to see them.</State>}
      {!categories && !loadError && online && <State kind="loading">Loading categories…</State>}
      {categories?.length === 0 && (
        <State kind="empty" action={isOwner ? <Button onClick={() => openAdd()}>Add your first category</Button> : undefined}>No categories yet.</State>
      )}
      {categories && categories.length > 0 && (
        <section className="category-section" aria-labelledby="cat-expense-h">
          <div className="section-head">
            <h3 id="cat-expense-h">Expense categories</h3>
            {isOwner && <Button variant="secondary" onClick={() => openAdd()}>+ Add expense category</Button>}
          </div>
          {counts && groups.length > 0 && <p className="count-line">{countLine(counts)}</p>}
          {groups.length === 0 && <p className="note">No active expense categories.</p>}
          {groups.length > 0 && (
            <ul className="category-list">
              {groups.map((g) => (
                <CategoryCard
                  key={g.category.id}
                  title={titleOf(g.category)}
                  meta={g.children.length === 0 ? 'No subcategories' : subCount(g.children.length)}
                  actions={actionsFor(g.category, g.children.length)}
                  footer={isOwner && <div className="actions"><Button variant="secondary" onClick={() => openAdd(g.category.id)}>+ Add subcategory</Button></div>}
                >
                  {g.children.length > 0 &&
                    g.children.map((c) => (
                      <li key={c.id} className="cat-row">
                        {titleOf(c)}
                        {actionsFor(c)}
                      </li>
                    ))}
                </CategoryCard>
              ))}
            </ul>
          )}
        </section>
      )}
      {categories && categories.length > 0 && (
        <section className="category-section" aria-labelledby="cat-income-h">
          <div className="section-head">
            <h3 id="cat-income-h">Income categories</h3>
            {isOwner && <Button variant="secondary" onClick={() => openAdd('', 'income')}>+ Add income category</Button>}
          </div>
          <p className="count-line">Optional on income transactions. They have no subcategories and no budgets.</p>
          {income.length === 0 && <p className="note">No active income categories.</p>}
          {income.length > 0 && (
            <ul className="category-list">
              {income.map((c) => (
                <CategoryCard key={c.id} title={titleOf(c)} actions={actionsFor(c)} />
              ))}
            </ul>
          )}
        </section>
      )}
      {listing.count > 0 && (
        <details className="archived-section">
          <summary>Archived ({listing.count})</summary>
          <p className="count-line">Archived categories are left out of new entries. Their history, budgets and reports are unchanged.</p>
          <ul className="category-list">
            {listing.roots.map((c) => {
              const kids = everyGroup.find((g) => g.category.id === c.id)?.children ?? []
              return (
                <CategoryCard
                  key={c.id}
                  title={titleOf(c)}
                  meta={kids.length === 0 ? (c.kind === 'income' ? 'Income' : 'No subcategories') : `${subCount(kids.length)}, hidden with it`}
                  actions={actionsFor(c, kids.length)}
                >
                  {kids.length > 0 && kids.map((k) => <li key={k.id} className="cat-row">{titleOf(k)}<small className="cat-meta">Archived with {c.name}</small></li>)}
                </CategoryCard>
              )
            })}
            {listing.subs.map((c) => (
              <CategoryCard key={c.id} title={titleOf(c)} meta={`Subcategory of ${all.find((p) => p.id === c.parentId)?.name ?? 'its category'}`} actions={actionsFor(c)} />
            ))}
          </ul>
        </details>
      )}
      {formError && !addOpen && <p role="alert" className="error">{formError}</p>}
      {isOwner ? (
        <Dialog open={addOpen} onClose={() => setAddOpen(false)} dismissible={!busy} title={parentName ? `New subcategory in ${parentName}` : kind === 'income' ? 'New income category' : 'New category'}>
          <form onSubmit={add} noValidate>
            <Field label="Category name"><input value={name} maxLength={50} onChange={(e) => setName(e.target.value)} disabled={busy} /></Field>
            <Field label="Type">
              <select value={kind} onChange={(e) => { setKind(e.target.value as CategoryKind); setParentId('') }} disabled={busy}>
                <option value="expense">Expense</option>
                <option value="income">Income</option>
              </select>
            </Field>
            {kind === 'expense' && (
              <Field label="Parent">
                <select value={parentId} onChange={(e) => setParentId(e.target.value)} disabled={busy}>
                  <option value="">None (top-level)</option>
                  {groups.map((g) => <option key={g.category.id} value={g.category.id}>{g.category.name}</option>)}
                </select>
              </Field>
            )}
            {(kind === 'income' || !parentId) && <ColorPicker legend="Colour (optional)" name="new-color" value={newColor} onChange={setNewColor} disabled={busy} />}
            {formError && <p role="alert" className="error">{formError}</p>}
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Add Category'}</Button>
          </form>
        </Dialog>
      ) : stale ? null : (
        <p className="note info">Only the wallet owner can manage categories.</p>
      )}
    </>
  )
}
