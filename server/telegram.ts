import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { addCalendarDays, isIsoDate } from './recurring-domain.js'
import { getDailySummary, transactionBusinessDate } from './daily-summary.js'

const BOOLEAN_SETTINGS = [
  'enabled', 'closedEnabled', 'unclosedEnabled', 'morningEnabled',
  'monthEndEnabled', 'includePayroll', 'attachPdf',
] as const
const BOOLEAN_SETTING_KEYS: Record<(typeof BOOLEAN_SETTINGS)[number], string> = {
  enabled: 'telegram_enabled',
  closedEnabled: 'telegram_closed_enabled',
  unclosedEnabled: 'telegram_unclosed_enabled',
  morningEnabled: 'telegram_morning_enabled',
  monthEndEnabled: 'telegram_month_end_enabled',
  includePayroll: 'telegram_include_payroll',
  attachPdf: 'telegram_attach_pdf',
}
const TELEGRAM_API = 'https://api.telegram.org/bot'
const dateLabel = (date: string) => date.split('-').reverse().join('/')
const money = (value: number) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} د.ع`
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

type OutboxRow = {
  id: number
  message_type: string
  business_date: string
  chat_id: string
  message_html: string
  attach_pdf: number
  next_attempt_at: string
  attachment_blob: Uint8Array | null
  attempts: number
}
type TelegramSettings = {
  chatIds: string
  tokenConfigured: boolean
  enabled: boolean
  closedEnabled: boolean
  unclosedEnabled: boolean
  sendTime: string
  morningEnabled: boolean
  morningTime: string
  monthEndEnabled: boolean
  includePayroll: boolean
  attachPdf: boolean
  pendingCount: number
  sentCount: number
  lastError: string | null
}

export function loadTelegramEnvironment(): void {
  const filePath = resolve(process.env.TARISH_ENV_FILE || join(process.cwd(), '.env'))
  if (!existsSync(filePath)) return
  let contents: string
  try {
    contents = readFileSync(filePath, 'utf8')
  } catch {
    throw new Error('تعذر قراءة ملف إعدادات تيليجرام المحلي')
  }
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!match || process.env[match[1]] !== undefined) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    else value = value.replace(/\s+#.*$/, '')
    process.env[match[1]] = value
  }
}

function getSetting(db: DatabaseSync, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? fallback
}

function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

function isEnabled(db: DatabaseSync, key: string): boolean {
  return getSetting(db, key) === '1'
}

function allowedChatIds(db: DatabaseSync): string[] {
  return [...new Set(getSetting(db, 'telegram_chat_ids').split(',').map((id) => id.trim()).filter((id) => /^-?\d+$/.test(id)))]
}

function configured(db: DatabaseSync): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN) && allowedChatIds(db).length > 0
}

function currentBaghdadTime(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  return `${parts.find((part) => part.type === 'hour')?.value ?? '00'}:${parts.find((part) => part.type === 'minute')?.value ?? '00'}`
}

function weekdays(date: string): string {
  return new Intl.DateTimeFormat('ar-IQ', { weekday: 'long', timeZone: 'Asia/Baghdad' })
    .format(new Date(`${date}T12:00:00+03:00`))
}

function audit(db: DatabaseSync, action: string, reason: string, details: unknown): void {
  db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
    VALUES (NULL, ?, ?, 'telegram', NULL, 'النظام المحلي', ?)`)
    .run(action, reason, JSON.stringify(details))
}

function dailyPayrollTotal(db: DatabaseSync, date: string): number {
  return (db.prepare(`SELECT COALESCE(SUM(COALESCE(amount_iqd, amount)), 0) AS amount
    FROM transactions t WHERE t.business_date = ? AND t.direction = 'out' AND t.status = 'active'
      AND t.reversal_of_id IS NULL AND (t.category LIKE '%راتب%' OR t.category LIKE '%رواتب%')
      AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)`)
    .get(date) as { amount: number }).amount
}

