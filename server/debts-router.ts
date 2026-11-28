import { Router } from 'express'
import type { Request, Response } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { isIsoDate } from './workers-domain.js'

const debtorTypes = ['driver', 'customer', 'other'] as const
type DebtorType = typeof debtorTypes[number]

function writeAudit(db: DatabaseSync, debtorId: number, eventId: number, action: string, reason: string, details: unknown): void {
  db.prepare(`INSERT INTO audit_log (transaction_id, action, reason, entity_type, entity_id, actor, details)
    VALUES (NULL, ?, ?, 'debtor', ?, 'المستخدم المحلي', ?)`)
    .run(action, reason, debtorId, JSON.stringify({ eventId, ...details as object }))
}

function outstandingIqd(db: DatabaseSync, debtorId: number): number {
  const result = db.prepare(`SELECT COALESCE(SUM(CASE WHEN event_type = 'debt_added' THEN amount_iqd ELSE -amount_iqd END), 0) AS amount
    FROM debtor_events WHERE debtor_id = ?`).get(debtorId) as { amount: number }
  return result.amount
}

export function createDebtsRouter(db: DatabaseSync): Router {
  const router = Router()

  router.get('/', (_req, res) => {
    const accounts = db.prepare(`SELECT d.id, d.name, d.debtor_type, d.phone, d.note, d.created_at,
      COALESCE(SUM(CASE WHEN e.event_type = 'debt_added' THEN e.amount_iqd ELSE -e.amount_iqd END), 0) AS outstanding_iqd
      FROM debtors d LEFT JOIN debtor_events e ON e.debtor_id = d.id
      GROUP BY d.id ORDER BY d.name COLLATE NOCASE, d.id`).all() as {
      id: number
      name: string
      debtor_type: DebtorType
      phone: string
      note: string
      created_at: string
      outstanding_iqd: number
    }[]
    const events = db.prepare(`SELECT id, debtor_id, event_type, amount_iqd, event_date, reason, created_at
      FROM debtor_events ORDER BY event_date DESC, id DESC`).all() as {
      id: number
      debtor_id: number
      event_type: 'debt_added' | 'payment'
      amount_iqd: number
      event_date: string
      reason: string
      created_at: string
    }[]
    const eventsByDebtor = new Map<number, typeof events>()
    for (const event of events) {
      const current = eventsByDebtor.get(event.debtor_id) ?? []
      current.push(event)
      eventsByDebtor.set(event.debtor_id, current)
    }
    res.json(accounts.map((account) => ({
      ...account,
      outstanding_iqd: Math.max(0, account.outstanding_iqd),
      events: eventsByDebtor.get(account.id) ?? [],
    })))
  })

  router.post('/', (req, res) => {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : ''
    const debtorType = req.body.debtorType
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : ''
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : ''
    const note = typeof req.body.note === 'string' ? req.body.note.trim() : description
    const amountIqd = req.body.amountIqd
    const date = req.body.date
    const suppliedReason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
    const reason = suppliedReason || description || 'تسجيل دين'
    if (name.length < 1 || name.length > 120) return res.status(400).json({ error: 'اسم المدين مطلوب ويجب ألا يتجاوز 120 حرفًا' })
    if (typeof debtorType !== 'string' || !debtorTypes.includes(debtorType as DebtorType)) return res.status(400).json({ error: 'نوع المدين غير صحيح' })
    if (phone.length > 40 || note.length > 500 || description.length > 500) return res.status(400).json({ error: 'رقم الهاتف أو الوصف أطول من المسموح' })
    if (typeof amountIqd !== 'number' || !Number.isSafeInteger(amountIqd) || amountIqd <= 0) return res.status(400).json({ error: 'المبلغ يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي' })
    if (!isIsoDate(date)) return res.status(400).json({ error: 'تاريخ الدين غير صحيح' })
    if (reason.length < 3 || reason.length > 300) return res.status(400).json({ error: 'سبب الدين مطلوب ويجب ألا يتجاوز 300 حرف' })

    db.exec('BEGIN IMMEDIATE')
    try {
      const debtor = db.prepare('INSERT INTO debtors (name, debtor_type, phone, note) VALUES (?, ?, ?, ?)')
        .run(name, debtorType, phone, note)
      const debtorId = Number(debtor.lastInsertRowid)
      const event = db.prepare(`INSERT INTO debtor_events (debtor_id, event_type, amount_iqd, event_date, reason)
        VALUES (?, 'debt_added', ?, ?, ?)`).run(debtorId, amountIqd, date, reason)
      const eventId = Number(event.lastInsertRowid)
      writeAudit(db, debtorId, eventId, 'debtor_created', reason, { amountIqd, debtorType })
      db.exec('COMMIT')
      return res.status(201).json({ id: debtorId, outstandingIqd: amountIqd })
    } catch (error) {
      db.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تسجيل الدين' })
    }
  })

  router.post('/:id/charges', (req, res) => appendBalanceEvent(db, req, res, 'debt_added'))
  router.post('/:id/payments', (req, res) => appendBalanceEvent(db, req, res, 'payment'))
  return router
}

function appendBalanceEvent(
  db: DatabaseSync,
  req: Request,
  res: Response,
  eventType: 'debt_added' | 'payment',
): void {
  const debtorId = Number(req.params.id)
  const amountIqd = req.body.amountIqd
  const date = req.body.date
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : ''
  if (!Number.isSafeInteger(debtorId) || debtorId <= 0) { res.status(400).json({ error: 'رقم المدين غير صحيح' }); return }
  if (typeof amountIqd !== 'number' || !Number.isSafeInteger(amountIqd) || amountIqd <= 0) { res.status(400).json({ error: 'المبلغ يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي' }); return }
  if (!isIsoDate(date)) { res.status(400).json({ error: 'تاريخ الحركة غير صحيح' }); return }
  if (reason.length < 3 || reason.length > 300) { res.status(400).json({ error: 'السبب مطلوب ويجب ألا يتجاوز 300 حرف' }); return }

  db.exec('BEGIN IMMEDIATE')
  try {
    if (!db.prepare('SELECT id FROM debtors WHERE id = ?').get(debtorId)) throw new Error('المدين غير موجود')
    if (eventType === 'payment' && amountIqd > outstandingIqd(db, debtorId)) throw new Error('مبلغ التسديد أكبر من الدين المتبقي')
    const inserted = db.prepare('INSERT INTO debtor_events (debtor_id, event_type, amount_iqd, event_date, reason) VALUES (?, ?, ?, ?, ?)')
      .run(debtorId, eventType, amountIqd, date, reason)
    const eventId = Number(inserted.lastInsertRowid)
    writeAudit(db, debtorId, eventId, eventType === 'payment' ? 'debtor_payment_recorded' : 'debtor_charge_added', reason, { amountIqd })
    const balance = outstandingIqd(db, debtorId)
    db.exec('COMMIT')
    res.status(201).json({ eventId, outstandingIqd: balance })
  } catch (error) {
    db.exec('ROLLBACK')
    res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تسجيل حركة الدين' })
  }
}
