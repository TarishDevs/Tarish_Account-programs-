import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { isIsoDate } from './workers-domain.js'
import { calculatePayrollLine, monthAfter, prorateSalaryHistory } from './payroll-run-domain.js'
import { buildPayrollWorkbook, type PayrollReportData } from './payroll-report.js'

const methods = ['نقدي', 'زين كاش', 'تحويل مصرفي']
const isMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
const nextMonth = monthAfter

export type PayrollWorker = {
  id: number
  worker_id: number
  worker_name: string
  job_title: string
  hire_date: string
  end_date: string | null
  salary_period_start: string | null
  salary_period_end: string | null
  active_days: number
  month_days: number
  base_salary_iqd: number
  prorated_base_iqd: number
  additions_iqd: number
  absence_deductions_iqd: number
  other_deductions_iqd: number
  advance_installments_iqd: number
  prior_balance_iqd: number
  net_salary_iqd: number
  due_total_iqd: number
  paid_iqd: number
  remaining_iqd: number
  status: string
}

function addAudit(db: DatabaseSync, type: string, id: number, action: string, reason: string, details: unknown): void {
  db.prepare('INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details) VALUES (NULL, ?, ?, ?, ?, ?, ?)')
    .run(action, reason, type, id, 'المستخدم المحلي', JSON.stringify(details))
}

function paidForWorker(db: DatabaseSync, runId: number, workerId: number): number {
  const row = db.prepare(`SELECT COALESCE(SUM(e.amount_iqd), 0) AS amount FROM payroll_payment_events e
    WHERE e.run_id = ? AND e.worker_id = ? AND e.event_type = 'payment' AND NOT EXISTS (SELECT 1 FROM payroll_payment_events r WHERE r.reversal_of_id = e.id)`)
    .get(runId, workerId) as { amount: number }
  return Math.max(0, row.amount)
}

function outstandingDrawer(db: DatabaseSync): number {
  const row = db.prepare(`SELECT COALESCE(SUM(CASE WHEN t.direction = 'in' THEN COALESCE(t.amount_iqd, t.amount) ELSE -COALESCE(t.amount_iqd, t.amount) END), 0) AS balance
    FROM transactions t WHERE t.status = 'active'`)
    .get() as { balance: number }
  return row.balance
}

function getRun(db: DatabaseSync, month: string) {
  let run = db.prepare('SELECT * FROM payroll_month_runs WHERE month = ?').get(month) as { id: number; month: string; status: string; approved_at: string | null; closed_at: string | null; close_reason: string | null } | undefined
  if (!run) {
    const result = db.prepare("INSERT INTO payroll_month_runs (month, status) VALUES (?, 'draft')").run(month)
    run = db.prepare('SELECT * FROM payroll_month_runs WHERE id = ?').get(Number(result.lastInsertRowid)) as typeof run
  }
  return run!
}

function effectiveAdjustments(db: DatabaseSync, workerId: number, month: string) {
  return db.prepare(`SELECT a.adjustment_type, a.amount_iqd FROM payroll_adjustments a
    WHERE a.worker_id = ? AND a.applies_month = ? AND a.reversal_of_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM payroll_adjustments r WHERE r.reversal_of_id = a.id)`)
    .all(workerId, month) as { adjustment_type: string; amount_iqd: number }[]
}

function activeAttendanceDeductions(db: DatabaseSync, workerId: number, month: string): number {
  const result = db.prepare(`SELECT COALESCE(SUM(e.amount_iqd), 0) AS amount FROM attendance_deduction_events e
    WHERE e.worker_id = ? AND substr(e.attendance_date, 1, 7) = ? AND e.event_type = 'deduction'
      AND NOT EXISTS (SELECT 1 FROM attendance_deduction_events r WHERE r.reversal_of_id = e.id)`)
    .get(workerId, month) as { amount: number }
  return Math.max(0, result.amount)
}

function currentRunAdvanceDeduction(db: DatabaseSync, advanceId: number, month: string): number {
  const scheduled = db.prepare('SELECT COALESCE(SUM(amount_iqd), 0) AS amount FROM worker_advance_schedule WHERE advance_id = ? AND applies_month = ?').get(advanceId, month) as { amount: number }
  const deferred = db.prepare('SELECT COALESCE(SUM(amount_iqd), 0) AS amount FROM payroll_advance_deferrals WHERE advance_id = ? AND applies_month = ?').get(advanceId, month) as { amount: number }
  return scheduled.amount + deferred.amount
}

