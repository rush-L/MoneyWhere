import { describe, expect, it } from 'vitest'
import { activeCategories, type Category } from '../categories/category'
import { parseVoice } from './voiceEntry'

const accounts = [{ id: 'a-cash', name: 'Cash' }, { id: 'a-gcash', name: 'GCash' }, { id: 'a-bdo', name: 'BDO Savings' }]
const categories = [{ id: 'c-food', name: 'Food' }, { id: 'c-coffee', name: 'Coffee' }, { id: 'c-fare', name: 'Pamasahe' }]
const p = (s: string) => parseVoice(s, accounts, categories)

describe('parseVoice', () => {
  it('English expense: amount, account, category, leftover note', () => {
    expect(p('Coffee 120 pesos cash')).toMatchObject({ type: 'expense', amount: '120', accountId: 'a-cash', categoryId: 'c-coffee', note: '' })
    expect(p('spent ₱1,250.50 on food with GCash for lunch with team')).toMatchObject({ amount: '1250.50', accountId: 'a-gcash', categoryId: 'c-food' })
  })
  it('Tagalog expense', () => {
    expect(p('pamasahe 50 piso cash')).toMatchObject({ type: 'expense', amount: '50', accountId: 'a-cash', categoryId: 'c-fare' })
    expect(p('bumili ng bigas 300 sa gcash')).toMatchObject({ amount: '300', accountId: 'a-gcash', note: 'bumili ng bigas' })
  })
  it('income keywords in both languages; no category for income', () => {
    expect(p('salary 20000 bdo savings')).toMatchObject({ type: 'income', amount: '20000', accountId: 'a-bdo', categoryId: '' })
    expect(p('sweldo 15000 sa cash')).toMatchObject({ type: 'income', amount: '15000', accountId: 'a-cash' })
  })
  it('transfer takes two accounts in spoken order', () => {
    expect(p('transfer 500 from cash to gcash')).toMatchObject({ type: 'transfer', amount: '500', accountId: 'a-cash', destinationAccountId: 'a-gcash', categoryId: '' })
    expect(p('lipat 1000 mula gcash papunta cash')).toMatchObject({ accountId: 'a-gcash', destinationAccountId: 'a-cash' })
  })
  it('does not guess: no number or no match leaves the field empty; extra decimals pass through unrounded', () => {
    expect(p('coffee')).toMatchObject({ amount: '', accountId: '', categoryId: 'c-coffee' })
    expect(p('tindahan 12.345')).toMatchObject({ amount: '12.345', accountId: '', categoryId: '', note: 'tindahan' })
  })
  it('whole-word names only ("cash" inside "cashback" is not the Cash account)', () => {
    expect(p('cashback 100')).toMatchObject({ accountId: '', note: 'cashback' })
  })
})

describe('income categories by voice', () => {
  const cats = [
    { id: 'c-food', name: 'Food', kind: 'expense' as const },
    { id: 'i-salary', name: 'Salary', kind: 'income' as const },
    { id: 'i-gifts', name: 'Gifts', kind: 'income' as const },
    { id: 'c-gifts', name: 'Gifts', kind: 'expense' as const },
  ]
  const v = (s: string) => parseVoice(s, accounts, cats)
  it('"salary" names the income category as well as the income keyword', () => {
    expect(v('salary 20000 bdo savings')).toMatchObject({ type: 'income', amount: '20000', accountId: 'a-bdo', categoryId: 'i-salary' })
  })
  it('an income picks only income categories; an expense only expense ones', () => {
    expect(v('received gifts 500 cash')).toMatchObject({ type: 'income', categoryId: 'i-gifts' })
    expect(v('gifts 500 cash')).toMatchObject({ type: 'expense', categoryId: 'c-gifts' })
    expect(v('received food 500 cash')).toMatchObject({ type: 'income', categoryId: '' }) // Food is an expense category
  })
})

describe('voice entry and archived categories (spec 11.2)', () => {
  const cat = (id: string, name: string, o: Partial<Category> = {}): Category => ({ id, walletId: 'w', parentId: null, name, kind: 'expense', ...o })
  const all = [cat('c-coffee', 'Coffee', { archivedAt: '2026-11-01T00:00:00Z' }), cat('c-food', 'Food'), cat('c-kid', 'Lunch', { parentId: 'c-old' }), cat('c-old', 'Old', { archivedAt: 'x' })]
  it('does not pick an archived category, nor a subcategory of an archived parent; active ones still match', () => {
    expect(parseVoice('coffee 120 cash', accounts, activeCategories(all))).toMatchObject({ amount: '120', accountId: 'a-cash', categoryId: '' })
    expect(parseVoice('lunch 80 cash', accounts, activeCategories(all)).categoryId).toBe('')
    expect(parseVoice('food 80 cash', accounts, activeCategories(all)).categoryId).toBe('c-food')
  })
})
