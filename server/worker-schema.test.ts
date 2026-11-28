import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { migrateWorkerSchema } from './worker-schema.js'

describe('worker and integer-money migration', () => {
  it('preserves legacy fractional ledger history while enforcing integer amounts for new entries', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`
        CREATE TABLE transactions (
          id INTEGER PRIMARY KEY, amount REAL NOT NULL, occurred_at TEXT NOT NULL, direction TEXT NOT NULL,
          category TEXT NOT NULL, payment_method TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
          reference TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', voided_at TEXT,
          void_reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, reversal_of_id INTEGER
        );
        CREATE TABLE audit_log (id INTEGER PRIMARY KEY, transaction_id INTEGER, action TEXT NOT NULL, reason TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
        INSERT INTO transactions (id, amount, occurred_at, direction, category, payment_method, description, reference)
          VALUES (1, 1250.5, '2026-10-20T09:00:00.000Z', 'out', 'تشغيل', 'نقدي', 'قديم', '');
      `)
      migrateWorkerSchema(db)
      expect(db.prepare('SELECT amount, amount_iqd FROM transactions WHERE id = 1').get()).toEqual({ amount: 1250.5, amount_iqd: null })
      db.prepare(`INSERT INTO transactions (amount, amount_iqd, occurred_at, direction, category, payment_method)
        VALUES (?, ?, ?, ?, ?, ?)`).run(100000, 100000, '2026-10-20T10:00:00.000Z', 'out', 'تشغيل', 'نقدي')
      expect(db.prepare('SELECT amount_iqd, typeof(amount_iqd) AS storage_type FROM transactions WHERE id = 2').get()).toEqual({ amount_iqd: 100000, storage_type: 'integer' })
      expect(() => db.prepare('INSERT INTO transactions (amount, amount_iqd) VALUES (?, ?)').run(12.5, 12.5)).toThrow('المبلغ يجب أن يكون عددًا صحيحًا')
      expect(() => db.prepare('INSERT INTO transactions (amount) VALUES (?)').run(500)).toThrow('المبلغ يجب أن يكون عددًا صحيحًا')
      expect(() => db.prepare('UPDATE transactions SET amount = 99 WHERE id = 1').run()).toThrow('تعديل الحركة يتطلب سجل تدقيق مطابقًا')
      const editDetails = {
        previous: { amount: 1250.5, direction: 'out', category: 'تشغيل', paymentMethod: 'نقدي', description: 'قديم', reference: '' },
        replacement: { amount: 99000, direction: 'in', category: 'التأمينات', paymentMethod: 'تحويل بنكي', description: 'معدل', reference: 'EDIT-1' },
      }
      db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
        VALUES (1, 'transaction_edited', 'تعديل الحركة رقم 1', 'transaction', 1, 'المستخدم المحلي', ?)`).run(JSON.stringify(editDetails))
      db.prepare(`UPDATE transactions SET amount = ?, amount_iqd = ?, direction = ?, category = ?,
        payment_method = ?, description = ?, reference = ? WHERE id = 1`)
        .run(99000, 99000, 'in', 'التأمينات', 'تحويل بنكي', 'معدل', 'EDIT-1')
      expect(db.prepare('SELECT id, amount, direction, category, description FROM transactions').all()).toEqual([
        { id: 1, amount: 99000, direction: 'in', category: 'التأمينات', description: 'معدل' },
        { id: 2, amount: 100000, direction: 'out', category: 'تشغيل', description: '' },
      ])
      expect(() => db.prepare('UPDATE transactions SET amount = 99001 WHERE id = 1').run()).toThrow('تعديل الحركة يتطلب سجل تدقيق مطابقًا')
      expect(() => db.prepare('DELETE FROM transactions WHERE id = 1').run()).toThrow('دفتر الحركات لا يُحذف')
      const salaryColumn = db.prepare('PRAGMA table_info(worker_salary_history)').all().find((column) => (column as { name: string }).name === 'salary_iqd') as { type: string }
      expect(salaryColumn.type).toBe('INTEGER')
    } finally {
      db.close()
    }
  })
})
