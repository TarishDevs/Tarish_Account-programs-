import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'

type DailyTotals = {
  openingBalance: number
  totalIn: number
  totalOut: number
  closingBalance: number
  activeCount: number
  cancelledCount: number
  cancelledValue: number
}

type StoredDailySnapshot = {
  opening_balance: number
  total_in: number
  total_out: number
  closing_balance: number
  active_count: number
  cancelled_count: number
  cancelled_value: number
  total_variance: number
  cash_count_iqd: number
  cash_difference_iqd: number
  closed_at: string
}

function validIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function validMonth(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

function businessDateSql(db: DatabaseSync): string {
  const rollover = db.prepare("SELECT value FROM settings WHERE key = 'day_rollover_time'").get() as { value: string } | undefined
  const [hours, minutes] = (rollover?.value ?? '00:00').split(':').map(Number)
  const offset = hours * 60 + minutes
  return `date(datetime(occurred_at, '+3 hours', '-${offset} minutes'))`
}

function todayBusinessDate(db: DatabaseSync): string {
  const result = db.prepare(`SELECT ${businessDateSql(db).replaceAll('occurred_at', "'now'")} AS date`).get() as { date: string }
  return result.date
}

export function transactionBusinessDate(db: DatabaseSync, occurredAt: string): string {
  const rollover = db.prepare("SELECT value FROM settings WHERE key = 'day_rollover_time'").get() as { value: string } | undefined
  const [hours, minutes] = (rollover?.value ?? '00:00').split(':').map(Number)
  const result = db.prepare("SELECT date(datetime(?, '+3 hours', ?)) AS date").get(occurredAt, `-${hours * 60 + minutes} minutes`) as { date: string }
  return result.date
}

export function getDailySummary(db: DatabaseSync, date: string) {
  if (!validIsoDate(date)) throw new Error('التاريخ يجب أن يكون بصيغة YYYY-MM-DD')
  const today = todayBusinessDate(db)
  if (date > today) throw new Error('لا يمكن عرض تاريخ مستقبلي')
  const live = dailyTotals(db, date)
  const closed = db.prepare('SELECT * FROM daily_closures WHERE business_date = ?').get(date) as StoredDailySnapshot | undefined
  const snapshot = closed ? {
    openingBalance: closed.opening_balance,
    totalIn: closed.total_in,
    totalOut: closed.total_out,
    closingBalance: closed.closing_balance,
    activeCount: closed.active_count,
    cancelledCount: closed.cancelled_count,
    cancelledValue: closed.cancelled_value,
  } : null
  const driftWarning = snapshot !== null && Object.keys(snapshot).some((key) => snapshot[key as keyof DailyTotals] !== live[key as keyof DailyTotals])
  const transactionCount = closed
    ? closed.active_count + closed.cancelled_count
    : (db.prepare('SELECT COUNT(*) AS count FROM transactions WHERE business_date = ? AND reversal_of_id IS NULL').get(date) as { count: number }).count
  return {
    date,
    today,
    isClosed: closed !== undefined,
    closedAt: closed?.closed_at ?? null,
    openingBalance: snapshot?.openingBalance ?? live.openingBalance,
    totalIn: snapshot?.totalIn ?? live.totalIn,
    totalOut: snapshot?.totalOut ?? live.totalOut,
    closingBalance: snapshot?.closingBalance ?? live.closingBalance,
    activeCount: snapshot?.activeCount ?? live.activeCount,
    cancelledCount: snapshot?.cancelledCount ?? live.cancelledCount,
    cancelledValue: snapshot?.cancelledValue ?? live.cancelledValue,
    floatsGiven: 0,
    floatsSettled: 0,
    floatsOutstanding: 0,
    floatTrackingAvailable: false,
    totalVariance: closed?.total_variance ?? null,
    cashCountIqd: closed?.cash_count_iqd ?? null,
    cashDifferenceIqd: closed?.cash_difference_iqd ?? null,
    transactionCount,
    driftWarning,
    live,
  }
}

function dailyTotals(db: DatabaseSync, date: string): DailyTotals {
  const daily = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN t.direction = 'in' THEN COALESCE(t.amount_iqd, t.amount) ELSE 0 END), 0) AS totalIn,
      COALESCE(SUM(CASE WHEN t.direction = 'out' THEN COALESCE(t.amount_iqd, t.amount) ELSE 0 END), 0) AS totalOut,
      COUNT(t.id) AS activeCount
    FROM transactions t
    WHERE t.business_date = ? AND t.reversal_of_id IS NULL AND t.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)`).get(date) as {
        totalIn: number
        totalOut: number
        activeCount: number
      }
  const cancelled = db.prepare(`SELECT COUNT(t.id) AS cancelledCount,
      COALESCE(SUM(COALESCE(t.amount_iqd, t.amount)), 0) AS cancelledValue
    FROM transactions t
    JOIN transaction_cancellations c ON c.original_transaction_id = t.id
    WHERE t.business_date = ? AND t.reversal_of_id IS NULL AND c.restored_at IS NULL`).get(date) as { cancelledCount: number; cancelledValue: number }
  const priorClose = db.prepare('SELECT business_date, closing_balance FROM daily_closures WHERE business_date < ? ORDER BY business_date DESC LIMIT 1').get(date) as { business_date: string; closing_balance: number } | undefined
  const opening = priorClose
    ? db.prepare(`SELECT ? + COALESCE(SUM(CASE WHEN t.direction = 'in' THEN COALESCE(t.amount_iqd, t.amount) ELSE -COALESCE(t.amount_iqd, t.amount) END), 0) AS amount
        FROM transactions t
        WHERE t.business_date > ? AND t.business_date < ? AND t.reversal_of_id IS NULL AND t.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)`)
      .get(priorClose.closing_balance, priorClose.business_date, date) as { amount: number }
    : db.prepare(`SELECT COALESCE(SUM(CASE WHEN t.direction = 'in' THEN COALESCE(t.amount_iqd, t.amount) ELSE -COALESCE(t.amount_iqd, t.amount) END), 0) AS amount
        FROM transactions t
        WHERE t.business_date < ? AND t.reversal_of_id IS NULL AND t.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)`)
      .get(date) as { amount: number }
  return {
    openingBalance: opening.amount,
    totalIn: daily.totalIn,
    totalOut: daily.totalOut,
    closingBalance: opening.amount + daily.totalIn - daily.totalOut,
    activeCount: daily.activeCount,
    cancelledCount: cancelled.cancelledCount,
    cancelledValue: cancelled.cancelledValue,
  }
}

export function migrateDailySummarySchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_closures (
      business_date TEXT PRIMARY KEY,
      opening_balance INTEGER NOT NULL,
      total_in INTEGER NOT NULL,
      total_out INTEGER NOT NULL,
      closing_balance INTEGER NOT NULL,
      active_count INTEGER NOT NULL,
      cancelled_count INTEGER NOT NULL,
      cancelled_value INTEGER NOT NULL,
      total_variance INTEGER NOT NULL,
      cash_count_iqd INTEGER NOT NULL,
      cash_difference_iqd INTEGER NOT NULL,
      closed_at TEXT NOT NULL,
      closed_by TEXT NOT NULL DEFAULT 'المستخدم المحلي'
    );
    CREATE TRIGGER IF NOT EXISTS daily_closures_no_update
    BEFORE UPDATE ON daily_closures BEGIN SELECT RAISE(ABORT, 'إغلاق اليوم لا يُعدّل'); END;
    CREATE TRIGGER IF NOT EXISTS daily_closures_no_delete
    BEFORE DELETE ON daily_closures BEGIN SELECT RAISE(ABORT, 'إغلاق اليوم لا يُحذف'); END;
  `)
  db.exec(`CREATE INDEX IF NOT EXISTS transactions_business_date_idx ON transactions(business_date)`)
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS transactions_closed_day_insert_guard
    BEFORE INSERT ON transactions
    WHEN EXISTS (SELECT 1 FROM daily_closures c
      WHERE c.business_date = date(datetime(NEW.occurred_at, '+3 hours',
        printf('-%d minutes', COALESCE((SELECT CAST(substr(value, 1, 2) AS INTEGER) * 60 + CAST(substr(value, 4, 2) AS INTEGER)
          FROM settings WHERE key = 'day_rollover_time'), 0)))))
    BEGIN SELECT RAISE(ABORT, 'هذا اليوم مغلق ولا يقبل حركات جديدة'); END;
    CREATE TRIGGER IF NOT EXISTS transactions_business_date_insert
    AFTER INSERT ON transactions
    BEGIN
      UPDATE transactions SET business_date = date(datetime(NEW.occurred_at, '+3 hours',
        printf('-%d minutes', COALESCE((SELECT CAST(substr(value, 1, 2) AS INTEGER) * 60 + CAST(substr(value, 4, 2) AS INTEGER)
          FROM settings WHERE key = 'day_rollover_time'), 0))))
      WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS transactions_business_date_update
    AFTER UPDATE OF occurred_at ON transactions
    BEGIN
      UPDATE transactions SET business_date = date(datetime(NEW.occurred_at, '+3 hours',
        printf('-%d minutes', COALESCE((SELECT CAST(substr(value, 1, 2) AS INTEGER) * 60 + CAST(substr(value, 4, 2) AS INTEGER)
          FROM settings WHERE key = 'day_rollover_time'), 0))))
      WHERE id = NEW.id;
    END;
  `)
}

export function createDailySummaryRouter(db: DatabaseSync, afterClose?: (date: string) => void): Router {
  const router = Router()

  router.get('/daily', (req, res) => {
    const date = req.query.date
    if (!validIsoDate(date)) return res.status(400).json({ error: 'التاريخ يجب أن يكون بصيغة YYYY-MM-DD' })
    if (date > todayBusinessDate(db)) return res.status(400).json({ error: 'لا يمكن عرض تاريخ مستقبلي' })
    return res.json(getDailySummary(db, date))
  })

  router.get('/monthly', (req, res) => {
    const month = req.query.month
    if (!validMonth(month)) return res.status(400).json({ error: 'الشهر يجب أن يكون بصيغة YYYY-MM' })
    const today = todayBusinessDate(db)
    const monthStart = `${month}-01`
    const rows = db.prepare(`SELECT business_date AS date,
        COALESCE(SUM(CASE WHEN direction = 'in' THEN COALESCE(amount_iqd, amount) ELSE 0 END), 0) AS totalIn,
        COALESCE(SUM(CASE WHEN direction = 'out' THEN COALESCE(amount_iqd, amount) ELSE 0 END), 0) AS totalOut,
        COUNT(*) AS activeCount
      FROM transactions t
      WHERE business_date >= ? AND business_date < date(?, '+1 month')
        AND t.reversal_of_id IS NULL AND t.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)
      GROUP BY business_date ORDER BY business_date`).all(monthStart, monthStart) as {
        date: string
        totalIn: number
        totalOut: number
        activeCount: number
      }[]
    const categories = db.prepare(`SELECT t.category, t.direction,
        COALESCE(SUM(COALESCE(t.amount_iqd, t.amount)), 0) AS amount
      FROM transactions t
      WHERE t.business_date >= ? AND t.business_date < date(?, '+1 month')
        AND t.reversal_of_id IS NULL AND t.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM transaction_cancellations c WHERE c.original_transaction_id = t.id AND c.restored_at IS NULL)
      GROUP BY t.category, t.direction ORDER BY t.category, t.direction`).all(monthStart, monthStart) as {
        category: string
        direction: 'in' | 'out'
        amount: number
      }[]
    const totals = rows.reduce((result, row) => ({
      totalIn: result.totalIn + row.totalIn,
      totalOut: result.totalOut + row.totalOut,
      activeCount: result.activeCount + row.activeCount,
    }), { totalIn: 0, totalOut: 0, activeCount: 0 })
    const openingBalance = dailyTotals(db, monthStart).openingBalance
    const closingBalance = openingBalance + totals.totalIn - totals.totalOut
    return res.json({ month, today, ...totals, openingBalance, closingBalance, categories, days: rows })
  })

  router.post('/daily/:date/close', (req, res) => {
    const { date } = req.params
    const cashCountIqd = req.body.cashCountIqd
    if (!validIsoDate(date)) return res.status(400).json({ error: 'التاريخ يجب أن يكون بصيغة YYYY-MM-DD' })
    if (!Number.isSafeInteger(cashCountIqd) || cashCountIqd < 0) return res.status(400).json({ error: 'عدّ النقد يجب أن يكون عددًا صحيحًا موجبًا أو صفرًا بالدينار العراقي' })
    if (date > todayBusinessDate(db)) return res.status(400).json({ error: 'لا يمكن إغلاق تاريخ مستقبلي' })
    if (db.prepare('SELECT 1 FROM daily_closures WHERE business_date = ?').get(date)) return res.status(409).json({ error: 'هذا اليوم مغلق مسبقًا' })
    db.exec('BEGIN IMMEDIATE')
    let closedSnapshot: Record<string, number | string>
    try {
      const totals = dailyTotals(db, date)
      const cashDifference = cashCountIqd - totals.closingBalance
      const closedAt = new Date().toISOString()
      db.prepare(`INSERT INTO daily_closures
        (business_date, opening_balance, total_in, total_out, closing_balance, active_count, cancelled_count, cancelled_value,
          total_variance, cash_count_iqd, cash_difference_iqd, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(date, totals.openingBalance, totals.totalIn, totals.totalOut, totals.closingBalance, totals.activeCount,
          totals.cancelledCount, totals.cancelledValue, cashDifference, cashCountIqd, cashDifference, closedAt)
      db.prepare('INSERT INTO audit_log (transaction_id, action, reason, created_at) VALUES (NULL, ?, ?, ?)')
        .run('daily_close', `إغلاق اليوم ${date}`, closedAt)
      db.exec('COMMIT')
      closedSnapshot = { date, ...totals, totalVariance: cashDifference, cashCountIqd, cashDifferenceIqd: cashDifference, closedAt }
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إغلاق اليوم' })
    }
    afterClose?.(date)
    return res.status(201).json(closedSnapshot)
  })

  return router
}
