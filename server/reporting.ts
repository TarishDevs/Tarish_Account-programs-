export type ReportTransaction = {
  id: number
  amount: number
  amount_iqd?: number | null
  occurred_at: string
  direction: 'in' | 'out'
  category: string
  payment_method: string
  description: string
  reference: string
  merchant_name?: string | null
  status: 'active' | 'voided'
  void_reason?: string | null
  voided_at?: string | null
  cancelled_by?: string | null
}

export type ReportLine = ReportTransaction & {
  rowNumber: number
  readableReference: string
  typeLabel: string
  statusLabel: string
  dateLabel: string
  timeLabel: string
  balanceAfter: number
  cancellationReason: string
}

export function dateLabel(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
}

export function timeLabel(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(date)
  const hour = parts.find((part) => part.type === 'hour')?.value ?? '12'
  const minute = parts.find((part) => part.type === 'minute')?.value ?? '00'
  const period = parts.find((part) => part.type === 'dayPeriod')?.value.toLowerCase() === 'am' ? 'ص' : 'م'
  return `${hour}:${minute} ${period}`
}

export function validateCancellationReason(reason: unknown): string | null {
  return typeof reason === 'string' && reason.trim().length >= 3 ? null : 'سبب الإلغاء مطلوب ويجب ألا يقل عن 3 أحرف'
}

export function readableTransactions(rows: ReportTransaction[], openingBalance = 0): ReportLine[] {
  let balance = openingBalance
  return [...rows]
    .filter((row) => row.status === 'voided' || !row.reference.startsWith('REVERSAL:'))
    .sort((left, right) => left.occurred_at.localeCompare(right.occurred_at) || left.id - right.id)
    .map((row, index) => {
      const cancelled = row.status === 'voided'
      if (!cancelled) balance += row.direction === 'in' ? row.amount : -row.amount
      return {
        ...row,
        rowNumber: index + 1,
        readableReference: row.reference || `TR-${row.occurred_at.slice(0, 10).replaceAll('-', '')}-${String(index + 1).padStart(3, '0')}`,
        typeLabel: row.direction === 'in' ? 'داخل' : 'خارج',
        statusLabel: cancelled ? 'ملغاة' : 'نشطة',
        dateLabel: dateLabel(row.occurred_at),
        timeLabel: timeLabel(row.occurred_at),
        balanceAfter: balance,
        cancellationReason: cancelled ? (row.void_reason?.trim() || 'لم يُذكر سبب') : '',
      }
    })
}

export function summarizeTransactions(rows: ReportLine[], openingBalance = 0) {
  const active = rows.filter((row) => row.status === 'active')
  const cancelled = rows.filter((row) => row.status === 'voided')
  const totalIn = active.filter((row) => row.direction === 'in').reduce((sum, row) => sum + row.amount, 0)
  const totalOut = active.filter((row) => row.direction === 'out').reduce((sum, row) => sum + row.amount, 0)
  return {
    totalIn,
    totalOut,
    closingBalance: rows.at(-1)?.balanceAfter ?? openingBalance,
    activeCount: active.length,
    cancelledCount: cancelled.length,
    cancelledValue: cancelled.reduce((sum, row) => sum + row.amount, 0),
  }
}

export function rangeForPeriod(period: string, now = new Date(), from?: string, to?: string): { from: string; to: string } {
  if (period === 'custom') {
    if (!from || !to || from > to) throw new Error('اختر تاريخ بداية ونهاية صحيحين')
    return { from, to }
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  if (period === 'daily') return { from: today, to: today }
  if (period === 'weekly') {
    const date = new Date(`${today}T12:00:00+03:00`)
    const weekday = (date.getUTCDay() + 6) % 7
    date.setUTCDate(date.getUTCDate() - weekday)
    const start = date.toISOString().slice(0, 10)
    date.setUTCDate(date.getUTCDate() + 6)
    return { from: start, to: date.toISOString().slice(0, 10) }
  }
  if (period === 'monthly') {
    const [year, month] = today.split('-').map(Number)
    return { from: `${year}-${String(month).padStart(2, '0')}-01`, to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) }
  }
  throw new Error('نوع التقرير غير معروف')
}
