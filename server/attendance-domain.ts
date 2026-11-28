export type AttendanceStatus = 'present' | 'unexcused_absence' | 'excused_absence' | 'paid_leave' | 'half_day' | 'late'
export type DailyRateBasis = 'fixed30' | 'working_days'
export type LateMode = 'disabled' | 'fixed' | 'every_n'

export type AttendanceRules = {
  dailyRateBasis: DailyRateBasis
  unexcusedMultiplierMilli: number
  excusedMultiplierMilli: number
  halfDayMultiplierMilli: number
  graceAbsences: number
  lateMode: LateMode
  lateFixedIqd: number
  lateEveryCount: number
  lateEveryDaysMilli: number
}

export type AttendanceMark = { date: string; status: AttendanceStatus; dailyRateIqd: number }
export type AttendanceDeduction = { date: string; type: string; amountIqd: number; reason: string }

export function calculateDailyRate(monthlySalaryIqd: number, denominator: number): number {
  if (!Number.isSafeInteger(monthlySalaryIqd) || monthlySalaryIqd < 0 || !Number.isSafeInteger(denominator) || denominator <= 0) throw new Error('أساس احتساب الأجر اليومي غير صحيح')
  return Number((BigInt(monthlySalaryIqd) + BigInt(Math.floor(denominator / 2))) / BigInt(denominator))
}

export function countWorkingDays(month: string, weeklyOffDays: number[], holidays: Set<string>): number {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('الشهر يجب أن يكون بصيغة سنة-شهر')
  const [year, monthNumber] = month.split('-').map(Number)
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  let count = 0
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(Date.UTC(year, monthNumber - 1, day))
    const iso = `${month}-${String(day).padStart(2, '0')}`
    if (!weeklyOffDays.includes(date.getUTCDay()) && !holidays.has(iso)) count += 1
  }
  return count
}

function scaledAmount(dailyRateIqd: number, multiplierMilli: number): number {
  if (!Number.isSafeInteger(dailyRateIqd) || dailyRateIqd < 0 || !Number.isSafeInteger(multiplierMilli) || multiplierMilli < 0) throw new Error('قاعدة الخصم غير صحيحة')
  const rounded = (BigInt(dailyRateIqd) * BigInt(multiplierMilli) + 500n) / 1000n
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('قيمة الخصم تتجاوز الحد الآمن')
  return Number(rounded)
}

export function calculateAttendanceDeductions(marks: AttendanceMark[], rules: AttendanceRules): AttendanceDeduction[] {
  const deductions: AttendanceDeduction[] = []
  const ordered = [...marks].sort((left, right) => left.date.localeCompare(right.date))
  let unexcusedCount = 0
  let lateCount = 0

  for (const mark of ordered) {
    if (mark.status === 'unexcused_absence') {
      unexcusedCount += 1
      if (unexcusedCount > rules.graceAbsences) {
        const amountIqd = scaledAmount(mark.dailyRateIqd, rules.unexcusedMultiplierMilli)
        if (amountIqd > 0) deductions.push({ date: mark.date, type: 'unexcused_absence', amountIqd, reason: `غياب بدون إذن، معامل ${rules.unexcusedMultiplierMilli / 1000}` })
      }
    } else if (mark.status === 'excused_absence') {
      const amountIqd = scaledAmount(mark.dailyRateIqd, rules.excusedMultiplierMilli)
      if (amountIqd > 0) deductions.push({ date: mark.date, type: 'excused_absence', amountIqd, reason: `غياب بإذن، معامل ${rules.excusedMultiplierMilli / 1000}` })
    } else if (mark.status === 'half_day') {
      const amountIqd = scaledAmount(mark.dailyRateIqd, rules.halfDayMultiplierMilli)
      if (amountIqd > 0) deductions.push({ date: mark.date, type: 'half_day', amountIqd, reason: `نصف يوم، معامل ${rules.halfDayMultiplierMilli / 1000}` })
    } else if (mark.status === 'late') {
      lateCount += 1
      if (rules.lateMode === 'fixed' && rules.lateFixedIqd > 0) deductions.push({ date: mark.date, type: 'late', amountIqd: rules.lateFixedIqd, reason: 'خصم تأخير حسب المبلغ الثابت المعتمد' })
      if (rules.lateMode === 'every_n' && rules.lateEveryCount > 0 && lateCount % rules.lateEveryCount === 0) {
        const amountIqd = scaledAmount(mark.dailyRateIqd, rules.lateEveryDaysMilli)
        if (amountIqd > 0) deductions.push({ date: mark.date, type: 'late', amountIqd, reason: `جزاء بلوغ ${rules.lateEveryCount} مرات تأخير` })
      }
    }
  }
  return deductions
}