function monthTotals(db: DatabaseSync, date: string): { totalIn: number; totalOut: number } {
  const month = date.slice(0, 7)
  return db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN t.direction = 'in' THEN COALESCE(t.amount_iqd, t.amount) ELSE 0 END), 0) AS totalIn,
      COALESCE(SUM(CASE WHEN t.direction = 'out' THEN COALESCE(t.amount_iqd, t.amount) ELSE 0 END), 0) AS totalOut
    FROM transactions t WHERE t.business_date >= ? AND t.business_date <= ?
      AND t.reversal_of_id IS NULL AND t.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)`)
    .get(`${month}-01`, date) as { totalIn: number; totalOut: number }
}

function upcomingLines(db: DatabaseSync, date: string): string[] {
  const through = addCalendarDays(date, 30)
  const rows = db.prepare(`SELECT name, type, amount_iqd, next_due_date FROM recurring_templates
    WHERE status = 'active' AND next_due_date <= ? ORDER BY next_due_date, id LIMIT 5`).all(through) as
      { name: string; type: 'in' | 'out'; amount_iqd: number; next_due_date: string }[]
  return rows.map((row) => `📅 ${escapeHtml(row.name)} · ${escapeHtml(money(row.amount_iqd))} · ${row.next_due_date < date ? 'متأخر' : `بعد ${Math.max(0, Math.round((Date.parse(`${row.next_due_date}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000))} يوم`}`)
}

export function buildDailyTelegramMessage(
  db: DatabaseSync,
  date: string,
  options: { unclosed?: boolean; morning?: boolean; endOfDay?: boolean; morningBusinessDate?: string; includePayroll?: boolean } = {},
): string {
  const summary = getDailySummary(db, date)
  const title = options.morning
    ? `ملخص صباحي ${weekdays(date)} ${dateLabel(date)}`
    : options.endOfDay
      ? `ملخص اليوم ${weekdays(date)} ${dateLabel(date)}`
      : `ملخص ${weekdays(date)} ${dateLabel(date)}`
  const lines = [
    `📊 <b>${title}</b>`,
    `فتح: <code>${money(summary.openingBalance)}</code> | دخل: <code>${money(summary.totalIn)}</code> | خرج: <code>${money(summary.totalOut)}</code>`,
    `الرصيد: <code>${money(summary.closingBalance)}</code> | عدد الحركات: <code>${summary.activeCount}</code>`,
  ]
  if (summary.cashDifferenceIqd !== null) {
    lines.push(`💵 جرد الصندوق: ${summary.cashDifferenceIqd === 0 ? 'مطابق' : `فرق <code>${money(summary.cashDifferenceIqd)}</code>`}`)
  }
  if (summary.totalVariance !== null) lines.push(`⚠️ فرق: <code>${money(summary.totalVariance)}</code>`)
  if (summary.driftWarning) lines.push('⚠️ لقطة إغلاق قديمة؛ الأرقام تغيّرت بعد الإغلاق.')
  if (options.unclosed) lines.push('⚠️ اليوم غير مغلق')
  if (options.includePayroll) {
    lines.push(`💼 رواتب: <code>${money(dailyPayrollTotal(db, date))}</code>`)
  }
  const month = monthTotals(db, date)
  lines.push(`📈 الشهر: دخل <code>${money(month.totalIn)}</code> · خرج <code>${money(month.totalOut)}</code> · صافي <code>${money(month.totalIn - month.totalOut)}</code>`)
  if (options.morning) {
    const todaySummary = getDailySummary(db, options.morningBusinessDate ?? transactionBusinessDate(db, new Date().toISOString()))
    lines.splice(2, 0, `🌅 افتتاح اليوم: <code>${money(todaySummary.openingBalance)}</code>`)
  }
  return lines.join('\n')
}

