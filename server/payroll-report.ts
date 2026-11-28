import ExcelJS from 'exceljs'
import type { PayrollWorker } from './payroll-run-router.js'

export type PayrollReportData = {
  month: string
  status: string
  generatedAt: string
  workers: PayrollWorker[]
  adjustments: { worker_id: number; worker_name: string; adjustment_date: string; adjustment_type: string; amount_iqd: number; reason: string; reversed: number }[]
  attendance: { worker_id: number; worker_name: string; attendance_date: string; status: string; reason: string; amount_iqd: number }[]
  payments: { worker_id: number; worker_name: string; amount_iqd: number; payment_method: string; payment_date: string; reason: string; reversed: number }[]
  advances: { worker_name: string; issued_date: string; principal_iqd: number; outstanding_iqd: number; reason: string; payment_method: string }[]
  totals: { baseIqd: number; additionsIqd: number; deductionsIqd: number; advancesOutstandingIqd: number; dueIqd: number; paidIqd: number; remainingIqd: number }
}

const currencyFormat = '#,##0;[Red]-#,##0;0 "د.ع"'
const border = { style: 'thin' as const, color: { argb: 'FFE3E8E4' } }
const headerFill = 'FF263238'

function markRtl(sheet: ExcelJS.Worksheet, landscape = false): void {
  sheet.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }]
  sheet.pageSetup = { paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' }
  sheet.headerFooter.oddFooter = '&P / &N'
}
function heading(sheet: ExcelJS.Worksheet): void {
  sheet.getRow(1).height = 28
  sheet.getRow(1).eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerFill } }
    cell.font = { name: 'Cairo', color: { argb: 'FFFFFFFF' }, bold: true, size: 11 }
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
  })
}
function money(cell: ExcelJS.Cell, color = '263238') {
  cell.numFmt = currencyFormat
  cell.font = { name: 'Cairo', color: { argb: `FF${color}` }, size: 11 }
  cell.alignment = { horizontal: 'right', vertical: 'middle' }
}
function finish(sheet: ExcelJS.Worksheet): void {
  sheet.eachRow((row, index) => { if (index > 1) row.eachCell((cell) => { cell.border = { bottom: border }; cell.font = { name: 'Cairo', ...cell.font }; cell.alignment = { vertical: 'middle', wrapText: true, horizontal: cell.alignment?.horizontal ?? 'right' } }) })
}

