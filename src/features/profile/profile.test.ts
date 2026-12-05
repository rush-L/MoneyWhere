import { describe, expect, it } from 'vitest'
import { parseIncomeInput, parseProfileInput, profileFromRow } from './profile'

describe('profileFromRow', () => {
  it('maps snake_case row to domain', () => {
    expect(
      profileFromRow({ id: 'u', display_name: 'Al', avatar_url: null, created_at: 'c', updated_at: 'u2' }),
    ).toEqual({ id: 'u', displayName: 'Al', avatarUrl: null, createdAt: 'c', updatedAt: 'u2', netMonthlyIncomeMinor: null, workHoursPerWeek: null })
  })
  it('carries the private income declaration', () => {
    expect(profileFromRow({ id: 'u', display_name: null, avatar_url: null, created_at: 'c', updated_at: 'u2', net_monthly_income_minor: 3000000, work_hours_per_week: 45 })).toMatchObject({ netMonthlyIncomeMinor: 3000000, workHoursPerWeek: 45 })
  })
})

describe('parseProfileInput', () => {
  it('trims and nulls empties', () => {
    expect(parseProfileInput({ displayName: '  ', avatarUrl: '' })).toEqual({ ok: true, value: { display_name: null, avatar_url: null } })
    expect(parseProfileInput({ displayName: ' Al ', avatarUrl: 'https://i.test/a.png' })).toEqual({
      ok: true,
      value: { display_name: 'Al', avatar_url: 'https://i.test/a.png' },
    })
  })
  it('rejects long names and non-https / malformed avatar URLs', () => {
    expect(parseProfileInput({ displayName: 'x'.repeat(51), avatarUrl: '' }).ok).toBe(false)
    for (const url of ['http://a.test/x.png', 'javascript:alert(1)', 'not a url', 'data:image/png;base64,AAAA'])
      expect(parseProfileInput({ displayName: '', avatarUrl: url }).ok).toBe(false)
  })
})

describe('parseIncomeInput', () => {
  it('empty clears both', () => {
    expect(parseIncomeInput({ income: ' ', hours: '' })).toEqual({ ok: true, value: { net_monthly_income_minor: null, work_hours_per_week: null } })
  })
  it('reads pesos as integer minor units', () => {
    expect(parseIncomeInput({ income: '30000.50', hours: '45' })).toEqual({ ok: true, value: { net_monthly_income_minor: 3000050, work_hours_per_week: 45 } })
  })
  it('rejects zero, negatives, fractions of a centavo and non-numbers', () => {
    for (const income of ['0', '-5', '1.234', 'abc', '1e5']) expect(parseIncomeInput({ income, hours: '' }).ok).toBe(false)
  })
  it('rejects an amount beyond the safe range', () => {
    expect(parseIncomeInput({ income: '90071992547409.92', hours: '' }).ok).toBe(false)
  })
  it('hours are 1 to 80, whole', () => {
    for (const hours of ['0', '81', '4.5', '-1', 'x', '100']) expect(parseIncomeInput({ income: '', hours }).ok).toBe(false)
    for (const hours of ['1', '40', '80']) expect(parseIncomeInput({ income: '', hours }).ok).toBe(true)
  })
})
