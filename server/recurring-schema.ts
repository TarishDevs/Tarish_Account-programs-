import type { DatabaseSync } from 'node:sqlite'

function addColumnIfMissing(db: DatabaseSync, table: string, column: string, definition: string): void {
  const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((item) => item.name))
  if (!existing.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

export function migrateRecurringSchema(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS recurring_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK(length(trim(name)) > 0),
        type TEXT NOT NULL CHECK(type IN ('in', 'out')),
        category TEXT NOT NULL,
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd > 0),
        payment_method TEXT NOT NULL,
        captain_id INTEGER,
        worker_id INTEGER,
        merchant_name TEXT,
        note TEXT NOT NULL DEFAULT '',
        frequency TEXT NOT NULL CHECK(frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
        interval INTEGER NOT NULL CHECK(typeof(interval) = 'integer' AND interval BETWEEN 1 AND 365),
        day_of_week INTEGER CHECK(day_of_week BETWEEN 0 AND 6),
        day_of_month TEXT,
        start_date TEXT NOT NULL,
        end_date TEXT,
        mode TEXT NOT NULL CHECK(mode IN ('auto_post', 'ask_first')),
        remind_days_before INTEGER NOT NULL DEFAULT 0 CHECK(remind_days_before BETWEEN 0 AND 365),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'ended')),
        next_due_date TEXT NOT NULL,
        last_run_date TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS recurring_templates_due_idx ON recurring_templates(status, next_due_date);
      CREATE TABLE IF NOT EXISTS recurring_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        template_id INTEGER NOT NULL,
        due_date TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('posted', 'skipped', 'pending', 'failed')),
        ledger_transaction_id INTEGER,
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd > 0),
        snapshot_json TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(template_id, due_date),
        FOREIGN KEY(template_id) REFERENCES recurring_templates(id),
        FOREIGN KEY(ledger_transaction_id) REFERENCES transactions(id)
      );
      CREATE INDEX IF NOT EXISTS recurring_runs_status_due_idx ON recurring_runs(status, due_date);
      CREATE TRIGGER IF NOT EXISTS recurring_templates_no_delete
      BEFORE DELETE ON recurring_templates BEGIN SELECT RAISE(ABORT, 'احذف المعاملة المتكررة بإنهائها لحفظ تاريخها'); END;
      CREATE TRIGGER IF NOT EXISTS recurring_runs_no_delete
      BEFORE DELETE ON recurring_runs BEGIN SELECT RAISE(ABORT, 'سجل ترحيل المعاملات المتكررة لا يُحذف'); END;
    `)
    addColumnIfMissing(db, 'transactions', 'recurring_template_id', 'INTEGER')
    addColumnIfMissing(db, 'transactions', 'recurring_due_date', 'TEXT')
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS transactions_recurring_metadata_immutable
      BEFORE UPDATE OF recurring_template_id, recurring_due_date ON transactions
      BEGIN SELECT RAISE(ABORT, 'بيانات المعاملة المتكررة في دفتر الحركات لا تُعدّل'); END;
    `)
    db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (5)').run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
