import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { migrateWorkerSchema } from './worker-schema.js'
import { createWorkersRouter } from './workers-router.js'

let db: DatabaseSync
let server: ReturnType<ReturnType<typeof express>['listen']>
let baseUrl: string

beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, amount REAL NOT NULL, reversal_of_id INTEGER);
    CREATE TABLE audit_log (id INTEGER PRIMARY KEY, transaction_id INTEGER, action TEXT NOT NULL, reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  `)
  migrateWorkerSchema(db)
  const app = express()
  app.use(express.json())
  app.use('/api/workers', createWorkersRouter(db))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  const address = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${address.port}/api/workers`
})

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
})

const workerInput = {
  fullName: 'مها علي', phone: '07700000000', jobTitle: 'محاسب', workerType: 'office',
  hireDate: '2000-01-01', endDate: null, captainLinkId: null, status: 'active', notes: '', salaryIqd: 900000,
}

describe('workers API', () => {
  it('creates worker, appends salary changes, and preserves earlier rows including same-day corrections', async () => {
    const created = await fetch(baseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(workerInput) })
    expect(created.status).toBe(201)
    const { id } = await created.json() as { id: number }

    const effectiveToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    const change = await fetch(`${baseUrl}/${id}/salary-history`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salaryIqd: 1100000, effectiveFrom: effectiveToday, reason: 'زيادة راتب' }) })
    expect(change.status).toBe(201)
    const correction = await fetch(`${baseUrl}/${id}/salary-history`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salaryIqd: 1150000, effectiveFrom: effectiveToday, reason: 'تصحيح راتب' }) })
    expect(correction.status).toBe(201)
    const profile = await (await fetch(`${baseUrl}/${id}`)).json() as { worker: { base_salary_iqd: number }; salaryHistory: { salary_iqd: number; effective_from: string }[] }
    expect(profile.worker.base_salary_iqd).toBe(1150000)
    expect(profile.salaryHistory).toHaveLength(3)
    expect(profile.salaryHistory.find((row) => row.effective_from === '2000-01-01')?.salary_iqd).toBe(900000)
    expect(profile.salaryHistory.filter((row) => row.effective_from === effectiveToday).map((row) => row.salary_iqd)).toEqual([1150000, 1100000])
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE entity_type = 'worker' AND entity_id = ?").get(id)).toMatchObject({ count: 4 })
  })

  it('rejects fractional IQD and salary changes without a reason', async () => {
    const fractional = await fetch(baseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...workerInput, salaryIqd: 900000.5 }) })
    expect(fractional.status).toBe(400)
    expect((await fractional.json() as { error: string }).error).toContain('عددًا صحيحًا')

    const created = await fetch(baseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(workerInput) })
    const { id } = await created.json() as { id: number }
    const effectiveToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    const missingReason = await fetch(`${baseUrl}/${id}/salary-history`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salaryIqd: 1000000, effectiveFrom: effectiveToday, reason: '  ' }) })
    expect(missingReason.status).toBe(400)
  })

  it('keeps salary history append-only and has no hard-delete route', async () => {
    const created = await fetch(baseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(workerInput) })
    const { id } = await created.json() as { id: number }
    expect(() => db.prepare('UPDATE worker_salary_history SET salary_iqd = 1 WHERE worker_id = ?').run(id)).toThrow('سجل الرواتب لا يُعدّل')
    expect(() => db.prepare('DELETE FROM worker_salary_history WHERE worker_id = ?').run(id)).toThrow('سجل الرواتب لا يُحذف')
    expect((await fetch(`${baseUrl}/${id}`, { method: 'DELETE' })).status).toBe(404)
  })
})
