import { Router } from 'express'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { calculateAttendanceDeductions, calculateDailyRate, countWorkingDays, type AttendanceRules, type AttendanceStatus } from './attendance-domain.js'
import { isIsoDate } from './workers-domain.js'

type ConfigRow = AttendanceRules & { weekly_off_days_json: string; id: number }
type WorkerRuleRow = { daily_rate_basis: AttendanceRules['dailyRateBasis'] | null; unexcused_multiplier_milli: number | null; excused_multiplier_milli: number | null; half_day_multiplier_milli: number | null; grace_absences: number | null; late_mode: AttendanceRules['lateMode'] | null; late_fixed_iqd: number | null; late_every_count: number | null; late_every_days_milli: number | null }
const statuses: AttendanceStatus[] = ['present', 'unexcused_absence', 'excused_absence', 'paid_leave', 'half_day', 'late']
const dateToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const validMonth = (month: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
const monthBounds = (month: string) => ({ first: `${month}-01`, last: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) })

function audit(db: DatabaseSync, type: string, id: number, action: string, reason: string, details: unknown): void {
  db.prepare('INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details) VALUES (NULL, ?, ?, ?, ?, ?, ?)')
    .run(action, reason, type, id, 'المستخدم المحلي', JSON.stringify(details))
}

function readConfig(db: DatabaseSync): ConfigRow {
  const row = db.prepare('SELECT * FROM attendance_config WHERE id = 1').get() as { id: number; daily_rate_basis: AttendanceRules['dailyRateBasis']; unexcused_multiplier_milli: number; excused_multiplier_milli: number; half_day_multiplier_milli: number; grace_absences: number; late_mode: AttendanceRules['lateMode']; late_fixed_iqd: number; late_every_count: number; late_every_days_milli: number; weekly_off_days_json: string }
  return { id: row.id, dailyRateBasis: row.daily_rate_basis, unexcusedMultiplierMilli: row.unexcused_multiplier_milli, excusedMultiplierMilli: row.excused_multiplier_milli, halfDayMultiplierMilli: row.half_day_multiplier_milli, graceAbsences: row.grace_absences, lateMode: row.late_mode, lateFixedIqd: row.late_fixed_iqd, lateEveryCount: row.late_every_count, lateEveryDaysMilli: row.late_every_days_milli, weekly_off_days_json: row.weekly_off_days_json }
}

function weeklyOffDays(config: ConfigRow): number[] {
  const parsed = JSON.parse(config.weekly_off_days_json) as unknown
  return Array.isArray(parsed) ? parsed.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6) : [5]
}

function readHolidays(db: DatabaseSync, month?: string): { holiday_date: string; name: string }[] {
  return month
    ? db.prepare('SELECT holiday_date, name FROM public_holidays WHERE substr(holiday_date, 1, 7) = ? ORDER BY holiday_date').all(month) as { holiday_date: string; name: string }[]
    : db.prepare('SELECT holiday_date, name FROM public_holidays ORDER BY holiday_date').all() as { holiday_date: string; name: string }[]
}

