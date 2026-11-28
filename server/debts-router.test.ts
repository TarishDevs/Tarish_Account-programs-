import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { createDebtsRouter } from './debts-router.js'
import { migrateDebtsSchema } from './debts-schema.js'

let db: DatabaseSync
let server: ReturnType<ReturnType<typeof express>['listen']>
let baseUrl: string

beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    transaction_id INTEGER,
    action TEXT NOT NULL,
    reason TEXT,
    entity_type TEXT,
    entity_id INTEGER,
    actor TEXT,
    details TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`)
  migrateDebtsSchema(db)
  const app = express()
  app.use(express.json())
  app.use('/api/debts', createDebtsRouter(db))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}/api/debts`
})

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
})

describe('debts API', () => {
  it('creates a driver debt without requiring a worker record and subtracts partial payments', async () => {
    const created = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'سائق مستقل', debtorType: 'driver', amountIqd: 150000, date: '2026-11-16', description: 'أجرة شحن' }),
    })
    expect(created.status).toBe(201)
    const { id } = await created.json() as { id: number }
    expect(db.prepare('SELECT COUNT(*) AS count FROM debtors').get()).toMatchObject({ count: 1 })
    expect(db.prepare('SELECT name, note FROM debtors WHERE id = ?').get(id)).toMatchObject({ name: 'سائق مستقل', note: 'أجرة شحن' })
    expect(db.prepare('SELECT reason FROM debtor_events WHERE debtor_id = ?').get(id)).toMatchObject({ reason: 'أجرة شحن' })

    const payment = await fetch(`${baseUrl}/${id}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountIqd: 50000, date: '2026-11-16', reason: 'تسديد جزء من الدين' }),
    })
    expect(payment.status).toBe(201)
    expect(await payment.json()).toMatchObject({ outstandingIqd: 100000 })
    const [debtor] = await (await fetch(baseUrl)).json() as { outstanding_iqd: number; events: unknown[] }[]
    expect(debtor).toMatchObject({ outstanding_iqd: 100000 })
    expect(debtor.events).toHaveLength(2)
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE entity_type = 'debtor'").get()).toMatchObject({ count: 2 })
  })

  it('rejects excessive payments and preserves the debt history', async () => {
    const created = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'عميل', debtorType: 'customer', amountIqd: 20000, date: '2026-11-16', reason: 'دين طلب' }),
    })
    const { id } = await created.json() as { id: number }
    const payment = await fetch(`${baseUrl}/${id}/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountIqd: 30000, date: '2026-11-16', reason: 'تسديد زائد' }),
    })
    expect(payment.status).toBe(400)
    expect(db.prepare('SELECT COUNT(*) AS count FROM debtor_events WHERE debtor_id = ?').get(id)).toMatchObject({ count: 1 })
    expect(() => db.prepare('DELETE FROM debtor_events WHERE debtor_id = ?').run(id)).toThrow('سجل الديون لا يُحذف')
  })
})
