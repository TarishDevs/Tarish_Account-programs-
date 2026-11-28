import type { DatabaseSync } from 'node:sqlite'

export function migrateDebtsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS debtors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
      debtor_type TEXT NOT NULL CHECK(debtor_type IN ('driver', 'customer', 'other')),
      phone TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS debtors_name_idx ON debtors(name);
    CREATE TABLE IF NOT EXISTS debtor_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      debtor_id INTEGER NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('debt_added', 'payment')),
      amount_iqd INTEGER NOT NULL CHECK(typeof(amount_iqd) = 'integer' AND amount_iqd > 0),
      event_date TEXT NOT NULL,
      reason TEXT NOT NULL CHECK(length(trim(reason)) >= 3),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(debtor_id) REFERENCES debtors(id)
    );
    CREATE INDEX IF NOT EXISTS debtor_events_account_idx ON debtor_events(debtor_id, id);
    CREATE TRIGGER IF NOT EXISTS debtor_events_no_update
    BEFORE UPDATE ON debtor_events BEGIN SELECT RAISE(ABORT, 'سجل الديون لا يُعدّل'); END;
    CREATE TRIGGER IF NOT EXISTS debtor_events_no_delete
    BEFORE DELETE ON debtor_events BEGIN SELECT RAISE(ABORT, 'سجل الديون لا يُحذف'); END;
    CREATE TRIGGER IF NOT EXISTS debtors_no_delete
    BEFORE DELETE ON debtors BEGIN SELECT RAISE(ABORT, 'سجلات المدينين لا تُحذف'); END;
  `)
}
