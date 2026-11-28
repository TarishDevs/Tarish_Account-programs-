import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateDailySummarySchema } from './daily-summary.js'
import { createRecurringRouter, getRecurringMonthlySummary, runRecurringScheduler } from './recurring-router.js'
import { migrateRecurringSchema } from './recurring-schema.js'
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
  migrateRecurringSchema(db)
  const app = express()
  app.use(express.json())
  app.use('/api/recurring', createRecurringRouter(db))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/recurring`
})

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
})

function createTemplate(overrides: Record<string, unknown> = {}) {
  return fetch(`${baseUrl}/templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'إيجار المكتب',
      type: 'out',
      category: 'إيجار',
      amount_iqd: 500000,
      payment_method: 'نقدي',
      note: 'الإيجار الشهري',
      frequency: 'daily',
      interval: 1,
      day_of_week: null,
      day_of_month: null,
      start_date: '2026-10-01',
      end_date: null,
      mode: 'auto_post',
      remind_days_before: 0,
      ...overrides,
    }),
  })
}

describe('recurring entries API and scheduler', () => {
  it('catches up every missed occurrence at its original business date and never duplicates a run', async () => {
    const created = await createTemplate()
    expect(created.status).toBe(201)
    const template = await created.json() as { id: number; next_due_date: string }
    expect(template.next_due_date).toBe('2026-10-01')

    const schedulerResult = runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))
    expect(schedulerResult).toEqual({ posted: 3, pending: 0, failed: 0 })
    expect(runRecurringScheduler(db, new Date('2026-10-03T10:00:00.000Z'))).toEqual({ posted: 0, pending: 0, failed: 0 })
    expect(db.prepare('SELECT due_date, status FROM recurring_runs ORDER BY due_date').all()).toEqual([
      { due_date: '2026-10-01', status: 'posted' },
      { due_date: '2026-10-02', status: 'posted' },
      { due_date: '2026-10-03', status: 'posted' },
    ])
    expect(db.prepare('SELECT business_date, recurring_due_date FROM transactions ORDER BY recurring_due_date').all()).toEqual([
      { business_date: '2026-10-01', recurring_due_date: '2026-10-01' },
      { business_date: '2026-10-02', recurring_due_date: '2026-10-02' },
      { business_date: '2026-10-03', recurring_due_date: '2026-10-03' },
    ])
    expect(db.prepare('SELECT COUNT(*) AS count FROM audit_log WHERE action = ?').get('recurring_posted')).toMatchObject({ count: 3 })
  })

  it('moves an auto-post occurrence from a closed day and records its original due date', async () => {
    db.prepare(`INSERT INTO daily_closures
      (business_date, opening_balance, total_in, total_out, closing_balance, active_count, cancelled_count, cancelled_value,
        total_variance, cash_count_iqd, cash_difference_iqd, closed_at)
      VALUES ('2026-10-02', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '2026-10-02T18:00:00Z')`).run()
    const created = await createTemplate({ start_date: '2026-10-02' })
    const template = await created.json() as { id: number }

    expect(runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))).toEqual({ posted: 2, pending: 0, failed: 0 })
    expect(db.prepare('SELECT business_date, recurring_due_date, description FROM transactions').get()).toMatchObject({
      business_date: '2026-10-03',
      recurring_due_date: '2026-10-02',
      description: expect.stringContaining('مستحقة بتاريخ 02/10/2026'),
    })
    expect(await (await fetch(`${baseUrl}/runs?status=delayed`)).json()).toMatchObject([
      { template_id: template.id, due_date: '2026-10-02', status: 'posted' },
    ])
  })

  it('holds ask-first runs for confirmation and uses the occurrence amount snapshot after edits', async () => {
    const created = await createTemplate({ mode: 'ask_first', start_date: '2026-10-03', amount_iqd: 500000 })
    const template = await created.json() as { id: number }
    expect(runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))).toEqual({ posted: 0, pending: 1, failed: 0 })
    const [pending] = await (await fetch(`${baseUrl}/runs?status=pending`)).json() as { id: number; amount_iqd: number }[]
    expect(pending.amount_iqd).toBe(500000)

    const update = await fetch(`${baseUrl}/templates/${template.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'إيجار المكتب', type: 'out', category: 'إيجار', amount_iqd: 700000, payment_method: 'نقدي',
        frequency: 'daily', interval: 1, start_date: '2026-10-03', mode: 'ask_first', remind_days_before: 0,
      }),
    })
    expect(update.status).toBe(200)

    const confirmed = await fetch(`${baseUrl}/runs/${pending.id}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(confirmed.status).toBe(200)
    expect(db.prepare('SELECT amount_iqd FROM transactions').get()).toEqual({ amount_iqd: 500000 })
    expect(db.prepare('SELECT amount_iqd FROM recurring_runs WHERE id = ?').get(pending.id)).toEqual({ amount_iqd: 500000 })
  })

  it('permits a one-time confirmed amount, skips pending runs, and preserves audit history', async () => {
    await createTemplate({ mode: 'ask_first', start_date: '2026-10-03' })
    runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))
    const [pending] = await (await fetch(`${baseUrl}/runs?status=pending`)).json() as { id: number }[]
    const confirmed = await fetch(`${baseUrl}/runs/${pending.id}/confirm`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount_iqd: 123000 }),
    })
    expect(confirmed.status).toBe(200)
    expect(db.prepare('SELECT amount_iqd FROM transactions').get()).toEqual({ amount_iqd: 123000 })

    await createTemplate({ name: 'إنترنت', mode: 'ask_first', start_date: '2026-10-03' })
    runRecurringScheduler(db, new Date('2026-10-03T10:00:00.000Z'))
    const [nextPending] = await (await fetch(`${baseUrl}/runs?status=pending`)).json() as { id: number }[]
    const skipped = await fetch(`${baseUrl}/runs/${nextPending.id}/skip`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'غير مطلوب هذا الشهر' }),
    })
    expect(skipped.status).toBe(200)
    expect(db.prepare('SELECT COUNT(*) AS count FROM audit_log WHERE action LIKE ?').get('recurring_%')).toMatchObject({ count: 6 })
  })

  it('prevents deleting templates and requires a reason to reverse a posted occurrence', async () => {
    const created = await createTemplate({ start_date: '2026-10-03' })
    const template = await created.json() as { id: number }
    runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))
    const [run] = await (await fetch(`${baseUrl}/runs?status=posted`)).json() as { id: number }[]
    const missingReason = await fetch(`${baseUrl}/runs/${run.id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(missingReason.status).toBe(400)

    const cancelled = await fetch(`${baseUrl}/runs/${run.id}/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'تكرار غير مقصود' }),
    })
    expect(cancelled.status).toBe(200)
    expect(db.prepare('SELECT status FROM recurring_runs WHERE id = ?').get(run.id)).toEqual({ status: 'skipped' })
    expect(db.prepare('SELECT COUNT(*) AS count FROM transactions WHERE reversal_of_id IS NOT NULL').get()).toMatchObject({ count: 1 })

    expect(() => db.prepare('DELETE FROM recurring_templates WHERE id = ?').run(template.id)).toThrow('احذف المعاملة المتكررة بإنهائها لحفظ تاريخها')
  })

  it('validates amounts and previews the next six dates', async () => {
    expect((await createTemplate({ amount_iqd: 2.5 })).status).toBe(400)
    const created = await createTemplate({ frequency: 'monthly', day_of_month: 31, start_date: '2026-10-31' })
    const template = await created.json() as { id: number }
    const preview = await (await fetch(`${baseUrl}/templates/${template.id}/preview?from=2026-10-01`)).json()
    expect(preview.dates).toEqual(['2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31'])
  })

  it('honors reminders and template pause, resume, and end actions', async () => {
    const created = await createTemplate({ start_date: '2026-10-05', mode: 'ask_first', remind_days_before: 2 })
    const template = await created.json() as { id: number }
    expect(runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))).toEqual({ posted: 0, pending: 1, failed: 0 })
    expect(db.prepare('SELECT due_date, status FROM recurring_runs').all()).toEqual([{ due_date: '2026-10-05', status: 'pending' }])

    expect((await fetch(`${baseUrl}/templates/${template.id}/pause`, { method: 'POST' })).status).toBe(200)
    expect((await fetch(`${baseUrl}/templates/${template.id}/resume`, { method: 'POST' })).status).toBe(200)
    expect((await fetch(`${baseUrl}/templates/${template.id}/end`, { method: 'POST' })).status).toBe(200)
    expect((await fetch(`${baseUrl}/templates/${template.id}/resume`, { method: 'POST' })).status).toBe(409)
    expect(db.prepare('SELECT status FROM recurring_templates WHERE id = ?').get(template.id)).toEqual({ status: 'ended' })
  })

  it('aggregates due and overdue totals in the upcoming widget API', async () => {
    await createTemplate({ name: 'اشتراك متأخر', amount_iqd: 40000, start_date: '2026-10-01' })
    await createTemplate({ name: 'إنترنت غداً', amount_iqd: 25000, start_date: '2026-10-04', type: 'in', category: 'خدمات' })
    const upcoming = await (await fetch(`${baseUrl}/upcoming`)).json()
    expect(upcoming).toMatchObject({
      today: expect.any(String),
      expectedOut7Days: 0,
      expectedIn7Days: 175000,
    })
    expect(upcoming.overdue).toHaveLength(1)
  })

  it('returns monthly planned-versus-posted totals and manually posts an existing pending run', async () => {
    await createTemplate({ frequency: 'monthly', day_of_month: 31, start_date: '2026-10-01', amount_iqd: 500000 })
    expect(runRecurringScheduler(db, new Date('2026-10-31T09:00:00.000Z'))).toEqual({ posted: 1, pending: 0, failed: 0 })
    expect(getRecurringMonthlySummary(db, '2026-10')).toMatchObject({
      plannedCount: 1, plannedOutCount: 1, plannedOut: 500000,
      postedCount: 1, postedOutCount: 1, postedOut: 500000, pendingCount: 0,
    })

    await createTemplate({ name: 'اشتراك يدوي', mode: 'ask_first', start_date: '2026-10-03' })
    runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))
    const [pending] = await (await fetch(`${baseUrl}/runs?status=pending`)).json() as { id: number; template_id: number }[]
    const response = await fetch(`${baseUrl}/templates/${pending.template_id}/post-now`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ due_date: '2026-10-03' }),
    })
    expect(response.status).toBe(200)
    expect(db.prepare('SELECT status FROM recurring_runs WHERE id = ?').get(pending.id)).toEqual({ status: 'posted' })
  })

  it('keeps the schedule pointer intact when posting a later upcoming occurrence early', async () => {
    const created = await createTemplate({ start_date: '2026-10-01' })
    const template = await created.json() as { id: number }
    const response = await fetch(`${baseUrl}/templates/${template.id}/post-now`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ due_date: '2026-10-03' }),
    })
    expect(response.status).toBe(200)
    expect(db.prepare('SELECT next_due_date FROM recurring_templates WHERE id = ?').get(template.id)).toEqual({ next_due_date: '2026-10-01' })

    expect(runRecurringScheduler(db, new Date('2026-10-03T09:00:00.000Z'))).toEqual({ posted: 2, pending: 0, failed: 0 })
    expect(db.prepare('SELECT next_due_date FROM recurring_templates WHERE id = ?').get(template.id)).toEqual({ next_due_date: '2026-10-04' })
    expect(db.prepare('SELECT COUNT(*) AS count FROM recurring_runs WHERE template_id = ?').get(template.id)).toEqual({ count: 3 })
  })
})
