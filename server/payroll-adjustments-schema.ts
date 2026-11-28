import type { DatabaseSync } from 'node:sqlite'

export function migratePayrollAdjustmentsSchema(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS payroll_adjustments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        worker_id INTEGER NOT NULL,
        adjustment_date TEXT NOT NULL,
        applies_month TEXT NOT NULL CHECK(applies_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
        adjustment_type TEXT NOT NULL CHECK(adjustment_type IN ('penalty', 'bonus', 'overtime', 'commission', 'allowance', 'settlement')),
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd > 0),
        reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
        details_json TEXT NOT NULL DEFAULT '{}',
        entered_by TEXT NOT NULL DEFAULT 'المستخدم المحلي',
        reversal_of_id INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(worker_id) REFERENCES workers(id),
        FOREIGN KEY(reversal_of_id) REFERENCES payroll_adjustments(id)
      );
      CREATE INDEX IF NOT EXISTS payroll_adjustments_month_worker_idx ON payroll_adjustments(applies_month, worker_id);
      CREATE TRIGGER IF NOT EXISTS payroll_adjustments_no_update
      BEFORE UPDATE ON payroll_adjustments BEGIN SELECT RAISE(ABORT, 'التسويات لا تُعدّل؛ أضف قيدًا عكسيًا'); END;
      CREATE TRIGGER IF NOT EXISTS payroll_adjustments_no_delete
      BEFORE DELETE ON payroll_adjustments BEGIN SELECT RAISE(ABORT, 'التسويات لا تُحذف'); END;
      CREATE TABLE IF NOT EXISTS worker_advances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        worker_id INTEGER NOT NULL,
        issued_date TEXT NOT NULL,
        principal_iqd INTEGER NOT NULL CHECK(typeof(principal_iqd) = 'integer' AND principal_iqd > 0),
        starts_month TEXT NOT NULL CHECK(starts_month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
        installment_count INTEGER NOT NULL CHECK(installment_count BETWEEN 1 AND 24),
        reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
        payment_method TEXT NOT NULL,
        created_by TEXT NOT NULL DEFAULT 'المستخدم المحلي',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(worker_id) REFERENCES workers(id)
      );
      CREATE INDEX IF NOT EXISTS worker_advances_worker_date_idx ON worker_advances(worker_id, issued_date);
      CREATE TRIGGER IF NOT EXISTS worker_advances_no_update
      BEFORE UPDATE ON worker_advances BEGIN SELECT RAISE(ABORT, 'السلف لا تُعدّل؛ استخدم قيدًا عكسيًا'); END;
      CREATE TRIGGER IF NOT EXISTS worker_advances_no_delete
      BEFORE DELETE ON worker_advances BEGIN SELECT RAISE(ABORT, 'السلف لا تُحذف'); END;
      CREATE TABLE IF NOT EXISTS worker_advance_schedule (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        advance_id INTEGER NOT NULL,
        installment_number INTEGER NOT NULL CHECK(installment_number > 0),
        applies_month TEXT NOT NULL,
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd >= 0),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(advance_id) REFERENCES worker_advances(id),
        UNIQUE(advance_id, installment_number)
      );
      CREATE TRIGGER IF NOT EXISTS worker_advance_schedule_no_update
      BEFORE UPDATE ON worker_advance_schedule BEGIN SELECT RAISE(ABORT, 'جدول الأقساط لا يُعدّل'); END;
      CREATE TRIGGER IF NOT EXISTS worker_advance_schedule_no_delete
      BEFORE DELETE ON worker_advance_schedule BEGIN SELECT RAISE(ABORT, 'جدول الأقساط لا يُحذف'); END;
      CREATE TABLE IF NOT EXISTS worker_advance_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        advance_id INTEGER NOT NULL,
        worker_id INTEGER NOT NULL,
        event_type TEXT NOT NULL CHECK(event_type IN ('issued', 'payroll_installment', 'repayment', 'reversal')),
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer'),
        applies_month TEXT,
        reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
        transaction_id INTEGER,
        reversal_of_id INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(advance_id) REFERENCES worker_advances(id),
        FOREIGN KEY(worker_id) REFERENCES workers(id),
        FOREIGN KEY(transaction_id) REFERENCES transactions(id),
        FOREIGN KEY(reversal_of_id) REFERENCES worker_advance_events(id)
      );
      CREATE INDEX IF NOT EXISTS worker_advance_events_advance_idx ON worker_advance_events(advance_id, id);
      CREATE TRIGGER IF NOT EXISTS worker_advance_events_no_update
      BEFORE UPDATE ON worker_advance_events BEGIN SELECT RAISE(ABORT, 'حركات السلف لا تُعدّل؛ أضف قيدًا عكسيًا'); END;
      CREATE TRIGGER IF NOT EXISTS worker_advance_events_no_delete
      BEFORE DELETE ON worker_advance_events BEGIN SELECT RAISE(ABORT, 'حركات السلف لا تُحذف'); END;
    `)
    db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (3)').run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
