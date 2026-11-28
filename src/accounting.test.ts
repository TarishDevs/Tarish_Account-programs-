import { describe, expect, it } from 'vitest'
import { calculateTotals } from './accounting'

describe('calculateTotals', () => {
  it('includes active income and expenses and ignores voided rows', () => {
    expect(calculateTotals([
      { amount: 100000, direction: 'out', status: 'active' },
      { amount: 250000, direction: 'in', status: 'active' },
      { amount: 50000, direction: 'in', status: 'voided' },
    ])).toEqual({ totalIn: 250000, totalOut: 100000, balance: 150000 })
  })
})