function dailyPdfHtml(db: DatabaseSync, date: string): string {
  const summary = getDailySummary(db, date)
  const rows = db.prepare(`SELECT t.occurred_at, t.direction, t.category, t.description, COALESCE(t.amount_iqd, t.amount) AS amount,
      CASE WHEN (c.original_transaction_id IS NOT NULL AND c.restored_at IS NULL) OR t.status = 'voided' THEN 1 ELSE 0 END AS cancelled
    FROM transactions t LEFT JOIN transaction_cancellations c ON c.original_transaction_id = t.id
    WHERE t.business_date = ? AND t.reversal_of_id IS NULL ORDER BY t.occurred_at, t.id`).all(date) as
      { occurred_at: string; direction: 'in' | 'out'; category: string; description: string; amount: number; cancelled: number }[]
  const lines = rows.map((row) => `<tr><td>${escapeHtml(row.description || 'بدون وصف')}</td><td>${escapeHtml(row.category)}</td><td>${row.direction === 'in' ? 'داخل' : 'خارج'}</td><td dir="ltr">${escapeHtml(money(row.amount))}</td><td>${row.cancelled ? 'ملغاة' : 'نشطة'}</td></tr>`).join('')
  const metric = (label: string, value: number) => `<div><span>${escapeHtml(label)}</span><bdi dir="ltr">${escapeHtml(money(value))}</bdi></div>`
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
@font-face{font-family:Cairo;src:url(data:font/woff2;base64,__CAIRO_ARABIC_FONT__) format('woff2')}body{font-family:Cairo,Tahoma,sans-serif;color:#263238;margin:24px}h1{font-size:21px}p{color:#65746b}.metrics{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}.metrics div{display:flex;justify-content:space-between;border:1px solid #dce3df;padding:10px}.metrics bdi{direction:ltr;unicode-bidi:isolate;font-weight:bold}table{width:100%;border-collapse:collapse;margin-top:20px;font-size:10px}th,td{border-bottom:1px solid #dce3df;padding:8px;text-align:right}th{background:#263238;color:white}.warn{color:#a43a24}
</style></head><body><h1>Tarish · تقرير يوم ${escapeHtml(weekdays(date))} ${escapeHtml(dateLabel(date))}</h1><p>ملخص اليوم مطابق لخدمة ملخص لوحة الحسابات.</p><section class="metrics">${metric('رصيد الافتتاح', summary.openingBalance)}${metric('إجمالي الداخل', summary.totalIn)}${metric('إجمالي الخارج', summary.totalOut)}${metric('الرصيد اليومي', summary.closingBalance)}${metric('عدد الحركات النشطة', summary.activeCount)}${metric('عدد الحركات الملغاة', summary.cancelledCount)}</section>${summary.driftWarning ? '<p class="warn">الأرقام تغيّرت بعد الإغلاق؛ المعروض هو لقطة الإغلاق.</p>' : ''}<table><thead><tr><th>الوصف</th><th>التصنيف</th><th>النوع</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>${lines || '<tr><td colspan="5">لا توجد حركات لهذا اليوم</td></tr>'}</tbody></table></body></html>`
}

function renderPdf(html: string, generatedAt: string): Promise<Buffer> {
  const electron = process.env.TARISH_ELECTRON_PATH || join(process.cwd(), 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  const script = process.env.TARISH_RENDER_PDF_SCRIPT || resolve('electron/render-pdf.cjs')
  if (!existsSync(electron) || !existsSync(script)) throw new Error('مشغل PDF غير متاح')
  return mkdtemp(join(tmpdir(), 'tarish-telegram-')).then(async (directory) => {
    const htmlPath = join(directory, 'daily.html')
    const pdfPath = join(directory, 'daily.pdf')
    await writeFile(htmlPath, html, 'utf8')
    try {
      await new Promise<void>((resolveDone, reject) => {
        const env = { ...process.env }
        delete env.ELECTRON_RUN_AS_NODE
        const child = spawn(electron, [script, htmlPath, pdfPath, generatedAt], { env, windowsHide: true })
        const timeout = setTimeout(() => child.kill(), 45_000)
        child.once('error', reject)
        child.once('close', (code) => {
          clearTimeout(timeout)
          if (code === 0) resolveDone()
          else reject(new Error('تعذر إنشاء ملف PDF لتيليجرام'))
        })
      })
      return await readFile(pdfPath)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
}

function safeError(error: unknown): string {
  const token = process.env.TELEGRAM_BOT_TOKEN
  const message = error instanceof Error ? error.message : 'خطأ اتصال غير معروف'
  return message.replace(/bot\d+:[A-Za-z0-9_-]{20,}/g, '[محجوب]').replace(token || '\u0000', '[محجوب]').slice(0, 300)
}

async function telegramRequest(token: string, method: string, payload: Record<string, unknown>, timeout = 15_000): Promise<unknown> {
  const response = await fetch(`${TELEGRAM_API}${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeout),
  })
  const result = await response.json() as { ok?: boolean; description?: string }
  if (!response.ok || !result.ok) throw new Error(result.description || 'تعذر إتمام طلب تيليجرام')
  return result
}

