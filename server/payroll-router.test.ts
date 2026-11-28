import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { migrateAttendanceSchema } from './attendance-schema.js'
import { migratePayrollAdjustmentsSchema } from './payroll-adjustments-schema.js'
import { migratePayrollRunSchema } from './payroll-run-schema.js'
import { createPayrollRouter } from './payroll-router.js'
import { migrateWorkerSchema } from './worker-schema.js'

let db: DatabaseSync
let server: ReturnType<ReturnType<typeof express>['listen']>
let baseUrl: string
let workerId: number

beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, amount REAL NOT NULL, occurred_at TEXT NOT NULL, direction TEXT NOT NULL, category TEXT NOT NULL, payment_method TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', reference TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', voided_at TEXT, void_reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, reversal_of_id INTEGER);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY, transaction_id INTEGER, action TEXT NOT NULL, reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  `)
  migrateWorkerSchema(db)
  migrateAttendanceSchema(db)
  migratePayrollAdjustmentsSchema(db)
  migratePayrollRunSchema(db)
  const created = db.prepare('INSERT INTO workers (full_name, job_title, worker_type, hire_date, status) VALUES (?, ?, ?, ?, ?)').run('علي كاظم', 'كابتن', 'captain', '2026-01-01', 'active')
  workerId = Number(created.lastInsertRowid)
  db.prepare('INSERT INTO worker_salary_history (worker_id, salary_iqd, effective_from, reason) VALUES (?, ?, ?, ?)').run(workerId, 1000000, '2026-01-01', 'راتب أولي')
  const app = express()
  app.use(express.json())
  app.use('/api/payroll', createPayrollRouter(db))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}/api/payroll`
})

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
})

describe('payroll adjustments API', () => {
  it('issues an integer-IQD advance with an exact schedule and matching cash-out ledger row', async () => {
    const response = await fetch(`${baseUrl}/advances`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, issuedDate: '2026-10-01', amountIqd: 200000, startsMonth: '2026-10', installmentCount: 4, reason: 'سلفة راتب', paymentMethod: 'نقدي' }) })
    expect(response.status).toBe(201)
    const result = await response.json() as { id: number; ledgerId: number; schedule: { month: string; amountIqd: number }[] }
    expect(result.schedule.map((item) => [item.month, item.amountIqd])).toEqual([['2026-10', 50000], ['2026-11', 50000], ['2026-12', 50000], ['2027-01', 50000]])
    expect(db.prepare('SELECT direction, category, amount_iqd, typeof(amount_iqd) AS stored_type FROM transactions WHERE id = ?').get(result.ledgerId)).toMatchObject({ direction: 'out', category: 'رواتب', amount_iqd: 200000, stored_type: 'integer' })
    const [advance] = await (await fetch(`${baseUrl}/advances?workerId=${workerId}`)).json() as { outstanding_iqd: number }[]
    expect(advance.outstanding_iqd).toBe(200000)
  })

  it('records repayments as cash-in and reverses a repayment with a cash-out', async () => {
    const created = await fetch(`${baseUrl}/advances`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, issuedDate: '2026-10-01', amountIqd: 200000, startsMonth: '2026-10', installmentCount: 4, reason: 'سلفة راتب', paymentMethod: 'نقدي' }) })
    const advance = await created.json() as { id: number }
    const repayment = await fetch(`${baseUrl}/advances/${advance.id}/repay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amountIqd: 30000, date: '2026-10-01', paymentMethod: 'زين كاش', reason: 'سداد نقدي' }) })
    expect(repayment.status).toBe(201)
    expect((await repayment.json() as { outstandingIqd: number }).outstandingIqd).toBe(170000)
    const repaymentEvent = db.prepare("SELECT id FROM worker_advance_events WHERE advance_id = ? AND event_type = 'repayment'").get(advance.id) as { id: number }
    const reversed = await fetch(`${baseUrl}/advances/${advance.id}/events/${repaymentEvent.id}/reverse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'إلغاء سداد مكرر' }) })
    expect(reversed.status).toBe(200)
    expect((await reversed.json() as { outstandingIqd: number }).outstandingIqd).toBe(200000)
    expect(db.prepare('SELECT direction, amount_iqd, reversal_of_id FROM transactions ORDER BY id DESC LIMIT 1').get()).toMatchObject({ direction: 'out', amount_iqd: 30000, reversal_of_id: expect.any(Number) })
    expect(db.prepare('SELECT COUNT(*) AS count FROM audit_log WHERE entity_type = ?').get('worker_advance')).toMatchObject({ count: 3 })
  })

  it('requires a reason, calculates overtime/commission, and appends adjustment reversals', async () => {
    const missingReason = await fetch(`${baseUrl}/adjustments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, adjustmentDate: '2026-10-01', appliesMonth: '2026-10', adjustmentType: 'bonus', amountIqd: 10000, reason: '' }) })
    expect(missingReason.status).toBe(400)
    const overtime = await fetch(`${baseUrl}/adjustments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, adjustmentDate: '2026-10-01', appliesMonth: '2026-10', adjustmentType: 'overtime', hoursMilli: 1500, hourlyRateIqd: 5000, reason: 'ساعات إضافية' }) })
    expect(await overtime.json()).toMatchObject({ amountIqd: 7500 })
    const commission = await fetch(`${baseUrl}/adjustments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, adjustmentDate: '2026-10-01', appliesMonth: '2026-10', adjustmentType: 'commission', orderCount: 12, commissionPerOrderIqd: 1000, reason: 'عمولة طلبات' }) })
    expect(await commission.json()).toMatchObject({ amountIqd: 12000 })
    const [row] = await (await fetch(`${baseUrl}/adjustments?month=2026-10`)).json() as { id: number }[]
    const reversal = await fetch(`${baseUrl}/adjustments/${row.id}/reverse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'تصحيح العمولة' }) })
    expect(reversal.status).toBe(200)
    const [updated] = await (await fetch(`${baseUrl}/adjustments?month=2026-10`)).json() as { id: number; reversed: number }[]
    expect(updated.reversed).toBe(1)
  })
})
