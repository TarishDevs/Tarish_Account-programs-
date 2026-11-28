import ExcelJS from 'exceljs'
import { dateLabel, timeLabel, type ReportLine } from './reporting.js'

export type ReportData = {
  title: string
  from: string
  to: string
  generatedAt: string
  lines: ReportLine[]
  openingBalance: number | null
  closingBalance: number
  cashDifference: number | null
  outstandingCaptains: number | null
  summary: ReturnType<typeof import('./reporting.js').summarizeTransactions>
  categories: { name: string; amount: number; count: number }[]
  payments: { name: string; amount: number; count: number }[]
  includeFloats: boolean
  recurringSummary?: {
    plannedCount: number
    plannedInCount: number
    plannedOutCount: number
    plannedIn: number
    plannedOut: number
    postedCount: number
    postedInCount: number
    postedOutCount: number
    postedIn: number
    postedOut: number
    pendingCount: number
  }
  warning?: string
}

const amber = 'B7791F'
const dark = '263238'
const muted = '66736F'
const border = { style: 'thin' as const, color: { argb: 'FFE0E5E1' } }
const amountFormat = '#,##0;[Red]-#,##0;0'

function setup(sheet: ExcelJS.Worksheet, landscape = false) {
  sheet.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }]
  sheet.pageSetup = { paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToWidth: 1, fitToHeight: 0, horizontalDpi: 300, verticalDpi: 300, margins: { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } }
  sheet.pageSetup.printTitlesRow = '1:1'
  sheet.headerFooter.oddFooter = '&P / &N'
  sheet.eachRow({ includeEmpty: true }, (row) => row.eachCell({ includeEmpty: true }, (cell) => { cell.font = { name: 'Cairo', size: 11 }; cell.alignment = { vertical: 'middle', wrapText: true } }))
}

