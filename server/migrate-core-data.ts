import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

function datePart(value: unknown, fallback: string): string {
  const date = typeof value === 'string' ? value.slice(0, 10) : ''
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : fallback
}

export function migrateCoreData(dataDirectory: string, db: DatabaseSync): void {
  const legacyPath = join(dataDirectory, 'tarish-core.sqlite')
  if (!existsSync(legacyPath)) return
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'legacy_core_migration_v1'").get()) return

  const legacy = new DatabaseSync(legacyPath, { readOnly: true })
  db.exec('BEGIN IMMEDIATE')
  try {
    const tableRows = (name: string) => hasTable(legacy, name) ? legacy.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[] : []
    const legacySettings = tableRows('settings')
    const settings = new Map(legacySettings.map((row) => [String(row.key), String(row.value ?? '')]))
    for (const [key, value] of settings) {
      db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
    }
    const invoiceAliases: Record<string, string> = {
      invoice_company: 'invoice_company_name',
      invoice_prefix: 'invoice_number_prefix',
      invoice_next: 'invoice_number_next',
    }
    for (const [oldKey, newKey] of Object.entries(invoiceAliases)) {
      const value = settings.get(oldKey)
      if (value !== undefined) db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(newKey, value)
    }

    for (const row of tableRows('transactions')) {
      const id = Number(row.id)
      const amount = Number(row.amount_iqd)
      const occurredAt = String(row.occurred_at || `${datePart(row.business_date, '1970-01-01')}T12:00:00.000Z`)
      const direction = row.direction === 'out' ? 'out' : 'in'
      if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(amount) || amount <= 0) continue
      db.prepare(`INSERT OR IGNORE INTO transactions
        (id, amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference, status, voided_at, void_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, amount, amount, occurredAt, direction, String(row.category || 'أخرى'), String(row.payment_method || 'نقدي'),
          String(row.description || ''), String(row.reference || ''), 'active',
          row.voided_at ? String(row.voided_at) : null, row.void_reason ? String(row.void_reason) : null)
    }

    const transactionIds = new Set((tableRows('transactions')).map((row) => Number(row.id)))
    for (const row of tableRows('transaction_audit')) {
      const transactionId = Number(row.transaction_id)
      if (transactionIds.has(transactionId)) {
        db.prepare(`INSERT INTO audit_log(transaction_id, action, reason, created_at, entity_type, entity_id, details)
          VALUES (?, ?, ?, ?, 'transaction', ?, ?)`)
          .run(transactionId, String(row.action || 'legacy_audit'), String(row.action || 'Tarish Core audit history'),
            String(row.created_at || new Date().toISOString()), transactionId, row.details_json ? String(row.details_json) : null)
      }
    }

    for (const row of tableRows('transactions').filter((item) => item.status === 'voided')) {
      const id = Number(row.id)
      if (!transactionIds.has(id) || db.prepare('SELECT 1 FROM transaction_cancellations WHERE original_transaction_id = ?').get(id)) continue
      const amount = Number(row.amount_iqd)
      if (!Number.isSafeInteger(amount) || amount <= 0) continue
      const cancelledAt = String(row.voided_at || row.created_at || new Date().toISOString())
      const reason = String(row.void_reason || 'إلغاء مستورد من Tarish Core')
      const original = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as {
        amount: number; amount_iqd: number; occurred_at: string; direction: string; category: string; payment_method: string
      } | undefined
      if (!original) continue
      const reversal = db.prepare(`INSERT INTO transactions
        (amount, amount_iqd, occurred_at, direction, category, payment_method, description, reference, reversal_of_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(amount, amount, cancelledAt, original.direction === 'in' ? 'out' : 'in', original.category,
          original.payment_method, `قيد عكسي مستورد للحركة ${id}`, `REVERSAL:${id}`, id)
      db.prepare(`INSERT INTO transaction_cancellations
        (original_transaction_id, cancel_reason, cancelled_at, cancelled_by, reversing_entry_id)
        VALUES (?, ?, ?, 'ترحيل Tarish Core', ?)`)
        .run(id, reason.length >= 3 ? reason : 'إلغاء مستورد من Tarish Core', cancelledAt, Number(reversal.lastInsertRowid))
    }

    const debtors = tableRows('debtors')
    for (const row of debtors) {
      db.prepare(`INSERT OR IGNORE INTO debtors(id, name, debtor_type, phone, note, created_at)
        VALUES (?, ?, 'other', '', ?, ?)`)
        .run(Number(row.id), String(row.name || 'غير معروف'), String(row.notes || ''), String(row.created_at || new Date().toISOString()))
    }
    for (const row of tableRows('debt_events')) {
      const type = row.event_type === 'payment' ? 'payment' : 'debt_added'
      const amount = Number(row.amount_iqd)
      if (!Number.isSafeInteger(amount) || amount <= 0) continue
      const reason = String(row.description || 'ترحيل سجل الدين من Tarish Core')
      db.prepare(`INSERT OR IGNORE INTO debtor_events(id, debtor_id, event_type, amount_iqd, event_date, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(Number(row.id), Number(row.debtor_id), type, amount, datePart(row.created_at, '1970-01-01'),
          reason.length >= 3 ? reason : 'ترحيل سجل الدين من Tarish Core', String(row.created_at || new Date().toISOString()))
    }

    for (const row of tableRows('workers')) {
      const id = Number(row.id)
      const hireDate = datePart(row.created_at, '1970-01-01')
      const status = ['active', 'suspended', 'left'].includes(String(row.status)) ? String(row.status) : 'active'
      db.prepare(`INSERT OR IGNORE INTO workers
        (id, full_name, phone, job_title, worker_type, hire_date, status, notes, created_at)
        VALUES (?, ?, ?, ?, 'other', ?, ?, ?, ?)`)
        .run(id, String(row.full_name || 'موظف سابق'), String(row.phone || ''), String(row.job_title || 'موظف'),
          hireDate, status, '', String(row.created_at || new Date().toISOString()))
      const salary = Number(row.base_salary_iqd)
      if (Number.isSafeInteger(salary) && salary >= 0) {
        db.prepare(`INSERT INTO worker_salary_history(worker_id, salary_iqd, effective_from, reason)
          SELECT ?, ?, ?, 'ترحيل الراتب الحالي من Tarish Core'
          WHERE NOT EXISTS (SELECT 1 FROM worker_salary_history WHERE worker_id = ?)`)
          .run(id, salary, hireDate, id)
      }
    }

    db.prepare("INSERT INTO settings(key, value) VALUES ('legacy_core_migration_v1', 'complete')").run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  } finally {
    legacy.close()
  }
}