function dailyRunDate(db: DatabaseSync): string {
  return transactionBusinessDate(db, new Date().toISOString())
}

function lastDayOfMonth(date: string): boolean {
  return addCalendarDays(date, 1).slice(0, 7) !== date.slice(0, 7)
}

function telegramSettings(db: DatabaseSync): TelegramSettings {
  const counts = db.prepare(`SELECT
      SUM(CASE WHEN status = 'pending' AND discarded_at IS NULL THEN 1 ELSE 0 END) AS pending_count,
      SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_count
    FROM telegram_outbox`).get() as { pending_count: number | null; sent_count: number | null }
  const lastError = db.prepare("SELECT last_error FROM telegram_outbox WHERE last_error IS NOT NULL AND discarded_at IS NULL ORDER BY id DESC LIMIT 1").get() as { last_error: string } | undefined
  return {
    chatIds: getSetting(db, 'telegram_chat_ids'),
    tokenConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    enabled: isEnabled(db, 'telegram_enabled'),
    closedEnabled: isEnabled(db, 'telegram_closed_enabled'),
    unclosedEnabled: isEnabled(db, 'telegram_unclosed_enabled'),
    sendTime: getSetting(db, 'telegram_send_time', '23:00'),
    morningEnabled: isEnabled(db, 'telegram_morning_enabled'),
    morningTime: getSetting(db, 'telegram_morning_time', '08:30'),
    monthEndEnabled: isEnabled(db, 'telegram_month_end_enabled'),
    includePayroll: isEnabled(db, 'telegram_include_payroll'),
    attachPdf: isEnabled(db, 'telegram_attach_pdf'),
    pendingCount: counts.pending_count ?? 0,
    sentCount: counts.sent_count ?? 0,
    lastError: lastError?.last_error ?? null,
  }
}

export function createTelegramRouter(db: DatabaseSync, sendTest: () => Promise<void>): Router {
  const router = Router()
  router.get('/settings', (_req, res) => res.json(telegramSettings(db)))
  router.put('/settings', (req, res) => {
    const body = req.body as Record<string, unknown>
    const chatIds = typeof body.chatIds === 'string' ? body.chatIds.trim() : null
    if (chatIds === null || chatIds.length > 500 || (chatIds && chatIds.split(',').some((id) => !/^-?\d+$/.test(id.trim())))) {
      return res.status(400).json({ error: 'أدخل معرّفات المحادثات كأرقام مفصولة بفواصل' })
    }
    for (const key of BOOLEAN_SETTINGS) {
      if (typeof body[key] !== 'boolean') return res.status(400).json({ error: 'إعدادات التشغيل يجب أن تكون نعم أو لا' })
    }
    for (const key of ['sendTime', 'morningTime'] as const) {
      if (typeof body[key] !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body[key] as string)) {
        return res.status(400).json({ error: 'وقت الإرسال يجب أن يكون بصيغة HH:MM' })
      }
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      setSetting(db, 'telegram_chat_ids', chatIds)
      for (const key of BOOLEAN_SETTINGS) setSetting(db, BOOLEAN_SETTING_KEYS[key], body[key] ? '1' : '0')
      setSetting(db, 'telegram_send_time', body.sendTime as string)
      setSetting(db, 'telegram_morning_time', body.morningTime as string)
      audit(db, 'telegram_settings_updated', 'تحديث إعدادات ملخص تيليجرام', { chatCount: allowedChatIds(db).length })
      db.exec('COMMIT')
      return res.json(telegramSettings(db))
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ إعدادات تيليجرام' })
    }
  })
  router.post('/test', async (_req, res) => {
    if (!configured(db)) return res.status(409).json({ error: 'أضف رمز البوت ومعرّف محادثة مسموحاً أولاً' })
    try {
      await sendTest()
      audit(db, 'telegram_test_sent', 'إرسال رسالة تيليجرام تجريبية', { chatCount: allowedChatIds(db).length })
      return res.json({ success: true })
    } catch {
      audit(db, 'telegram_test_failed', 'فشل إرسال رسالة تيليجرام تجريبية', {})
      return res.status(502).json({ error: 'تعذر إرسال الرسالة التجريبية؛ تحقق من الاتصال وإعدادات البوت.' })
    }
  })
  return router
}