function validateRuleSet(input: Record<string, unknown>, current: ConfigRow) {
  const dailyRateBasis = input.dailyRateBasis ?? current.dailyRateBasis
  const unexcusedMultiplierMilli = input.unexcusedMultiplierMilli ?? current.unexcusedMultiplierMilli
  const excusedMultiplierMilli = input.excusedMultiplierMilli ?? current.excusedMultiplierMilli
  const halfDayMultiplierMilli = input.halfDayMultiplierMilli ?? current.halfDayMultiplierMilli
  const graceAbsences = input.graceAbsences ?? current.graceAbsences
  const lateMode = input.lateMode ?? current.lateMode
  const lateFixedIqd = input.lateFixedIqd ?? current.lateFixedIqd
  const lateEveryCount = input.lateEveryCount ?? current.lateEveryCount
  const lateEveryDaysMilli = input.lateEveryDaysMilli ?? current.lateEveryDaysMilli
  const weeklyOffDays = input.weeklyOffDays ?? weeklyOffDaysFrom(current)
  if (!['fixed30', 'working_days'].includes(String(dailyRateBasis))) return { error: 'أساس الأجر اليومي غير صحيح' }
  for (const multiplier of [unexcusedMultiplierMilli, excusedMultiplierMilli, halfDayMultiplierMilli, lateEveryDaysMilli]) {
    if (typeof multiplier !== 'number' || !Number.isSafeInteger(multiplier) || multiplier < 0 || multiplier > 100000) return { error: 'معامل الخصم يجب أن يكون عددًا صحيحًا ضمن الحدود المسموحة' }
  }
  if (typeof graceAbsences !== 'number' || !Number.isSafeInteger(graceAbsences) || graceAbsences < 0 || graceAbsences > 31) return { error: 'عدد أيام السماح غير صحيح' }
  if (!['disabled', 'fixed', 'every_n'].includes(String(lateMode))) return { error: 'قاعدة التأخير غير صحيحة' }
  if (typeof lateFixedIqd !== 'number' || !Number.isSafeInteger(lateFixedIqd) || lateFixedIqd < 0) return { error: 'خصم التأخير الثابت يجب أن يكون دينارًا صحيحًا' }
  if (typeof lateEveryCount !== 'number' || !Number.isSafeInteger(lateEveryCount) || lateEveryCount < 1 || lateEveryCount > 31) return { error: 'عدد مرات التأخير غير صحيح' }
  if (!Array.isArray(weeklyOffDays) || weeklyOffDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) || new Set(weeklyOffDays).size !== weeklyOffDays.length || weeklyOffDays.length > 6) return { error: 'أيام العطلة الأسبوعية غير صحيحة' }
  return { value: { dailyRateBasis, unexcusedMultiplierMilli, excusedMultiplierMilli, halfDayMultiplierMilli, graceAbsences, lateMode, lateFixedIqd, lateEveryCount, lateEveryDaysMilli, weeklyOffDays } as AttendanceRules & { weeklyOffDays: number[] } }
}

function weeklyOffDaysFrom(config: ConfigRow) { return weeklyOffDays(config) }

function rulesForWorker(db: DatabaseSync, config: ConfigRow, workerId: number): AttendanceRules {
  const override = db.prepare('SELECT * FROM worker_deduction_rules WHERE worker_id = ?').get(workerId) as WorkerRuleRow | undefined
  return {
    dailyRateBasis: override?.daily_rate_basis ?? config.dailyRateBasis,
    unexcusedMultiplierMilli: override?.unexcused_multiplier_milli ?? config.unexcusedMultiplierMilli,
    excusedMultiplierMilli: override?.excused_multiplier_milli ?? config.excusedMultiplierMilli,
    halfDayMultiplierMilli: override?.half_day_multiplier_milli ?? config.halfDayMultiplierMilli,
    graceAbsences: override?.grace_absences ?? config.graceAbsences,
    lateMode: override?.late_mode ?? config.lateMode,
    lateFixedIqd: override?.late_fixed_iqd ?? config.lateFixedIqd,
    lateEveryCount: override?.late_every_count ?? config.lateEveryCount,
    lateEveryDaysMilli: override?.late_every_days_milli ?? config.lateEveryDaysMilli,
  }
}

