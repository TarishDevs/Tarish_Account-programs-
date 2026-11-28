import type { DatabaseSync } from 'node:sqlite'

export function migrateAttendanceSchema(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS attendance_config (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        daily_rate_basis TEXT NOT NULL DEFAULT 'fixed30' CHECK(daily_rate_basis IN ('fixed30', 'working_days')),
        unexcused_multiplier_milli INTEGER NOT NULL DEFAULT 1000 CHECK(unexcused_multiplier_milli >= 0),
        excused_multiplier_milli INTEGER NOT NULL DEFAULT 0 CHECK(excused_multiplier_milli >= 0),
        half_day_multiplier_milli INTEGER NOT NULL DEFAULT 500 CHECK(half_day_multiplier_milli >= 0),
        grace_absences INTEGER NOT NULL DEFAULT 0 CHECK(grace_absences >= 0),
        late_mode TEXT NOT NULL DEFAULT 'disabled' CHECK(late_mode IN ('disabled', 'fixed', 'every_n')),
        late_fixed_iqd INTEGER NOT NULL DEFAULT 0 CHECK(typeof(late_fixed_iqd) = 'integer' AND late_fixed_iqd >= 0),
        late_every_count INTEGER NOT NULL DEFAULT 3 CHECK(late_every_count > 0),
        late_every_days_milli INTEGER NOT NULL DEFAULT 1000 CHECK(late_every_days_milli >= 0),
        weekly_off_days_json TEXT NOT NULL DEFAULT '[5]',
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT OR IGNORE INTO attendance_config(id) VALUES (1);
      CREATE TABLE IF NOT EXISTS public_holidays (
        holiday_date TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK(length(trim(name)) > 0),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS worker_deduction_rules (
        worker_id INTEGER PRIMARY KEY,
        daily_rate_basis TEXT CHECK(daily_rate_basis IN ('fixed30', 'working_days')),
        unexcused_multiplier_milli INTEGER CHECK(unexcused_multiplier_milli >= 0),
        excused_multiplier_milli INTEGER CHECK(excused_multiplier_milli >= 0),
        half_day_multiplier_milli INTEGER CHECK(half_day_multiplier_milli >= 0),
        grace_absences INTEGER CHECK(grace_absences >= 0),
        late_mode TEXT CHECK(late_mode IN ('disabled', 'fixed', 'every_n')),
        late_fixed_iqd INTEGER CHECK(late_fixed_iqd IS NULL OR (typeof(late_fixed_iqd) = 'integer' AND late_fixed_iqd >= 0)),
        late_every_count INTEGER CHECK(late_every_count IS NULL OR late_every_count > 0),
        late_every_days_milli INTEGER CHECK(late_every_days_milli >= 0),
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(worker_id) REFERENCES workers(id)
      );
      CREATE TABLE IF NOT EXISTS attendance_marks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        worker_id INTEGER NOT NULL,
        attendance_date TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('present', 'unexcused_absence', 'excused_absence', 'paid_leave', 'half_day', 'late')),
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(worker_id, attendance_date),
        FOREIGN KEY(worker_id) REFERENCES workers(id)
      );
      CREATE INDEX IF NOT EXISTS attendance_month_worker_idx ON attendance_marks(attendance_date, worker_id);
      CREATE TABLE IF NOT EXISTS attendance_deduction_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        worker_id INTEGER NOT NULL,
        attendance_date TEXT NOT NULL,
        deduction_type TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('attendance', 'manual')),
        event_type TEXT NOT NULL CHECK(event_type IN ('deduction', 'reversal')),
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer'),
        reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
        reversal_of_id INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(worker_id) REFERENCES workers(id),
        FOREIGN KEY(reversal_of_id) REFERENCES attendance_deduction_events(id)
      );
      CREATE TABLE IF NOT EXISTS attendance_deduction_overrides (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        worker_id INTEGER NOT NULL,
        attendance_date TEXT NOT NULL,
        attendance_status TEXT NOT NULL CHECK(attendance_status IN ('present', 'unexcused_absence', 'excused_absence', 'paid_leave', 'half_day', 'late')),
        amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd >= 0),
        note TEXT NOT NULL CHECK(length(trim(note)) >= 3),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(worker_id) REFERENCES workers(id)
      );
      CREATE INDEX IF NOT EXISTS attendance_deductions_month_idx ON attendance_deduction_events(worker_id, attendance_date);
      CREATE TRIGGER IF NOT EXISTS attendance_deductions_no_update
      BEFORE UPDATE ON attendance_deduction_events BEGIN SELECT RAISE(ABORT, 'سجل الخصومات لا يُعدّل؛ أضف قيدًا عكسيًا'); END;
      CREATE TRIGGER IF NOT EXISTS attendance_deductions_no_delete
      BEFORE DELETE ON attendance_deduction_events BEGIN SELECT RAISE(ABORT, 'سجل الخصومات لا يُحذف'); END;
    `)
    const overrideColumns = new Set((db.prepare('PRAGMA table_info(attendance_deduction_overrides)').all() as { name: string }[]).map((column) => column.name))
    if (!overrideColumns.has('attendance_status')) db.exec("ALTER TABLE attendance_deduction_overrides ADD COLUMN attendance_status TEXT NOT NULL DEFAULT 'unexcused_absence'")
    db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (2)').run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
