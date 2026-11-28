import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDailySummaryRouter, migrateDailySummarySchema } from './daily-summary.js'
import { migrateWorkerSchema } from './worker-schema.js'

let db: DatabaseSync
let server: ReturnType<ReturnType<typeof express>['listen']>
let baseUrl: string

beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, amount REAL NOT NULL, occurred_at TEXT NOT NULL, direction TEXT NOT NULL,
      category TEXT NOT NULL, payment_method TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', reference TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active', voided_at TEXT, void_reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, reversal_of_id INTEGER
    );
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY, transaction_id INTEGER, action TEXT NOT NULL, reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE transaction_cancellations (
      original_transaction_id INTEGER PRIMARY KEY, cancel_reason TEXT NOT NULL, cancelled_at TEXT NOT NULL,
      cancelled_by TEXT NOT NULL, reversing_entry_id INTEGER NOT NULL
    );
  `)
  migrateWorkerSchema(db)
  migrateDailySummarySchema(db)
  const app = express()
  app.use(express.json())
  app.use('/api/summary', createDailySummaryRouter(db))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/summary`
})

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
})

function addTransaction(date: string, direction: 'in' | 'out', amount: number, category = 'تشغيل'): number {
  const result = db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method)
    VALUES (?, ?, ?, ?, ?, 'نقدي')`).run(amount, amount, `${date}T12:00:00.000Z`, direction, category)
  return Number(result.lastInsertRowid)
}

describe('daily summary API', () => {
  it('returns selected-day active totals, opening carry, and cancelled counts', async () => {
    addTransaction('2026-09-24', 'in', 100000)
    const cancelled = addTransaction('2026-09-25', 'out', 5000)
    addTransaction('2026-09-25', 'in', 40000)
    addTransaction('2026-09-25', 'out', 20000)
    db.prepare(`INSERT INTO transaction_cancellations (original_transaction_id, cancel_reason, cancelled_at, cancelled_by, reversing_entry_id)
      VALUES (?, 'مكرر', '2026-09-25T15:00:00.000Z', 'محاسب', 0)`).run(cancelled)

    const response = await fetch(`${baseUrl}/daily?date=2026-09-25`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      date: '2026-09-25',
      openingBalance: 100000,
      totalIn: 40000,
      totalOut: 20000,
      closingBalance: 120000,
      activeCount: 2,
      cancelledCount: 1,
      cancelledValue: 5000,
      isClosed: false,
    })
  })

  it('returns zeros with the carried opening on an empty day and rejects future dates', async () => {
    addTransaction('2026-09-24', 'in', 70000)
    const empty = await (await fetch(`${baseUrl}/daily?date=2026-09-25`)).json()
    expect(empty).toMatchObject({ openingBalance: 70000, totalIn: 0, totalOut: 0, closingBalance: 70000, activeCount: 0, transactionCount: 0 })
    const future = await fetch(`${baseUrl}/daily?date=2999-01-01`)
    expect(future.status).toBe(400)
  })

  it('aggregates the monthly chart from active business-date ledger rows', async () => {
    addTransaction('2026-08-25', 'in', 100000)
    addTransaction('2026-09-03', 'in', 30000, 'التأمينات')
    addTransaction('2026-09-03', 'out', 10000, 'استرجاع تأمينات')
    const cancelled = addTransaction('2026-09-04', 'in', 5000, 'التأمينات')
    db.prepare(`INSERT INTO transaction_cancellations (original_transaction_id, cancel_reason, cancelled_at, cancelled_by, reversing_entry_id)
      VALUES (?, 'مكرر', '2026-09-05T10:00:00.000Z', 'محاسب', 0)`).run(cancelled)
    db.prepare('UPDATE transaction_cancellations SET restored_at = ? WHERE original_transaction_id = ?')
      .run('2026-09-05T11:00:00.000Z', cancelled)

    const response = await fetch(`${baseUrl}/monthly?month=2026-09`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      month: '2026-09',
      totalIn: 35000,
      totalOut: 10000,
      activeCount: 3,
      openingBalance: 100000,
      closingBalance: 125000,
      categories: [
        { category: 'استرجاع تأمينات', direction: 'out', amount: 10000 },
        { category: 'التأمينات', direction: 'in', amount: 35000 },
      ],
      days: [
        { date: '2026-09-03', totalIn: 30000, totalOut: 10000, activeCount: 2 },
        { date: '2026-09-04', totalIn: 5000, totalOut: 0, activeCount: 1 },
      ],
    })
  })

  it('counts a restored original transaction again without deleting cancellation history', async () => {
    const restoredId = addTransaction('2026-09-25', 'in', 35000)
    db.prepare(`INSERT INTO transaction_cancellations (original_transaction_id, cancel_reason, cancelled_at, cancelled_by, reversing_entry_id)
      VALUES (?, 'سجل بالخطأ', '2026-09-25T10:00:00.000Z', 'محاسب', 0)`).run(restoredId)
    db.prepare(`UPDATE transaction_cancellations SET restored_at = ?, restored_by = ? WHERE original_transaction_id = ?`)
      .run('2026-09-25T11:00:00.000Z', 'محاسب', restoredId)

    const response = await fetch(`${baseUrl}/daily?date=2026-09-25`)
    expect(await response.json()).toMatchObject({
      totalIn: 35000,
      activeCount: 1,
      cancelledCount: 0,
      cancelledValue: 0,
    })
    expect(db.prepare('SELECT COUNT(*) AS count FROM transactions WHERE id = ?').get(restoredId)).toEqual({ count: 1 })
    expect(db.prepare('SELECT restored_at, restored_by FROM transaction_cancellations WHERE original_transaction_id = ?').get(restoredId))
      .toEqual({ restored_at: '2026-09-25T11:00:00.000Z', restored_by: 'محاسب' })
  })

  it('stores the close snapshot and flags live ledger drift without changing the snapshot', async () => {
    addTransaction('2026-09-25', 'in', 80000)
    const closed = await fetch(`${baseUrl}/daily/2026-09-25/close`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cashCountIqd: 79000 }),
    })
    expect(closed.status).toBe(201)
    expect(await closed.json()).toMatchObject({ closingBalance: 80000, cashDifferenceIqd: -1000, totalVariance: -1000 })
    db.exec('DROP TRIGGER transactions_closed_day_insert_guard')
    addTransaction('2026-09-25', 'in', 10000)
    const summary = await (await fetch(`${baseUrl}/daily?date=2026-09-25`)).json()
    expect(summary).toMatchObject({
      isClosed: true, openingBalance: 0, totalIn: 80000, closingBalance: 80000, cashCountIqd: 79000,
      cashDifferenceIqd: -1000, driftWarning: true, live: { totalIn: 90000, closingBalance: 90000 },
    })
    const duplicate = await fetch(`${baseUrl}/daily/2026-09-25/close`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cashCountIqd: 80000 }),
    })
    expect(duplicate.status).toBe(409)
  })

  it('blocks appending ledger rows to a closed day at the database boundary', async () => {
    await fetch(`${baseUrl}/daily/2026-09-25/close`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cashCountIqd: 0 }),
    })
    expect(() => addTransaction('2026-09-25', 'in', 1000)).toThrow('هذا اليوم مغلق ولا يقبل حركات جديدة')
  })

  it('applies the configured Baghdad business-day rollover to inserted ledger rows', async () => {
    db.prepare("UPDATE settings SET value = '04:00' WHERE key = 'day_rollover_time'").run()
    const result = db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method)
      VALUES (1000, 1000, '2026-09-25T00:30:00.000Z', 'in', 'تشغيل', 'نقدي')`).run()
    expect(db.prepare('SELECT business_date FROM transactions WHERE id = ?').get(result.lastInsertRowid)).toEqual({ business_date: '2026-09-24' })
  })
})