export async function buildPayrollWorkbook(report: PayrollReportData): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Tarish Accounting'
  workbook.created = new Date()
  const summary = workbook.addWorksheet('ملخص الرواتب')
  markRtl(summary)
  summary.columns = [{ width: 40 }, { width: 26 }]
  summary.addRow(['Tarish Accounting', ''])
  summary.mergeCells('A1:B1')
  summary.getCell('A1').font = { name: 'Cairo', size: 18, bold: true, color: { argb: headerFill } }
  summary.addRow([`كشف رواتب شهر ${report.month.split('-').reverse().join('/')}`, ''])
  summary.mergeCells('A2:B2')
  summary.addRow(['تاريخ إعداد التقرير', report.generatedAt])
  summary.addRow(['حالة المسير', report.status])
  summary.addRow(['إجمالي الأساسي بعد التناسب', report.totals.baseIqd])
  summary.addRow(['إجمالي الإضافات', report.totals.additionsIqd])
  summary.addRow(['إجمالي الخصومات', report.totals.deductionsIqd])
  summary.addRow(['إجمالي السلف القائمة', report.totals.advancesOutstandingIqd])
  summary.addRow(['إجمالي المستحق', report.totals.dueIqd])
  summary.addRow(['إجمالي المدفوع', report.totals.paidIqd])
  summary.addRow(['المتبقي', report.totals.remainingIqd])
  for (let row = 5; row <= 11; row += 1) { summary.getCell(row, 1).font = { name: 'Cairo', bold: true, color: { argb: 'FF66736F' } }; money(summary.getCell(row, 2)) }
  finish(summary)

  const payroll = workbook.addWorksheet('كشف الموظفين')
  markRtl(payroll, true)
  payroll.columns = [{ width: 7 }, { width: 25 }, { width: 18 }, { width: 14 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 17 }, { width: 16 }]
  payroll.addRow(['#', 'اسم الموظف', 'المسمى الوظيفي', 'أيام العمل', 'الراتب الأساسي', 'الإضافات', 'خصم الغياب', 'خصومات أخرى', 'أقساط السلف', 'صافي الشهر', 'رصيد سابق', 'المدفوع', 'المتبقي'])
  heading(payroll)
  for (const [index, worker] of report.workers.entries()) {
    const row = payroll.addRow([index + 1, worker.worker_name, worker.job_title, `${worker.active_days}/${worker.month_days}`, worker.prorated_base_iqd, worker.additions_iqd, worker.absence_deductions_iqd, worker.other_deductions_iqd, worker.advance_installments_iqd, worker.net_salary_iqd, worker.prior_balance_iqd, worker.paid_iqd, worker.remaining_iqd])
    ;[5, 6, 7, 8, 9, 10, 11, 12, 13].forEach((column) => money(row.getCell(column), [6, 7, 8, 9].includes(column) ? 'A83226' : '263238'))
    const calculation = report.workers[index]
    row.getCell(2).note = `الأساسي + الإضافات - الغياب - الخصومات - أقساط السلف = ${calculation.net_salary_iqd} د.ع`
  }
  if (!report.workers.length) { payroll.addRow(['لا توجد حركات في هذه الفترة']); payroll.mergeCells('A2:M2') }
  payroll.addRow(['', 'الإجمالي', '', '', report.totals.baseIqd, report.totals.additionsIqd, report.workers.reduce((sum, row) => sum + row.absence_deductions_iqd, 0), report.workers.reduce((sum, row) => sum + row.other_deductions_iqd, 0), report.workers.reduce((sum, row) => sum + row.advance_installments_iqd, 0), report.workers.reduce((sum, row) => sum + row.net_salary_iqd, 0), report.workers.reduce((sum, row) => sum + row.prior_balance_iqd, 0), report.totals.paidIqd, report.totals.remainingIqd])
  const totalsRow = payroll.getRow(payroll.rowCount)
  totalsRow.font = { name: 'Cairo', bold: true }
  for (let column = 5; column <= 13; column += 1) money(totalsRow.getCell(column))
  payroll.autoFilter = { from: 'A1', to: 'M1' }
  finish(payroll)

  const adjustmentSheet = workbook.addWorksheet('التسويات')
  markRtl(adjustmentSheet, true)
  adjustmentSheet.columns = [{ width: 25 }, { width: 16 }, { width: 20 }, { width: 18 }, { width: 38 }, { width: 15 }]
  adjustmentSheet.addRow(['الموظف', 'التاريخ', 'النوع', 'المبلغ', 'السبب', 'الحالة']); heading(adjustmentSheet)
  for (const item of report.adjustments) {
    const row = adjustmentSheet.addRow([item.worker_name, item.adjustment_date.split('-').reverse().join('/'), item.adjustment_type, item.amount_iqd, item.reason, item.reversed ? 'معكوسة' : 'نشطة'])
    money(row.getCell(4), item.reversed ? '7C8580' : '263238')
    if (item.reversed) row.eachCell((cell) => { cell.font = { name: 'Cairo', color: { argb: 'FF7C8580' }, strike: true } })
  }
  finish(adjustmentSheet)

  const attendance = workbook.addWorksheet('الغياب والخصومات')
  markRtl(attendance, true)
  attendance.columns = [{ width: 25 }, { width: 16 }, { width: 24 }, { width: 18 }, { width: 38 }]
  attendance.addRow(['الموظف', 'التاريخ', 'الحالة', 'الخصم', 'السبب']); heading(attendance)
  for (const item of report.attendance) { const row = attendance.addRow([item.worker_name, item.attendance_date.split('-').reverse().join('/'), item.status, item.amount_iqd, item.reason]); money(row.getCell(4), 'A83226') }
  finish(attendance)

  const payments = workbook.addWorksheet('الدفعات')
  markRtl(payments, true)
  payments.columns = [{ width: 25 }, { width: 16 }, { width: 18 }, { width: 20 }, { width: 36 }, { width: 15 }]
  payments.addRow(['الموظف', 'التاريخ', 'المبلغ', 'طريقة الدفع', 'السبب', 'الحالة']); heading(payments)
  for (const item of report.payments) { const row = payments.addRow([item.worker_name, item.payment_date.split('-').reverse().join('/'), item.amount_iqd, item.payment_method, item.reason, item.reversed ? 'معكوسة' : 'نشطة']); money(row.getCell(3), item.reversed ? '7C8580' : '263238') }
  finish(payments)

  const advances = workbook.addWorksheet('السلف القائمة')
  markRtl(advances, true)
  advances.columns = [{ width: 25 }, { width: 16 }, { width: 18 }, { width: 18 }, { width: 22 }, { width: 38 }]
  advances.addRow(['الموظف', 'تاريخ الصرف', 'أصل السلفة', 'المتبقي', 'طريقة الصرف', 'السبب']); heading(advances)
  for (const item of report.advances) { const row = advances.addRow([item.worker_name, item.issued_date.split('-').reverse().join('/'), item.principal_iqd, item.outstanding_iqd, item.payment_method, item.reason]); money(row.getCell(3)); money(row.getCell(4), item.outstanding_iqd ? 'A83226' : '237044') }
  finish(advances)
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
