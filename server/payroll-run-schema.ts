import type { DatabaseSync } from 'node:sqlite'

export function migratePayrollRunSchema(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS payroll_month_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        month TEXT NOT NULL UNIQUE CHECK(month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'approved', 'partially_paid', 'paid', 'closed')),
        approved_at TEXT,
        closed_at TEXT,
        close_reason TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS payroll_run_workers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        worker_id INTEGER NOT NULL,
        worker_name TEXT NOT NULL,
        job_title TEXT NOT NULL,
        hire_date TEXT NOT NULL,
        end_date TEXT,
        salary_period_start TEXT,
        salary_period_end TEXT,
        active_days INTEGER NOT NULL CHECK(active_days >= 0),
        month_days INTEGER NOT NULL CHECK(month_days > 0),
        base_salary_iqd INTEGER NOT NULL CHECK(typeof(base_salary_iqd) = 'integer' AND base_salary_iqd >= 0),
        prorated_base_iqd INTEGER NOT NULL CHECK(typeof(prorated_base_iqd) = 'integer' AND prorated_base_iqd >= 0),
        additions_iqd INTEGER NOT NULL DEFAULT 0 CHECK(typeof(additions_iqd) = 'integer' AND additions_iqd >= 0),
        absence_deductions_iqd INTEGER NOT NULL DEFAULT 0 CHECK(typeof(absence_deductions_iqd) = 'integer' AND absence_deductions_iqd >= 0),
        other_deductions_iqd INTEGER NOT NULL DEFAULT 0 CHECK(typeof(other_deductions_iqd) = 'integer' AND other_deductions_iqd >= 0),
        advance_installments_iqd INTEGER NOT NULL DEFAULT 0 CHECK(typeof(advance_installments_iqd) = 'integer' AND advance_installments_iqd >= 0),
        prior_balance_iqd INTEGER NOT NULL DEFAULT 0 CHECK(typeof(prior_balance_iqd) = 'integer' AND prior_balance_iqd >= 0),
        net_salary_iqd INTEGER NOT NULL CHECK(typeof(net_salary_iqd) = 'integer' AND net_salary_iqd >= 0),
        due_total_iqd INTEGER NOT NULL CHECK(typeof(due_total_iqd) = 'integer' AND due_total_iqd >= 0),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(run_id) REFERENCES payroll_month_runs(id),
        FOREIGN KEY(worker_id) REFERENCES workers(id),
        UNIQUE(run_id, worker_id)
      );
      CREATE TRIGGER IF NOT EXISTS payroll_run_workers_locked_update
      BEFORE UPDATE ON payroll_run_workers
      WHEN (SELECT status FROM payroll_month_runs WHERE id = OLD.run_id) != 'draft'
      BEGIN SELECT RAISE(ABORT, 'مسير الرواتب معتمد ومقفل؛ لا يمكن تعديل تفاصيله'); END;
      CREATE TRIGGER IF NOT EXISTS payroll_run_workers_locked_delete
      BEFORE DELETE ON payroll_run_workers
      WHEN (SELECT status FROM payroll_month_runs WHERE id = OLD.run_id) != 'draft'
      BEGIN SELECT RAISE(ABORT, 'مسير الرواتب معتمد ومقفل؛ لا يمكن حذف تفاصيله'); END;
      CREATE TABLE IF NOT EXISTS payroll_advance_deferrals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        advance_id INTEGER NOT NULL,
        worker_id INTEGER NOT NULL,
        source_month TEXT NOT NULL,
        applies_month TEXT NOT NULL,
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd > 0),
        reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(advance_id) REFERENCES worker_advances(id),
        FOREIGN KEY(worker_id) REFERENCES workers(id)
      );
      CREATE INDEX IF NOT EXISTS payroll_advance_deferrals_month_idx ON payroll_advance_deferrals(applies_month, worker_id);
      CREATE TRIGGER IF NOT EXISTS payroll_advance_deferrals_no_update
      BEFORE UPDATE ON payroll_advance_deferrals BEGIN SELECT RAISE(ABORT, 'ترحيلات السلف لا تُعدّل'); END;
      CREATE TRIGGER IF NOT EXISTS payroll_advance_deferrals_no_delete
      BEFORE DELETE ON payroll_advance_deferrals BEGIN SELECT RAISE(ABORT, 'ترحيلات السلف لا تُحذف'); END;
      CREATE TABLE IF NOT EXISTS payroll_payment_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL,
        worker_id INTEGER NOT NULL,
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd != 0),
        payment_method TEXT NOT NULL,
        payment_date TEXT NOT NULL,
        reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
        transaction_id INTEGER NOT NULL,
        event_type TEXT NOT NULL CHECK(event_type IN ('payment', 'reversal')),
        reversal_of_id INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(run_id) REFERENCES payroll_month_runs(id),
        FOREIGN KEY(worker_id) REFERENCES workers(id),
        FOREIGN KEY(transaction_id) REFERENCES transactions(id),
        FOREIGN KEY(reversal_of_id) REFERENCES payroll_payment_events(id)
      );
      CREATE INDEX IF NOT EXISTS payroll_payment_run_worker_idx ON payroll_payment_events(run_id, worker_id, id);
      CREATE TRIGGER IF NOT EXISTS payroll_payment_events_no_update
      BEFORE UPDATE ON payroll_payment_events BEGIN SELECT RAISE(ABORT, 'دفعات الرواتب لا تُعدّل؛ أضف قيدًا عكسيًا'); END;
      CREATE TRIGGER IF NOT EXISTS payroll_payment_events_no_delete
      BEFORE DELETE ON payroll_payment_events BEGIN SELECT RAISE(ABORT, 'دفعات الرواتب لا تُحذف'); END;
    `)
    db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (4)').run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
