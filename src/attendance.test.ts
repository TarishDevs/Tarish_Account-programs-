import { describe, expect, it } from 'vitest'
import { calculateAttendanceDeductions, calculateDailyRate, countWorkingDays, type AttendanceRules } from '../server/attendance-domain'

const baseRules: AttendanceRules = { dailyRateBasis: 'fixed30', unexcusedMultiplierMilli: 1000, excusedMultiplierMilli: 0, halfDayMultiplierMilli: 500, graceAbsences: 0, lateMode: 'disabled', lateFixedIqd: 0, lateEveryCount: 3, lateEveryDaysMilli: 1000 }
const mark = (date: string, status: 'unexcused_absence' | 'excused_absence' | 'paid_leave' | 'half_day' | 'late' | 'present', dailyRateIqd = 100000) => ({ date, status, dailyRateIqd })

describe('attendance deduction rules', () => {
  it('calculates daily rates using fixed-30 and actual working-day bases with integer rounding', () => {
    expect(calculateDailyRate(2600000, 30)).toBe(86667)
    expect(countWorkingDays('2026-10', [5], new Set())).toBe(26)
    expect(calculateDailyRate(2600000, countWorkingDays('2026-10', [5], new Set()))).toBe(100000)
  })

  it('applies unexcused multipliers and grace absences in date order', () => {
    const rules = { ...baseRules, unexcusedMultiplierMilli: 1500, graceAbsences: 1 }
    const lines = calculateAttendanceDeductions([mark('2026-10-03', 'unexcused_absence'), mark('2026-10-01', 'unexcused_absence')], rules)
    expect(lines).toEqual([{ date: '2026-10-03', type: 'unexcused_absence', amountIqd: 150000, reason: 'غياب بدون إذن، معامل 1.5' }])
  })

  it('respects excused absence, half-day, and paid-leave rules', () => {
    const lines = calculateAttendanceDeductions([mark('2026-10-01', 'excused_absence'), mark('2026-10-02', 'half_day'), mark('2026-10-03', 'paid_leave')], baseRules)
    expect(lines.map((line) => [line.date, line.amountIqd])).toEqual([['2026-10-02', 50000]])
  })

  it('applies a fixed late amount or a rule after every configured number of lates', () => {
    const lateMarks = [1, 2, 3].map((day) => mark(`2026-10-0${day}`, 'late'))
    expect(calculateAttendanceDeductions(lateMarks, { ...baseRules, lateMode: 'fixed', lateFixedIqd: 5000 }).map((line) => line.amountIqd)).toEqual([5000, 5000, 5000])
    expect(calculateAttendanceDeductions(lateMarks, { ...baseRules, lateMode: 'every_n', lateEveryCount: 3 }).map((line) => line.amountIqd)).toEqual([100000])
  })
})
