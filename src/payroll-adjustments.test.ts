import { describe, expect, it } from 'vitest'
import { buildInstallmentSchedule, calculateCommissionIqd, calculateOvertimeIqd } from '../server/payroll-domain'

describe('payroll adjustment calculations', () => {
  it('splits an advance across four months with exact integer remainder', () => {
    const schedule = buildInstallmentSchedule(200000, 4, '2026-10')
    expect(schedule.map((item) => [item.month, item.amountIqd])).toEqual([
      ['2026-10', 50000], ['2026-11', 50000], ['2026-12', 50000], ['2027-01', 50000],
    ])
    expect(buildInstallmentSchedule(200001, 4, '2026-10').reduce((sum, item) => sum + item.amountIqd, 0)).toBe(200001)
  })

  it('calculates overtime and commission using whole IQD values', () => {
    expect(calculateOvertimeIqd(1500, 5000)).toBe(7500)
    expect(calculateCommissionIqd(12, 1000)).toBe(12000)
    expect(() => calculateOvertimeIqd(1.5, 5000)).toThrow()
    expect(() => calculateCommissionIqd(1, 1000.5)).toThrow()
  })
})
