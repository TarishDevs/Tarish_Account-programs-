import { describe, expect, it } from 'vitest'
import { formatDateDmy, formatIqd, parseDateDmy } from './worker-format'

describe('worker display formatting', () => {
  it('formats and parses dates as DD/MM/YYYY independent of locale', () => {
    expect(formatDateDmy('2026-10-01')).toBe('01/10/2026')
    expect(parseDateDmy('01/10/2026')).toBe('2026-10-01')
    expect(parseDateDmy('31/02/2026')).toBeNull()
  })

  it('formats whole IQD with grouped digits and suffix', () => {
    expect(formatIqd(1250000)).toBe('1,250,000 د.ع')
    expect(formatIqd(0)).toBe('0 د.ع')
  })
})
