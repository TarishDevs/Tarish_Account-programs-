import { describe, expect, it } from 'vitest'
import {
  dueOccurrenceDates, firstOccurrenceOnOrAfter, nextOccurrence, sixUpcomingOccurrences,
  type RecurringTemplate,
} from './recurring-domain.js'

function template(overrides: Partial<RecurringTemplate> = {}): RecurringTemplate {
  return {
    name: 'إيجار المكتب',
    type: 'out',
    category: 'إيجار',
    amount_iqd: 500000,
    payment_method: 'نقدي',
    frequency: 'monthly',
    interval: 1,
    start_date: '2026-01-31',
    end_date: null,
    mode: 'auto_post',
    remind_days_before: 0,
    status: 'active',
    next_due_date: '2026-01-31',
    ...overrides,
  }
}

describe('recurring occurrence calculations', () => {
  it('clamps a monthly day 31 to each month’s final day and resumes on the 31st', () => {
    const schedule = template({ day_of_month: 31 })
    expect(sixUpcomingOccurrences(schedule, '2026-01-01')).toEqual([
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30',
    ])
  })

  it('supports explicit last-day schedules including leap February', () => {
    const schedule = template({ start_date: '2024-01-31', next_due_date: '2024-01-31', day_of_month: 'last' })
    expect(sixUpcomingOccurrences(schedule, '2024-01-01').slice(0, 3)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31'])
  })

  it('anchors daily and weekly intervals at the configured start date', () => {
    const daily = template({ frequency: 'daily', interval: 3, start_date: '2026-09-29', next_due_date: '2026-09-29' })
    expect(firstOccurrenceOnOrAfter(daily, '2026-10-01')).toBe('2026-10-02')
    expect(dueOccurrenceDates(daily, '2026-10-05')).toEqual(['2026-09-29', '2026-10-02', '2026-10-05'])
    const weekly = template({ frequency: 'weekly', interval: 2, day_of_week: 2, start_date: '2026-09-01', next_due_date: '2026-09-01' })
    expect(nextOccurrence(weekly, '2026-09-01')).toBe('2026-09-15')
    expect(firstOccurrenceOnOrAfter(weekly, '2026-09-10')).toBe('2026-09-15')
  })

  it('uses leap-day anniversaries safely for yearly schedules', () => {
    const schedule = template({ frequency: 'yearly', interval: 1, start_date: '2024-02-29', next_due_date: '2024-02-29' })
    expect(sixUpcomingOccurrences(schedule, '2024-01-01').slice(0, 4)).toEqual(['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28'])
  })
})
