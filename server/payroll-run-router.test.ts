import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { migrateAttendanceSchema } from './attendance-schema.js'
import { migratePayrollAdjustmentsSchema } from './payroll-adjustments-schema.js'
import { migratePayrollRunSchema } from './payroll-run-schema.js'
import { createPayrollRouter } from './payroll-router.js'
import { createPayrollRunRouter } from './payroll-run-router.js'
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
    CREATE TABLE transaction_cancellations (id INTEGER PRIMARY KEY, original_transaction_id INTEGER NOT NULL);
  `)
  migrateWorkerSchema(db); migrateAttendanceSchema(db); migratePayrollAdjustmentsSchema(db); migratePayrollRunSchema(db)
  db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference) VALUES (?, ?, ?, 'in', 'رأس مال', 'نقدي', 'رصيد بداية الاختبار', 'TEST-OPENING')`).run(500000, 500000, '2026-10-01T08:00:00.000Z')
  const created = db.prepare('INSERT INTO workers (full_name, job_title, worker_type, hire_date, status) VALUES (?, ?, ?, ?, ?)').run('سارة محمد', 'محاسبة', 'office', '2026-01-01', 'active')
  workerId = Number(created.lastInsertRowid)
  db.prepare('INSERT INTO worker_salary_history (worker_id, salary_iqd, effective_from, reason) VALUES (?, ?, ?, ?)').run(workerId, 1000000, '2026-01-01', 'راتب أولي')
  const app = express(); app.use(express.json()); app.use('/api/payroll', createPayrollRouter(db)); app.use('/api/payroll', createPayrollRunRouter(db))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}/api/payroll`
})

afterEach(async () => { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); db.close() })

describe('payroll run API', () => {
  it('creates a draft, approves a frozen snapshot, posts partial ledger pay, and reverses it', async () => {
    const draft = await (await fetch(`${baseUrl}/run?month=2026-10`)).json() as { run: { status: string }; workers: { due_total_iqd: number; net_salary_iqd: number }[] }
    expect(draft.run.status).toBe('draft')
    expect(draft.workers[0]).toMatchObject({ net_salary_iqd: 1000000, due_total_iqd: 1000000 })

    const approved = await fetch(`${baseUrl}/run/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10' }) })
    expect(approved.status).toBe(200)
    expect(() => db.prepare('UPDATE payroll_run_workers SET net_salary_iqd = 1').run()).toThrow('مسير الرواتب معتمد ومقفل')

    const payment = await fetch(`${baseUrl}/run/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10', workerId, amountIqd: 400000, paymentMethod: 'نقدي', paymentDate: '2026-10-20', reason: 'دفعة أولى' }) })
    expect(payment.status, JSON.stringify(await payment.clone().json())).toBe(201)
    expect(await payment.json()).toMatchObject({ paidIqd: 400000, remainingIqd: 600000, lowDrawerWarning: false })
    const [payEvent] = db.prepare("SELECT id FROM payroll_payment_events WHERE event_type = 'payment'").all() as { id: number }[]
    const reversed = await fetch(`${baseUrl}/payments/${payEvent.id}/reverse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'عكس دفعة خطأ' }) })
    expect(reversed.status).toBe(200)
    const refreshed = await (await fetch(`${baseUrl}/run?month=2026-10`)).json() as { workers: { paid_iqd: number; remaining_iqd: number }[] }
    expect(refreshed.workers[0]).toMatchObject({ paid_iqd: 0, remaining_iqd: 1000000 })
    expect(db.prepare('SELECT direction, amount_iqd, reversal_of_id FROM transactions ORDER BY id DESC LIMIT 1').get()).toMatchObject({ direction: 'in', amount_iqd: 400000, reversal_of_id: expect.any(Number) })
    const paidAgain = await fetch(`${baseUrl}/run/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10', workerId, amountIqd: 400000, paymentMethod: 'نقدي', paymentDate: '2026-10-21', reason: 'إعادة صرف بعد العكس' }) })
    expect(paidAgain.status).toBe(201)
    expect(await paidAgain.json()).toMatchObject({ lowDrawerWarning: false })
  })

  it('carries prior unpaid balance to a fresh next-month draft and blocks close without reason', async () => {
    await fetch(`${baseUrl}/run?month=2026-10`)
    await fetch(`${baseUrl}/run/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10' }) })
    const payment = await fetch(`${baseUrl}/run/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10', workerId, amountIqd: 200000, paymentMethod: 'نقدي', paymentDate: '2026-10-20', reason: 'دفعة جزئية' }) })
    expect(payment.status, JSON.stringify(await payment.clone().json())).toBe(201)
    const blocked = await fetch(`${baseUrl}/run/close`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10' }) })
    expect(blocked.status).toBe(400)
    const override = await fetch(`${baseUrl}/run/close`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10', overrideReason: 'تم الاتفاق على تأجيل المتبقي' }) })
    expect(override.status).toBe(200)
    const reopenMissing = await fetch(`${baseUrl}/run/reopen`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10', reason: '' }) })
    expect(reopenMissing.status).toBe(400)
    expect((await fetch(`${baseUrl}/run?month=2026-11`)).status).toBe(200)
    const november = await (await fetch(`${baseUrl}/run?month=2026-11`)).json() as { workers: { net_salary_iqd: number; prior_balance_iqd: number; due_total_iqd: number; absence_deductions_iqd: number }[] }
    expect(november.workers[0]).toMatchObject({ net_salary_iqd: 1000000, prior_balance_iqd: 800000, due_total_iqd: 1800000, absence_deductions_iqd: 0 })
  })

  it('keeps net non-negative and defers a salary advance installment that cannot be deducted', async () => {
    const advance = await fetch(`${baseUrl}/advances`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, issuedDate: '2026-10-01', amountIqd: 500000, startsMonth: '2026-10', installmentCount: 4, reason: 'سلفة طارئة', paymentMethod: 'نقدي' }) })
    expect(advance.status).toBe(201)
    await fetch(`${baseUrl}/adjustments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, adjustmentDate: '2026-10-05', appliesMonth: '2026-10', adjustmentType: 'penalty', amountIqd: 2000000, reason: 'خصم معتمد' }) })
    const october = await (await fetch(`${baseUrl}/run?month=2026-10`)).json() as { workers: { net_salary_iqd: number; advance_installments_iqd: number }[] }
    expect(october.workers[0]).toMatchObject({ net_salary_iqd: 0, advance_installments_iqd: 0 })
    await fetch(`${baseUrl}/run/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10' }) })
    const deferral = db.prepare('SELECT amount_iqd, applies_month FROM payroll_advance_deferrals').get()
    expect(deferral).toMatchObject({ amount_iqd: 125000, applies_month: '2026-11' })
    const november = await (await fetch(`${baseUrl}/run?month=2026-11`)).json() as { workers: { advance_installments_iqd: number; net_salary_iqd: number }[] }
    expect(november.workers[0]).toMatchObject({ advance_installments_iqd: 250000, net_salary_iqd: 750000 })
  })

  it('keeps the payroll run partially paid when another employee is still unpaid', async () => {
    const second = Number(db.prepare('INSERT INTO workers (full_name, job_title, worker_type, hire_date, status) VALUES (?, ?, ?, ?, ?)').run('زيد حسن', 'مشغل', 'office', '2026-01-01', 'active').lastInsertRowid)
    db.prepare('INSERT INTO worker_salary_history (worker_id, salary_iqd, effective_from, reason) VALUES (?, ?, ?, ?)').run(second, 800000, '2026-01-01', 'راتب أولي')
    await fetch(`${baseUrl}/run?month=2026-10`)
    await fetch(`${baseUrl}/run/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10' }) })
    const paidFirst = await fetch(`${baseUrl}/run/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month: '2026-10', workerId, amountIqd: 1000000, paymentMethod: 'نقدي', paymentDate: '2026-10-20', reason: 'راتب كامل' }) })
    expect(paidFirst.status).toBe(201)
    const result = await (await fetch(`${baseUrl}/run?month=2026-10`)).json() as { run: { status: string }; totals: { remainingIqd: number } }
    expect(result.run.status).toBe('partially_paid')
    expect(result.totals.remainingIqd).toBe(800000)
  })
})
