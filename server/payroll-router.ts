import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { isIsoDate } from './workers-domain.js'
import { buildInstallmentSchedule, calculateCommissionIqd, calculateOvertimeIqd, isPayrollMonth, type AdjustmentType } from './payroll-domain.js'

const adjustmentTypes: AdjustmentType[] = ['penalty', 'bonus', 'overtime', 'commission', 'allowance', 'settlement']
const paymentMethods = ['نقدي', 'زين كاش', 'تحويل مصرفي', 'بطاقة']

function ensurePayrollMonthDraft(db: DatabaseSync, month: string): void {
  const run = db.prepare('SELECT status FROM payroll_month_runs WHERE month = ?').get(month) as { status: string } | undefined
  if (run && run.status !== 'draft') throw new Error('تم اعتماد أو إغلاق مسير هذا الشهر؛ أعد فتحه بسبب مسجل قبل التعديل')
}

function writeAudit(db: DatabaseSync, type: string, id: number, action: string, reason: string, details: unknown): void {
  db.prepare('INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details) VALUES (NULL, ?, ?, ?, ?, ?, ?)')
    .run(action, reason, type, id, 'المستخدم المحلي', JSON.stringify(details))
}

function nextLedgerReference(prefix: string, id: number): string {
  return `${prefix}-${id}-${Date.now()}`
}

