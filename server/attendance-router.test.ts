import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { migrateAttendanceSchema } from './attendance-schema.js'
import { createAttendanceRouter } from './attendance-router.js'
import { migratePayrollRunSchema } from './payroll-run-schema.js'
import { migrateWorkerSchema } from './worker-schema.js'

let db: DatabaseSync
let server: ReturnType<ReturnType<typeof express>['listen']>
let baseUrl: string
let workerId: number

beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, amount REAL NOT NULL, reversal_of_id INTEGER);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY, transaction_id INTEGER, action TEXT NOT NULL, reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  `)
  migrateWorkerSchema(db)
  migrateAttendanceSchema(db)
  migratePayrollRunSchema(db)
  const inserted = db.prepare(`INSERT INTO workers (full_name, job_title, worker_type, hire_date, status) VALUES (?, ?, ?, ?, ?)`).run('سارة محمد', 'محاسبة', 'office', '2026-01-01', 'active')
  workerId = Number(inserted.lastInsertRowid)
  db.prepare('INSERT INTO worker_salary_history (worker_id, salary_iqd, effective_from, reason) VALUES (?, ?, ?, ?)').run(workerId, 3000000, '2026-01-01', 'راتب أولي')
  const app = express()
  app.use(express.json())
  app.use('/api/attendance', createAttendanceRouter(db))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}/api/attendance`
})

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
})

async function getMonth() {
  return await (await fetch(`${baseUrl}?month=2026-10`)).json() as { workers: { marks: { date: string; status: string; deductions: { amount_iqd: number; reason: string }[] }[] }[] }
}

describe('attendance API', () => {
  it('defaults to present, marks an absence with a deduction, and reverses it when corrected', async () => {
    const initial = await getMonth()
    expect(initial.workers[0].marks.find((day) => day.date === '2026-10-04')?.status).toBe('present')
    const absent = await fetch(`${baseUrl}/${workerId}/2026-10-04`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'unexcused_absence' }) })
    expect(absent.status).toBe(200)
    const marked = await getMonth()
    expect(marked.workers[0].marks.find((day) => day.date === '2026-10-04')?.deductions[0]).toMatchObject({ amount_iqd: 100000 })
    const fixed = await fetch(`${baseUrl}/${workerId}/2026-10-04`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'present' }) })
    expect(fixed.status).toBe(200)
    const corrected = await getMonth()
    expect(corrected.workers[0].marks.find((day) => day.date === '2026-10-04')?.deductions).toEqual([])
    expect(db.prepare("SELECT COUNT(*) AS count FROM attendance_deduction_events WHERE event_type = 'reversal'").get()).toMatchObject({ count: 1 })
  })

  it('blocks absences on the default Friday and official holidays', async () => {
    const friday = await fetch(`${baseUrl}/${workerId}/2026-10-02`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'unexcused_absence' }) })
    expect(friday.status).toBe(400)
    const holiday = await fetch(baseUrl + '/holidays', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: '2026-10-04', name: 'عطلة رسمية' }) })
    expect(holiday.status).toBe(201)
    const holidayMark = await fetch(`${baseUrl}/${workerId}/2026-10-04`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'unexcused_absence' }) })
    expect(holidayMark.status).toBe(400)
  })

  it('applies a worker-specific multiplier and saves settings with audit details', async () => {
    const savedRules = await fetch(`${baseUrl}/workers/${workerId}/rules`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ daily_rate_basis: null, unexcused_multiplier_milli: 2000, excused_multiplier_milli: null, half_day_multiplier_milli: null, grace_absences: null, late_mode: null, late_fixed_iqd: null, late_every_count: null, late_every_days_milli: null }) })
    expect(savedRules.status).toBe(200)
    await fetch(`${baseUrl}/${workerId}/2026-10-04`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'unexcused_absence' }) })
    const result = await getMonth()
    expect(result.workers[0].marks.find((day) => day.date === '2026-10-04')?.deductions[0].amount_iqd).toBe(200000)
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE entity_type = 'worker_deduction_rules'").get()).toMatchObject({ count: 1 })
  })

  it('reverses a manual override when the attendance status is corrected and calculates the new line', async () => {
    await fetch(`${baseUrl}/${workerId}/2026-10-04`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'unexcused_absence' }) })
    const override = await fetch(`${baseUrl}/${workerId}/2026-10-04/deduction-override`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amountIqd: 75000, note: 'اعتماد خصم مخفّض' }) })
    expect(override.status).toBe(201)
    await fetch(`${baseUrl}/${workerId}/2026-10-04`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'half_day' }) })
    const result = await getMonth()
    expect(result.workers[0].marks.find((day) => day.date === '2026-10-04')?.deductions).toEqual([expect.objectContaining({ amount_iqd: 50000, reason: 'نصف يوم، معامل 0.5' })])
    expect(db.prepare("SELECT COUNT(*) AS count FROM attendance_deduction_events WHERE event_type = 'reversal'").get()).toMatchObject({ count: 2 })
  })
})
