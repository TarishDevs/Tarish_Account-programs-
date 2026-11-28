export type ProrationInput = { monthlySalaryIqd: number; hireDate: string; endDate: string | null; month: string }
export type ProrationResult = { activeDays: number; monthDays: number; proratedSalaryIqd: number; periodStart: string | null; periodEnd: string | null }
export type EffectiveSalary = { salary_iqd: number; effective_from: string }

export function prorateSalaryHistory(history: EffectiveSalary[], hireDate: string, endDate: string | null, month: string): ProrationResult {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !/^\d{4}-\d{2}-\d{2}$/.test(hireDate) || (endDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(endDate))) throw new Error('بيانات فترة الراتب غير صحيحة')
  const [year, monthNumber] = month.split('-').map(Number)
  const monthDays = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const first = `${month}-01`
  const last = `${month}-${String(monthDays).padStart(2, '0')}`
  const periodStart = hireDate > first ? hireDate : first
  const periodEnd = endDate && endDate < last ? endDate : last
  if (periodStart > periodEnd) return { activeDays: 0, monthDays, proratedSalaryIqd: 0, periodStart: null, periodEnd: null }
  const records = [...history].filter((record) => record.effective_from <= periodEnd).sort((left, right) => left.effective_from.localeCompare(right.effective_from))
  if (records.some((record) => !Number.isSafeInteger(record.salary_iqd) || record.salary_iqd < 0)) throw new Error('سجل الراتب يحتوي قيمة غير صحيحة')
  let activeDays = 0
  let weightedSalary = 0n
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    const next = records[index + 1]
    const start = record.effective_from > periodStart ? record.effective_from : periodStart
    const segmentEndLimit = next ? new Date(`${next.effective_from}T00:00:00.000Z`).getTime() - 86400000 : new Date(`${periodEnd}T00:00:00.000Z`).getTime()
    const segmentEnd = new Date(Math.min(segmentEndLimit, new Date(`${periodEnd}T00:00:00.000Z`).getTime())).toISOString().slice(0, 10)
    if (start > periodEnd || segmentEnd < start) continue
    const days = Number(segmentEnd.slice(8, 10)) - Number(start.slice(8, 10)) + 1
    activeDays += days
    weightedSalary += BigInt(record.salary_iqd) * BigInt(days)
  }
  const proratedSalaryIqd = Number((weightedSalary + BigInt(Math.floor(monthDays / 2))) / BigInt(monthDays))
  return { activeDays, monthDays, proratedSalaryIqd, periodStart, periodEnd }
}

export function prorateSalary({ monthlySalaryIqd, hireDate, endDate, month }: ProrationInput): ProrationResult {
  if (!Number.isSafeInteger(monthlySalaryIqd) || monthlySalaryIqd < 0) throw new Error('الراتب يجب أن يكون عددًا صحيحًا غير سالب')
  return prorateSalaryHistory([{ salary_iqd: monthlySalaryIqd, effective_from: '0001-01-01' }], hireDate, endDate, month)
}

export type PayrollLineInput = { proratedBaseIqd: number; additionsIqd: number; absenceDeductionsIqd: number; otherDeductionsIqd: number; scheduledAdvanceIqd: number; priorBalanceIqd: number }
export type PayrollLineResult = { netSalaryIqd: number; appliedAdvanceIqd: number; deferredAdvanceIqd: number; dueTotalIqd: number }

export function calculatePayrollLine(input: PayrollLineInput): PayrollLineResult {
  for (const value of Object.values(input)) if (!Number.isSafeInteger(value) || value < 0) throw new Error('قيم مسير الرواتب يجب أن تكون أعدادًا صحيحة غير سالبة')
  const beforeAdvance = BigInt(input.proratedBaseIqd) + BigInt(input.additionsIqd) - BigInt(input.absenceDeductionsIqd) - BigInt(input.otherDeductionsIqd)
  const available = beforeAdvance > 0n ? beforeAdvance : 0n
  const scheduled = BigInt(input.scheduledAdvanceIqd)
  const appliedAdvanceIqd = Number(available < scheduled ? available : scheduled)
  const deferredAdvanceIqd = input.scheduledAdvanceIqd - appliedAdvanceIqd
  const net = available - BigInt(appliedAdvanceIqd)
  const netSalaryIqd = Number(net)
  const dueTotalIqd = input.priorBalanceIqd + netSalaryIqd
  if (!Number.isSafeInteger(dueTotalIqd)) throw new Error('إجمالي مستحق الراتب يتجاوز الحد الآمن')
  return { netSalaryIqd, appliedAdvanceIqd, deferredAdvanceIqd, dueTotalIqd }
}

export function monthAfter(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('الشهر غير صحيح')
  const [year, monthNumber] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, monthNumber, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}
