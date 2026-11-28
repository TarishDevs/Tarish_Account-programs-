export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly'
export type RecurringTemplate = {
  id?: number
  name: string
  type: 'in' | 'out'
  category: string
  amount_iqd: number
  payment_method: string
  captain_id?: number | null
  worker_id?: number | null
  merchant_name?: string | null
  note?: string
  frequency: RecurringFrequency
  interval: number
  day_of_week?: number | null
  day_of_month?: number | 'last' | null
  start_date: string
  end_date?: string | null
  mode: 'auto_post' | 'ask_first'
  remind_days_before: number
  status: 'active' | 'paused' | 'ended'
  next_due_date: string
  last_run_date?: string | null
}

function utcDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = utcDate(value)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function addCalendarDays(value: string, days: number): string {
  const date = utcDate(value)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function dayDifference(start: string, date: string): number {
  return Math.round((utcDate(date).getTime() - utcDate(start).getTime()) / 86_400_000)
}

function monthDifference(start: string, date: string): number {
  const first = utcDate(start)
  const second = utcDate(date)
  return (second.getUTCFullYear() - first.getUTCFullYear()) * 12 + second.getUTCMonth() - first.getUTCMonth()
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
}

function monthlyTargetDate(template: RecurringTemplate, monthIndex: number): string {
  const base = utcDate(template.start_date)
  const absoluteMonth = base.getUTCFullYear() * 12 + base.getUTCMonth() + monthIndex
  const year = Math.floor(absoluteMonth / 12)
  const month = absoluteMonth % 12
  const lastDay = lastDayOfMonth(year, month)
  const requestedDay = template.day_of_month === 'last'
    ? lastDay
    : typeof template.day_of_month === 'number' ? template.day_of_month : base.getUTCDate()
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(requestedDay, lastDay)).padStart(2, '0')}`
}

function yearlyTargetDate(template: RecurringTemplate, yearOffset: number): string {
  const base = utcDate(template.start_date)
  const year = base.getUTCFullYear() + yearOffset
  const month = base.getUTCMonth()
  const lastDay = lastDayOfMonth(year, month)
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(base.getUTCDate(), lastDay)).padStart(2, '0')}`
}

export function firstOccurrenceOnOrAfter(template: RecurringTemplate, fromDate: string): string {
  const from = fromDate < template.start_date ? template.start_date : fromDate
  if (template.frequency === 'daily') {
    const elapsed = dayDifference(template.start_date, from)
    const offset = (template.interval - elapsed % template.interval) % template.interval
    return addCalendarDays(from, offset)
  }
  if (template.frequency === 'weekly') {
    const targetDay = template.day_of_week ?? utcDate(template.start_date).getUTCDay()
    let candidate = from
    const delta = (targetDay - utcDate(candidate).getUTCDay() + 7) % 7
    candidate = addCalendarDays(candidate, delta)
    if (candidate < template.start_date) candidate = addCalendarDays(candidate, 7)
    const startWeek = Math.floor((dayDifference(template.start_date, candidate) - ((targetDay - utcDate(template.start_date).getUTCDay() + 7) % 7)) / 7)
    const offsetWeeks = (template.interval - ((startWeek % template.interval + template.interval) % template.interval)) % template.interval
    return addCalendarDays(candidate, offsetWeeks * 7)
  }
  if (template.frequency === 'monthly') {
    let index = Math.max(0, monthDifference(template.start_date, from))
    const remainder = index % template.interval
    if (remainder) index += template.interval - remainder
    let candidate = monthlyTargetDate(template, index)
    if (candidate < from) candidate = monthlyTargetDate(template, index + template.interval)
    return candidate
  }
  const startYear = utcDate(template.start_date).getUTCFullYear()
  let offset = Math.max(0, utcDate(from).getUTCFullYear() - startYear)
  const remainder = offset % template.interval
  if (remainder) offset += template.interval - remainder
  let candidate = yearlyTargetDate(template, offset)
  if (candidate < from) candidate = yearlyTargetDate(template, offset + template.interval)
  return candidate
}

export function nextOccurrence(template: RecurringTemplate, afterDate: string): string {
  return firstOccurrenceOnOrAfter(template, addCalendarDays(afterDate, 1))
}

export function sixUpcomingOccurrences(template: RecurringTemplate, fromDate: string): string[] {
  const dates: string[] = []
  let candidate = firstOccurrenceOnOrAfter(template, fromDate)
  while (dates.length < 6 && (!template.end_date || candidate <= template.end_date)) {
    dates.push(candidate)
    candidate = nextOccurrence(template, candidate)
  }
  return dates
}

export function dueOccurrenceDates(template: RecurringTemplate, throughDate: string): string[] {
  const dates: string[] = []
  let candidate = template.next_due_date || template.start_date
  while (candidate <= throughDate && (!template.end_date || candidate <= template.end_date)) {
    dates.push(candidate)
    candidate = nextOccurrence(template, candidate)
  }
  return dates
}

export function validateRecurringTemplate(input: Record<string, unknown>): string | null {
  if (typeof input.name !== 'string' || !input.name.trim()) return 'اسم المعاملة مطلوب'
  if (input.type !== 'in' && input.type !== 'out') return 'نوع المعاملة غير صحيح'
  if (typeof input.category !== 'string' || !input.category.trim()) return 'التصنيف مطلوب'
  if (!Number.isSafeInteger(input.amount_iqd) || (input.amount_iqd as number) <= 0) return 'المبلغ يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي'
  if (typeof input.payment_method !== 'string' || !input.payment_method.trim()) return 'طريقة الدفع مطلوبة'
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(String(input.frequency))) return 'تكرار المعاملة غير صحيح'
  if (!Number.isSafeInteger(input.interval) || (input.interval as number) < 1 || (input.interval as number) > 365) return 'الفاصل يجب أن يكون عددًا صحيحًا بين 1 و365'
  if (!isIsoDate(input.start_date) || (input.end_date !== null && input.end_date !== undefined && !isIsoDate(input.end_date))) return 'تاريخ البداية أو النهاية غير صحيح'
  if (typeof input.end_date === 'string' && input.end_date < (input.start_date as string)) return 'تاريخ النهاية يجب ألا يسبق تاريخ البداية'
  if (input.frequency === 'weekly' && (!Number.isInteger(input.day_of_week) || (input.day_of_week as number) < 0 || (input.day_of_week as number) > 6)) return 'اختر يوم الأسبوع للجدولة الأسبوعية'
  if (input.frequency === 'monthly' && input.day_of_month !== 'last' && (!Number.isInteger(input.day_of_month) || (input.day_of_month as number) < 1 || (input.day_of_month as number) > 31)) return 'يوم الشهر يجب أن يكون بين 1 و31 أو آخر يوم'
  if (input.mode !== 'auto_post' && input.mode !== 'ask_first') return 'طريقة الترحيل غير صحيحة'
  if (!Number.isInteger(input.remind_days_before) || (input.remind_days_before as number) < 0 || (input.remind_days_before as number) > 365) return 'أيام التذكير يجب أن تكون بين 0 و365'
  for (const key of ['captain_id', 'worker_id']) {
    const value = input[key]
    if (value !== null && value !== undefined && (!Number.isSafeInteger(value) || (value as number) <= 0)) return 'معرّف العامل أو الكابتن غير صحيح'
  }
  if (input.merchant_name !== null && input.merchant_name !== undefined && typeof input.merchant_name !== 'string') return 'اسم التاجر غير صحيح'
  if (input.note !== undefined && typeof input.note !== 'string') return 'الملاحظة غير صحيحة'
  return null
}