function styleHeader(row: ExcelJS.Row) {
  row.height = 30
  row.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${dark}` } }; cell.font = { name: 'Cairo', bold: true, color: { argb: 'FFFFFFFF' }, size: 11 }; cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; cell.border = { bottom: { style: 'medium', color: { argb: `FF${amber}` } } } })
}

function styleMoney(cell: ExcelJS.Cell, color: string) {
  cell.numFmt = `${amountFormat} "د.ع"`
  cell.alignment = { horizontal: 'right', vertical: 'middle' }
  cell.font = { name: 'Cairo', color: { argb: `FF${color}` }, size: 11 }
}

function addSummary(workbook: ExcelJS.Workbook, report: ReportData) {
  const sheet = workbook.addWorksheet('الملخص', { views: [{ rightToLeft: true }] })
  sheet.columns = [{ width: 36 }, { width: 25 }, { width: 55 }]
  sheet.addRow(['Tarish Accounting', '', ''])
  sheet.mergeCells('A1:C1')
  sheet.getRow(1).height = 34
  sheet.getCell('A1').font = { name: 'Cairo', size: 18, bold: true, color: { argb: `FF${dark}` } }
  sheet.addRow([report.title, '', ''])
  sheet.mergeCells('A2:C2')
  sheet.addRow(['الفترة', `من ${report.from} إلى ${report.to}`, ''])
  sheet.addRow(['تاريخ ووقت إعداد التقرير', report.generatedAt, ''])
  if (report.warning) { sheet.addRow(['تنبيه', report.warning, '']); sheet.mergeCells('B5:C5'); sheet.getCell('A5').font = { bold: true, color: { argb: 'FFB42318' } } }
  const metrics: [string, number | string][] = [
    ['الرصيد الافتتاحي', report.openingBalance ?? 'غير مسجل'],
    ['إجمالي الداخل النشط', report.summary.totalIn],
    ['إجمالي الخارج النشط', report.summary.totalOut],
    ['الرصيد اليومي', report.openingBalance === null ? 'غير مسجل' : report.closingBalance],
    ['فرق جرد النقد', report.cashDifference ?? 'غير مسجل'],
    ['العهد المستحقة مع الكباتن', report.outstandingCaptains ?? 'لا توجد بيانات عهد'],
    ['عدد الحركات النشطة', report.summary.activeCount],
    ['عدد الحركات الملغاة', report.summary.cancelledCount],
    ['قيمة الحركات الملغاة (مستبعدة من الإجماليات)', report.summary.cancelledValue],
  ]
  const startRow = report.warning ? 6 : 5
  metrics.forEach(([label, value], index) => {
    const row = sheet.getRow(startRow + index)
    row.getCell(1).value = label
    row.getCell(2).value = value
    row.getCell(1).font = { name: 'Cairo', bold: true, color: { argb: `FF${muted}` } }
    if (typeof value === 'number') styleMoney(row.getCell(2), dark)
    row.eachCell((cell) => { cell.border = { bottom: border }; cell.alignment = { vertical: 'middle', wrapText: true } })
  })
  sheet.addRow([])
  sheet.addRow(['ملاحظة', 'لم تُسجل بيانات العهد أو إقفال اليوم لهذه الفترة.', ''])
  sheet.mergeCells(`B${startRow + metrics.length + 1}:C${startRow + metrics.length + 1}`)
  return sheet
}

function addTransactions(workbook: ExcelJS.Workbook, report: ReportData) {
  const sheet = workbook.addWorksheet('الحركات')
  setup(sheet, true)
  sheet.columns = [ { width: 7 }, { width: 14 }, { width: 12 }, { width: 13 }, { width: 20 }, { width: 18 }, { width: 26 }, { width: 17 }, { width: 17 }, { width: 17 }, { width: 19 }, { width: 13 }, { width: 24 }, { width: 19 }, { width: 36 } ]
  const header = ['#', 'التاريخ', 'الوقت', 'النوع', 'التصنيف', 'الكابتن', 'التاجر / رقم الطلب', 'طريقة الدفع', 'داخل', 'خارج', 'الرصيد بعد الحركة', 'الحالة', 'سبب الإلغاء', 'تاريخ الإلغاء', 'ملاحظات']
  sheet.addRow(header)
  styleHeader(sheet.getRow(1))
  if (!report.lines.length) {
    sheet.addRow(['لا توجد حركات في هذه الفترة'])
    sheet.mergeCells('A2:O2')
  }
  let previousDay = ''
  let subtotalIn = 0
  let subtotalOut = 0
  for (const line of report.lines) {
    if (previousDay && line.dateLabel !== previousDay && report.from !== report.to) {
      const subtotal = sheet.addRow(['', '', '', '', `مجموع يوم ${previousDay}`, '', '', '', subtotalIn, subtotalOut, '', '', '', '', ''])
      subtotal.font = { name: 'Cairo', bold: true, color: { argb: `FF${dark}` } }
      styleMoney(subtotal.getCell(9), '21805E'); styleMoney(subtotal.getCell(10), 'B42318')
      subtotalIn = 0; subtotalOut = 0
    }
    previousDay = line.dateLabel
    const cancelled = line.status === 'voided'
    const activeIn = !cancelled && line.direction === 'in' ? line.amount : 0
    const activeOut = !cancelled && line.direction === 'out' ? line.amount : 0
    subtotalIn += activeIn; subtotalOut += activeOut
    const displayedIn = line.direction === 'in' ? line.amount : '-'
    const displayedOut = line.direction === 'out' ? line.amount : '-'
    const row = sheet.addRow([line.rowNumber, line.dateLabel, line.timeLabel, line.typeLabel, line.category, '—', line.merchant_name || line.reference || line.readableReference, line.payment_method || '—', displayedIn, displayedOut, line.balanceAfter, line.statusLabel, line.cancellationReason || '—', line.voided_at ? line.dateLabel : '—', line.description || '—'])
    if (cancelled) {
      row.eachCell((cell, columnNumber) => { cell.font = { name: 'Cairo', color: { argb: 'FF7C8580' }, strike: [9, 10].includes(columnNumber) }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F4F3' } } })
      row.getCell(12).font = { name: 'Cairo', bold: true, color: { argb: 'FFB42318' } }
      row.getCell(13).font = { name: 'Cairo', color: { argb: 'FFB42318' } }
      if (typeof displayedIn === 'number') { styleMoney(row.getCell(9), '7C8580'); row.getCell(9).font.strike = true }
      if (typeof displayedOut === 'number') { styleMoney(row.getCell(10), '7C8580'); row.getCell(10).font.strike = true }
    } else {
      if (activeIn) styleMoney(row.getCell(9), '21805E')
      if (activeOut) styleMoney(row.getCell(10), 'B42318')
      styleMoney(row.getCell(11), dark)
    }
    row.eachCell((cell) => { cell.border = { bottom: border }; cell.alignment = { vertical: 'middle', wrapText: true, horizontal: 'right' } })
  }
  if (previousDay && report.from !== report.to) {
    const subtotal = sheet.addRow(['', '', '', '', `مجموع يوم ${previousDay}`, '', '', '', subtotalIn, subtotalOut, '', '', '', '', ''])
    subtotal.font = { name: 'Cairo', bold: true, color: { argb: `FF${dark}` } }
    styleMoney(subtotal.getCell(9), '21805E'); styleMoney(subtotal.getCell(10), 'B42318')
  }
  if (report.lines.length) {
    const totals = sheet.addRow(['', '', '', '', 'الإجمالي النشط', '', '', '', report.summary.totalIn, report.summary.totalOut, report.closingBalance, '', '', '', ''])
    totals.font = { name: 'Cairo', bold: true, color: { argb: `FF${dark}` } }
    styleMoney(totals.getCell(9), '21805E'); styleMoney(totals.getCell(10), 'B42318'); styleMoney(totals.getCell(11), dark)
  }
  sheet.autoFilter = { from: 'A1', to: 'O1' }
  sheet.pageSetup.printArea = `A1:O${Math.max(sheet.rowCount, 2)}`
  return sheet
}

function addCancelled(workbook: ExcelJS.Workbook, report: ReportData) {
  const sheet = workbook.addWorksheet('الملغاة')
  setup(sheet, true)
  sheet.columns = [{ width: 16 }, { width: 15 }, { width: 18 }, { width: 22 }, { width: 30 }, { width: 22 }, { width: 22 }]
  sheet.addRow(['التاريخ الأصلي', 'النوع', 'المبلغ', 'الكابتن', 'سبب الإلغاء', 'ألغيت بواسطة', 'وقت الإلغاء'])
  styleHeader(sheet.getRow(1))
  const rows = report.lines.filter((line) => line.status === 'voided')
  if (!rows.length) { sheet.addRow(['لا توجد حركات ملغاة في هذه الفترة']); sheet.mergeCells('A2:G2') }
  for (const line of rows) {
    const row = sheet.addRow([line.dateLabel, line.typeLabel, line.amount, '—', line.cancellationReason, line.cancelled_by || 'لم يُذكر', line.voided_at ? `${dateLabel(line.voided_at)} ${timeLabel(line.voided_at)}` : '—'])
    styleMoney(row.getCell(3), 'B42318')
  }
  if (rows.length) { const total = sheet.addRow(['الإجمالي الملغى', '', report.summary.cancelledValue]); total.font = { name: 'Cairo', bold: true }; styleMoney(total.getCell(3), 'B42318') }
  sheet.autoFilter = { from: 'A1', to: 'G1' }
  return sheet
}

function addFloats(workbook: ExcelJS.Workbook, report: ReportData) {
  const sheet = workbook.addWorksheet('العهد', { views: [{ rightToLeft: true }] })
  sheet.columns = [{ width: 24 }, { width: 19 }, { width: 19 }, { width: 19 }, { width: 19 }, { width: 24 }]
  sheet.addRow(['الكابتن', 'العهد المصروفة', 'المبالغ المسوّاة', 'المتبقي', 'الفروقات', 'الحالة'])
  styleHeader(sheet.getRow(1))
  sheet.addRow([report.includeFloats ? 'لا توجد بيانات عهد للكباتن في قاعدة البيانات الحالية' : 'تم استبعاد العهد حسب اختيار المستخدم'])
  sheet.mergeCells('A2:F2')
  return sheet
}

function addBreakdown(workbook: ExcelJS.Workbook, report: ReportData) {
  const sheet = workbook.addWorksheet('حسب التصنيف', { views: [{ rightToLeft: true }] })
  sheet.columns = [{ width: 32 }, { width: 22 }, { width: 22 }]
  sheet.addRow(['التصنيف', 'المبلغ النشط', 'عدد الحركات'])
  styleHeader(sheet.getRow(1))
  for (const category of report.categories) { const row = sheet.addRow([category.name, category.amount, category.count]); styleMoney(row.getCell(2), dark) }
  sheet.addRow([])
  sheet.addRow(['طريقة الدفع', 'المبلغ النشط', 'عدد الحركات'])
  styleHeader(sheet.getRow(sheet.rowCount))
  for (const payment of report.payments) { const row = sheet.addRow([payment.name, payment.amount, payment.count]); styleMoney(row.getCell(2), dark) }
  return sheet
}

function addRecurring(workbook: ExcelJS.Workbook, report: ReportData) {
  if (!report.recurringSummary) return
  const sheet = workbook.addWorksheet('المتكررة', { views: [{ rightToLeft: true }] })
  sheet.columns = [{ width: 38 }, { width: 24 }, { width: 24 }]
  sheet.addRow(['المعاملات المتكررة · المخطط والمنفذ', 'القيمة', 'عدد الاستحقاقات'])
  styleHeader(sheet.getRow(1))
  const rows: [string, number, number][] = [
    ['المخطط · داخل', report.recurringSummary.plannedIn, report.recurringSummary.plannedInCount],
    ['المخطط · خارج', report.recurringSummary.plannedOut, report.recurringSummary.plannedOutCount],
    ['المرحّل · داخل', report.recurringSummary.postedIn, report.recurringSummary.postedInCount],
    ['المرحّل · خارج', report.recurringSummary.postedOut, report.recurringSummary.postedOutCount],
    ['بانتظار التأكيد أو فاشل', 0, report.recurringSummary.pendingCount],
  ]
  for (const [label, value, count] of rows) {
    const row = sheet.addRow([label, value, count])
    if (value) styleMoney(row.getCell(2), dark)
  }
  return sheet
}

export async function buildExcelReport(report: ReportData): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Tarish Accounting'
  workbook.created = new Date()
  addSummary(workbook, report)
  addTransactions(workbook, report)
  addCancelled(workbook, report)
  addFloats(workbook, report)
  addBreakdown(workbook, report)
  addRecurring(workbook, report)
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