function recalculateWorkerMonth(db: DatabaseSync, workerId: number, month: string): void {
  const config = readConfig(db)
  const rules = rulesForWorker(db, config, workerId)
  const daysOff = weeklyOffDays(config)
  const holidays = new Set(readHolidays(db, month).map((holiday) => holiday.holiday_date))
  const workingDays = countWorkingDays(month, daysOff, holidays)
  const denominator = rules.dailyRateBasis === 'fixed30' ? 30 : workingDays
  const marks = db.prepare('SELECT attendance_date, status FROM attendance_marks WHERE worker_id = ? AND substr(attendance_date, 1, 7) = ? ORDER BY attendance_date').all(workerId, month) as { attendance_date: string; status: AttendanceStatus }[]
  const rateMarks = marks.filter((mark) => !daysOff.includes(new Date(`${mark.attendance_date}T12:00:00Z`).getUTCDay()) && !holidays.has(mark.attendance_date))
  const calculationMarks = rateMarks.map((mark) => {
    const salary = db.prepare('SELECT salary_iqd FROM worker_salary_history WHERE worker_id = ? AND effective_from <= ? ORDER BY effective_from DESC, id DESC LIMIT 1').get(workerId, mark.attendance_date) as { salary_iqd: number } | undefined
    return { date: mark.attendance_date, status: mark.status, dailyRateIqd: salary ? calculateDailyRate(salary.salary_iqd, denominator) : 0 }
  })
  const computed = calculateAttendanceDeductions(calculationMarks, rules)
  const overrideRows = db.prepare(`SELECT o.* FROM attendance_deduction_overrides o
    WHERE o.worker_id = ? AND substr(o.attendance_date, 1, 7) = ?
      AND o.id = (SELECT MAX(latest.id) FROM attendance_deduction_overrides latest WHERE latest.worker_id = o.worker_id AND latest.attendance_date = o.attendance_date)`)
    .all(workerId, month) as { attendance_date: string; attendance_status: AttendanceStatus; amount_iqd: number; note: string }[]
  const overrides = new Map(overrideRows.map((row) => [row.attendance_date, row]))

  const oldEntries = db.prepare(`SELECT e.* FROM attendance_deduction_events e
    WHERE e.worker_id = ? AND substr(e.attendance_date, 1, 7) = ? AND e.event_type = 'deduction'
      AND NOT EXISTS (SELECT 1 FROM attendance_deduction_events r WHERE r.reversal_of_id = e.id)`)
    .all(workerId, month) as { id: number; attendance_date: string; amount_iqd: number; reason: string; deduction_type: string; source: string }[]
  const reverse = db.prepare(`INSERT INTO attendance_deduction_events (worker_id, attendance_date, deduction_type, source, event_type, amount_iqd, reason, reversal_of_id)
    VALUES (?, ?, ?, ?, 'reversal', ?, ?, ?)`)
  for (const entry of oldEntries) reverse.run(workerId, entry.attendance_date, entry.deduction_type, entry.source, -entry.amount_iqd, `عكس إعادة احتساب: ${entry.reason}`, entry.id)

  const insert = db.prepare(`INSERT INTO attendance_deduction_events (worker_id, attendance_date, deduction_type, source, event_type, amount_iqd, reason)
    VALUES (?, ?, ?, ?, 'deduction', ?, ?)`)
  const currentStatuses = new Map(marks.map((mark) => [mark.attendance_date, mark.status]))
  for (const [date, override] of overrides) {
    if (currentStatuses.get(date) !== override.attendance_status) continue
    insert.run(workerId, date, 'manual_override', 'manual', override.amount_iqd, override.note)
  }
  for (const line of computed) {
    if (currentStatuses.get(line.date) === overrides.get(line.date)?.attendance_status) continue
    insert.run(workerId, line.date, line.type, 'attendance', line.amountIqd, line.reason)
  }
}

function recalculateOpenMonths(db: DatabaseSync, workerId?: number): void {
  const currentMonth = dateToday().slice(0, 7)
  const entries = workerId == null
    ? db.prepare('SELECT DISTINCT worker_id AS id, substr(attendance_date, 1, 7) AS month FROM attendance_marks WHERE substr(attendance_date, 1, 7) >= ? ORDER BY id, month').all(currentMonth) as { id: number; month: string }[]
    : db.prepare('SELECT DISTINCT worker_id AS id, substr(attendance_date, 1, 7) AS month FROM attendance_marks WHERE worker_id = ? AND substr(attendance_date, 1, 7) >= ? ORDER BY month').all(workerId, currentMonth) as { id: number; month: string }[]
  for (const entry of entries) recalculateWorkerMonth(db, entry.id, entry.month)
}

