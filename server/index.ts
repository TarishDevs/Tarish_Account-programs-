import express from 'express'
import cors from 'cors'
import { AsyncLocalStorage } from 'node:async_hooks'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dateLabel, rangeForPeriod, readableTransactions, summarizeTransactions, timeLabel, validateCancellationReason, type ReportTransaction } from './reporting.js'
import { buildExcelReport, type ReportData } from './excel-export.js'
import { migrateWorkerSchema } from './worker-schema.js'
import { createWorkersRouter } from './workers-router.js'
import { migrateAttendanceSchema } from './attendance-schema.js'
import { createAttendanceRouter } from './attendance-router.js'
import { migratePayrollAdjustmentsSchema } from './payroll-adjustments-schema.js'
import { createPayrollRouter } from './payroll-router.js'
import { migratePayrollRunSchema } from './payroll-run-schema.js'
import { createPayrollRunRouter } from './payroll-run-router.js'
import { createDailySummaryRouter, migrateDailySummarySchema, transactionBusinessDate } from './daily-summary.js'
import { createRecurringRouter, getRecurringMonthlySummary, runRecurringScheduler, startRecurringScheduler } from './recurring-router.js'
import { migrateRecurringSchema } from './recurring-schema.js'
import { createDebtsRouter } from './debts-router.js'
import { migrateDebtsSchema } from './debts-schema.js'
import { loadTelegramEnvironment, startTelegramService } from './telegram.js'
import { migrateTelegramSchema } from './telegram-schema.js'
import { authenticateSession, canAccessProfile, createAuthRouter, createProfileRouter, createUsersRouter, migrateProfileAuthSchema, type LoginAttemptStore, type ProfileRecord } from './profile-auth.js'
import { migrateCoreData } from './migrate-core-data.js'

loadTelegramEnvironment()
const dataDirectory = process.env.TARISH_DATA_DIR || join(process.cwd(), 'data')
const hosted = process.env.TARISH_HOSTED === '1'
const databasePath = join(dataDirectory, 'tarish.sqlite')
mkdirSync(dataDirectory, { recursive: true })

function initializeProfileDatabase(database: DatabaseSync): void {
  database.exec('PRAGMA journal_mode = WAL')
  database.exec(`
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    amount REAL NOT NULL CHECK(amount > 0),
    occurred_at TEXT NOT NULL,
    direction TEXT NOT NULL CHECK(direction IN ('in', 'out')),
    category TEXT NOT NULL,
    payment_method TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    reference TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'voided')),
    voided_at TEXT,
    void_reason TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id INTEGER,
    action TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(transaction_id) REFERENCES transactions(id)
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS transaction_cancellations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    original_transaction_id INTEGER NOT NULL UNIQUE,
    cancel_reason TEXT NOT NULL CHECK(length(trim(cancel_reason)) >= 3),
    cancelled_at TEXT NOT NULL,
    cancelled_by TEXT NOT NULL,
    reversing_entry_id INTEGER NOT NULL,
    FOREIGN KEY(original_transaction_id) REFERENCES transactions(id),
    FOREIGN KEY(reversing_entry_id) REFERENCES transactions(id)
  );
  INSERT OR IGNORE INTO settings(key, value) VALUES ('currency', 'IQD'), ('day_rollover_time', '00:00');
`)
  const existingColumns = new Set((database.prepare('PRAGMA table_info(transactions)').all() as { name: string }[]).map((column) => column.name))
  if (!existingColumns.has('reversal_of_id')) database.exec('ALTER TABLE transactions ADD COLUMN reversal_of_id INTEGER')
  migrateWorkerSchema(database)
  migrateAttendanceSchema(database)
  migratePayrollAdjustmentsSchema(database)
  migratePayrollRunSchema(database)
  migrateDailySummarySchema(database)
  migrateRecurringSchema(database)
  migrateDebtsSchema(database)
  migrateTelegramSchema(database, process.env.TELEGRAM_CHAT_IDS || '')
  database.prepare("UPDATE settings SET value = 'IQD' WHERE key = 'currency' AND value = 'SAR'").run()
}