export function startTelegramService(db: DatabaseSync, options: { pollCommands?: boolean } = {}): {
  router: Router
  afterClose: (date: string) => void
  stop: () => void
} {
  let stopped = false
  let busy = false
  let flushBusy = false
  let pollController: AbortController | null = null
  let lastPollFailureAt = 0

  function queue(dbType: string, date: string, message: string, attachPdf: boolean): void {
    if (!configured(db) || !isEnabled(db, 'telegram_enabled')) return
    const chats = allowedChatIds(db)
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const chatId of chats) {
        const inserted = db.prepare(`INSERT OR IGNORE INTO telegram_outbox
          (message_type, business_date, chat_id, message_html, attach_pdf)
          VALUES (?, ?, ?, ?, ?)`).run(dbType, date, chatId, message, Number(attachPdf))
        if (Number(inserted.changes)) audit(db, 'telegram_message_queued', 'إضافة ملخص تيليجرام إلى صندوق الإرسال', { type: dbType, date, chatId })
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function queueDaily(date: string, type: 'closed' | 'unclosed' | 'morning'): void {
    if (type === 'closed' && !isEnabled(db, 'telegram_closed_enabled')) return
    if (type === 'unclosed' && !isEnabled(db, 'telegram_unclosed_enabled')) return
    const summaryDate = type === 'morning' ? addCalendarDays(date, -1) : date
    const message = buildDailyTelegramMessage(db, summaryDate, {
      unclosed: type === 'unclosed',
      morning: type === 'morning',
      endOfDay: type !== 'morning',
      morningBusinessDate: type === 'morning' ? date : undefined,
      includePayroll: isEnabled(db, 'telegram_include_payroll'),
    })
    queue(type, date, message, isEnabled(db, 'telegram_attach_pdf') && type !== 'morning')
  }

  function queueMonthEnd(date: string): void {
    const [year, month] = date.split('-').map(Number)
    const from = `${date.slice(0, 7)}-01`
    const totals = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN direction = 'in' THEN COALESCE(amount_iqd, amount) ELSE 0 END), 0) AS total_in,
        COALESCE(SUM(CASE WHEN direction = 'out' THEN COALESCE(amount_iqd, amount) ELSE 0 END), 0) AS total_out
      FROM transactions t WHERE business_date BETWEEN ? AND ? AND reversal_of_id IS NULL AND status = 'active'
        AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)`)
      .get(from, date) as { total_in: number; total_out: number }
    const message = [
      `📊 <b>ملخص شهر ${String(month).padStart(2, '0')}/${year} · طارش</b>`,
      '━━━━━━━━━━━━',
      `⬇️ الداخل: <code>${money(totals.total_in)}</code>`,
      `⬆️ الخارج: <code>${money(totals.total_out)}</code>`,
      `✅ الصافي: <code>${money(totals.total_in - totals.total_out)}</code>`,
    ].join('\n')
    queue('month_end', date, message, false)
  }

  async function sendOutbox(): Promise<void> {
    if (flushBusy || !configured(db) || !isEnabled(db, 'telegram_enabled')) return
    flushBusy = true
    const token = process.env.TELEGRAM_BOT_TOKEN
    try {
      const currentDate = transactionBusinessDate(db, new Date().toISOString())
      const expiredAt = new Date().toISOString()
      const expiredRows = db.prepare(`SELECT id, message_type, business_date FROM telegram_outbox
        WHERE status = 'pending' AND discarded_at IS NULL AND message_type IN ('closed', 'unclosed', 'morning')
          AND business_date < ?`).all(currentDate) as { id: number; message_type: string; business_date: string }[]
      db.prepare(`UPDATE telegram_outbox
        SET discarded_at = ?, last_error = 'انتهت صلاحية الرسالة اليومية ولم تُرسل في يومها'
        WHERE status = 'pending' AND discarded_at IS NULL AND message_type IN ('closed', 'unclosed', 'morning')
          AND business_date < ?`).run(expiredAt, currentDate)
      for (const row of expiredRows) {
        audit(db, 'telegram_daily_report_expired', 'انتهت صلاحية رسالة تيليجرام اليومية دون إرسالها في يومها', {
          type: row.message_type, date: row.business_date,
        })
      }
      const currentTime = currentBaghdadTime(new Date())
      const sendTime = getSetting(db, 'telegram_send_time', '23:00')
      const morningTime = getSetting(db, 'telegram_morning_time', '08:30')
      const rows = db.prepare(`SELECT * FROM telegram_outbox
        WHERE status = 'pending' AND discarded_at IS NULL
          AND (message_type NOT IN ('closed', 'unclosed', 'morning') OR (
            business_date = ? AND (
              (message_type IN ('closed', 'unclosed') AND ? >= ?)
              OR (message_type = 'morning' AND ? >= ?)
            )
          ))
        ORDER BY id LIMIT 30`).all(currentDate, currentTime, sendTime, currentTime, morningTime) as OutboxRow[]
      for (const row of rows) {
        if (stopped) return
        const retryAt = Date.parse(row.next_attempt_at.replace(' ', 'T') + (row.next_attempt_at.includes('Z') ? '' : 'Z'))
        if (Number.isFinite(retryAt) && retryAt > Date.now()) continue
        db.prepare("UPDATE telegram_outbox SET status = 'sending' WHERE id = ? AND status = 'pending'").run(row.id)
        try {
          if (row.attach_pdf) {
            let attachment = row.attachment_blob
            if (!attachment) {
              const html = dailyPdfHtml(db, row.message_type === 'morning' ? addCalendarDays(row.business_date, -1) : row.business_date)
              attachment = await renderPdf(html, new Date().toISOString())
              db.prepare('UPDATE telegram_outbox SET attachment_blob = ? WHERE id = ?').run(attachment, row.id)
            }
            const form = new FormData()
            form.append('chat_id', row.chat_id)
            form.append('caption', row.message_html)
            form.append('parse_mode', 'HTML')
            form.append('document', new Blob([Uint8Array.from(attachment)], { type: 'application/pdf' }), `Tarish_${row.business_date}.pdf`)
            const response = await fetch(`${TELEGRAM_API}${token}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(20_000) })
            const result = await response.json() as { ok?: boolean; description?: string }
            if (!response.ok || !result.ok) throw new Error(result.description || 'تعذر إرسال الملف عبر تيليجرام')
          } else {
            await telegramRequest(token!, 'sendMessage', { chat_id: row.chat_id, text: row.message_html, parse_mode: 'HTML', disable_web_page_preview: true })
          }
          db.prepare("UPDATE telegram_outbox SET status = 'sent', sent_at = ?, last_error = NULL WHERE id = ?").run(new Date().toISOString(), row.id)
          audit(db, 'telegram_message_sent', 'تم إرسال ملخص تيليجرام', { type: row.message_type, date: row.business_date, chatId: row.chat_id })
        } catch (error) {
          const safe = safeError(error)
          const attempts = row.attempts + 1
          const delayMinutes = Math.min(60, 2 ** Math.min(attempts, 6))
          db.prepare(`UPDATE telegram_outbox SET status = 'pending', attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?`)
            .run(attempts, new Date(Date.now() + delayMinutes * 60_000).toISOString(), safe, row.id)
          audit(db, 'telegram_delivery_failed', 'تعذر تسليم ملخص تيليجرام، سيعاد المحاولة', { type: row.message_type, date: row.business_date, chatId: row.chat_id, error: safe })
        }
      }
    } finally {
      flushBusy = false
    }
  }

  async function sendTest(): Promise<void> {
    const token = process.env.TELEGRAM_BOT_TOKEN
    if (!token) throw new Error('البوت غير مهيأ')
    for (const chatId of allowedChatIds(db)) {
      await telegramRequest(token, 'sendMessage', { chat_id: chatId, text: '✅ <b>رسالة تجريبية من Tarish Accounting</b>\nإعدادات تيليجرام تعمل بنجاح.', parse_mode: 'HTML' })
    }
  }

  async function handleCommand(chatId: string, text: string): Promise<void> {
    const [rawCommand, ...args] = text.trim().split(/\s+/)
    const command = rawCommand?.split('@')[0].toLowerCase()
    const today = dailyRunDate(db)
    let reply = ''
    if (command === '/start') reply = `معرّف المحادثة المسموحة: <code>${escapeHtml(chatId)}</code>`
    else if (command === '/today') reply = buildDailyTelegramMessage(db, today, { includePayroll: isEnabled(db, 'telegram_include_payroll') })
    else if (command === '/day') {
      const requested = args[0]?.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
      const date = requested ? `${requested[3]}-${requested[2]}-${requested[1]}` : ''
      reply = isIsoDate(date) && date <= today
        ? buildDailyTelegramMessage(db, date, { includePayroll: isEnabled(db, 'telegram_include_payroll') })
        : 'صيغة التاريخ: /day DD/MM/YYYY · التاريخ المستقبلي غير مسموح.'
    } else if (command === '/month') {
      const values = monthTotals(db, today)
      reply = `📊 <b>الشهر حتى الآن · ${escapeHtml(today.slice(0, 7))}</b>\n⬇️ الداخل: <code>${money(values.totalIn)}</code>\n⬆️ الخارج: <code>${money(values.totalOut)}</code>\n✅ الصافي: <code>${money(values.totalIn - values.totalOut)}</code>`
    } else if (command === '/floats') reply = 'لا تتوفر حالياً بيانات عهد مستقلة للكباتن في قاعدة البيانات.'
    else if (command === '/due') {
      const due = upcomingLines(db, today)
      reply = due.length ? `📅 <b>المستحقات القادمة</b>\n${due.join('\n')}` : 'لا توجد استحقاقات متكررة خلال الثلاثين يوماً القادمة.'
    } else if (command === '/balance') reply = `الرصيد الحالي: <code>${money(getDailySummary(db, today).closingBalance)}</code>`
    else reply = '<b>الأوامر المتاحة</b>\n/today · /day 25/09/2026 · /month · /floats · /due · /balance · /help'
    const token = process.env.TELEGRAM_BOT_TOKEN
    if (token) await telegramRequest(token, 'sendMessage', { chat_id: chatId, text: reply, parse_mode: 'HTML', disable_web_page_preview: true })
  }

  async function pollCommands(): Promise<void> {
    const token = process.env.TELEGRAM_BOT_TOKEN
    const chats = allowedChatIds(db)
    if (!token || !chats.length || !isEnabled(db, 'telegram_enabled')) return
    const offset = Number(getSetting(db, 'telegram_update_offset', '0')) || 0
    pollController = new AbortController()
    try {
      const response = await fetch(`${TELEGRAM_API}${token}/getUpdates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offset, timeout: 10, allowed_updates: ['message'] }),
        signal: AbortSignal.any([pollController.signal, AbortSignal.timeout(15_000)]),
      })
      const result = await response.json() as { ok?: boolean; description?: string; result?: { update_id: number; message?: { text?: string; chat?: { id: number } } }[] }
      if (!response.ok || !result.ok || !result.result) throw new Error(result.description || 'تعذر قراءة أوامر تيليجرام')
      for (const update of result.result) {
        setSetting(db, 'telegram_update_offset', String(update.update_id + 1))
        const message = update.message
        if (!message?.text || message.chat?.id === undefined) continue
        const chatId = String(message.chat.id)
        if (!chats.includes(chatId)) continue
        if (!message.text.trim().startsWith('/')) continue
        try {
          await handleCommand(chatId, message.text)
        } catch (error) {
          audit(db, 'telegram_command_failed', 'تعذر معالجة أمر تيليجرام المسموح', { chatId, error: safeError(error) })
        }
      }
    } catch (error) {
      if (stopped) return
      if (Date.now() - lastPollFailureAt > 60_000) {
        lastPollFailureAt = Date.now()
        audit(db, 'telegram_poll_failed', 'تعذر الاتصال بواجهة تيليجرام؛ ستستمر المحاولة', { error: safeError(error) })
      }
    } finally {
      pollController = null
    }
  }

  function scheduleMessages(now: Date): void {
    if (!configured(db) || !isEnabled(db, 'telegram_enabled')) return
    const today = transactionBusinessDate(db, now.toISOString())
    const reportDate = addCalendarDays(today, -1)
    const time = currentBaghdadTime(now)
    const sendTime = getSetting(db, 'telegram_send_time', '23:00')
    const morningTime = getSetting(db, 'telegram_morning_time', '08:30')
    const closed = Boolean(db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get(reportDate))
    if (time >= sendTime) {
      if (closed && isEnabled(db, 'telegram_closed_enabled')) queueDaily(reportDate, 'closed')
      else if (!closed && isEnabled(db, 'telegram_unclosed_enabled')) queueDaily(reportDate, 'unclosed')
      if (isEnabled(db, 'telegram_month_end_enabled') && lastDayOfMonth(reportDate)) queueMonthEnd(reportDate)
    }
    if (isEnabled(db, 'telegram_morning_enabled') && time >= morningTime) queueDaily(today, 'morning')
  }

  async function tick(): Promise<void> {
    if (stopped || busy) return
    busy = true
    try {
      try {
        scheduleMessages(new Date())
      } catch (error) {
        audit(db, 'telegram_schedule_failed', 'تعذر تجهيز رسائل تيليجرام المجدولة', { error: safeError(error) })
      }
      try {
        await sendOutbox()
      } catch (error) {
        audit(db, 'telegram_delivery_failed', 'تعذر تشغيل صندوق إرسال تيليجرام', { error: safeError(error) })
      }
      if (options.pollCommands !== false) {
        try {
          await pollCommands()
        } catch (error) {
          audit(db, 'telegram_poll_failed', 'تعذر معالجة تحديثات تيليجرام', { error: safeError(error) })
        }
      }
    } finally {
      busy = false
    }
  }

  function afterClose(date: string): void {
    try {
      scheduleMessages(new Date())
      void sendOutbox().catch((error: unknown) => {
        audit(db, 'telegram_delivery_failed', 'تعذر تشغيل صندوق إرسال تيليجرام', { error: safeError(error) })
      })
    } catch (error) {
      audit(db, 'telegram_queue_failed', 'تعذر إضافة ملخص الإغلاق إلى صندوق تيليجرام', { date, error: safeError(error) })
    }
  }

  void tick()
  const timer = setInterval(() => { void tick() }, 30_000)
  timer.unref()
  return {
    router: createTelegramRouter(db, sendTest),
    afterClose,
    stop: () => {
      stopped = true
      clearInterval(timer)
      pollController?.abort()
    },
  }
}