export function createAttendanceRouter(db: DatabaseSync): Router {
  const router = Router()

  router.get('/config', (_req, res) => {
    const config = readConfig(db)
    res.json({ ...config, weeklyOffDays: weeklyOffDays(config) })
  })

  router.put('/config', (req, res) => {
    const current = readConfig(db)
    const validated = validateRuleSet(req.body as Record<string, unknown>, current)
    if (validated.error || !validated.value) return res.status(400).json({ error: validated.error })
    const config = validated.value
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`UPDATE attendance_config SET daily_rate_basis = ?, unexcused_multiplier_milli = ?, excused_multiplier_milli = ?, half_day_multiplier_milli = ?, grace_absences = ?, late_mode = ?, late_fixed_iqd = ?, late_every_count = ?, late_every_days_milli = ?, weekly_off_days_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`)
        .run(config.dailyRateBasis, config.unexcusedMultiplierMilli, config.excusedMultiplierMilli, config.halfDayMultiplierMilli, config.graceAbsences, config.lateMode, config.lateFixedIqd, config.lateEveryCount, config.lateEveryDaysMilli, JSON.stringify(config.weeklyOffDays))
      audit(db, 'attendance_config', 1, 'attendance_rules_changed', 'تعديل قواعد الحضور والخصم', config)
      recalculateOpenMonths(db)
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ إعدادات الحضور' })
    }
  })

  router.get('/holidays', (req, res) => res.json(readHolidays(db, typeof req.query.month === 'string' ? req.query.month : undefined)))
  router.post('/holidays', (req, res) => {
    const { date, name } = req.body as { date?: unknown; name?: unknown }
    const cleanName = typeof name === 'string' ? name.trim() : ''
    if (!isIsoDate(date) || cleanName.length < 2) return res.status(400).json({ error: 'أدخل تاريخ العطلة واسمًا صحيحًا' })
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO public_holidays (holiday_date, name) VALUES (?, ?) ON CONFLICT(holiday_date) DO UPDATE SET name = excluded.name').run(date, cleanName)
      audit(db, 'public_holiday', Number(date.replaceAll('-', '')), 'holiday_added_or_updated', 'إضافة أو تعديل عطلة رسمية', { date, name: cleanName })
      const currentMonth = date.slice(0, 7)
      const affectedWorkers = db.prepare('SELECT DISTINCT worker_id AS id FROM attendance_marks WHERE substr(attendance_date, 1, 7) = ?').all(currentMonth) as { id: number }[]
      for (const worker of affectedWorkers) recalculateWorkerMonth(db, worker.id, currentMonth)
      db.exec('COMMIT')
      return res.status(201).json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ العطلة' })
    }
  })
  router.delete('/holidays/:date', (req, res) => {
    const holidayDate = req.params.date
    if (!isIsoDate(holidayDate)) return res.status(400).json({ error: 'تاريخ العطلة غير صحيح' })
    db.exec('BEGIN IMMEDIATE')
    try {
      const existing = db.prepare('SELECT name FROM public_holidays WHERE holiday_date = ?').get(holidayDate) as { name: string } | undefined
      if (!existing) { db.exec('ROLLBACK'); return res.status(404).json({ error: 'العطلة غير موجودة' }) }
      db.prepare('DELETE FROM public_holidays WHERE holiday_date = ?').run(holidayDate)
      audit(db, 'public_holiday', Number(holidayDate.replaceAll('-', '')), 'holiday_removed', 'حذف عطلة من الإعدادات', { date: holidayDate, name: existing.name })
      const holidayMonth = holidayDate.slice(0, 7)
      const affectedWorkers = db.prepare('SELECT DISTINCT worker_id AS id FROM attendance_marks WHERE substr(attendance_date, 1, 7) = ?').all(holidayMonth) as { id: number }[]
      for (const worker of affectedWorkers) recalculateWorkerMonth(db, worker.id, holidayMonth)
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حذف العطلة' })
    }
  })

  router.put('/workers/:workerId/rules', (req, res) => {
    const workerId = Number(req.params.workerId)
    if (!db.prepare('SELECT id FROM workers WHERE id = ?').get(workerId)) return res.status(404).json({ error: 'الموظف غير موجود' })
    const allowed = ['daily_rate_basis', 'unexcused_multiplier_milli', 'excused_multiplier_milli', 'half_day_multiplier_milli', 'grace_absences', 'late_mode', 'late_fixed_iqd', 'late_every_count', 'late_every_days_milli'] as const
    const values = allowed.map((key) => (req.body as Record<string, unknown>)[key] ?? null) as SQLInputValue[]
    if (values.some((value, index) => value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) && index !== 0 && index !== 5)) return res.status(400).json({ error: 'إعداد الخصم الخاص بالموظف غير صحيح' })
    if (values[0] !== null && !['fixed30', 'working_days'].includes(String(values[0]))) return res.status(400).json({ error: 'أساس الأجر اليومي غير صحيح' })
    if (values[5] !== null && !['disabled', 'fixed', 'every_n'].includes(String(values[5]))) return res.status(400).json({ error: 'قاعدة التأخير غير صحيحة' })
    if ([1, 2, 3, 8].some((index) => values[index] !== null && Number(values[index]) > 100000) || (values[4] !== null && Number(values[4]) > 31) || (values[7] !== null && (Number(values[7]) < 1 || Number(values[7]) > 31))) return res.status(400).json({ error: 'قيمة قاعدة الخصم تتجاوز الحدود المسموحة' })
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`INSERT INTO worker_deduction_rules (worker_id, daily_rate_basis, unexcused_multiplier_milli, excused_multiplier_milli, half_day_multiplier_milli, grace_absences, late_mode, late_fixed_iqd, late_every_count, late_every_days_milli)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(worker_id) DO UPDATE SET daily_rate_basis = excluded.daily_rate_basis, unexcused_multiplier_milli = excluded.unexcused_multiplier_milli, excused_multiplier_milli = excluded.excused_multiplier_milli, half_day_multiplier_milli = excluded.half_day_multiplier_milli, grace_absences = excluded.grace_absences, late_mode = excluded.late_mode, late_fixed_iqd = excluded.late_fixed_iqd, late_every_count = excluded.late_every_count, late_every_days_milli = excluded.late_every_days_milli, updated_at = CURRENT_TIMESTAMP`)
        .run(workerId, ...values)
      audit(db, 'worker_deduction_rules', workerId, 'worker_attendance_rules_changed', 'تعديل قواعد الخصم الخاصة بالموظف', req.body)
      recalculateOpenMonths(db, workerId)
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ قواعد الموظف' })
    }
  })

  router.get('/workers/:workerId/rules', (req, res) => {
    const workerId = Number(req.params.workerId)
    if (!db.prepare('SELECT id FROM workers WHERE id = ?').get(workerId)) return res.status(404).json({ error: 'الموظف غير موجود' })
    const rules = db.prepare('SELECT daily_rate_basis, unexcused_multiplier_milli, excused_multiplier_milli, half_day_multiplier_milli, grace_absences, late_mode, late_fixed_iqd, late_every_count, late_every_days_milli FROM worker_deduction_rules WHERE worker_id = ?').get(workerId)
    res.json(rules ?? {})
  })

  router.get('/', (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : dateToday().slice(0, 7)
    if (!validMonth(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة سنة-شهر' })
    const { first, last } = monthBounds(month)
    const config = readConfig(db)
    const daysOff = weeklyOffDays(config)
    const holidays = readHolidays(db, month)
    const holidayNames = new Map(holidays.map((holiday) => [holiday.holiday_date, holiday.name]))
    const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
    const days = Array.from({ length: daysInMonth }, (_, index) => {
      const day = index + 1
      const date = `${month}-${String(day).padStart(2, '0')}`
      const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
      return { date, day, weekday, weeklyOff: daysOff.includes(weekday), holidayName: holidayNames.get(date) ?? null, nonWorking: daysOff.includes(weekday) || holidayNames.has(date) }
    })
    const configForMonth = config
    const workers = db.prepare(`SELECT w.id, w.full_name, w.job_title, w.status, w.hire_date, w.end_date,
      (SELECT salary_iqd FROM worker_salary_history h WHERE h.worker_id = w.id AND h.effective_from <= ? ORDER BY h.effective_from DESC, h.id DESC LIMIT 1) AS base_salary_iqd
      FROM workers w WHERE w.hire_date <= ? AND (w.status != 'left' OR w.end_date IS NULL OR w.end_date >= ?) ORDER BY w.full_name COLLATE NOCASE`).all(last, first) as { id: number; full_name: string; job_title: string; status: string; hire_date: string; end_date: string | null; base_salary_iqd: number | null }[]
    const result = workers.map((worker) => {
      const marks = db.prepare('SELECT attendance_date, status, note FROM attendance_marks WHERE worker_id = ? AND substr(attendance_date, 1, 7) = ?').all(worker.id, month) as { attendance_date: string; status: AttendanceStatus; note: string }[]
      const markMap = new Map(marks.map((mark) => [mark.attendance_date, mark]))
      const deductions = db.prepare(`SELECT e.attendance_date, e.deduction_type, e.amount_iqd, e.reason FROM attendance_deduction_events e
        WHERE e.worker_id = ? AND substr(e.attendance_date, 1, 7) = ? AND e.event_type = 'deduction'
          AND NOT EXISTS (SELECT 1 FROM attendance_deduction_events r WHERE r.reversal_of_id = e.id) ORDER BY e.attendance_date, e.id`).all(worker.id, month) as { attendance_date: string; deduction_type: string; amount_iqd: number; reason: string }[]
      const deductionsByDate = new Map<string, typeof deductions>()
      for (const deduction of deductions) deductionsByDate.set(deduction.attendance_date, [...(deductionsByDate.get(deduction.attendance_date) ?? []), deduction])
      return {
        ...worker,
        totalDeductionsIqd: deductions.reduce((sum, line) => sum + line.amount_iqd, 0),
        marks: days.map((day) => ({ ...day, status: markMap.get(day.date)?.status ?? 'present', note: markMap.get(day.date)?.note ?? '', deductions: deductionsByDate.get(day.date) ?? [] })),
      }
    })
    res.json({ month, days, config: { ...configForMonth, weeklyOffDays: daysOff }, holidays, workers: result })
  })

  router.patch('/:workerId/:date', (req, res) => {
    const workerId = Number(req.params.workerId)
    const attendanceDate = req.params.date
    const { status, note = '' } = req.body as { status?: unknown; note?: unknown }
    if (!Number.isSafeInteger(workerId) || !isIsoDate(attendanceDate)) return res.status(400).json({ error: 'رقم الموظف أو التاريخ غير صحيح' })
    if (!statuses.includes(status as AttendanceStatus)) return res.status(400).json({ error: 'حالة الحضور غير صحيحة' })
    const nextStatus = status as AttendanceStatus
    const worker = db.prepare('SELECT id, hire_date, end_date FROM workers WHERE id = ?').get(workerId) as { id: number; hire_date: string; end_date: string | null } | undefined
    if (!worker) return res.status(404).json({ error: 'الموظف غير موجود' })
    if (attendanceDate < worker.hire_date || (worker.end_date && attendanceDate > worker.end_date)) return res.status(400).json({ error: 'التاريخ خارج مدة عمل الموظف' })
    const monthRun = db.prepare('SELECT status FROM payroll_month_runs WHERE month = ?').get(attendanceDate.slice(0, 7)) as { status: string } | undefined
    if (monthRun && monthRun.status !== 'draft') return res.status(400).json({ error: 'تم اعتماد مسير هذا الشهر؛ لا يمكن تعديل الحضور قبل إعادة فتحه بسبب مسجل' })
    const config = readConfig(db)
    const weekday = new Date(`${attendanceDate}T12:00:00Z`).getUTCDay()
    const isHoliday = Boolean(db.prepare('SELECT 1 FROM public_holidays WHERE holiday_date = ?').get(attendanceDate))
    if ((weeklyOffDays(config).includes(weekday) || isHoliday) && status !== 'present') return res.status(400).json({ error: 'لا يمكن تسجيل غياب في يوم عطلة أسبوعية أو رسمية' })
    db.exec('BEGIN IMMEDIATE')
    try {
      const previous = db.prepare('SELECT status, note FROM attendance_marks WHERE worker_id = ? AND attendance_date = ?').get(workerId, attendanceDate) as { status: string; note: string } | undefined
      db.prepare(`INSERT INTO attendance_marks (worker_id, attendance_date, status, note) VALUES (?, ?, ?, ?)
        ON CONFLICT(worker_id, attendance_date) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = CURRENT_TIMESTAMP`)
        .run(workerId, attendanceDate, nextStatus, typeof note === 'string' ? note.trim() : '')
      audit(db, 'attendance_mark', workerId, 'attendance_mark_changed', `تسجيل حضور ${attendanceDate}`, { date: attendanceDate, before: previous ?? { status: 'present', note: '' }, after: { status: nextStatus, note } })
      recalculateWorkerMonth(db, workerId, attendanceDate.slice(0, 7))
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ الحضور أو إعادة احتساب الخصم' })
    }
  })

  router.post('/:workerId/:date/deduction-override', (req, res) => {
    const workerId = Number(req.params.workerId)
    const attendanceDate = req.params.date
    const { amountIqd, note } = req.body as { amountIqd?: unknown; note?: unknown }
    if (!Number.isSafeInteger(workerId) || !isIsoDate(attendanceDate) || !db.prepare('SELECT id FROM workers WHERE id = ?').get(workerId)) return res.status(404).json({ error: 'الموظف أو التاريخ غير صحيح' })
    const monthRun = db.prepare('SELECT status FROM payroll_month_runs WHERE month = ?').get(attendanceDate.slice(0, 7)) as { status: string } | undefined
    if (monthRun && monthRun.status !== 'draft') return res.status(400).json({ error: 'تم اعتماد مسير هذا الشهر؛ لا يمكن تعديل الخصم قبل إعادة فتحه بسبب مسجل' })
    if (typeof amountIqd !== 'number' || !Number.isSafeInteger(amountIqd) || amountIqd < 0) return res.status(400).json({ error: 'قيمة الخصم يجب أن تكون عددًا صحيحًا غير سالب بالدينار العراقي' })
    if (typeof note !== 'string' || note.trim().length < 3) return res.status(400).json({ error: 'ملاحظة تعديل الخصم مطلوبة ويجب ألا تقل عن 3 أحرف' })
    const mark = db.prepare('SELECT status FROM attendance_marks WHERE worker_id = ? AND attendance_date = ?').get(workerId, attendanceDate) as { status: AttendanceStatus } | undefined
    if (!mark) return res.status(400).json({ error: 'لا يوجد سجل حضور أو خصم لهذا اليوم لتعديله' })
    const hasDeduction = db.prepare(`SELECT 1 FROM attendance_deduction_events e WHERE e.worker_id = ? AND e.attendance_date = ? AND e.event_type = 'deduction' AND NOT EXISTS (SELECT 1 FROM attendance_deduction_events r WHERE r.reversal_of_id = e.id) LIMIT 1`).get(workerId, attendanceDate)
    if (!hasDeduction) return res.status(400).json({ error: 'لا يوجد خصم فعّال لهذا اليوم لتعديله' })
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO attendance_deduction_overrides (worker_id, attendance_date, attendance_status, amount_iqd, note) VALUES (?, ?, ?, ?, ?)').run(workerId, attendanceDate, mark.status, amountIqd, note.trim())
      audit(db, 'attendance_deduction_override', workerId, 'attendance_deduction_overridden', note.trim(), { date: attendanceDate, attendanceStatus: mark.status, amountIqd })
      recalculateWorkerMonth(db, workerId, attendanceDate.slice(0, 7))
      db.exec('COMMIT')
      return res.status(201).json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تعديل الخصم' })
    }
  })

  return router
}
