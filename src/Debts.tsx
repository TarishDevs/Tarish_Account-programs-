import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, Banknote, Plus, ReceiptText, Wallet, X } from 'lucide-react'
import { apiFetch } from './api-client'
import './Debts.css'

type DebtEvent = {
  id: number
  debtor_id: number
  event_type: 'debt_added' | 'payment'
  amount_iqd: number
  event_date: string
  reason: string
}
type Debtor = {
  id: number
  name: string
  debtor_type: 'driver' | 'customer' | 'other'
  phone: string
  note: string
  outstanding_iqd: number
  events: DebtEvent[]
}
type BalanceAction = { debtor: Debtor; type: 'charge' | 'payment' } | null
type DebtForm = { name: string; amount: string; description: string }

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date())
const money = (value: number) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} د.ع`
const personType: Record<Debtor['debtor_type'], string> = { driver: 'سائق', customer: 'عميل', other: 'أخرى' }
const dateLabel = (date: string) => date.split('-').reverse().join('/')

function emptyForm(): DebtForm {
  return { name: '', amount: '', description: '' }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(`/api/debts${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  const payload = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(payload.error || 'تعذر تنفيذ الطلب')
  return payload
}

export default function DebtsModule({ onBack }: { onBack: () => void }) {
  const [debtors, setDebtors] = useState<Debtor[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [form, setForm] = useState<DebtForm>(emptyForm)
  const [balanceAction, setBalanceAction] = useState<BalanceAction>(null)
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [reason, setReason] = useState('')

  const load = useCallback(async () => {
    try {
      setDebtors(await requestJson<Debtor[]>(''))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تحميل الديون')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  const totalOutstanding = useMemo(() => debtors.reduce((sum, debtor) => sum + debtor.outstanding_iqd, 0), [debtors])

  async function addDebtor(event: FormEvent) {
    event.preventDefault()
    const amountIqd = Number(form.amount)
    if (!Number.isSafeInteger(amountIqd) || amountIqd <= 0) {
      setNotice('أدخل مبلغًا صحيحًا موجبًا بالدينار العراقي')
      return
    }
    setBusy(true)
    try {
      await requestJson('', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name,
          debtorType: 'driver',
          note: form.description,
          amountIqd,
          date: today(),
          description: form.description,
        }),
      })
      setShowNew(false)
      setForm(emptyForm())
      setNotice('تم تسجيل الدين وحفظه في السجل')
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تسجيل الدين')
    } finally {
      setBusy(false)
    }
  }

  async function updateBalance(event: FormEvent) {
    event.preventDefault()
    if (!balanceAction) return
    const amountIqd = Number(amount)
    if (!Number.isSafeInteger(amountIqd) || amountIqd <= 0) {
      setNotice('أدخل مبلغًا صحيحًا موجبًا بالدينار العراقي')
      return
    }
    setBusy(true)
    try {
      const path = `/${balanceAction.debtor.id}/${balanceAction.type === 'payment' ? 'payments' : 'charges'}`
      await requestJson(path, {
        method: 'POST',
        body: JSON.stringify({ amountIqd, date, reason }),
      })
      setBalanceAction(null)
      setAmount('')
      setReason('')
      setNotice(balanceAction.type === 'payment' ? 'تم تسجيل التسديد وخصمه من الرصيد' : 'تمت إضافة مبلغ جديد إلى الدين')
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تحديث رصيد الدين')
    } finally {
      setBusy(false)
    }
  }

  return <main className="debts-page" dir="rtl">
    <header className="topbar">
      <div className="brand"><span className="brand-mark">T</span><div><strong>Tarish</strong><small>إدارة الديون</small></div></div>
      <button type="button" className="secondary debts-back" onClick={onBack}><ArrowLeft size={17} /> لوحة الحسابات</button>
    </header>

    <section className="debts-intro">
      <div><p className="eyebrow">حسابات مستقلة عن الموظفين</p><h1>الديون</h1><p className="muted">سجّل المبالغ المستحقة على السائقين والعملاء وغيرهم، ثم سجّل كل تسديد لخصمه من الرصيد.</p></div>
      <div className="debts-total"><span>إجمالي الديون المتبقية</span><strong>{money(totalOutstanding)}</strong></div>
    </section>

    <section className="debt-panel">
      <div className="debt-toolbar">
        <div><h2>الأشخاص والأرصدة</h2><p className="muted">لا يلزم تسجيل السائق أو الشخص كموظف.</p></div>
        <button type="button" className="primary" onClick={() => { setForm(emptyForm()); setShowNew(true) }}><Plus size={16} /> إضافة دين</button>
      </div>
      {notice && <div className="debts-notice" role="status">{notice}<button type="button" aria-label="إغلاق التنبيه" onClick={() => setNotice('')}><X size={15} /></button></div>}
      {loading ? <p className="debts-empty">جارٍ تحميل السجل…</p> : debtors.length ? <div className="debtor-list">
        {debtors.map((debtor) => <article className="debtor-card" key={debtor.id}>
          <div className="debtor-heading">
            <div><h3>{debtor.name}</h3><span>{personType[debtor.debtor_type]}{debtor.phone ? ` · ${debtor.phone}` : ''}</span>{debtor.note && <small>{debtor.note}</small>}</div>
            <div className="debtor-balance"><span>المتبقي</span><strong>{money(debtor.outstanding_iqd)}</strong></div>
          </div>
          <div className="debtor-actions">
            <button type="button" className="secondary" onClick={() => { setBalanceAction({ debtor, type: 'charge' }); setAmount(''); setDate(today()); setReason('') }}><Plus size={15} /> إضافة مبلغ</button>
            <button type="button" className="primary" disabled={debtor.outstanding_iqd <= 0} onClick={() => { setBalanceAction({ debtor, type: 'payment' }); setAmount(''); setDate(today()); setReason('') }}><Banknote size={15} /> تسجيل تسديد</button>
          </div>
          <details className="debtor-history">
            <summary><ReceiptText size={15} /> سجل الحركات ({debtor.events.length})</summary>
            {debtor.events.length ? <div className="debtor-event-list">{debtor.events.map((event) => <div className="debtor-event" key={event.id}>
              <span>{event.event_type === 'payment' ? 'تسديد' : 'إضافة دين'} · {dateLabel(event.event_date)} · {event.reason}</span>
              <strong className={event.event_type === 'payment' ? 'payment-event' : ''}>{event.event_type === 'payment' ? '−' : '+'}{money(event.amount_iqd)}</strong>
            </div>)}</div> : <p className="debts-empty">لا توجد حركات مسجلة.</p>}
          </details>
        </article>)}
      </div> : <div className="debts-empty">لا توجد ديون مسجلة. اضغط «إضافة دين» لبدء سجل مستقل.</div>}
    </section>

    {showNew && <div className="modal-backdrop"><form className="modal" onSubmit={(event) => void addDebtor(event)}>
      <div className="modal-heading"><div><p className="eyebrow">سجل مستقل</p><h2>إضافة دين</h2></div><button type="button" className="icon-button" onClick={() => setShowNew(false)}><X /></button></div>
      <label>اسم الشخص<input required maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
      <label>المبلغ المستحق (د.ع)<input required type="number" min="1" step="1" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label>
      <label>الوصف (اختياري)<textarea rows={3} maxLength={500} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="اكتب تفاصيل الدين أو سببه" /></label>
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setShowNew(false)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ الدين'}</button></div>
    </form></div>}

    {balanceAction && <div className="modal-backdrop"><form className="modal" onSubmit={(event) => void updateBalance(event)}>
      <div className="modal-heading"><div><p className="eyebrow">{balanceAction.debtor.name}</p><h2>{balanceAction.type === 'payment' ? 'تسجيل تسديد' : 'إضافة مبلغ للدين'}</h2></div><button type="button" className="icon-button" onClick={() => setBalanceAction(null)}><X /></button></div>
      <p className="debts-form-balance">الرصيد الحالي: <strong>{money(balanceAction.debtor.outstanding_iqd)}</strong></p>
      <label>المبلغ (د.ع)<input required type="number" min="1" max={balanceAction.type === 'payment' ? balanceAction.debtor.outstanding_iqd : undefined} step="1" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
      <label>التاريخ<input required type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
      <label>السبب<input required minLength={3} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setBalanceAction(null)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : balanceAction.type === 'payment' ? 'تسجيل وخصم التسديد' : 'إضافة المبلغ'}</button></div>
    </form></div>}
    <footer className="debts-footer"><Wallet size={15} /> سجل الديون محفوظ محليًا ضمن الملف المالي الحالي، وكل حركة سابقة تبقى محفوظة للتدقيق.</footer>
  </main>
}
