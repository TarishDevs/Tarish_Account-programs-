import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import {
  addCalendarDays, dueOccurrenceDates, firstOccurrenceOnOrAfter, isIsoDate, nextOccurrence,
  sixUpcomingOccurrences, validateRecurringTemplate, type RecurringTemplate,
} from './recurring-domain.js'
import { transactionBusinessDate } from './daily-summary.js'

type RunSnapshot = {
  name: string
  type: 'in' | 'out'
  category: string
  amount_iqd: number
  payment_method: string
  captain_id: number | null
  worker_id: number | null
  merchant_name: string | null
  note: string
}

type StoredRun = {
  id: number
  template_id: number
  due_date: string
  status: 'posted' | 'skipped' | 'pending' | 'failed'
  ledger_transaction_id: number | null
  amount_iqd: number
  snapshot_json: string
  note: string
  created_at: string
}

type SchedulerResult = { posted: number; pending: number; failed: number }

const baghdadDate = (date: string) => date.split('-').reverse().join('/')

function todayBusinessDate(db: DatabaseSync): string {
  return transactionBusinessDate(db, new Date().toISOString())
}

function templateFromRow(row: Record<string, unknown>): RecurringTemplate {
  return {
    ...row,
    id: Number(row.id),
    amount_iqd: Number(row.amount_iqd),
    interval: Number(row.interval),
    remind_days_before: Number(row.remind_days_before),
    captain_id: row.captain_id === null ? null : Number(row.captain_id),
    worker_id: row.worker_id === null ? null : Number(row.worker_id),
    day_of_week: row.day_of_week === null ? null : Number(row.day_of_week),
    day_of_month: row.day_of_month === null ? null : row.day_of_month === 'last' ? 'last' : Number(row.day_of_month),
  } as RecurringTemplate
}

function snapshotFromTemplate(template: RecurringTemplate): RunSnapshot {
  return {
    name: template.name,
    type: template.type,
    category: template.category,
    amount_iqd: template.amount_iqd,
    payment_method: template.payment_method,
    captain_id: template.captain_id ?? null,
    worker_id: template.worker_id ?? null,
    merchant_name: template.merchant_name ?? null,
    note: template.note ?? '',
  }
}

function templateInput(body: Record<string, unknown>, status: RecurringTemplate['status'] = 'active'): RecurringTemplate {
  const template = {
    name: body.name,
    type: body.type,
    category: body.category,
    amount_iqd: body.amount_iqd,
    payment_method: body.payment_method,
    captain_id: body.captain_id ?? null,
    worker_id: body.worker_id ?? null,
    merchant_name: body.merchant_name ?? null,
    note: body.note ?? '',
    frequency: body.frequency,
    interval: body.interval,
    day_of_week: body.day_of_week ?? null,
    day_of_month: body.day_of_month ?? null,
    start_date: body.start_date,
    end_date: body.end_date ?? null,
    mode: body.mode,
    remind_days_before: body.remind_days_before ?? 0,
    status,
    next_due_date: body.start_date,
    last_run_date: null,
  }
  return template as RecurringTemplate
}

