import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import { recentCategories } from './recentCategories'

const cat = (id: string): Category => ({ id, walletId: 'w', parentId: null, name: id })
const cats = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(cat)
const tx = (type: 'expense' | 'income' | 'transfer', category_id: string | null, date: string) => ({ type, category_id, date })

describe('recentCategories', () => {
  it('returns unique categories, most recent first', () => {
    const txs = [tx('expense', 'a', '2026-01-01'), tx('expense', 'b', '2026-01-03'), tx('expense', 'a', '2026-01-02')]
    expect(recentCategories(txs, cats, 'expense').map((c) => c.id)).toEqual(['b', 'a'])
  })
  it('keeps list order for the same date', () => {
    const txs = [tx('expense', 'c', '2026-01-01'), tx('expense', 'a', '2026-01-01')]
    expect(recentCategories(txs, cats, 'expense').map((c) => c.id)).toEqual(['c', 'a'])
  })
  it('matches the type only', () => {
    const txs = [tx('income', 'a', '2026-01-02'), tx('expense', 'b', '2026-01-01')]
    expect(recentCategories(txs, cats, 'expense').map((c) => c.id)).toEqual(['b'])
    expect(recentCategories(txs, cats, 'income').map((c) => c.id)).toEqual(['a'])
  })
  it('skips deleted categories and rows without one', () => {
    const txs = [tx('expense', 'zzz', '2026-01-03'), tx('expense', null, '2026-01-02'), tx('expense', 'a', '2026-01-01')]
    expect(recentCategories(txs, cats, 'expense').map((c) => c.id)).toEqual(['a'])
  })
  it('caps at five', () => {
    const txs = cats.map((c, i) => tx('expense', c.id, `2026-01-0${i + 1}`))
    expect(recentCategories(txs, cats, 'expense')).toHaveLength(5)
  })
  it('yields none for transfers and does not mutate input', () => {
    const txs = [tx('expense', 'a', '2026-01-01'), tx('expense', 'b', '2026-01-02')]
    const copy = [...txs]
    expect(recentCategories(txs, cats, 'transfer')).toEqual([])
    recentCategories(txs, cats, 'expense')
    expect(txs).toEqual(copy)
  })
})
