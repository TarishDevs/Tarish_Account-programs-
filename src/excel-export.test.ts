import * as XLSX from 'xlsx'
import { describe, expect, it } from 'vitest'
import { buildExcelReport, type ReportData } from '../server/excel-export'
import { readableTransactions, summarizeTransactions } from '../server/reporting'

const lines = readableTransactions([
  { id: 1, amount: 120000, direction: 'in', status: 'active', occurred_at: '2026-10-01T07:00:00.000Z', category: 'أجور التوصيل', payment_method: 'نقدي', description: 'استلام COD', reference: 'ORD-1001' },
  { id: 2, amount: 40000, direction: 'out', status: 'voided', occurred_at: '2026-10-01T08:00:00.000Z', category: 'دفع للتاجر', payment_method: 'نقدي', description: 'دفع مكرر', reference: 'ORD-1002', void_reason: 'تكرار' },
])
const report: ReportData = { title: 'التقرير اليومي', from: '01/10/2026', to: '01/10/2026', generatedAt: '01/10/2026 10:00 ص', lines, openingBalance: 30000, closingBalance: summarizeTransactions(lines, 30000).closingBalance, cashDifference: null, outstandingCaptains: null, summary: summarizeTransactions(lines, 30000), categories: [{ name: 'أجور التوصيل', amount: 120000, count: 1 }], payments: [{ name: 'نقدي', amount: 120000, count: 1 }], includeFloats: true }

describe('Excel report', () => {
  it('writes real numeric amounts, RTL sheets, formatted dates, and cancellation reasons', async () => {
    const buffer = await buildExcelReport(report)
    const workbook = XLSX.read(buffer, { type: 'array', cellStyles: true })
    expect(workbook.SheetNames).toEqual(['الملخص', 'الحركات', 'الملغاة', 'العهد', 'حسب التصنيف'])
    const sheet = workbook.Sheets['الحركات']
    expect(sheet.B2.v).toBe('01/10/2026')
    expect(sheet.I2.v).toBe(120000)
    expect(typeof sheet.I2.v).toBe('number')
    expect(sheet.J2.v).toBe('-')
    expect(sheet.I2.z).toContain('د.ع')
     expect(sheet.L3.v).toBe('ملغاة')
     expect(sheet.M3.v).toBe('تكرار')
    expect(sheet.K3.v).toBe(120000)
  })

  it('produces a valid workbook with an empty-period message', async () => {
    const empty: ReportData = { ...report, lines: [], summary: summarizeTransactions([]), closingBalance: 0, categories: [], payments: [] }
    const workbook = XLSX.read(await buildExcelReport(empty), { type: 'array' })
    expect(workbook.Sheets['الحركات'].A2.v).toBe('لا توجد حركات في هذه الفترة')
  })
})