function advanceOutstanding(db: DatabaseSync, advanceId: number): number {
  const result = db.prepare('SELECT COALESCE(SUM(amount_iqd), 0) AS amount FROM worker_advance_events WHERE advance_id = ?').get(advanceId) as { amount: number }
  return Math.max(0, result.amount)
}

function calculateDraftLines(db: DatabaseSync, runId: number, month: string): void {
  const run = db.prepare('SELECT status FROM payroll_month_runs WHERE id = ?').get(runId) as { status: string }
  if (run.status !== 'draft') return
  db.prepare('DELETE FROM payroll_run_workers WHERE run_id = ?').run(runId)
  const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)
  const workers = db.prepare(`SELECT w.id, w.full_name, w.job_title, w.hire_date, w.end_date, w.status,
    (SELECT salary_iqd FROM worker_salary_history s WHERE s.worker_id = w.id AND s.effective_from <= ? ORDER BY s.effective_from DESC, s.id DESC LIMIT 1) AS base_salary_iqd
    FROM workers w WHERE w.hire_date <= ? AND (w.status != 'left' OR w.end_date IS NULL OR w.end_date >= ?) ORDER BY w.full_name COLLATE NOCASE`)
    .all(monthEnd, monthEnd, `${month}-01`) as { id: number; full_name: string; job_title: string; hire_date: string; end_date: string | null; status: string; base_salary_iqd: number | null }[]
  const priorRun = db.prepare(`SELECT r.id FROM payroll_month_runs r WHERE r.month < ? ORDER BY r.month DESC LIMIT 1`).get(month) as { id: number } | undefined
  const insert = db.prepare(`INSERT INTO payroll_run_workers (run_id, worker_id, worker_name, job_title, hire_date, end_date, salary_period_start, salary_period_end, active_days, month_days, base_salary_iqd, prorated_base_iqd, additions_iqd, absence_deductions_iqd, other_deductions_iqd, advance_installments_iqd, prior_balance_iqd, net_salary_iqd, due_total_iqd)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const worker of workers) {
    const salaryHistory = db.prepare('SELECT salary_iqd, effective_from FROM worker_salary_history WHERE worker_id = ? AND effective_from <= ? ORDER BY effective_from, id').all(worker.id, monthEnd) as { salary_iqd: number; effective_from: string }[]
    const baseSalary = salaryHistory.at(-1)?.salary_iqd ?? 0
    const prorated = prorateSalaryHistory(salaryHistory, worker.hire_date, worker.end_date, month)
    const adjustments = effectiveAdjustments(db, worker.id, month)
    const additions = adjustments.filter((row) => ['bonus', 'overtime', 'commission', 'allowance', 'settlement'].includes(row.adjustment_type)).reduce((sum, row) => sum + row.amount_iqd, 0)
    const otherDeductions = adjustments.filter((row) => row.adjustment_type === 'penalty').reduce((sum, row) => sum + row.amount_iqd, 0)
    const absenceDeductions = activeAttendanceDeductions(db, worker.id, month)
    const advances = db.prepare('SELECT a.id FROM worker_advances a WHERE a.worker_id = ? AND a.issued_date <= ? AND NOT EXISTS (SELECT 1 FROM worker_advance_events rev JOIN worker_advance_events issued ON issued.id = rev.reversal_of_id WHERE issued.advance_id = a.id AND issued.event_type = \'issued\')')
      .all(worker.id, monthEnd) as { id: number }[]
    let scheduledAdvance = 0
    for (const advance of advances) scheduledAdvance += Math.min(currentRunAdvanceDeduction(db, advance.id, month), advanceOutstanding(db, advance.id))
    let priorBalance = 0
    if (priorRun) {
      const previousWorker = db.prepare('SELECT id, due_total_iqd FROM payroll_run_workers WHERE run_id = ? AND worker_id = ?').get(priorRun.id, worker.id) as { id: number; due_total_iqd: number } | undefined
      if (previousWorker) priorBalance = Math.max(0, previousWorker.due_total_iqd - paidForWorker(db, priorRun.id, worker.id))
    }
    const totals = calculatePayrollLine({ proratedBaseIqd: prorated.proratedSalaryIqd, additionsIqd: additions, absenceDeductionsIqd: absenceDeductions, otherDeductionsIqd: otherDeductions, scheduledAdvanceIqd: scheduledAdvance, priorBalanceIqd: priorBalance })
    insert.run(runId, worker.id, worker.full_name, worker.job_title, worker.hire_date, worker.end_date, prorated.periodStart, prorated.periodEnd, prorated.activeDays, prorated.monthDays, baseSalary, prorated.proratedSalaryIqd, additions, absenceDeductions, otherDeductions, totals.appliedAdvanceIqd, priorBalance, totals.netSalaryIqd, totals.dueTotalIqd)
  }
}

function runView(db: DatabaseSync, month: string) {
  const run = getRun(db, month)
  if (run.status === 'draft') calculateDraftLines(db, run.id, month)
  const workers = db.prepare('SELECT * FROM payroll_run_workers WHERE run_id = ? ORDER BY worker_name COLLATE NOCASE').all(run.id) as { id: number; worker_id: number; due_total_iqd: number }[]
  const rows = workers.map((worker) => {
    const paidIqd = paidForWorker(db, run.id, worker.worker_id)
    return { ...worker, paid_iqd: paidIqd, remaining_iqd: Math.max(0, worker.due_total_iqd - paidIqd), status: paidIqd <= 0 ? 'approved' : paidIqd >= worker.due_total_iqd ? 'paid' : 'partially_paid' }
  })
  const totals = rows.reduce((summary, row) => ({ dueIqd: summary.dueIqd + row.due_total_iqd, paidIqd: summary.paidIqd + row.paid_iqd, remainingIqd: summary.remainingIqd + row.remaining_iqd }), { dueIqd: 0, paidIqd: 0, remainingIqd: 0 })
  const payments = db.prepare(`SELECT p.id, p.worker_id, w.worker_name, p.amount_iqd, p.payment_method, p.payment_date, p.reason, p.transaction_id,
      EXISTS(SELECT 1 FROM payroll_payment_events r WHERE r.reversal_of_id = p.id) AS reversed
    FROM payroll_payment_events p JOIN payroll_run_workers w ON w.run_id = p.run_id AND w.worker_id = p.worker_id
    WHERE p.run_id = ? AND p.event_type = 'payment' ORDER BY p.id`).all(run.id)
  return { run, workers: rows, totals, payments }
}

export function createPayrollRunRouter(db: DatabaseSync): Router {
  const router = Router()

  router.get('/run', (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit' }).format(new Date())
    if (!isMonth(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة سنة-شهر' })
    try { return res.json(runView(db, month)) }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إعداد مسير الرواتب' }) }
  })

  router.post('/run/approve', (req, res) => {
    const month = req.body.month
    if (!isMonth(month)) return res.status(400).json({ error: 'الشهر غير صحيح' })
    try {
      db.exec('BEGIN IMMEDIATE')
      const run = getRun(db, month)
      if (run.status !== 'draft') throw new Error('هذا المسير ليس في حالة مسودة')
      calculateDraftLines(db, run.id, month)
      const lines = db.prepare('SELECT * FROM payroll_run_workers WHERE run_id = ?').all(run.id) as { worker_id: number; due_total_iqd: number; advance_installments_iqd: number }[]
      const advances = db.prepare('SELECT a.id, a.worker_id, (SELECT COALESCE(SUM(s.amount_iqd), 0) FROM worker_advance_schedule s WHERE s.advance_id = a.id AND s.applies_month = ?) + (SELECT COALESCE(SUM(d.amount_iqd), 0) FROM payroll_advance_deferrals d WHERE d.advance_id = a.id AND d.applies_month = ?) AS scheduled FROM worker_advances a WHERE a.worker_id = ? AND a.issued_date <= ?')
      const installmentEvent = db.prepare(`INSERT INTO worker_advance_events (advance_id, worker_id, event_type, amount_iqd, applies_month, reason) VALUES (?, ?, 'payroll_installment', ?, ?, ?)`)
      const defer = db.prepare('INSERT INTO payroll_advance_deferrals (advance_id, worker_id, source_month, applies_month, amount_iqd, reason) VALUES (?, ?, ?, ?, ?, ?)')
      for (const line of lines) {
        let remainingApplied = line.advance_installments_iqd
        const dueAdvances = advances.all(month, month, line.worker_id, `${month}-31`) as { id: number; worker_id: number; scheduled: number }[]
        for (const advance of dueAdvances) {
          const outstanding = advanceOutstanding(db, advance.id)
          const scheduled = Math.min(advance.scheduled, outstanding)
          const applied = Math.min(remainingApplied, scheduled)
          if (applied > 0) {
            installmentEvent.run(advance.id, advance.worker_id, -applied, month, `قسط سلفة شهر ${month}`)
            remainingApplied -= applied
          }
          const deferred = scheduled - applied
          if (deferred > 0) defer.run(advance.id, advance.worker_id, month, nextMonth(month), deferred, `ترحيل قسط غير مستوفى من شهر ${month}`)
        }
      }
      db.prepare("UPDATE payroll_month_runs SET status = 'approved', approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(run.id)
      addAudit(db, 'payroll_month', run.id, 'payroll_month_approved', 'اعتماد مسير الرواتب', { month, workerCount: lines.length })
      db.exec('COMMIT')
      return res.json(runView(db, month))
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر اعتماد مسير الرواتب' })
    }
  })

  router.post('/run/pay', (req, res) => {
    const { month, workerId, amountIqd, paymentMethod, paymentDate, reason } = req.body as Record<string, unknown>
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    if (!isMonth(month) || typeof workerId !== 'number' || !Number.isSafeInteger(workerId)) return res.status(400).json({ error: 'الشهر أو الموظف غير صحيح' })
    if (typeof amountIqd !== 'number' || !Number.isSafeInteger(amountIqd) || amountIqd <= 0) return res.status(400).json({ error: 'مبلغ الدفع يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي' })
    const method = typeof paymentMethod === 'string' ? paymentMethod : ''
    if (!isIsoDate(paymentDate) || !methods.includes(method)) return res.status(400).json({ error: 'تاريخ أو طريقة دفع الراتب غير صحيحة' })
    if (cleanReason.length < 3) return res.status(400).json({ error: 'سبب صرف الراتب مطلوب ويجب ألا يقل عن 3 أحرف' })
    try {
      db.exec('BEGIN IMMEDIATE')
      const run = db.prepare('SELECT * FROM payroll_month_runs WHERE month = ?').get(month) as { id: number; status: string } | undefined
      if (!run || !['approved', 'partially_paid'].includes(run.status)) throw new Error('اعتمد مسير الشهر قبل الصرف')
      const line = db.prepare('SELECT * FROM payroll_run_workers WHERE run_id = ? AND worker_id = ?').get(run.id, workerId) as { worker_name: string; due_total_iqd: number } | undefined
      if (!line) throw new Error('الموظف غير موجود في مسير هذا الشهر')
      const paid = paidForWorker(db, run.id, workerId)
      const remaining = line.due_total_iqd - paid
      if (remaining <= 0) throw new Error('تم سداد كامل مستحقات الموظف لهذا الشهر')
      if (amountIqd > remaining) throw new Error('مبلغ الدفع يتجاوز المستحق المتبقي')
      const drawerBalance = outstandingDrawer(db)
      const transaction = db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference)
        VALUES (?, ?, ?, 'out', 'رواتب', ?, ?, ?)`)
        .run(amountIqd, amountIqd, `${paymentDate}T12:00:00.000Z`, method, `${line.worker_name} - راتب شهر ${month}`, `PAYROLL-${month}-${workerId}-${Date.now()}`)
      const payment = db.prepare(`INSERT INTO payroll_payment_events (run_id, worker_id, amount_iqd, payment_method, payment_date, reason, transaction_id, event_type)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'payment')`)
        .run(run.id, workerId, amountIqd, method, paymentDate, cleanReason, Number(transaction.lastInsertRowid))
      const newPaid = paid + amountIqd
      const remainingTotal = (db.prepare('SELECT id, worker_id, due_total_iqd FROM payroll_run_workers WHERE run_id = ?').all(run.id) as { worker_id: number; due_total_iqd: number }[])
        .reduce((sum, payrollWorker) => sum + Math.max(0, payrollWorker.due_total_iqd - (payrollWorker.worker_id === workerId ? newPaid : paidForWorker(db, run.id, payrollWorker.worker_id))), 0)
      const status = remainingTotal <= 0 ? 'paid' : 'partially_paid'
      db.prepare('UPDATE payroll_month_runs SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, run.id)
      addAudit(db, 'payroll_payment', Number(payment.lastInsertRowid), 'payroll_payment_created', cleanReason, { month, workerId, amountIqd, paymentMethod: method, transactionId: Number(transaction.lastInsertRowid) })
      db.exec('COMMIT')
      return res.status(201).json({ success: true, ledgerId: Number(transaction.lastInsertRowid), paidIqd: newPaid, remainingIqd: line.due_total_iqd - newPaid, drawerBalanceIqd: drawerBalance, lowDrawerWarning: drawerBalance < amountIqd })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر صرف الراتب' })
    }
  })

  router.post('/run/pay-all', (req, res) => {
    const { month, paymentMethod, paymentDate, reason } = req.body as Record<string, unknown>
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    const method = typeof paymentMethod === 'string' ? paymentMethod : ''
    if (!isMonth(month) || !isIsoDate(paymentDate) || !methods.includes(method) || cleanReason.length < 3) return res.status(400).json({ error: 'بيانات صرف جميع الرواتب غير صحيحة أو السبب مطلوب' })
    db.exec('BEGIN IMMEDIATE')
    try {
      const run = db.prepare('SELECT id, status FROM payroll_month_runs WHERE month = ?').get(month) as { id: number; status: string } | undefined
      if (!run || !['approved', 'partially_paid'].includes(run.status)) throw new Error('اعتمد مسير الشهر قبل الصرف')
      const lines = db.prepare('SELECT worker_id, worker_name, due_total_iqd FROM payroll_run_workers WHERE run_id = ?').all(run.id) as { worker_id: number; worker_name: string; due_total_iqd: number }[]
      const remaining = lines.map((line) => ({ ...line, amountIqd: Math.max(0, line.due_total_iqd - paidForWorker(db, run.id, line.worker_id)) })).filter((line) => line.amountIqd > 0)
      const total = remaining.reduce((sum, line) => sum + line.amountIqd, 0)
      if (!total) throw new Error('جميع الرواتب مسددة لهذا الشهر')
      const drawerBalance = outstandingDrawer(db)
      const insertTransaction = db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference) VALUES (?, ?, ?, 'out', 'رواتب', ?, ?, ?)`)
      const insertPayment = db.prepare(`INSERT INTO payroll_payment_events (run_id, worker_id, amount_iqd, payment_method, payment_date, reason, transaction_id, event_type) VALUES (?, ?, ?, ?, ?, ?, ?, 'payment')`)
      for (const line of remaining) {
        const transaction = insertTransaction.run(line.amountIqd, line.amountIqd, `${paymentDate}T12:00:00.000Z`, method, `${line.worker_name} - راتب شهر ${month}`, `PAYROLL-${month}-${line.worker_id}-${Date.now()}`)
        insertPayment.run(run.id, line.worker_id, line.amountIqd, method, paymentDate, cleanReason, Number(transaction.lastInsertRowid))
      }
      db.prepare("UPDATE payroll_month_runs SET status = 'paid', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(run.id)
      addAudit(db, 'payroll_month', run.id, 'payroll_pay_all', cleanReason, { month, workerCount: remaining.length, totalIqd: total, paymentMethod: method })
      db.exec('COMMIT')
      return res.status(201).json({ success: true, workerCount: remaining.length, totalIqd: total, drawerBalanceIqd: drawerBalance, lowDrawerWarning: drawerBalance < total })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر صرف الرواتب' })
    }
  })

  router.post('/payments/:paymentId/reverse', (req, res) => {
    const paymentId = Number(req.params.paymentId)
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
    if (reason.length < 3) return res.status(400).json({ error: 'سبب عكس دفعة الراتب مطلوب ويجب ألا يقل عن 3 أحرف' })
    const payment = db.prepare(`SELECT p.* FROM payroll_payment_events p WHERE p.id = ? AND p.event_type = 'payment'
      AND NOT EXISTS (SELECT 1 FROM payroll_payment_events r WHERE r.reversal_of_id = p.id)`).get(paymentId) as { id: number; run_id: number; worker_id: number; amount_iqd: number; payment_method: string; payment_date: string; transaction_id: number } | undefined
    if (!payment) return res.status(404).json({ error: 'دفعة الراتب غير موجودة أو معكوسة مسبقًا' })
    const line = db.prepare('SELECT worker_name FROM payroll_run_workers WHERE run_id = ? AND worker_id = ?').get(payment.run_id, payment.worker_id) as { worker_name: string }
    try {
      db.exec('BEGIN IMMEDIATE')
      const originalTransaction = db.prepare('SELECT * FROM transactions WHERE id = ?').get(payment.transaction_id) as { occurred_at: string; category: string; payment_method: string; description: string; amount_iqd: number }
      const reversal = db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference, reversal_of_id)
        VALUES (?, ?, ?, 'in', ?, ?, ?, ?, ?)`)
        .run(payment.amount_iqd, payment.amount_iqd, new Date().toISOString(), originalTransaction.category, originalTransaction.payment_method, `قيد عكسي لصرف ${line.worker_name} - شهر ${new Date(payment.payment_date).toISOString().slice(0, 7)}: ${reason}`, `PAYROLL-REV-${paymentId}`, payment.transaction_id)
      const event = db.prepare(`INSERT INTO payroll_payment_events (run_id, worker_id, amount_iqd, payment_method, payment_date, reason, transaction_id, event_type, reversal_of_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'reversal', ?)`)
        .run(payment.run_id, payment.worker_id, -payment.amount_iqd, payment.payment_method, new Date().toISOString().slice(0, 10), reason, Number(reversal.lastInsertRowid), paymentId)
      const runMonth = db.prepare('SELECT month FROM payroll_month_runs WHERE id = ?').get(payment.run_id) as { month: string }
      const run = runView(db, runMonth.month)
      const status = run.totals.paidIqd <= 0 ? 'approved' : run.totals.remainingIqd > 0 ? 'partially_paid' : 'paid'
      db.prepare('UPDATE payroll_month_runs SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, payment.run_id)
      addAudit(db, 'payroll_payment', Number(event.lastInsertRowid), 'payroll_payment_reversed', reason, { paymentId, reversalTransactionId: Number(reversal.lastInsertRowid), amountIqd: payment.amount_iqd })
      db.exec('COMMIT')
      return res.json({ success: true, reversalTransactionId: Number(reversal.lastInsertRowid) })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر عكس دفعة الراتب' })
    }
  })

  router.post('/run/close', (req, res) => {
    const { month, overrideReason } = req.body as { month?: unknown; overrideReason?: unknown }
    if (!isMonth(month)) return res.status(400).json({ error: 'الشهر غير صحيح' })
    const reason = typeof overrideReason === 'string' ? overrideReason.trim() : ''
    try {
      db.exec('BEGIN IMMEDIATE')
      const run = db.prepare('SELECT id, status FROM payroll_month_runs WHERE month = ?').get(month) as { id: number; status: string } | undefined
      if (!run || !['approved', 'partially_paid', 'paid'].includes(run.status)) throw new Error('يجب اعتماد مسير الرواتب قبل إغلاق الشهر')
      const view = runView(db, month)
      if (view.totals.remainingIqd > 0 && reason.length < 3) throw new Error(`لا يمكن إغلاق الشهر؛ توجد رواتب غير مدفوعة بمبلغ ${view.totals.remainingIqd} د.ع. أدخل سبب تجاوز لا يقل عن 3 أحرف`)
      db.prepare("UPDATE payroll_month_runs SET status = 'closed', closed_at = CURRENT_TIMESTAMP, close_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(reason || null, run.id)
      addAudit(db, 'payroll_month', run.id, 'payroll_month_closed', reason || 'إغلاق شهر الرواتب', { month, remainingIqd: view.totals.remainingIqd })
      db.exec('COMMIT')
      return res.json({ success: true, nextMonth: nextMonth(month) })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إغلاق الشهر' })
    }
  })

  router.post('/run/reopen', (req, res) => {
    const { month, reason } = req.body as { month?: unknown; reason?: unknown }
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    if (!isMonth(month) || cleanReason.length < 3) return res.status(400).json({ error: 'شهر إعادة الفتح أو السبب غير صحيح' })
    const run = db.prepare('SELECT id, status FROM payroll_month_runs WHERE month = ?').get(month) as { id: number; status: string } | undefined
    if (!run || run.status !== 'closed') return res.status(400).json({ error: 'مسير الشهر ليس مغلقًا' })
    try {
      db.exec('BEGIN IMMEDIATE')
      db.prepare("UPDATE payroll_month_runs SET status = 'approved', closed_at = NULL, close_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(cleanReason, run.id)
      addAudit(db, 'payroll_month', run.id, 'payroll_month_reopened', cleanReason, { month })
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إعادة فتح المسير' })
    }
  })

  function payrollReport(month: string): PayrollReportData {
    const view = runView(db, month)
    const adjustments = db.prepare(`SELECT a.worker_id, w.worker_name, a.adjustment_date, a.adjustment_type, a.amount_iqd, a.reason,
      EXISTS(SELECT 1 FROM payroll_adjustments r WHERE r.reversal_of_id = a.id) AS reversed
      FROM payroll_adjustments a JOIN workers w ON w.id = a.worker_id WHERE a.applies_month = ? AND a.reversal_of_id IS NULL ORDER BY a.adjustment_date, a.id`).all(month) as PayrollReportData['adjustments']
    const attendance = db.prepare(`SELECT m.worker_id, w.full_name AS worker_name, m.attendance_date, m.status, e.amount_iqd, e.reason FROM attendance_marks m JOIN workers w ON w.id = m.worker_id
      LEFT JOIN attendance_deduction_events e ON e.worker_id = m.worker_id AND e.attendance_date = m.attendance_date AND e.event_type = 'deduction'
        AND NOT EXISTS (SELECT 1 FROM attendance_deduction_events r WHERE r.reversal_of_id = e.id)
      WHERE substr(m.attendance_date, 1, 7) = ? AND m.status != 'present' ORDER BY m.attendance_date, w.full_name`).all(month) as { worker_id: number; worker_name: string; attendance_date: string; status: string; amount_iqd: number | null; reason: string | null }[]
    const attendanceLabels: Record<string, string> = { unexcused_absence: 'غياب بدون إذن', excused_absence: 'غياب بإذن', paid_leave: 'إجازة مدفوعة', half_day: 'نصف يوم', late: 'تأخير', present: 'حاضر' }
    const payments = view.payments as PayrollReportData['payments']
    const advances = (db.prepare(`SELECT a.id, a.worker_id, w.full_name AS worker_name, a.issued_date, a.principal_iqd, a.reason, a.payment_method,
      MAX(0, COALESCE((SELECT SUM(e.amount_iqd) FROM worker_advance_events e WHERE e.advance_id = a.id), 0)) AS outstanding_iqd
      FROM worker_advances a JOIN workers w ON w.id = a.worker_id WHERE a.issued_date <= ? ORDER BY w.full_name, a.issued_date`).all(`${month}-31`) as PayrollReportData['advances'])
      .filter((advance) => advance.outstanding_iqd > 0)
    const workers = view.workers as PayrollReportData['workers']
    return {
      month,
      status: view.run.status,
      generatedAt: `${new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date())} ${new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date())}`,
      workers,
      adjustments,
      attendance: attendance.map((row) => ({ ...row, status: attendanceLabels[row.status] ?? row.status, amount_iqd: row.amount_iqd ?? 0, reason: row.reason ?? 'لا يوجد خصم' })),
      payments,
      advances,
      totals: {
        baseIqd: workers.reduce((sum, row) => sum + row.prorated_base_iqd, 0),
        additionsIqd: workers.reduce((sum, row) => sum + row.additions_iqd, 0),
        deductionsIqd: workers.reduce((sum, row) => sum + row.absence_deductions_iqd + row.other_deductions_iqd + row.advance_installments_iqd, 0),
        advancesOutstandingIqd: advances.reduce((sum, row) => sum + row.outstanding_iqd, 0),
        dueIqd: view.totals.dueIqd,
        paidIqd: view.totals.paidIqd,
        remainingIqd: view.totals.remainingIqd,
      },
    }
  }

  router.get('/reports/monthly-data', (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : ''
    if (!isMonth(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة سنة-شهر' })
    try { return res.json(payrollReport(month)) }
    catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إعداد تقرير الرواتب' }) }
  })

  router.get('/reports/monthly.xlsx', async (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : ''
    if (!isMonth(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة سنة-شهر' })
    try {
      const report = payrollReport(month)
      const output = await buildPayrollWorkbook(report)
      res.setHeader('Content-Disposition', `attachment; filename=Tarish_Payroll_${month}.xlsx`)
      return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(output)
    } catch (error) { return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إنشاء تقرير Excel' }) }
  })

  router.get('/reports/absences', (req, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : ''
    if (!isMonth(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة سنة-شهر' })
    const workerId = typeof req.query.workerId === 'string' ? Number(req.query.workerId) : null
    const rows = db.prepare(`SELECT w.full_name, w.job_title, m.attendance_date, m.status, m.note,
      COALESCE((SELECT SUM(e.amount_iqd) FROM attendance_deduction_events e WHERE e.worker_id = m.worker_id AND e.attendance_date = m.attendance_date AND e.event_type = 'deduction'
        AND NOT EXISTS (SELECT 1 FROM attendance_deduction_events r WHERE r.reversal_of_id = e.id)), 0) AS deduction_iqd
      FROM attendance_marks m JOIN workers w ON w.id = m.worker_id WHERE substr(m.attendance_date, 1, 7) = ? AND m.status != 'present' AND (? IS NULL OR m.worker_id = ?) ORDER BY m.attendance_date, w.full_name`).all(month, workerId, workerId)
    res.json(rows)
  })

  router.get('/reports/advances-outstanding', (_req, res) => {
    const rows = db.prepare(`SELECT a.id, w.full_name, a.issued_date, a.principal_iqd, a.starts_month, a.reason,
      MAX(0, COALESCE((SELECT SUM(e.amount_iqd) FROM worker_advance_events e WHERE e.advance_id = a.id), 0)) AS outstanding_iqd
      FROM worker_advances a JOIN workers w ON w.id = a.worker_id ORDER BY w.full_name, a.issued_date`).all()
    res.json(rows)
  })

  router.get('/reports/salary-trend', (req, res) => {
    const count = typeof req.query.months === 'string' ? Number(req.query.months) : 12
    if (!Number.isSafeInteger(count) || count < 1 || count > 24) return res.status(400).json({ error: 'عدد أشهر التقرير يجب أن يكون بين 1 و24' })
    const rows = db.prepare(`SELECT r.month, SUM(w.prorated_base_iqd) AS base_iqd, SUM(w.additions_iqd) AS additions_iqd, SUM(w.absence_deductions_iqd + w.other_deductions_iqd + w.advance_installments_iqd) AS deductions_iqd, SUM(w.due_total_iqd) AS due_iqd
      FROM payroll_month_runs r JOIN payroll_run_workers w ON w.run_id = r.id GROUP BY r.id ORDER BY r.month DESC LIMIT ?`).all(count)
    res.json(rows.reverse())
  })

  router.get('/reports/yearly', (req, res) => {
    const year = typeof req.query.year === 'string' ? req.query.year : ''
    if (!/^\d{4}$/.test(year)) return res.status(400).json({ error: 'السنة غير صحيحة' })
    const workerId = typeof req.query.workerId === 'string' ? Number(req.query.workerId) : null
    const rows = db.prepare(`SELECT w.worker_name, w.job_title, SUM(w.prorated_base_iqd) AS base_iqd, SUM(w.additions_iqd) AS additions_iqd, SUM(w.absence_deductions_iqd + w.other_deductions_iqd + w.advance_installments_iqd) AS deductions_iqd, SUM(w.due_total_iqd) AS due_iqd
      FROM payroll_run_workers w JOIN payroll_month_runs r ON r.id = w.run_id WHERE substr(r.month, 1, 4) = ? AND (? IS NULL OR w.worker_id = ?) GROUP BY w.worker_id ORDER BY w.worker_name`).all(year, workerId, workerId)
    res.json(rows)
  })

  return router
}
