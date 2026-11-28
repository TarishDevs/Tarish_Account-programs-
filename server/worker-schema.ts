import type { DatabaseSync } from 'node:sqlite'

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name))
}

function addColumnIfMissing(db: DatabaseSync, table: string, column: string, definition: string): void {
  if (!tableColumns(db, table).has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

export function migrateWorkerSchema(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL CHECK(length(trim(full_name)) > 0),
        phone TEXT NOT NULL DEFAULT '',
        job_title TEXT NOT NULL,
        worker_type TEXT NOT NULL CHECK(worker_type IN ('office', 'captain', 'other')),
        hire_date TEXT NOT NULL,
        end_date TEXT,
        captain_link_id INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended', 'left')),
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS worker_salary_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        worker_id INTEGER NOT NULL,
        salary_iqd INTEGER NOT NULL CHECK(typeof(salary_iqd) = 'integer' AND salary_iqd >= 0),
        effective_from TEXT NOT NULL,
        reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
        created_by TEXT NOT NULL DEFAULT 'المستخدم المحلي',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(worker_id) REFERENCES workers(id)
      );
      CREATE INDEX IF NOT EXISTS workers_status_name_idx ON workers(status, full_name);
      CREATE INDEX IF NOT EXISTS worker_salary_effective_idx ON worker_salary_history(worker_id, effective_from DESC);
      CREATE TRIGGER IF NOT EXISTS worker_salary_history_no_update
      BEFORE UPDATE ON worker_salary_history BEGIN SELECT RAISE(ABORT, 'سجل الرواتب لا يُعدّل؛ أضف سجلًا جديدًا بتاريخ سريان'); END;
      CREATE TRIGGER IF NOT EXISTS worker_salary_history_no_delete
      BEFORE DELETE ON worker_salary_history BEGIN SELECT RAISE(ABORT, 'سجل الرواتب لا يُحذف'); END;
    `)
    addColumnIfMissing(db, 'audit_log', 'entity_type', 'TEXT')
    addColumnIfMissing(db, 'audit_log', 'entity_id', 'INTEGER')
    addColumnIfMissing(db, 'audit_log', 'actor', "TEXT NOT NULL DEFAULT 'المستخدم المحلي'")
    addColumnIfMissing(db, 'audit_log', 'details', 'TEXT')
    addColumnIfMissing(db, 'transactions', 'amount_iqd', 'INTEGER')
    const tableExists = (table: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
    if (tableExists('transaction_cancellations')) {
      addColumnIfMissing(db, 'transaction_cancellations', 'restored_at', 'TEXT')
      addColumnIfMissing(db, 'transaction_cancellations', 'restored_by', 'TEXT')
    }
    const hasOccurredAt = tableColumns(db, 'transactions').has('occurred_at')
    if (hasOccurredAt) addColumnIfMissing(db, 'transactions', 'business_date', 'TEXT')
    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT OR IGNORE INTO settings(key, value) VALUES ('day_rollover_time', '00:00');
      DROP TRIGGER IF EXISTS transactions_append_only_update;
    `)
    if (hasOccurredAt) {
      db.exec(`UPDATE transactions SET business_date = date(datetime(occurred_at, '+3 hours',
        printf('-%d minutes', COALESCE((SELECT CAST(substr(value, 1, 2) AS INTEGER) * 60 + CAST(substr(value, 4, 2) AS INTEGER)
          FROM settings WHERE key = 'day_rollover_time'), 0))))
        WHERE business_date IS NULL`)
    }
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS transactions_amount_iqd_insert_guard
      BEFORE INSERT ON transactions
      WHEN (NEW.reversal_of_id IS NULL AND (NEW.amount_iqd IS NULL OR typeof(NEW.amount_iqd) != 'integer' OR NEW.amount_iqd <= 0))
        OR (NEW.amount_iqd IS NOT NULL AND (typeof(NEW.amount_iqd) != 'integer' OR NEW.amount_iqd <= 0))
      BEGIN SELECT RAISE(ABORT, 'المبلغ يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي'); END;
      CREATE TRIGGER IF NOT EXISTS transactions_amount_iqd_update_guard
      BEFORE UPDATE OF amount_iqd ON transactions
      WHEN NEW.amount_iqd IS NOT NULL AND (typeof(NEW.amount_iqd) != 'integer' OR NEW.amount_iqd <= 0)
      BEGIN SELECT RAISE(ABORT, 'المبلغ يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي'); END;
      CREATE TRIGGER IF NOT EXISTS transactions_append_only_delete
      BEFORE DELETE ON transactions BEGIN SELECT RAISE(ABORT, 'دفتر الحركات لا يُحذف منه'); END;
    `)
    if (hasOccurredAt) {
      db.exec(`CREATE TRIGGER transactions_append_only_update
        BEFORE UPDATE ON transactions
        WHEN NEW.id IS NOT OLD.id OR NEW.occurred_at IS NOT OLD.occurred_at
          OR NEW.status IS NOT OLD.status OR NEW.voided_at IS NOT OLD.voided_at OR NEW.void_reason IS NOT OLD.void_reason
          OR NEW.created_at IS NOT OLD.created_at OR NEW.reversal_of_id IS NOT OLD.reversal_of_id
          OR ((NEW.amount IS NOT OLD.amount OR NEW.amount_iqd IS NOT OLD.amount_iqd OR NEW.direction IS NOT OLD.direction
            OR NEW.category IS NOT OLD.category OR NEW.payment_method IS NOT OLD.payment_method
            OR NEW.description IS NOT OLD.description OR NEW.reference IS NOT OLD.reference)
            AND NOT EXISTS (
              SELECT 1 FROM audit_log a
              WHERE a.transaction_id = OLD.id AND a.action = 'transaction_edited' AND json_valid(a.details)
                AND json_extract(a.details, '$.previous.amount') = COALESCE(OLD.amount_iqd, OLD.amount)
                AND json_extract(a.details, '$.previous.direction') = OLD.direction
                AND json_extract(a.details, '$.previous.category') = OLD.category
                AND json_extract(a.details, '$.previous.paymentMethod') = OLD.payment_method
                AND json_extract(a.details, '$.previous.description') = OLD.description
                AND json_extract(a.details, '$.previous.reference') = OLD.reference
                AND json_extract(a.details, '$.replacement.amount') = NEW.amount
                AND json_extract(a.details, '$.replacement.amount') = NEW.amount_iqd
                AND json_extract(a.details, '$.replacement.direction') = NEW.direction
                AND json_extract(a.details, '$.replacement.category') = NEW.category
                AND json_extract(a.details, '$.replacement.paymentMethod') = NEW.payment_method
                AND json_extract(a.details, '$.replacement.description') = NEW.description
                AND json_extract(a.details, '$.replacement.reference') = NEW.reference
            ))
        BEGIN SELECT RAISE(ABORT, 'تعديل الحركة يتطلب سجل تدقيق مطابقًا'); END;`)
    } else {
      db.exec(`CREATE TRIGGER transactions_append_only_update
        BEFORE UPDATE ON transactions BEGIN SELECT RAISE(ABORT, 'دفتر الحركات لا يُعدّل؛ استخدم قيدًا عكسيًا'); END;`)
    }
    db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (1)').run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