function writeAudit(db: DatabaseSync, action: string, reason: string, entityId: number, details: unknown): void {
  db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
    VALUES (NULL, ?, ?, 'recurring', ?, 'المستخدم المحلي', ?)`)
    .run(action, reason, entityId, JSON.stringify(details))
}

function nextOpenDate(db: DatabaseSync, dueDate: string): string {
  let date = dueDate
  for (let attempts = 0; attempts < 3660; attempts += 1) {
    if (!db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get(date)) return date
    date = addCalendarDays(date, 1)
  }
  throw new Error('تعذر العثور على يوم مفتوح لترحيل المعاملة المتكررة')
}

function occurrenceTimestamp(db: DatabaseSync, date: string): string {
  const setting = db.prepare("SELECT value FROM settings WHERE key = 'day_rollover_time'").get() as { value: string } | undefined
  const rollover = setting?.value ?? '00:00'
  return new Date(`${date}T${rollover}:00+03:00`).toISOString()
}

function existingRun(db: DatabaseSync, templateId: number, dueDate: string): StoredRun | undefined {
  return db.prepare('SELECT * FROM recurring_runs WHERE template_id = ? AND due_date = ?').get(templateId, dueDate) as StoredRun | undefined
}

function postRun(db: DatabaseSync, run: StoredRun, overrideAmount?: number, postDateOverride?: string): number {
  if (run.status !== 'pending' && run.status !== 'failed') throw new Error('هذه المعاملة المتكررة عولجت مسبقًا')
  const snapshot = JSON.parse(run.snapshot_json) as RunSnapshot
  const amount = overrideAmount ?? run.amount_iqd
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('المبلغ يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي')
  const requestedDate = postDateOverride ?? run.due_date
  const postDate = nextOpenDate(db, requestedDate)
  const note = postDate > run.due_date
    ? `مستحقة بتاريخ ${baghdadDate(run.due_date)}`
    : postDate < run.due_date
      ? `ترحيل مبكر عن موعد ${baghdadDate(run.due_date)}`
      : run.note
  const description = [snapshot.name, note, snapshot.note].filter(Boolean).join(' · ')
  const timestamp = occurrenceTimestamp(db, postDate)
  const businessDate = transactionBusinessDate(db, timestamp)
  if (businessDate !== postDate) throw new Error(`وقت بدء يوم العمل لا يسمح بالترحيل في ${baghdadDate(postDate)}`)
  const reference = `RECUR:${run.template_id}:${run.due_date}`
  const inserted = db.prepare(`INSERT INTO transactions
    (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference, recurring_template_id, recurring_due_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(amount, amount, timestamp, snapshot.type, snapshot.category, snapshot.payment_method, description, reference, run.template_id, run.due_date)
  const ledgerId = Number(inserted.lastInsertRowid)
  const status = db.prepare(`UPDATE recurring_runs SET status = 'posted', ledger_transaction_id = ?, amount_iqd = ?, note = ?
    WHERE id = ? AND status IN ('pending', 'failed')`).run(ledgerId, amount, note, run.id)
  if (Number(status.changes) !== 1) throw new Error('تمت معالجة هذه المعاملة المتكررة بالتزامن')
  writeAudit(db, 'recurring_posted', 'ترحيل معاملة متكررة', run.id, { templateId: run.template_id, dueDate: run.due_date, postDate, amountIqd: amount, ledgerId })
  return ledgerId
}

function insertOccurrence(db: DatabaseSync, template: RecurringTemplate, dueDate: string, forceAsk = false): 'posted' | 'pending' | 'failed' | 'existing' {
  const id = template.id
  if (!id) throw new Error('قالب المعاملة المتكررة غير موجود')
  if (existingRun(db, id, dueDate)) {
    const nextDue = db.prepare('SELECT next_due_date FROM recurring_templates WHERE id = ?').get(id) as { next_due_date: string } | undefined
    if (nextDue?.next_due_date === dueDate) {
      db.prepare(`UPDATE recurring_templates SET next_due_date = ?, last_run_date = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'active'`).run(nextOccurrence(template, dueDate), dueDate, id)
    }
    return 'existing'
  }
  const snapshot = snapshotFromTemplate(template)
  const closedDueDate = Boolean(db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get(dueDate))
  const note = closedDueDate ? `مستحقة بتاريخ ${baghdadDate(dueDate)}` : ''
  const shouldPost = !forceAsk && template.mode === 'auto_post'
  db.exec('BEGIN IMMEDIATE')
  try {
    const inserted = db.prepare(`INSERT INTO recurring_runs (template_id, due_date, status, amount_iqd, snapshot_json, note)
      VALUES (?, ?, 'pending', ?, ?, ?)`).run(id, dueDate, template.amount_iqd, JSON.stringify(snapshot), note)
    const run = db.prepare('SELECT * FROM recurring_runs WHERE id = ?').get(inserted.lastInsertRowid) as StoredRun
    if (shouldPost) postRun(db, run)
    const following = nextOccurrence(template, dueDate)
    db.prepare(`UPDATE recurring_templates SET next_due_date = ?, last_run_date = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'active'`).run(following, dueDate, id)
    const status = shouldPost ? 'posted' : 'pending'
    writeAudit(db, 'recurring_occurrence_created', 'إنشاء استحقاق متكرر', Number(id), { dueDate, status })
    db.exec('COMMIT')
    return status
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function runRecurringScheduler(db: DatabaseSync, now = new Date()): SchedulerResult {
  const today = transactionBusinessDate(db, now.toISOString())
  const rows = db.prepare("SELECT * FROM recurring_templates WHERE status = 'active' ORDER BY next_due_date, id").all() as Record<string, unknown>[]
  const result: SchedulerResult = { posted: 0, pending: 0, failed: 0 }
  for (const raw of rows) {
    const template = templateFromRow(raw)
    const templateId = template.id
    if (templateId === undefined) throw new Error('قالب المعاملة المتكررة يفتقد المعرّف')
    if (template.end_date && template.next_due_date > template.end_date) {
      db.prepare("UPDATE recurring_templates SET status = 'ended', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'active'").run(templateId)
      writeAudit(db, 'recurring_ended', 'انتهى تاريخ المعاملة المتكررة', templateId, { endDate: template.end_date })
      continue
    }
    const reminderThrough = template.mode === 'ask_first'
      ? addCalendarDays(today, template.remind_days_before)
      : today
    for (const dueDate of dueOccurrenceDates(template, reminderThrough)) {
      try {
        const status = insertOccurrence(db, template, dueDate, dueDate > today)
        if (status === 'posted') result.posted += 1
        if (status === 'pending') result.pending += 1
      } catch (error) {
        result.failed += 1
        const message = error instanceof Error ? error.message : 'تعذر ترحيل المعاملة المتكررة'
        db.exec('BEGIN IMMEDIATE')
        try {
          const existing = existingRun(db, templateId, dueDate)
          if (!existing) {
            const snapshot = snapshotFromTemplate(template)
            db.prepare(`INSERT INTO recurring_runs (template_id, due_date, status, amount_iqd, snapshot_json, note)
              VALUES (?, ?, 'failed', ?, ?, ?)`)
              .run(templateId, dueDate, template.amount_iqd, JSON.stringify(snapshot), message)
          }
          const next = nextOccurrence(template, dueDate)
          db.prepare(`UPDATE recurring_templates SET next_due_date = ?, last_run_date = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status = 'active'`).run(next, dueDate, templateId)
          writeAudit(db, 'recurring_failed', message, templateId, { dueDate })
          db.exec('COMMIT')
        } catch (recordError) {
          db.exec('ROLLBACK')
          throw recordError
        }
      }
    }
  }
  return result
}

export type RecurringMonthlySummary = {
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

export function getRecurringMonthlySummary(db: DatabaseSync, month: string): RecurringMonthlySummary {
  const [year, monthNumber] = month.split('-').map(Number)
  const from = `${month}-01`
  const through = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10)
  const summary: RecurringMonthlySummary = {
    plannedCount: 0, plannedInCount: 0, plannedOutCount: 0, plannedIn: 0, plannedOut: 0,
    postedCount: 0, postedInCount: 0, postedOutCount: 0, postedIn: 0, postedOut: 0, pendingCount: 0,
  }
  const templates = db.prepare("SELECT * FROM recurring_templates WHERE status = 'active' AND start_date <= ? AND (end_date IS NULL OR end_date >= ?)").all(through, from) as Record<string, unknown>[]
  const expected = new Map<string, { amount: number; type: 'in' | 'out' }>()
  for (const raw of templates) {
    const template = templateFromRow(raw)
    const firstDate = firstOccurrenceOnOrAfter(template, from)
    if (firstDate > through) continue
    const occurrences = dueOccurrenceDates({ ...template, next_due_date: firstDate }, through)
    for (const dueDate of occurrences) expected.set(`${template.id}:${dueDate}`, { amount: template.amount_iqd, type: template.type })
  }
  const runs = new Map<string, { status: string; amount_iqd: number; type: 'in' | 'out' }>()
  const storedRuns = db.prepare(`SELECT template_id, due_date, status, amount_iqd, snapshot_json
    FROM recurring_runs WHERE due_date BETWEEN ? AND ?`).all(from, through) as {
      template_id: number; due_date: string; status: string; amount_iqd: number; snapshot_json: string
    }[]
  for (const run of storedRuns) {
    const snapshot = JSON.parse(run.snapshot_json) as RunSnapshot
    const key = `${run.template_id}:${run.due_date}`
    runs.set(key, { status: run.status, amount_iqd: run.amount_iqd, type: snapshot.type })
    if (!expected.has(key)) expected.set(key, { amount: run.amount_iqd, type: snapshot.type })
  }
  for (const [key, occurrence] of expected) {
    const run = runs.get(key)
    summary.plannedCount += 1
    if (occurrence.type === 'in') { summary.plannedIn += occurrence.amount; summary.plannedInCount += 1 }
    else { summary.plannedOut += occurrence.amount; summary.plannedOutCount += 1 }
    if (run?.status === 'posted') {
      summary.postedCount += 1
      if (run.type === 'in') { summary.postedIn += run.amount_iqd; summary.postedInCount += 1 }
      else { summary.postedOut += run.amount_iqd; summary.postedOutCount += 1 }
    }
    if (run?.status === 'pending' || run?.status === 'failed') summary.pendingCount += 1
  }
  return summary
}

export function startRecurringScheduler(db: DatabaseSync, onResult: (result: SchedulerResult) => void = () => undefined): () => void {
  let stopped = false
  let running = false
  const run = () => {
    if (stopped || running) return
    running = true
    try {
      const result = runRecurringScheduler(db)
      if (result.posted || result.pending || result.failed) onResult(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'تعذر تشغيل مجدول المعاملات المتكررة'
      db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
        VALUES (NULL, 'recurring_scheduler_failed', ?, 'recurring_scheduler', NULL, 'النظام المحلي', '{}')`).run(message)
    } finally {
      running = false
    }
  }
  run()
  const timer = setInterval(run, 60 * 60 * 1000)
  timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

export function createRecurringRouter(db: DatabaseSync): Router {
  const router = Router()

  router.get('/templates', (_req, res) => {
    const rows = db.prepare('SELECT * FROM recurring_templates ORDER BY status, next_due_date, id').all() as Record<string, unknown>[]
    return res.json(rows.map(templateFromRow))
  })

  router.get('/templates/:id/preview', (req, res) => {
    const id = Number(req.params.id)
    const raw = db.prepare('SELECT * FROM recurring_templates WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!raw) return res.status(404).json({ error: 'قالب المعاملة المتكررة غير موجود' })
    const template = templateFromRow(raw)
    const fromDate = typeof req.query.from === 'string' && isIsoDate(req.query.from) ? req.query.from : todayBusinessDate(db)
    return res.json({ dates: sixUpcomingOccurrences(template, fromDate).filter((date) => !template.end_date || date <= template.end_date) })
  })

  router.get('/preview', (req, res) => {
    const body: Record<string, unknown> = {
      ...req.query,
      amount_iqd: Number(req.query.amount_iqd),
      interval: Number(req.query.interval),
      remind_days_before: Number(req.query.remind_days_before ?? 0),
      day_of_week: req.query.day_of_week === undefined ? null : Number(req.query.day_of_week),
      day_of_month: req.query.day_of_month === 'last' ? 'last' : req.query.day_of_month === undefined ? null : Number(req.query.day_of_month),
      status: 'active',
      mode: req.query.mode || 'auto_post',
      start_date: req.query.start_date,
      end_date: req.query.end_date || null,
    }
    const template = templateInput(body)
    const error = validateRecurringTemplate(body)
    if (error) return res.status(400).json({ error })
    const fromDate = typeof req.query.from === 'string' && isIsoDate(req.query.from) ? req.query.from : template.start_date
    return res.json({ dates: sixUpcomingOccurrences(template, fromDate).filter((date) => !template.end_date || date <= template.end_date) })
  })

  router.get('/runs', (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined
    if (status && !['posted', 'skipped', 'pending', 'failed', 'delayed'].includes(status)) return res.status(400).json({ error: 'حالة سجل الترحيل غير صحيحة' })
    const rows = db.prepare(`SELECT r.*, t.name AS template_name, t.type, t.category
      FROM recurring_runs r JOIN recurring_templates t ON t.id = r.template_id
      WHERE (? IS NULL OR r.status = ?) OR (? = 'delayed' AND r.note LIKE 'مستحقة بتاريخ %')
      ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'failed' THEN 1 ELSE 2 END, r.due_date, r.id DESC
      LIMIT 200`).all(status ?? null, status ?? null, status ?? null)
    return res.json(rows)
  })

  router.get('/upcoming', (req, res) => {
    const today = todayBusinessDate(db)
    const through = addCalendarDays(today, 30)
    const templates = db.prepare("SELECT * FROM recurring_templates WHERE status = 'active' ORDER BY next_due_date, id").all() as Record<string, unknown>[]
    const items: (RunSnapshot & { template_id: number; due_date: string; overdue: boolean; days_until: number; mode: string })[] = []
    for (const raw of templates) {
      const template = templateFromRow(raw)
      const overdue = template.next_due_date < today
      const dates = overdue ? [template.next_due_date] : dueOccurrenceDates({ ...template, next_due_date: firstOccurrenceOnOrAfter(template, today) }, through)
      for (const dueDate of dates) {
        if (existingRun(db, template.id!, dueDate)) continue
        const daysUntil = Math.round((new Date(`${dueDate}T00:00:00.000Z`).getTime() - new Date(`${today}T00:00:00.000Z`).getTime()) / 86_400_000)
        items.push({ ...snapshotFromTemplate(template), template_id: template.id!, due_date: dueDate, overdue: dueDate < today, days_until: daysUntil, mode: template.mode })
      }
    }
    const sum = (rows: typeof items, type: 'in' | 'out') => rows.filter((item) => item.type === type).reduce((total, item) => total + item.amount_iqd, 0)
    return res.json({
      today,
      items,
      overdue: items.filter((item) => item.overdue),
      dueToday: items.filter((item) => item.days_until === 0),
      next7Days: items.filter((item) => item.days_until >= 0 && item.days_until <= 7),
      next30Days: items.filter((item) => item.days_until >= 0 && item.days_until <= 30),
      expectedOut7Days: sum(items.filter((item) => item.days_until >= 0 && item.days_until <= 7), 'out'),
      expectedIn7Days: sum(items.filter((item) => item.days_until >= 0 && item.days_until <= 7), 'in'),
      expectedOut30Days: sum(items.filter((item) => item.days_until >= 0 && item.days_until <= 30), 'out'),
      expectedIn30Days: sum(items.filter((item) => item.days_until >= 0 && item.days_until <= 30), 'in'),
      overdueExpectedOut: sum(items.filter((item) => item.overdue), 'out'),
      overdueExpectedIn: sum(items.filter((item) => item.overdue), 'in'),
    })
  })

  router.get('/report', (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : ''
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة YYYY-MM' })
    return res.json(getRecurringMonthlySummary(db, month))
  })

  router.post('/templates', (req, res) => {
    const body = req.body as Record<string, unknown>
    const error = validateRecurringTemplate(body)
    if (error) return res.status(400).json({ error })
    const template = templateInput(body)
    template.next_due_date = firstOccurrenceOnOrAfter(template, template.start_date)
    try {
      const result = db.prepare(`INSERT INTO recurring_templates
        (name, type, category, amount_iqd, payment_method, captain_id, worker_id, merchant_name, note, frequency, interval,
          day_of_week, day_of_month, start_date, end_date, mode, remind_days_before, status, next_due_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(template.name.trim(), template.type, template.category.trim(), template.amount_iqd, template.payment_method.trim(),
          template.captain_id ?? null, template.worker_id ?? null, template.merchant_name ?? null, template.note ?? '',
          template.frequency, template.interval, template.day_of_week ?? null, template.day_of_month?.toString() ?? null,
          template.start_date, template.end_date ?? null, template.mode, template.remind_days_before, template.status, template.next_due_date)
      const id = Number(result.lastInsertRowid)
      writeAudit(db, 'recurring_template_created', 'إنشاء قالب معاملة متكررة', id, { name: template.name, category: template.category, amountIqd: template.amount_iqd })
      return res.status(201).json({ id, ...template })
    } catch (caught) {
      return res.status(400).json({ error: caught instanceof Error ? caught.message : 'تعذر حفظ قالب المعاملة المتكررة' })
    }
  })

  router.put('/templates/:id', (req, res) => {
    const id = Number(req.params.id)
    const current = db.prepare('SELECT * FROM recurring_templates WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!current) return res.status(404).json({ error: 'قالب المعاملة المتكررة غير موجود' })
    if (current.status === 'ended') return res.status(409).json({ error: 'المعاملة المتكررة المنتهية لا تُعدّل' })
    const body = req.body as Record<string, unknown>
    const error = validateRecurringTemplate(body)
    if (error) return res.status(400).json({ error })
    const template = templateInput(body, current.status as RecurringTemplate['status'])
    template.next_due_date = firstOccurrenceOnOrAfter(template, addCalendarDays(todayBusinessDate(db), 1))
    const result = db.prepare(`UPDATE recurring_templates SET name = ?, type = ?, category = ?, amount_iqd = ?, payment_method = ?,
        captain_id = ?, worker_id = ?, merchant_name = ?, note = ?, frequency = ?, interval = ?, day_of_week = ?, day_of_month = ?,
        start_date = ?, end_date = ?, mode = ?, remind_days_before = ?, next_due_date = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status != 'ended'`)
      .run(template.name.trim(), template.type, template.category.trim(), template.amount_iqd, template.payment_method.trim(),
        template.captain_id ?? null, template.worker_id ?? null, template.merchant_name ?? null, template.note ?? '',
        template.frequency, template.interval, template.day_of_week ?? null, template.day_of_month?.toString() ?? null,
        template.start_date, template.end_date ?? null, template.mode, template.remind_days_before, template.next_due_date, id)
    if (Number(result.changes) !== 1) return res.status(409).json({ error: 'تعذر تحديث قالب المعاملة المتكررة' })
    writeAudit(db, 'recurring_template_updated', 'تعديل استحقاقات مستقبلية فقط', id, { name: template.name, amountIqd: template.amount_iqd, nextDueDate: template.next_due_date })
    return res.json({ id, ...template })
  })

  router.post('/scheduler/run', (_req, res) => {
    try {
      return res.json(runRecurringScheduler(db))
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : 'تعذر تشغيل مجدول المعاملات المتكررة' })
    }
  })

  router.post('/templates/:id/post-now', (req, res) => {
    const id = Number(req.params.id)
    const raw = db.prepare("SELECT * FROM recurring_templates WHERE id = ? AND status = 'active'").get(id) as Record<string, unknown> | undefined
    if (!raw) return res.status(404).json({ error: 'قالب المعاملة المتكررة غير موجود أو غير نشط' })
    const template = templateFromRow(raw)
    const dueDate = typeof req.body.due_date === 'string' ? req.body.due_date : template.next_due_date
    if (!isIsoDate(dueDate)) return res.status(400).json({ error: 'تاريخ الاستحقاق غير صحيح' })
    try {
      db.exec('BEGIN IMMEDIATE')
      let run = existingRun(db, id, dueDate)
      if (!run) {
        if (!dueOccurrenceDates(template, dueDate).includes(dueDate)) throw new Error('تاريخ الاستحقاق لا يطابق موعداً في جدول القالب')
        const snapshot = snapshotFromTemplate(template)
        const runId = Number(db.prepare(`INSERT INTO recurring_runs (template_id, due_date, status, amount_iqd, snapshot_json, note)
          VALUES (?, ?, 'pending', ?, ?, 'ترحيل يدوي')`).run(id, dueDate, template.amount_iqd, JSON.stringify(snapshot)).lastInsertRowid)
        run = db.prepare('SELECT * FROM recurring_runs WHERE id = ?').get(runId) as StoredRun
        if (dueDate === template.next_due_date) {
          db.prepare('UPDATE recurring_templates SET next_due_date = ?, last_run_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
            .run(nextOccurrence(template, dueDate), dueDate, id)
        }
      }
      postRun(db, run, undefined, todayBusinessDate(db))
      writeAudit(db, 'recurring_posted_now', 'ترحيل يدوي لمعاملة متكررة', id, { dueDate })
      db.exec('COMMIT')
      return res.json({ success: true, dueDate })
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* transaction already completed */ }
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر ترحيل المعاملة الآن' })
    }
  })

  router.post('/templates/:id/:action', (req, res) => {
    const id = Number(req.params.id)
    const action = req.params.action
    const status = action === 'pause' ? 'paused' : action === 'resume' ? 'active' : action === 'end' ? 'ended' : null
    if (!status) return res.status(404).json({ error: 'الإجراء غير معروف' })
    const current = db.prepare('SELECT status FROM recurring_templates WHERE id = ?').get(id) as { status: string } | undefined
    if (!current) return res.status(404).json({ error: 'قالب المعاملة المتكررة غير موجود' })
    if (current.status === 'ended') return res.status(409).json({ error: 'المعاملة المتكررة منتهية مسبقًا' })
    db.prepare('UPDATE recurring_templates SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, id)
    writeAudit(db, `recurring_template_${action}d`, `تغيير حالة معاملة متكررة: ${status}`, id, { previousStatus: current.status, status })
    return res.json({ id, status })
  })

  router.post('/runs/:id/confirm', (req, res) => {
    const id = Number(req.params.id)
    const run = db.prepare('SELECT * FROM recurring_runs WHERE id = ?').get(id) as StoredRun | undefined
    if (!run) return res.status(404).json({ error: 'استحقاق المعاملة المتكررة غير موجود' })
    try {
      db.exec('BEGIN IMMEDIATE')
      const ledgerId = postRun(db, run, req.body.amount_iqd)
      db.exec('COMMIT')
      return res.json({ success: true, ledgerId })
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* transaction already completed */ }
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تأكيد الاستحقاق' })
    }
  })

  router.post('/runs/:id/skip', (req, res) => {
    const id = Number(req.params.id)
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : 'تم تخطي الاستحقاق'
    const run = db.prepare("SELECT status FROM recurring_runs WHERE id = ?").get(id) as { status: string } | undefined
    if (!run) return res.status(404).json({ error: 'استحقاق المعاملة المتكررة غير موجود' })
    if (!['pending', 'failed'].includes(run.status)) return res.status(409).json({ error: 'يمكن تخطي الاستحقاقات المعلقة أو الفاشلة فقط' })
    db.prepare("UPDATE recurring_runs SET status = 'skipped', note = ? WHERE id = ?").run(reason, id)
    writeAudit(db, 'recurring_occurrence_skipped', reason, id, {})
    return res.json({ success: true })
  })

  router.post('/runs/:id/cancel', (req, res) => {
    const id = Number(req.params.id)
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) return res.status(400).json({ error: 'سبب إلغاء الحركة المتكررة مطلوب ويجب ألا يقل عن 3 أحرف' })
    const run = db.prepare("SELECT * FROM recurring_runs WHERE id = ? AND status = 'posted'").get(id) as StoredRun | undefined
    if (!run?.ledger_transaction_id) return res.status(404).json({ error: 'الترحيل غير موجود أو غير مرحّل' })
    try {
      db.exec('BEGIN IMMEDIATE')
      const ledger = db.prepare(`SELECT t.*, COALESCE(t.amount_iqd, t.amount) AS exact_amount
        FROM transactions t WHERE t.id = ? AND t.reversal_of_id IS NULL AND t.status = 'active'`).get(run.ledger_transaction_id) as
          { id: number; amount: number; amount_iqd: number; occurred_at: string; direction: 'in' | 'out'; category: string; payment_method: string; description: string; reference: string; exact_amount: number; business_date: string } | undefined
      if (!ledger) throw new Error('الحركة ألغيت مسبقًا أو غير موجودة')
      if (db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get(ledger.business_date)) throw new Error('يوم الحركة مغلق ولا يمكن تعديل حركاته')
      const cancelledAt = new Date().toISOString()
      const reverseDirection = ledger.direction === 'in' ? 'out' : 'in'
      const reversal = db.prepare(`INSERT INTO transactions
        (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference, reversal_of_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(ledger.amount, ledger.exact_amount, cancelledAt, reverseDirection, ledger.category, ledger.payment_method,
          `قيد عكسي للحركة المتكررة ${ledger.id}: ${reason}`, `REVERSAL:${ledger.id}`, ledger.id)
      db.prepare(`INSERT INTO transaction_cancellations
        (original_transaction_id, cancel_reason, cancelled_at, cancelled_by, reversing_entry_id) VALUES (?, ?, ?, ?, ?)`)
        .run(ledger.id, reason, cancelledAt, 'المستخدم المحلي', reversal.lastInsertRowid)
      db.prepare('INSERT INTO audit_log (transaction_id, action, reason) VALUES (?, ?, ?)').run(ledger.id, 'cancel_recurring', reason)
      db.prepare("UPDATE recurring_runs SET status = 'skipped', note = ? WHERE id = ?").run(`أُلغي بسبب: ${reason}`, id)
      writeAudit(db, 'recurring_posted_entry_cancelled', reason, id, { transactionId: ledger.id, reversalId: Number(reversal.lastInsertRowid) })
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إلغاء الحركة المتكررة' })
    }
  })

  return router
}