const identityDb = new DatabaseSync(join(dataDirectory, 'profiles.sqlite'))
migrateProfileAuthSchema(identityDb)
const defaultDb = new DatabaseSync(databasePath)
initializeProfileDatabase(defaultDb)
migrateCoreData(dataDirectory, defaultDb)
const profileDbs = new Map<string, DatabaseSync>()
const telegramServices = new Map<string, ReturnType<typeof startTelegramService>>()
const schedulerStops = new Map<string, () => void>()
const requestDatabase = new AsyncLocalStorage<{ db: DatabaseSync; profileId: string }>()

function openProfileDatabase(filePath: string): DatabaseSync {
  mkdirSync(dirname(filePath), { recursive: true })
  const database = new DatabaseSync(filePath)
  initializeProfileDatabase(database)
  return database
}

function createProfile(name: string, initialBalance: number): ProfileRecord {
  const id = randomUUID()
  const databaseFile = `${id}.sqlite`
  const databasePathForProfile = join(dataDirectory, 'profiles', databaseFile)
  const profileDb = openProfileDatabase(databasePathForProfile)
  try {
    if (initialBalance > 0) {
      const occurredAt = new Date().toISOString()
      const insert = profileDb.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference)
        VALUES (?, ?, ?, 'in', 'الرصيد الافتتاحي', 'رصيد افتتاحي', 'الرصيد الافتتاحي عند إنشاء الملف المالي', ?)`)
      insert.run(initialBalance, initialBalance, occurredAt, `OPENING:${id}`)
      profileDb.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
        VALUES (last_insert_rowid(), 'profile_opening_balance_created', ?, 'profile', NULL, 'النظام', ?)`)
        .run('تسجيل الرصيد الافتتاحي عند إنشاء الملف المالي', JSON.stringify({ initialBalance }))
    }
    const profile: ProfileRecord = {
      id,
      name,
      database_file: databaseFile,
      initial_balance: initialBalance,
      created_at: new Date().toISOString(),
    }
    identityDb.prepare('INSERT INTO profiles (id, name, database_file, initial_balance) VALUES (?, ?, ?, ?)')
      .run(id, name, databaseFile, initialBalance)
    profileDbs.set(id, profileDb)
    startProfileServices(id, profileDb)
    return profile
  } catch (error) {
    profileDb.close()
    rmSync(databasePathForProfile, { force: true })
    throw error
  }
}

function startProfileServices(profileId: string, profileDb: DatabaseSync): void {
  schedulerStops.set(profileId, startRecurringScheduler(profileDb, (result) => {
    if (result.posted) console.log(`تم ترحيل ${result.posted} حركات متكررة في الملف ${profileId}`)
  }))
  telegramServices.set(profileId, startTelegramService(profileDb, { pollCommands: !hosted }))
}

for (const profile of identityDb.prepare('SELECT id, database_file FROM profiles').all() as { id: string; database_file: string }[]) {
  const profilePath = profile.id === 'local-default'
    ? databasePath
    : join(dataDirectory, 'profiles', profile.database_file)
  const profileDb = profile.id === 'local-default' ? defaultDb : openProfileDatabase(profilePath)
  profileDbs.set(profile.id, profileDb)
  startProfileServices(profile.id, profileDb)
}
if (!hosted && !identityDb.prepare("SELECT 1 FROM profiles WHERE id = 'local-default'").get()) {
  identityDb.prepare('INSERT INTO profiles (id, name, database_file, initial_balance) VALUES (?, ?, ?, 0)')
    .run('local-default', 'الملف المحلي', 'tarish.sqlite')
  profileDbs.set('local-default', defaultDb)
  startProfileServices('local-default', defaultDb)
}

const db = new Proxy(defaultDb, {
  get(target, property) {
    const activeDatabase = requestDatabase.getStore()?.db ?? target
    const value = Reflect.get(activeDatabase, property, activeDatabase)
    return typeof value === 'function' ? value.bind(activeDatabase) : value
  },
}) as DatabaseSync

