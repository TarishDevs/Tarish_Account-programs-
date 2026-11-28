import { describe, expect, it } from 'vitest'
import { dateLabel, rangeForPeriod, readableTransactions, summarizeTransactions, validateCancellationReason } from '../server/reporting'
import { createPdfHtml } from './pdf-report'

const row = (id: number, amount: number, direction: 'in' | 'out', status: 'active' | 'voided', occurred_at: string, void_reason: string | null = null) => ({ id, amount, direction, status, occurred_at, category: 'أجور التوصيل', payment_method: 'نقدي', description: `حركة ${id}`, reference: '', void_reason })

describe('report row preparation', () => {
  it('excludes cancellations from totals and leaves the running balance unchanged', () => {
    const lines = readableTransactions([
      row(1, 100000, 'in', 'active', '2026-10-01T08:00:00.000Z'),
      row(2, 40000, 'out', 'voided', '2026-10-01T09:00:00.000Z', 'مبلغ خاطئ'),
      row(3, 25000, 'out', 'active', '2026-10-01T10:00:00.000Z'),
    ])
    expect(lines.map((line) => line.balanceAfter)).toEqual([100000, 100000, 75000])
    expect(lines[1].cancellationReason).toBe('مبلغ خاطئ')
    expect(summarizeTransactions(lines)).toMatchObject({ totalIn: 100000, totalOut: 25000, closingBalance: 75000, cancelledCount: 1, cancelledValue: 40000 })
  })

  it('labels legacy cancellations without a reason and formats dates independently of OS locale', () => {
    const [line] = readableTransactions([row(4, 2500, 'out', 'voided', '2026-10-01T00:00:00.000Z')])
    expect(line.cancellationReason).toBe('لم يُذكر سبب')
    expect(dateLabel('2026-10-01T00:00:00.000Z')).toBe('01/10/2026')
  })

  it('returns an inclusive custom range and rejects invalid ranges', () => {
    expect(rangeForPeriod('custom', new Date(), '2026-10-01', '2026-10-07')).toEqual({ from: '2026-10-01', to: '2026-10-07' })
    expect(() => rangeForPeriod('custom', new Date(), '2026-10-08', '2026-10-01')).toThrow()
  })

  it('rejects cancellation reasons shorter than three characters', () => {
    expect(validateCancellationReason('')).toBeTruthy()
    expect(validateCancellationReason('لا')).toBeTruthy()
    expect(validateCancellationReason('تكرار')).toBeNull()
  })

  it('keeps Arabic cancellation text in the printable report and handles empty ranges', () => {
    const [line] = readableTransactions([row(5, 9000, 'out', 'voided', '2026-10-01T07:00:00.000Z', 'تكرار')])
    const report = { title: 'التقرير اليومي', from: '01/10/2026', to: '01/10/2026', generatedAt: '01/10/2026 10:00 ص', lines: [line], openingBalance: 0, summary: summarizeTransactions([line]), includeFloats: true }
    const html = createPdfHtml(report)
    expect(html).toContain('تكرار')
    expect(html).toContain('الحركات الملغاة وأسبابها')
    expect(html).toContain('__CAIRO_ARABIC_FONT__')
    expect(createPdfHtml({ ...report, lines: [], summary: summarizeTransactions([]) })).toContain('لا توجد حركات في هذه الفترة')
  })
})
