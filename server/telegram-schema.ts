import type { DatabaseSync } from 'node:sqlite'

function addColumnIfMissing(db: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((item) => item.name))
  if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

export function migrateTelegramSchema(db: DatabaseSync, defaultChatIds = ''): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_type TEXT NOT NULL,
        business_date TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        message_html TEXT NOT NULL,
        attach_pdf INTEGER NOT NULL DEFAULT 0 CHECK(attach_pdf IN (0, 1)),
        attachment_blob BLOB,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sending', 'sent')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
        next_attempt_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        sent_at TEXT,
        UNIQUE(message_type, business_date, chat_id)
      );
      CREATE INDEX IF NOT EXISTS telegram_outbox_pending_idx ON telegram_outbox(status, next_attempt_at);
      INSERT OR IGNORE INTO settings(key, value) VALUES
        ('telegram_chat_ids', ''),
        ('telegram_enabled', '0'),
        ('telegram_closed_enabled', '1'),
        ('telegram_unclosed_enabled', '1'),
        ('telegram_send_time', '23:00'),
        ('telegram_morning_enabled', '0'),
        ('telegram_morning_time', '08:30'),
        ('telegram_month_end_enabled', '0'),
        ('telegram_include_payroll', '0'),
        ('telegram_attach_pdf', '0'),
        ('telegram_update_offset', '0');
    `)
    addColumnIfMissing(db, 'telegram_outbox', 'attachment_blob', 'BLOB')
    addColumnIfMissing(db, 'telegram_outbox', 'discarded_at', 'TEXT')
    if (defaultChatIds.trim()) {
      db.prepare("UPDATE settings SET value = ? WHERE key = 'telegram_chat_ids' AND value = ''").run(defaultChatIds)
    }
    db.prepare("UPDATE telegram_outbox SET status = 'pending' WHERE status = 'sending'").run()
    db.prepare('INSERT OR IGNORE INTO schema_migrations(version) VALUES (6)').run()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