const app = express()
if (hosted) app.set('trust proxy', 'loopback')
const allowedOrigins = (process.env.TARISH_CORS_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean)
app.use(cors({ origin: (origin, callback) => {
  const localDevelopmentOrigin = !hosted && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin || '')
  if (!origin || origin === 'null' || origin === 'file://' || allowedOrigins.includes(origin) || localDevelopmentOrigin) callback(null, true)
  else callback(new Error('هذا النطاق غير مسموح بالاتصال بالخادم'))
} }))
app.use(express.json())
app.get('/api/instance', (_req, res) => res.json({ hosted }))
const loginAttempts: LoginAttemptStore = new Map()
app.use('/api/auth', createAuthRouter(identityDb, createProfile, loginAttempts))
app.use('/api/profiles', createProfileRouter(identityDb, hosted, createProfile))
if (hosted) app.use('/api/users', createUsersRouter(identityDb, loginAttempts))
app.use('/api', (req, res, next) => {
  const member = hosted ? authenticateSession(identityDb, req.header('authorization')) : null
  if (hosted && !member) return res.status(401).json({ error: 'سجّل الدخول للمتابعة' })
  const profileId = req.header('x-tarish-profile') || (hosted ? '' : 'local-default')
  const profileDb = profileDbs.get(profileId)
  if (!profileDb) return res.status(404).json({ error: 'الملف المالي غير موجود أو لم يتم اختياره' })
  if (hosted) {
    if (!member || !canAccessProfile(identityDb, member.userId, profileId)) {
      return res.status(403).json({ error: 'ليس لديك صلاحية الوصول إلى هذا الملف المالي' })
    }
    requestDatabase.run({ db: profileDb, profileId }, next)
  } else {
    requestDatabase.run({ db: profileDb, profileId }, next)
  }
})
app.use('/api/workers', createWorkersRouter(db))
app.use('/api/attendance', createAttendanceRouter(db))
app.use('/api/payroll', createPayrollRouter(db))
app.use('/api/payroll', createPayrollRunRouter(db))
app.use('/api/debts', createDebtsRouter(db))
app.use('/api/summary', createDailySummaryRouter(db, (date) => {
  const profileId = requestDatabase.getStore()?.profileId
  try {
    const profileDb = profileId ? profileDbs.get(profileId) : undefined
    if (profileDb) runRecurringScheduler(profileDb)
  } catch (error) {
    db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
      VALUES (NULL, 'recurring_post_close_failed', ?, 'recurring_scheduler', NULL, 'النظام المحلي', '{}')`)
      .run(error instanceof Error ? error.message : 'تعذر تشغيل مجدول المعاملات المتكررة بعد الإغلاق')
  } finally {
    if (profileId) telegramServices.get(profileId)?.afterClose(date)
  }
}))
app.use('/api/recurring', createRecurringRouter(db))
app.use('/api/telegram', (req, res, next) => {
  const profileId = requestDatabase.getStore()?.profileId
  const service = profileId ? telegramServices.get(profileId) : undefined
  if (!service) return res.status(404).json({ error: 'خدمة تيليجرام غير مهيأة لهذا الملف المالي' })
  service.router(req, res, next)
})

app.get('/api/transactions', (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : undefined
  const rows = date
    ? db.prepare(`SELECT t.*, CASE WHEN c.original_transaction_id IS NOT NULL AND c.restored_at IS NULL THEN 'voided' ELSE t.status END AS status,
        CASE WHEN c.restored_at IS NULL THEN COALESCE(c.cancel_reason, t.void_reason) END AS void_reason,
        CASE WHEN c.restored_at IS NULL THEN COALESCE(c.cancelled_at, t.voided_at) END AS voided_at,
        c.cancelled_by, c.reversing_entry_id,
        CASE WHEN t.recurring_template_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM payroll_payment_events p WHERE p.transaction_id = t.id)
          OR EXISTS (SELECT 1 FROM worker_advance_events e WHERE e.transaction_id = t.id)
          THEN 0 ELSE 1 END AS can_edit
      FROM transactions t LEFT JOIN transaction_cancellations c ON c.original_transaction_id = t.id
      WHERE t.reversal_of_id IS NULL AND t.business_date = ? ORDER BY t.occurred_at DESC`).all(date)
    : db.prepare(`SELECT t.*, CASE WHEN c.original_transaction_id IS NOT NULL AND c.restored_at IS NULL THEN 'voided' ELSE t.status END AS status,
        CASE WHEN c.restored_at IS NULL THEN COALESCE(c.cancel_reason, t.void_reason) END AS void_reason,
        CASE WHEN c.restored_at IS NULL THEN COALESCE(c.cancelled_at, t.voided_at) END AS voided_at,
        c.cancelled_by, c.reversing_entry_id,
        CASE WHEN t.recurring_template_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM payroll_payment_events p WHERE p.transaction_id = t.id)
          OR EXISTS (SELECT 1 FROM worker_advance_events e WHERE e.transaction_id = t.id)
          THEN 0 ELSE 1 END AS can_edit
      FROM transactions t LEFT JOIN transaction_cancellations c ON c.original_transaction_id = t.id
      WHERE t.reversal_of_id IS NULL ORDER BY t.occurred_at DESC`).all()
  res.json(rows)
})

app.post('/api/transactions', (req, res) => {
  const { amount, occurredAt, direction, category, paymentMethod, description = '', reference = '' } = req.body
  if (!Number.isSafeInteger(amount) || amount <= 0 || !['in', 'out'].includes(direction) || !category || !paymentMethod) {
    return res.status(400).json({ error: 'المبلغ يجب أن يكون عددًا صحيحًا موجبًا، وتفاصيل الحركة مطلوبة' })
  }
  const timestamp = typeof occurredAt === 'string' ? occurredAt : new Date().toISOString()
  const parsedTimestamp = new Date(timestamp)
  if (Number.isNaN(parsedTimestamp.getTime())) return res.status(400).json({ error: 'تاريخ الحركة غير صحيح' })
  const normalizedTimestamp = parsedTimestamp.toISOString()
  const businessDate = transactionBusinessDate(db, normalizedTimestamp)
  const today = transactionBusinessDate(db, new Date().toISOString())
  if (businessDate > today) return res.status(400).json({ error: 'لا يمكن تسجيل حركة في تاريخ مستقبلي' })
  if (db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get(businessDate)) return res.status(409).json({ error: 'هذا اليوم مغلق ولا يقبل حركات جديدة' })
  const pastDayConfirmed = req.body.confirmPastDay === true
  if (businessDate < today && !pastDayConfirmed) return res.status(409).json({ error: 'تسجيل حركة في يوم سابق يتطلب تأكيدًا' })
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(amount, amount, normalizedTimestamp, direction, category, paymentMethod, description, reference)
    if (businessDate < today) db.prepare('INSERT INTO audit_log (transaction_id, action, reason) VALUES (?, ?, ?)')
      .run(result.lastInsertRowid, 'past_day_transaction_created', `تم تأكيد تسجيل حركة في اليوم السابق ${businessDate}`)
    db.exec('COMMIT')
    return res.status(201).json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(result.lastInsertRowid))
  } catch (error) {
    db.exec('ROLLBACK')
    return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر حفظ الحركة' })
  }
})

app.put('/api/transactions/:id/edit', (req, res) => {
  const id = Number(req.params.id)
  const { amount, direction } = req.body
  const category = typeof req.body.category === 'string' ? req.body.category.trim() : ''
  const paymentMethod = typeof req.body.paymentMethod === 'string' ? req.body.paymentMethod.trim() : ''
  const description = typeof req.body.description === 'string' ? req.body.description.trim() : ''
  const reference = typeof req.body.reference === 'string' ? req.body.reference.trim() : ''
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(amount) || amount <= 0
    || !['in', 'out'].includes(direction) || !category || !paymentMethod) {
    return res.status(400).json({ error: 'المبلغ يجب أن يكون عددًا صحيحًا موجبًا، وتفاصيل الحركة مطلوبة' })
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    const original = db.prepare("SELECT * FROM transactions WHERE id = ? AND reversal_of_id IS NULL AND status = 'active'").get(id) as (ReportTransaction & { amount_iqd: number | null; business_date: string; recurring_template_id: number | null }) | undefined
    if (!original || db.prepare('SELECT 1 FROM transaction_cancellations WHERE original_transaction_id = ? AND restored_at IS NULL').get(id)) {
      throw new Error('الحركة ملغاة مسبقًا أو غير موجودة')
    }
    if (original.recurring_template_id !== null
      || db.prepare('SELECT 1 FROM payroll_payment_events WHERE transaction_id = ? LIMIT 1').get(id)
      || db.prepare('SELECT 1 FROM worker_advance_events WHERE transaction_id = ? LIMIT 1').get(id)) {
      throw new Error('لا يمكن تعديل هذه الحركة من السجل؛ استخدم واجهة المعاملة المرتبطة بها')
    }
    const previousAmount = original.amount_iqd ?? original.amount
    const reason = `تعديل الحركة رقم ${id}`
    db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
      VALUES (?, 'transaction_edited', ?, 'transaction', ?, ?, ?)`)
      .run(id, reason, id, 'المستخدم المحلي', JSON.stringify({
        previous: { amount: previousAmount, direction: original.direction, category: original.category, paymentMethod: original.payment_method, description: original.description, reference: original.reference },
        replacement: { amount, direction, category, paymentMethod, description, reference },
      }))
    db.prepare(`UPDATE transactions SET amount = ?, amount_iqd = ?, direction = ?, category = ?,
      payment_method = ?, description = ?, reference = ? WHERE id = ?`)
      .run(amount, amount, direction, category, paymentMethod, description, reference, id)
    db.exec('COMMIT')
    return res.json({ success: true, transactionId: id })
  } catch (error) {
    db.exec('ROLLBACK')
    return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تعديل الحركة' })
  }
})