function insertCashLedger(db: DatabaseSync, workerName: string, amountIqd: number, direction: 'in' | 'out', date: string, method: string, description: string, reference: string, reversalOfId: number | null = null): number {
  const result = db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference, reversal_of_id)
    VALUES (?, ?, ?, ?, 'رواتب', ?, ?, ?, ?)`)
    .run(amountIqd, amountIqd, `${date}T12:00:00.000Z`, direction, method, `${workerName} - ${description}`, reference, reversalOfId)
  return Number(result.lastInsertRowid)
}

function activeAdvanceEvents(db: DatabaseSync, advanceId: number) {
  return db.prepare(`SELECT e.* FROM worker_advance_events e WHERE e.advance_id = ?
    AND NOT EXISTS (SELECT 1 FROM worker_advance_events r WHERE r.reversal_of_id = e.id) ORDER BY e.id`).all(advanceId) as { id: number; worker_id: number; event_type: string; amount_iqd: number; transaction_id: number | null }[]
}

function outstandingIqd(db: DatabaseSync, advanceId: number): number {
  const result = db.prepare('SELECT COALESCE(SUM(amount_iqd), 0) AS amount FROM worker_advance_events WHERE advance_id = ?').get(advanceId) as { amount: number }
  return Math.max(0, result.amount)
}

export function createPayrollRouter(db: DatabaseSync): Router {
  const router = Router()

  router.get('/adjustments', (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : undefined
    const workerId = typeof req.query.workerId === 'string' ? Number(req.query.workerId) : undefined
    if (month && !isPayrollMonth(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة سنة-شهر' })
    const rows = db.prepare(`SELECT a.id, a.worker_id, w.full_name, a.adjustment_date, a.applies_month, a.adjustment_type, a.amount_iqd, a.reason, a.details_json, a.entered_by, a.created_at,
      EXISTS(SELECT 1 FROM payroll_adjustments r WHERE r.reversal_of_id = a.id) AS reversed
      FROM payroll_adjustments a JOIN workers w ON w.id = a.worker_id
      WHERE a.reversal_of_id IS NULL AND (? IS NULL OR a.applies_month = ?) AND (? IS NULL OR a.worker_id = ?)
      ORDER BY a.adjustment_date DESC, a.id DESC`).all(month ?? null, month ?? null, workerId ?? null, workerId ?? null)
    res.json(rows)
  })

  router.post('/adjustments', (req, res) => {
    const { workerId, adjustmentDate, appliesMonth, adjustmentType, reason } = req.body as Record<string, unknown>
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    if (typeof workerId !== 'number' || !Number.isSafeInteger(workerId) || !db.prepare('SELECT id FROM workers WHERE id = ?').get(workerId)) return res.status(400).json({ error: 'الموظف غير موجود' })
    if (!isIsoDate(adjustmentDate) || !isPayrollMonth(appliesMonth)) return res.status(400).json({ error: 'تاريخ الحركة أو شهر التطبيق غير صحيح' })
    if (typeof adjustmentType !== 'string' || !adjustmentTypes.includes(adjustmentType as AdjustmentType)) return res.status(400).json({ error: 'نوع التسوية غير صحيح' })
    const cleanType = adjustmentType as AdjustmentType
    if (cleanReason.length < 3) return res.status(400).json({ error: 'سبب التسوية مطلوب ويجب ألا يقل عن 3 أحرف' })
    let amountIqd: number
    let details: Record<string, number> = {}
    try {
      if (cleanType === 'overtime') {
        const { hoursMilli, hourlyRateIqd } = req.body as { hoursMilli?: unknown; hourlyRateIqd?: unknown }
        if (typeof hoursMilli !== 'number' || typeof hourlyRateIqd !== 'number') throw new Error('أدخل ساعات العمل الإضافي وسعر الساعة')
        amountIqd = calculateOvertimeIqd(hoursMilli, hourlyRateIqd)
        details = { hoursMilli, hourlyRateIqd }
      } else if (cleanType === 'commission') {
        const { orderCount, commissionPerOrderIqd } = req.body as { orderCount?: unknown; commissionPerOrderIqd?: unknown }
        if (typeof orderCount !== 'number' || typeof commissionPerOrderIqd !== 'number') throw new Error('أدخل عدد الطلبات وعمولة الطلب')
        amountIqd = calculateCommissionIqd(orderCount, commissionPerOrderIqd)
        details = { orderCount, commissionPerOrderIqd }
      } else {
        const supplied = (req.body as { amountIqd?: unknown }).amountIqd
        if (typeof supplied !== 'number' || !Number.isSafeInteger(supplied) || supplied <= 0) throw new Error('المبلغ يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي')
        amountIqd = supplied
      }
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'قيمة التسوية غير صحيحة' })
    }
    const enteredBy = typeof req.body.enteredBy === 'string' && req.body.enteredBy.trim() ? req.body.enteredBy.trim() : 'المستخدم المحلي'
    db.exec('BEGIN IMMEDIATE')
    try {
      ensurePayrollMonthDraft(db, appliesMonth)
      const inserted = db.prepare(`INSERT INTO payroll_adjustments (worker_id, adjustment_date, applies_month, adjustment_type, amount_iqd, reason, details_json, entered_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(workerId, adjustmentDate, appliesMonth, cleanType, amountIqd, cleanReason, JSON.stringify(details), enteredBy)
      const id = Number(inserted.lastInsertRowid)
      writeAudit(db, 'payroll_adjustment', id, 'payroll_adjustment_created', cleanReason, { workerId, adjustmentDate, appliesMonth, adjustmentType: cleanType, amountIqd, details })
      db.exec('COMMIT')
      return res.status(201).json({ id, amountIqd })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ التسوية' })
    }
  })

  router.post('/adjustments/:id/reverse', (req, res) => {
    const id = Number(req.params.id)
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) return res.status(400).json({ error: 'سبب عكس التسوية مطلوب ويجب ألا يقل عن 3 أحرف' })
    const original = db.prepare('SELECT * FROM payroll_adjustments WHERE id = ? AND reversal_of_id IS NULL').get(id) as { id: number; worker_id: number; adjustment_date: string; applies_month: string; adjustment_type: AdjustmentType; amount_iqd: number; details_json: string } | undefined
    if (!original) return res.status(404).json({ error: 'التسوية غير موجودة' })
    if (db.prepare('SELECT 1 FROM payroll_adjustments WHERE reversal_of_id = ?').get(id)) return res.status(400).json({ error: 'تم عكس هذه التسوية مسبقًا' })
    try {
      db.exec('BEGIN IMMEDIATE')
      ensurePayrollMonthDraft(db, original.applies_month)
      const inserted = db.prepare(`INSERT INTO payroll_adjustments (worker_id, adjustment_date, applies_month, adjustment_type, amount_iqd, reason, details_json, entered_by, reversal_of_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'المستخدم المحلي', ?)`)
        .run(original.worker_id, new Date().toISOString().slice(0, 10), original.applies_month, original.adjustment_type, original.amount_iqd, reason, JSON.stringify({ reverses: id, priorDetails: JSON.parse(original.details_json) }), id)
      writeAudit(db, 'payroll_adjustment', id, 'payroll_adjustment_reversed', reason, { reversalId: Number(inserted.lastInsertRowid), amountIqd: original.amount_iqd })
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر عكس التسوية' })
    }
  })

  router.get('/advances', (req, res) => {
    const workerId = typeof req.query.workerId === 'string' ? Number(req.query.workerId) : undefined
    const rows = db.prepare(`SELECT a.id, a.worker_id, w.full_name, a.issued_date, a.principal_iqd, a.starts_month, a.installment_count, a.reason, a.payment_method,
      COALESCE((SELECT SUM(e.amount_iqd) FROM worker_advance_events e WHERE e.advance_id = a.id), 0) AS outstanding_iqd,
      EXISTS(SELECT 1 FROM worker_advance_events e JOIN worker_advance_events r ON r.reversal_of_id = e.id WHERE e.advance_id = a.id AND e.event_type = 'issued') AS reversed,
      EXISTS(SELECT 1 FROM worker_advance_events issued WHERE issued.advance_id = a.id AND issued.event_type = 'issued' AND NOT EXISTS (SELECT 1 FROM worker_advance_events reversed WHERE reversed.reversal_of_id = issued.id)) AS active
      FROM worker_advances a JOIN workers w ON w.id = a.worker_id
      WHERE (? IS NULL OR a.worker_id = ?) ORDER BY a.issued_date DESC, a.id DESC`).all(workerId ?? null, workerId ?? null) as { id: number; worker_id: number; full_name: string; issued_date: string; principal_iqd: number; starts_month: string; installment_count: number; reason: string; payment_method: string; outstanding_iqd: number; reversed: number; active: number }[]
    res.json(rows.map((advance) => ({ ...advance, outstanding_iqd: Math.max(0, advance.outstanding_iqd), schedule: db.prepare('SELECT installment_number, applies_month, amount_iqd FROM worker_advance_schedule WHERE advance_id = ? ORDER BY installment_number').all(advance.id), events: activeAdvanceEvents(db, advance.id) })))
  })

  router.post('/advances', (req, res) => {
    const { workerId, issuedDate, amountIqd, startsMonth, installmentCount, reason, paymentMethod } = req.body as Record<string, unknown>
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    if (typeof workerId !== 'number' || !Number.isSafeInteger(workerId)) return res.status(400).json({ error: 'الموظف غير صحيح' })
    const worker = db.prepare("SELECT id, full_name FROM workers WHERE id = ? AND status = 'active'").get(workerId) as { id: number; full_name: string } | undefined
    if (!worker) return res.status(404).json({ error: 'الموظف غير موجود أو غير نشط' })
    if (!isIsoDate(issuedDate) || !isPayrollMonth(startsMonth)) return res.status(400).json({ error: 'تاريخ صرف السلفة أو شهر بدء القسط غير صحيح' })
    if (typeof amountIqd !== 'number' || !Number.isSafeInteger(amountIqd) || amountIqd <= 0) return res.status(400).json({ error: 'مبلغ السلفة يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي' })
    if (typeof installmentCount !== 'number' || !Number.isSafeInteger(installmentCount) || installmentCount < 1 || installmentCount > 24) return res.status(400).json({ error: 'عدد الأقساط يجب أن يكون بين 1 و24' })
    if (cleanReason.length < 3) return res.status(400).json({ error: 'سبب السلفة مطلوب ويجب ألا يقل عن 3 أحرف' })
    const method = typeof paymentMethod === 'string' ? paymentMethod : ''
    if (!paymentMethods.includes(method)) return res.status(400).json({ error: 'طريقة الدفع غير مدعومة' })
    const schedule = buildInstallmentSchedule(amountIqd, installmentCount, startsMonth)
    try {
      db.exec('BEGIN IMMEDIATE')
      ensurePayrollMonthDraft(db, startsMonth)
      const created = db.prepare('INSERT INTO worker_advances (worker_id, issued_date, principal_iqd, starts_month, installment_count, reason, payment_method) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(workerId, issuedDate, amountIqd, startsMonth, installmentCount, cleanReason, method)
      const advanceId = Number(created.lastInsertRowid)
      const ledgerId = insertCashLedger(db, worker.full_name, amountIqd, 'out', issuedDate, method, `سلفة راتب رقم ${advanceId}`, nextLedgerReference('ADV', advanceId))
      db.prepare(`INSERT INTO worker_advance_events (advance_id, worker_id, event_type, amount_iqd, applies_month, reason, transaction_id)
        VALUES (?, ?, 'issued', ?, ?, ?, ?)`)
        .run(advanceId, workerId, amountIqd, startsMonth, cleanReason, ledgerId)
      const insertSchedule = db.prepare('INSERT INTO worker_advance_schedule (advance_id, installment_number, applies_month, amount_iqd) VALUES (?, ?, ?, ?)')
      for (const installment of schedule) insertSchedule.run(advanceId, installment.number, installment.month, installment.amountIqd)
      writeAudit(db, 'worker_advance', advanceId, 'worker_advance_issued', cleanReason, { workerId, amountIqd, startsMonth, installmentCount, ledgerId })
      db.exec('COMMIT')
      return res.status(201).json({ id: advanceId, ledgerId, schedule })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تسجيل السلفة' })
    }
  })

  router.post('/advances/:id/repay', (req, res) => {
    const advanceId = Number(req.params.id)
    const { amountIqd, date, paymentMethod, reason } = req.body as Record<string, unknown>
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    const advance = db.prepare('SELECT a.*, w.full_name FROM worker_advances a JOIN workers w ON w.id = a.worker_id WHERE a.id = ?').get(advanceId) as { id: number; worker_id: number; full_name: string } | undefined
    if (!advance) return res.status(404).json({ error: 'السلفة غير موجودة' })
    if (typeof amountIqd !== 'number' || !Number.isSafeInteger(amountIqd) || amountIqd <= 0) return res.status(400).json({ error: 'مبلغ السداد يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي' })
    if (!isIsoDate(date)) return res.status(400).json({ error: 'تاريخ السداد غير صحيح' })
    if (cleanReason.length < 3) return res.status(400).json({ error: 'سبب السداد مطلوب ويجب ألا يقل عن 3 أحرف' })
    if (!paymentMethods.includes(String(paymentMethod))) return res.status(400).json({ error: 'طريقة الدفع غير مدعومة' })
    try {
      db.exec('BEGIN IMMEDIATE')
      if (amountIqd > outstandingIqd(db, advanceId)) throw new Error('مبلغ السداد يتجاوز الرصيد المتبقي من السلفة')
      const reference = nextLedgerReference('ADV-RETURN', advanceId)
      const ledgerId = insertCashLedger(db, advance.full_name, amountIqd, 'in', date, String(paymentMethod), `سداد سلفة راتب رقم ${advanceId}`, reference)
      const event = db.prepare(`INSERT INTO worker_advance_events (advance_id, worker_id, event_type, amount_iqd, applies_month, reason, transaction_id)
        VALUES (?, ?, 'repayment', ?, NULL, ?, ?)`)
        .run(advanceId, advance.worker_id, -amountIqd, cleanReason, ledgerId)
      writeAudit(db, 'worker_advance', advanceId, 'worker_advance_repaid', cleanReason, { eventId: Number(event.lastInsertRowid), amountIqd, ledgerId })
      db.exec('COMMIT')
      return res.status(201).json({ success: true, ledgerId, outstandingIqd: outstandingIqd(db, advanceId) })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تسجيل السداد' })
    }
  })

  router.post('/advances/:id/events/:eventId/reverse', (req, res) => {
    const advanceId = Number(req.params.id)
    const eventId = Number(req.params.eventId)
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) return res.status(400).json({ error: 'سبب عكس حركة السلفة مطلوب ويجب ألا يقل عن 3 أحرف' })
    const event = db.prepare('SELECT * FROM worker_advance_events WHERE id = ? AND advance_id = ? AND reversal_of_id IS NULL').get(eventId, advanceId) as { id: number; worker_id: number; event_type: string; amount_iqd: number; transaction_id: number | null } | undefined
    if (!event) return res.status(404).json({ error: 'حركة السلفة غير موجودة' })
    if (db.prepare('SELECT 1 FROM worker_advance_events WHERE reversal_of_id = ?').get(eventId)) return res.status(400).json({ error: 'تم عكس هذه الحركة سابقًا' })
    if (!['issued', 'repayment'].includes(event.event_type)) return res.status(400).json({ error: 'عكس قسط الرواتب يتم من مسير الرواتب بعد اعتماده' })
    const advance = db.prepare('SELECT w.full_name FROM worker_advances a JOIN workers w ON w.id = a.worker_id WHERE a.id = ?').get(advanceId) as { full_name: string }
    if (event.event_type === 'issued' && db.prepare('SELECT 1 FROM worker_advance_events WHERE advance_id = ? AND id != ? AND event_type != \'reversal\' LIMIT 1').get(advanceId, eventId)) return res.status(400).json({ error: 'لا يمكن عكس أصل السلفة بعد وجود سداد أو قسط؛ اعكس الحركة المعنية أولًا' })
    try {
      db.exec('BEGIN IMMEDIATE')
      const direction = event.event_type === 'issued' ? 'in' : 'out'
      const amount = Math.abs(event.amount_iqd)
      const date = new Date().toISOString().slice(0, 10)
      const ledgerId = insertCashLedger(db, advance.full_name, amount, direction, date, 'نقدي', `عكس ${event.event_type === 'issued' ? 'صرف' : 'سداد'} سلفة رقم ${advanceId}`, nextLedgerReference('ADV-REV', eventId), event.transaction_id)
      const reversal = db.prepare(`INSERT INTO worker_advance_events (advance_id, worker_id, event_type, amount_iqd, reason, transaction_id, reversal_of_id)
        VALUES (?, ?, 'reversal', ?, ?, ?, ?)`)
        .run(advanceId, event.worker_id, -event.amount_iqd, reason, ledgerId, eventId)
      writeAudit(db, 'worker_advance', advanceId, 'worker_advance_event_reversed', reason, { eventId, reversalId: Number(reversal.lastInsertRowid), amountIqd: amount, ledgerId })
      db.exec('COMMIT')
      return res.json({ success: true, ledgerId, outstandingIqd: outstandingIqd(db, advanceId) })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر عكس حركة السلفة' })
    }
  })

  return router
}
