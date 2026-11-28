import { describe, expect, it } from 'vitest'
import { calculatePayrollLine, monthAfter, prorateSalary, prorateSalaryHistory } from '../server/payroll-run-domain'

describe('monthly payroll calculations', () => {
  it('prorates mid-month hires and leavers by calendar days worked', () => {
    expect(prorateSalary({ monthlySalaryIqd: 1000000, hireDate: '2026-10-16', endDate: null, month: '2026-10' })).toMatchObject({ activeDays: 16, monthDays: 31, proratedSalaryIqd: 516129 })
    expect(prorateSalary({ monthlySalaryIqd: 1000000, hireDate: '2026-10-01', endDate: '2026-10-10', month: '2026-10' })).toMatchObject({ activeDays: 10, proratedSalaryIqd: 322581 })
    expect(prorateSalary({ monthlySalaryIqd: 1000000, hireDate: '2026-11-01', endDate: null, month: '2026-10' })).toMatchObject({ activeDays: 0, proratedSalaryIqd: 0 })
  })

  it('splits a month at the effective date of a salary change without changing the old rate period', () => {
    expect(prorateSalaryHistory([
      { salary_iqd: 1000000, effective_from: '2026-01-01' },
      { salary_iqd: 2000000, effective_from: '2026-10-16' },
    ], '2026-01-01', null, '2026-10')).toMatchObject({ activeDays: 31, monthDays: 31, proratedSalaryIqd: 1516129 })
    expect(prorateSalaryHistory([{ salary_iqd: 1000000, effective_from: '2026-01-01' }], '2026-01-01', null, '2026-10').proratedSalaryIqd).toBe(1000000)
  })

  it('prevents negative net and carries uncollectable installment forward', () => {
    expect(calculatePayrollLine({ proratedBaseIqd: 100000, additionsIqd: 0, absenceDeductionsIqd: 200000, otherDeductionsIqd: 0, scheduledAdvanceIqd: 50000, priorBalanceIqd: 0 })).toEqual({ netSalaryIqd: 0, appliedAdvanceIqd: 0, deferredAdvanceIqd: 50000, dueTotalIqd: 0 })
  })

  it('adds prior balance separately and advances the next month over the year boundary', () => {
    expect(calculatePayrollLine({ proratedBaseIqd: 1000000, additionsIqd: 10000, absenceDeductionsIqd: 0, otherDeductionsIqd: 0, scheduledAdvanceIqd: 50000, priorBalanceIqd: 100000 })).toEqual({ netSalaryIqd: 960000, appliedAdvanceIqd: 50000, deferredAdvanceIqd: 0, dueTotalIqd: 1060000 })
    expect(monthAfter('2026-12')).toBe('2027-01')
  })
})