app.post('/api/transactions/:id/void', (req, res) => {
  const id = Number(req.params.id)
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
  const reasonError = validateCancellationReason(reason)
  if (reasonError) return res.status(400).json({ error: reasonError })
  const voidTransaction = () => {
    db.exec('BEGIN')
    try {
      const original = db.prepare("SELECT * FROM transactions WHERE id = ? AND reversal_of_id IS NULL AND status = 'active'").get(id) as (ReportTransaction & { status: string; amount_iqd: number | null }) | undefined
      if (!original || db.prepare('SELECT 1 FROM transaction_cancellations WHERE original_transaction_id = ? AND restored_at IS NULL').get(id)) throw new Error('الحركة ملغاة مسبقاً أو غير موجودة')
      if (db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get((original as ReportTransaction & { business_date: string }).business_date)) throw new Error('هذا اليوم مغلق ولا يمكن إلغاء حركاته')
      const cancelledAt = new Date().toISOString()
      const reverseDirection = original.direction === 'in' ? 'out' : 'in'
      const exactIntegerAmount = original.amount_iqd ?? (Number.isSafeInteger(original.amount) ? original.amount : null)
      const reversal = db.prepare('INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference, reversal_of_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(original.amount, exactIntegerAmount, cancelledAt, reverseDirection, original.category, original.payment_method, `قيد عكسي للحركة ${id}: ${reason}`, `REVERSAL:${id}`, id)
      db.prepare(`INSERT INTO transaction_cancellations (original_transaction_id, cancel_reason, cancelled_at, cancelled_by, reversing_entry_id)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(original_transaction_id) DO UPDATE SET cancel_reason = excluded.cancel_reason,
          cancelled_at = excluded.cancelled_at, cancelled_by = excluded.cancelled_by,
          reversing_entry_id = excluded.reversing_entry_id, restored_at = NULL, restored_by = NULL`)
        .run(id, reason, cancelledAt, 'المستخدم المحلي', reversal.lastInsertRowid)
      db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
        VALUES (?, 'cancel', ?, 'transaction', ?, 'المستخدم المحلي', ?)`)
        .run(id, reason, id, JSON.stringify({ reversingEntryId: Number(reversal.lastInsertRowid), cancelledAt }))
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  try { voidTransaction(); return res.json({ success: true }) } catch (error) { return res.status(400).json({ error: (error as Error).message }) }
})

app.post('/api/transactions/:id/restore', (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'رقم الحركة غير صحيح' })
  db.exec('BEGIN IMMEDIATE')
  try {
    const row = db.prepare(`SELECT t.business_date, t.recurring_template_id, c.cancel_reason, c.cancelled_at
      FROM transactions t JOIN transaction_cancellations c ON c.original_transaction_id = t.id
      WHERE t.id = ? AND t.reversal_of_id IS NULL AND c.restored_at IS NULL`).get(id) as
      { business_date: string; recurring_template_id: number | null; cancel_reason: string; cancelled_at: string } | undefined
    if (!row) throw new Error('الحركة غير ملغاة أو تمت استعادتها مسبقًا')
    if (db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get(row.business_date)) {
      throw new Error('هذا اليوم مغلق ولا يمكن استعادة حركاته')
    }
    const restoredAt = new Date().toISOString()
    db.prepare('UPDATE transaction_cancellations SET restored_at = ?, restored_by = ? WHERE original_transaction_id = ? AND restored_at IS NULL')
      .run(restoredAt, 'المستخدم المحلي', id)
    const recurringRun = db.prepare(`SELECT id, note FROM recurring_runs
      WHERE ledger_transaction_id = ? AND status = 'skipped'`).get(id) as { id: number; note: string } | undefined
    if (row.recurring_template_id !== null && recurringRun) {
      db.prepare(`UPDATE recurring_runs SET status = 'posted', note = ? WHERE id = ? AND status = 'skipped'`)
        .run([recurringRun.note, 'استُعيد الترحيل'].filter(Boolean).join('\n'), recurringRun.id)
    }
    db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
      VALUES (?, 'transaction_restored', ?, 'transaction', ?, 'المستخدم المحلي', ?)`)
      .run(id, `استعادة الحركة رقم ${id}`, id, JSON.stringify({
        cancelledAt: row.cancelled_at, cancelReason: row.cancel_reason, restoredAt,
        recurringRunId: recurringRun?.id ?? null,
      }))
    db.exec('COMMIT')
    return res.json({ success: true, transactionId: id })
  } catch (error) {
    db.exec('ROLLBACK')
    return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذرت استعادة الحركة' })
  }
})

app.post('/api/end-of-day/void', (_req, res) => res.status(410).json({ error: 'إغلاق اليوم لا يُلغي الحركات. استخدم واجهة إغلاق اليوم الجديدة.' }))

app.get('/api/settings', (_req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
  res.json(Object.fromEntries(rows.map((row) => [row.key, row.value])))
})
app.put('/api/settings/:key', (req, res) => {
  if (req.params.key === 'day_rollover_time') {
    const value = String(req.body.value)
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return res.status(400).json({ error: 'وقت بدء يوم العمل يجب أن يكون بصيغة HH:MM' })
    if (db.prepare('SELECT 1 FROM daily_closures LIMIT 1').get()) return res.status(409).json({ error: 'لا يمكن تغيير وقت بدء اليوم بعد حفظ إغلاق يوم' })
    db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(req.params.key, value)
    db.exec(`UPDATE transactions SET business_date = date(datetime(occurred_at, '+3 hours',
      printf('-%d minutes', CAST(substr((SELECT value FROM settings WHERE key = 'day_rollover_time'), 1, 2) AS INTEGER) * 60
        + CAST(substr((SELECT value FROM settings WHERE key = 'day_rollover_time'), 4, 2) AS INTEGER)))`)
    return res.json({ success: true })
  }
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(req.params.key, String(req.body.value))
  return res.json({ success: true })
})

function getReportData(period: string, from?: string, to?: string, includeCancelled = true, includeFloats = true, dailyDate?: string): ReportData {
  const range = period === 'daily' && dailyDate ? rangeForPeriod('custom', new Date(), dailyDate, dailyDate) : rangeForPeriod(period, new Date(), from, to)
  const rawRows = db.prepare(`SELECT t.id, COALESCE(t.amount_iqd, t.amount) AS amount, t.occurred_at, t.direction, t.category, t.payment_method,
      t.description, t.reference,
      CASE WHEN c.original_transaction_id IS NOT NULL AND c.restored_at IS NULL THEN 'voided' ELSE t.status END AS stored_status,
      CASE WHEN c.restored_at IS NULL THEN COALESCE(c.cancel_reason, t.void_reason) END AS void_reason,
      CASE WHEN c.restored_at IS NULL THEN COALESCE(c.cancelled_at, t.voided_at) END AS voided_at,
      c.cancelled_by
    FROM transactions t LEFT JOIN transaction_cancellations c ON c.original_transaction_id = t.id
    WHERE t.reversal_of_id IS NULL AND t.business_date BETWEEN ? AND ? ORDER BY t.occurred_at, t.id`).all(range.from, range.to) as (ReportTransaction & { stored_status: string })[]
  const normalized = rawRows.map((row) => ({ ...row, status: row.stored_status === 'voided' ? 'voided' : 'active' as 'active' | 'voided' }))
  const openingRow = db.prepare(`SELECT COALESCE(SUM(CASE WHEN t.direction = 'in' THEN COALESCE(t.amount_iqd, t.amount) ELSE -COALESCE(t.amount_iqd, t.amount) END), 0) AS amount
    FROM transactions t LEFT JOIN transaction_cancellations c ON c.original_transaction_id = t.id
    WHERE t.reversal_of_id IS NULL AND t.status = 'active' AND (c.original_transaction_id IS NULL OR c.restored_at IS NOT NULL)
      AND t.business_date < ?`).get(range.from) as { amount: number }
  const openingBalance = openingRow.amount
  const prepared = readableTransactions(normalized, openingBalance)
  const lines = includeCancelled ? prepared : prepared.filter((line) => line.status !== 'voided')
  const summary = summarizeTransactions(lines, openingBalance)
  const activeRows = lines.filter((line) => line.status === 'active')
  const categoryTotals = new Map<string, { amount: number; count: number }>()
  const paymentTotals = new Map<string, { amount: number; count: number }>()
  for (const row of activeRows) {
    const signed = row.direction === 'in' ? row.amount : -row.amount
    for (const [map, key] of [[categoryTotals, row.category], [paymentTotals, row.payment_method]] as const) {
      const current = map.get(key) || { amount: 0, count: 0 }
      current.amount += signed
      current.count += 1
      map.set(key, current)
    }
  }
  const generatedAt = new Date().toISOString()
  return {
    title: period === 'custom' ? 'تقرير فترة مخصصة' : period === 'daily' ? `التقرير اليومي - ${range.from.split('-').reverse().join('/')}` : period === 'weekly' ? 'التقرير الأسبوعي' : 'التقرير الشهري',
    from: range.from.split('-').reverse().join('/'),
    to: range.to.split('-').reverse().join('/'),
    generatedAt: `${dateLabel(generatedAt)} ${timeLabel(generatedAt)}`,
    lines,
    openingBalance,
    closingBalance: summary.closingBalance,
    cashDifference: null,
    outstandingCaptains: null,
    summary,
    categories: [...categoryTotals].map(([name, total]) => ({ name, amount: total.amount, count: total.count })),
    payments: [...paymentTotals].map(([name, total]) => ({ name, amount: total.amount, count: total.count })),
    includeFloats,
    recurringSummary: period === 'monthly' ? getRecurringMonthlySummary(db, range.from.slice(0, 7)) : undefined,
  }
}

app.get('/api/export-data', (req, res) => {
  try {
    const dailyDate = typeof req.query.date === 'string' ? req.query.date : undefined
    const data = getReportData(String(req.query.period || 'daily'), typeof req.query.from === 'string' ? req.query.from : undefined, typeof req.query.to === 'string' ? req.query.to : undefined, req.query.includeCancelled !== 'false', req.query.includeFloats !== 'false', dailyDate)
    res.json(data)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إعداد التقرير' })
  }
})

app.get('/api/export/:period', async (req, res) => {
  try {
    const dailyDate = typeof req.query.date === 'string' ? req.query.date : undefined
    const data = getReportData(req.params.period, typeof req.query.from === 'string' ? req.query.from : undefined, typeof req.query.to === 'string' ? req.query.to : undefined, req.query.includeCancelled !== 'false', req.query.includeFloats !== 'false', dailyDate)
    const output = await buildExcelReport(data)
    const range = req.params.period === 'daily' && dailyDate ? rangeForPeriod('custom', new Date(), dailyDate, dailyDate) : rangeForPeriod(req.params.period, new Date(), typeof req.query.from === 'string' ? req.query.from : undefined, typeof req.query.to === 'string' ? req.query.to : undefined)
    const filename = data.from === data.to ? `Tarish_Accounting_${range.from}.xlsx` : `Tarish_Accounting_${range.from}_to_${range.to}.xlsx`
    res.setHeader('Content-Disposition', `attachment; filename=${filename}`)
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(output)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إنشاء ملف Excel' })
  }
})

const port = Number(process.env.TARISH_PORT || 3001)
const host = process.env.TARISH_HOST || '127.0.0.1'
if (host !== '127.0.0.1' && host !== 'localhost' && !hosted) {
  throw new Error('لا يمكن ربط الخادم بواجهة عامة قبل تفعيل TARISH_HOSTED=1')
}
const server = app.listen(port, host, () => console.log(`Tarish ${hosted ? 'hosted' : 'local'} API running on http://${host}:${port}`))
function shutdown(): void {
  for (const stop of schedulerStops.values()) stop()
  for (const service of telegramServices.values()) service.stop()
  server.close(() => {
    for (const profileDb of new Set(profileDbs.values())) profileDb.close()
    if (!profileDbs.has('local-default')) defaultDb.close()
    identityDb.close()
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
