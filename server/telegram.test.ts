import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDailySummary, transactionBusinessDate, migrateDailySummarySchema } from './daily-summary.js'
import { migrateRecurringSchema } from './recurring-schema.js'
import { buildDailyTelegramMessage, createTelegramRouter, startTelegramService } from './telegram.js'
import { migrateTelegramSchema } from './telegram-schema.js'
import { migrateWorkerSchema } from './worker-schema.js'

let db: DatabaseSync
let server: ReturnType<ReturnType<typeof express>['listen']>
let endpoint: string
let previousToken: string | undefined

beforeEach(async () => {
  previousToken = process.env.TELEGRAM_BOT_TOKEN
  delete process.env.TELEGRAM_BOT_TOKEN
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
  migrateTelegramSchema(db, '42')
  const app = express()
  app.use(express.json())
  app.use('/api/telegram', createTelegramRouter(db, async () => undefined))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/telegram`
})

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
  if (previousToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN
  else process.env.TELEGRAM_BOT_TOKEN = previousToken
  vi.unstubAllGlobals()
})

describe('Telegram summaries and settings', () => {
  it('uses the shared daily summary values and shows explicit zeros', () => {
    const date = transactionBusinessDate(db, new Date().toISOString())
    const timestamp = new Date().toISOString()
    db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description)
      VALUES (?, ?, ?, 'in', 'خدمات', 'نقدي', 'تحصيل')`).run(1250000, 1250000, timestamp)
    const summary = getDailySummary(db, date)
    const message = buildDailyTelegramMessage(db, date)
    expect(summary.totalIn).toBe(1250000)
    expect(message).toContain('<code>1,250,000 د.ع</code>')
    expect(message).toContain('<code>0 د.ع</code>')
    expect(message).toContain('عدد الحركات: <code>1</code>')
  })

  it('uses yesterday for the morning result and keeps the summary compact', () => {
    const today = transactionBusinessDate(db, new Date().toISOString())
    const yesterday = new Date(`${today}T12:00:00Z`)
    yesterday.setUTCDate(yesterday.getUTCDate() - 1)
    const priorDate = yesterday.toISOString().slice(0, 10)
    db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description)
      VALUES (?, ?, ?, 'in', 'خدمات', 'نقدي', 'تحصيل الأمس')`).run(9000, 9000, `${priorDate}T12:00:00.000Z`)
    db.prepare(`INSERT INTO recurring_templates (name, type, category, amount_iqd, payment_method, frequency, interval,
      start_date, mode, next_due_date) VALUES ('اشتراك اليوم', 'out', 'خدمات', 3000, 'نقدي', 'daily', 1, ?, 'ask_first', ?)`)
      .run(today, today)

    const message = buildDailyTelegramMessage(db, priorDate, { morning: true, morningBusinessDate: today })
    expect(message).toContain('9,000 د.ع')
    expect(message).toContain('🌅 افتتاح اليوم:')
    expect(message).not.toContain('اشتراك اليوم')
    expect(message).not.toContain('بعد 0 يوم')
  })

  it('keeps missing tokens out of settings and disables the test send gracefully', async () => {
    const settings = await (await fetch(`${endpoint}/settings`)).json() as { tokenConfigured: boolean; chatIds: string }
    expect(settings).toMatchObject({ tokenConfigured: false, chatIds: '42' })
    const response = await fetch(`${endpoint}/test`, { method: 'POST' })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('رمز البوت') })
  })

  it('validates and persists settings without returning any bot token', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test-only-placeholder'
    const response = await fetch(`${endpoint}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatIds: '42, -100123',
        enabled: true,
        closedEnabled: true,
        unclosedEnabled: true,
        sendTime: '23:00',
        morningEnabled: false,
        morningTime: '08:30',
        monthEndEnabled: true,
        includePayroll: false,
        attachPdf: false,
      }),
    })
    const result = await response.json() as Record<string, unknown>
    expect(response.status).toBe(200)
    expect(result).toMatchObject({ chatIds: '42, -100123', enabled: true, monthEndEnabled: true, tokenConfigured: true })
    expect(JSON.stringify(result)).not.toContain('test-only-placeholder')

    const invalid = await fetch(`${endpoint}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatIds: '42; DROP TABLE settings',
        enabled: true, closedEnabled: true, unclosedEnabled: true, sendTime: '25:00',
        morningEnabled: false, morningTime: '08:30', monthEndEnabled: false, includePayroll: false, attachPdf: false,
      }),
    })
    expect(invalid.status).toBe(400)
  })

  it('silently ignores /start from an unlisted Telegram chat', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test-only-placeholder'
    db.prepare("UPDATE settings SET value = '1' WHERE key = 'telegram_enabled'").run()
    db.prepare("UPDATE settings SET value = '23:59' WHERE key = 'telegram_send_time'").run()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/getUpdates')) {
        return new Response(JSON.stringify({ ok: true, result: [{ update_id: 9, message: { text: '/start', chat: { id: 99 } } }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const service = startTelegramService(db)
    await new Promise((resolve) => setTimeout(resolve, 50))
    service.stop()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/getUpdates')
    expect(db.prepare("SELECT value FROM settings WHERE key = 'telegram_update_offset'").get()).toEqual({ value: '10' })
  })

  it('answers /start with the chat ID for a listed chat only', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test-only-placeholder'
    db.prepare("UPDATE settings SET value = '1' WHERE key = 'telegram_enabled'").run()
    db.prepare("UPDATE settings SET value = '23:59' WHERE key = 'telegram_send_time'").run()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/getUpdates')) {
        return new Response(JSON.stringify({ ok: true, result: [{ update_id: 12, message: { text: '/start', chat: { id: 42 } } }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const service = startTelegramService(db)
    await new Promise((resolve) => setTimeout(resolve, 50))
    service.stop()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      chat_id: '42',
      text: expect.stringContaining('<code>42</code>'),
    })
  })

  it('queues the previous business-day report instead of sending it on the same night', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'test-only-placeholder'
    const today = transactionBusinessDate(db, new Date().toISOString())
    const yesterdayDate = new Date(`${today}T12:00:00.000Z`)
    yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1)
    const yesterday = yesterdayDate.toISOString().slice(0, 10)
    db.prepare("UPDATE settings SET value = '1' WHERE key IN ('telegram_enabled', 'telegram_closed_enabled', 'telegram_unclosed_enabled')").run()
    db.prepare("UPDATE settings SET value = '00:00' WHERE key = 'telegram_send_time'").run()
    db.prepare(`INSERT INTO settings(key, value) VALUES ('telegram_last_scan_date', ?)`).run(yesterday)
    db.prepare(`INSERT INTO telegram_outbox (message_type, business_date, chat_id, message_html, next_attempt_at)
      VALUES ('unclosed', ?, '42', 'تقرير قديم', '2000-01-01 00:00:00')`).run(yesterday)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const service = startTelegramService(db, { pollCommands: false })
    await new Promise((resolve) => setTimeout(resolve, 50))
    service.stop()

    const rows = db.prepare('SELECT message_type, business_date, status, discarded_at, message_html FROM telegram_outbox ORDER BY id').all() as
      { message_type: string; business_date: string; status: string; discarded_at: string | null; message_html: string }[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ business_date: yesterday, status: 'pending' })
    expect(rows[0]?.message_html).toContain('تقرير قديم')
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })
})
