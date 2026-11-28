import { describe, expect, it } from 'vitest'
import { salaryForDate, validateSalaryChange, validateWorkerInput } from '../server/workers-domain'

describe('worker salary history rules', () => {
  it('keeps past months on the salary effective then', () => {
    const history = [
      { salary_iqd: 900000, effective_from: '2026-01-01', reason: 'راتب أولي' },
      { salary_iqd: 1100000, effective_from: '2026-09-15', reason: 'زيادة راتب' },
    ]
    expect(salaryForDate(history, '2026-08-31')).toBe(900000)
    expect(salaryForDate(history, '2026-10-01')).toBe(1100000)
    expect(salaryForDate(history, '2025-12-31')).toBeNull()
  })

  it('accepts only integer IQD salaries and valid hire dates', () => {
    const good = validateWorkerInput({ fullName: 'مها علي', jobTitle: 'محاسب', workerType: 'office', hireDate: '2026-10-01', status: 'active', salaryIqd: 1250000 })
    const fractional = validateWorkerInput({ fullName: 'مها علي', jobTitle: 'محاسب', workerType: 'office', hireDate: '2026-10-01', status: 'active', salaryIqd: 1250000.5 })
    const invalidDate = validateWorkerInput({ fullName: 'مها علي', jobTitle: 'محاسب', workerType: 'office', hireDate: '2026-02-30', status: 'active', salaryIqd: 1250000 })
    expect(good.value?.salaryIqd).toBe(1250000)
    expect(fractional.error).toContain('عددًا صحيحًا')
    expect(invalidDate.error).toContain('تاريخ التعيين')
  })

  it('requires an integer salary, valid effective date, and a reason for a change', () => {
    expect(validateSalaryChange({ salaryIqd: 1300000.25, effectiveFrom: '2026-10-01', reason: 'زيادة' }).error).toContain('عددًا صحيحًا')
    expect(validateSalaryChange({ salaryIqd: 1300000, effectiveFrom: '2026-10-01', reason: '' }).error).toContain('مطلوب')
    expect(validateSalaryChange({ salaryIqd: 1300000, effectiveFrom: '2026-10-01', reason: 'زيادة راتب' }).salaryIqd).toBe(1300000)
  })
})
