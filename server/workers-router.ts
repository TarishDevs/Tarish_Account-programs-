import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { validateSalaryChange, validateWorkerInput } from './workers-domain.js'

const todayInBaghdad = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

function addAudit(db: DatabaseSync, entityId: number, action: string, reason: string, details: unknown = null): void {
  db.prepare('INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details) VALUES (NULL, ?, ?, ?, ?, ?, ?)')
    .run(action, reason, 'worker', entityId, 'المستخدم المحلي', details === null ? null : JSON.stringify(details))
}

const latestSalarySql = `(
  SELECT salary_iqd FROM worker_salary_history h
  WHERE h.worker_id = w.id AND h.effective_from <= ?
  ORDER BY h.effective_from DESC, h.id DESC LIMIT 1
)`

export function createWorkersRouter(db: DatabaseSync): Router {
  const router = Router()

  router.get('/', (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all'
    const rows = status === 'all'
      ? db.prepare(`SELECT w.*, ${latestSalarySql} AS base_salary_iqd FROM workers w ORDER BY CASE w.status WHEN 'active' THEN 0 WHEN 'suspended' THEN 1 ELSE 2 END, w.full_name COLLATE NOCASE`).all(todayInBaghdad())
      : db.prepare(`SELECT w.*, ${latestSalarySql} AS base_salary_iqd FROM workers w WHERE w.status = ? ORDER BY w.full_name COLLATE NOCASE`).all(todayInBaghdad(), status)
    res.json(rows)
  })

  router.post('/', (req, res) => {
    const validated = validateWorkerInput(req.body as Record<string, unknown>)
    if (validated.error || !validated.value) return res.status(400).json({ error: validated.error })
    const worker = validated.value
    db.exec('BEGIN IMMEDIATE')
    try {
      const inserted = db.prepare(`INSERT INTO workers (full_name, phone, job_title, worker_type, hire_date, end_date, captain_link_id, status, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(worker.fullName, worker.phone, worker.jobTitle, worker.workerType, worker.hireDate, worker.endDate, worker.captainLinkId, worker.status, worker.notes)
      const workerId = Number(inserted.lastInsertRowid)
      db.prepare('INSERT INTO worker_salary_history (worker_id, salary_iqd, effective_from, reason) VALUES (?, ?, ?, ?)')
        .run(workerId, worker.salaryIqd, worker.hireDate, 'تسجيل الراتب الأولي')
      addAudit(db, workerId, 'worker_created', 'إضافة موظف جديد', { fullName: worker.fullName, jobTitle: worker.jobTitle, workerType: worker.workerType, hireDate: worker.hireDate, status: worker.status })
      addAudit(db, workerId, 'salary_created', 'تسجيل الراتب الأولي', { salaryIqd: worker.salaryIqd, effectiveFrom: worker.hireDate })
      db.exec('COMMIT')
      return res.status(201).json({ id: workerId })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إضافة الموظف' })
    }
  })

  router.get('/:id/salary-history', (req, res) => {
    const workerId = Number(req.params.id)
    const rows = db.prepare('SELECT id, salary_iqd, effective_from, reason, created_by, created_at FROM worker_salary_history WHERE worker_id = ? ORDER BY effective_from DESC, id DESC').all(workerId)
    res.json(rows)
  })

  router.post('/:id/salary-history', (req, res) => {
    const workerId = Number(req.params.id)
    const worker = db.prepare('SELECT id FROM workers WHERE id = ?').get(workerId)
    if (!worker) return res.status(404).json({ error: 'الموظف غير موجود' })
    const validated = validateSalaryChange(req.body as Record<string, unknown>)
    if (validated.error || validated.salaryIqd === undefined || !validated.effectiveFrom || !validated.reason) return res.status(400).json({ error: validated.error })
    if (validated.effectiveFrom < todayInBaghdad()) return res.status(400).json({ error: 'تاريخ سريان الراتب لا يمكن أن يكون قبل اليوم لحماية سجلات الأشهر السابقة' })
    try {
      db.exec('BEGIN IMMEDIATE')
      db.prepare('INSERT INTO worker_salary_history (worker_id, salary_iqd, effective_from, reason) VALUES (?, ?, ?, ?)')
        .run(workerId, validated.salaryIqd, validated.effectiveFrom, validated.reason)
      addAudit(db, workerId, 'salary_changed', validated.reason, { salaryIqd: validated.salaryIqd, effectiveFrom: validated.effectiveFrom })
      db.exec('COMMIT')
      return res.status(201).json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ سجل الراتب' })
    }
  })

  router.get('/:id', (req, res) => {
    const workerId = Number(req.params.id)
    const date = todayInBaghdad()
    const worker = db.prepare(`SELECT w.*, ${latestSalarySql} AS base_salary_iqd FROM workers w WHERE w.id = ?`).get(date, workerId)
    if (!worker) return res.status(404).json({ error: 'الموظف غير موجود' })
    const salaryHistory = db.prepare('SELECT id, salary_iqd, effective_from, reason, created_by, created_at FROM worker_salary_history WHERE worker_id = ? ORDER BY effective_from DESC, id DESC').all(workerId)
    return res.json({ worker, salaryHistory, monthSummary: { baseSalaryIqd: (worker as { base_salary_iqd: number | null }).base_salary_iqd, attendance: null, deductionsIqd: null, advancesIqd: null, netDueIqd: null } })
  })

  router.put('/:id', (req, res) => {
    const workerId = Number(req.params.id)
    const existing = db.prepare('SELECT * FROM workers WHERE id = ?').get(workerId)
    if (!existing) return res.status(404).json({ error: 'الموظف غير موجود' })
    const validated = validateWorkerInput({ ...(req.body as Record<string, unknown>), salaryIqd: 0 })
    if (validated.error || !validated.value) return res.status(400).json({ error: validated.error })
    const worker = validated.value
    const before = existing as Record<string, unknown>
    const after = { full_name: worker.fullName, phone: worker.phone, job_title: worker.jobTitle, worker_type: worker.workerType, hire_date: worker.hireDate, end_date: worker.endDate, captain_link_id: worker.captainLinkId, status: worker.status, notes: worker.notes }
    const changes = Object.fromEntries(Object.entries(after).filter(([key, value]) => (before[key] ?? null) !== (value ?? null)).map(([key, value]) => [key, { from: before[key] ?? null, to: value }]))
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`UPDATE workers SET full_name = ?, phone = ?, job_title = ?, worker_type = ?, hire_date = ?, end_date = ?, captain_link_id = ?, status = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(worker.fullName, worker.phone, worker.jobTitle, worker.workerType, worker.hireDate, worker.endDate, worker.captainLinkId, worker.status, worker.notes, workerId)
      addAudit(db, workerId, 'worker_updated', worker.status !== (existing as { status: string }).status ? `تغيير حالة الموظف إلى ${worker.status}` : 'تعديل بيانات الموظف', changes)
      db.exec('COMMIT')
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تعديل بيانات الموظف' })
    }
  })

  return router
}
