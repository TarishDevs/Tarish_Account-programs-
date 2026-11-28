import { useEffect, useState } from 'react'
import { ArrowRight, Banknote, Plus, RotateCcw, X } from 'lucide-react'
import { formatDateDmy, formatIqd, parseDateDmy } from './worker-format'
import './Adjustments.css'
import { apiFetch } from './api-client'

type Worker = { id: number; full_name: string; status: string }
type AdjustmentType = 'penalty' | 'bonus' | 'overtime' | 'commission' | 'allowance' | 'settlement'
type Adjustment = { id: number; worker_id: number; full_name: string; adjustment_date: string; applies_month: string; adjustment_type: AdjustmentType; amount_iqd: number; reason: string; details_json: string; reversed: number }
type AdvanceEvent = { id: number; event_type: 'issued' | 'payroll_installment' | 'repayment' | 'reversal'; amount_iqd: number; reason: string; transaction_id: number | null }
type Advance = { id: number; worker_id: number; full_name: string; issued_date: string; principal_iqd: number; starts_month: string; installment_count: number; reason: string; payment_method: string; outstanding_iqd: number; reversed: number; schedule: { installment_number: number; applies_month: string; amount_iqd: number }[]; events: AdvanceEvent[] }
type AdjustmentForm = { workerId: string; date: string; month: string; type: AdjustmentType; amountIqd: string; hours: string; rateIqd: string; orderCount: string; orderRateIqd: string; reason: string }

const workersApi = '/api/workers'
const payrollApi = '/api/payroll'
const todayIso = () => new Date().toISOString().slice(0, 10)
const todayDmy = () => formatDateDmy(todayIso())
const types: { value: AdjustmentType; label: string }[] = [{ value: 'penalty', label: 'خصم' }, { value: 'bonus', label: 'مكافأة' }, { value: 'overtime', label: 'ساعات إضافية' }, { value: 'commission', label: 'عمولة' }, { value: 'allowance', label: 'بدل' }, { value: 'settlement', label: 'تسوية' }]
const typeLabels: Record<AdjustmentType, string> = Object.fromEntries(types.map((type) => [type.value, type.label])) as Record<AdjustmentType, string>
const eventLabels: Record<AdvanceEvent['event_type'], string> = { issued: 'صرف سلفة', payroll_installment: 'قسط راتب', repayment: 'سداد', reversal: 'قيد عكسي' }
const newAdjustment = (): AdjustmentForm => ({ workerId: '', date: todayDmy(), month: todayIso().slice(0, 7), type: 'bonus', amountIqd: '', hours: '', rateIqd: '', orderCount: '', orderRateIqd: '', reason: '' })

function hoursToMilli(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(value.trim())
  if (!match) return null
  const fraction = (match[2] || '').padEnd(3, '0')
  const milli = Number(match[1]) * 1000 + Number(fraction || 0)
  return Number.isSafeInteger(milli) && milli > 0 ? milli : null
}

export default function AdjustmentsModule({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<'adjustments' | 'advances'>('adjustments')
  const [month, setMonth] = useState(todayIso().slice(0, 7))
  const [workers, setWorkers] = useState<Worker[]>([])
  const [adjustments, setAdjustments] = useState<Adjustment[]>([])
  const [advances, setAdvances] = useState<Advance[]>([])
  const [form, setForm] = useState<AdjustmentForm>(newAdjustment())
  const [showAdjustment, setShowAdjustment] = useState(false)
  const [advanceWorker, setAdvanceWorker] = useState('')
  const [advanceAmount, setAdvanceAmount] = useState('')
  const [advanceDate, setAdvanceDate] = useState(todayDmy())
  const [advanceMonth, setAdvanceMonth] = useState(todayIso().slice(0, 7))
  const [advanceCount, setAdvanceCount] = useState('4')
  const [advanceReason, setAdvanceReason] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('نقدي')
  const [showAdvance, setShowAdvance] = useState(false)
  const [repayment, setRepayment] = useState<{ advance: Advance; amount: string; date: string; reason: string } | null>(null)
  const [reverseTarget, setReverseTarget] = useState<{ kind: 'adjustment'; id: number; name: string } | { kind: 'advance'; advanceId: number; eventId: number; name: string } | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  async function loadAdjustments() {
    const response = await apiFetch(`${payrollApi}/adjustments?month=${month}`)
    if (!response.ok) throw new Error('تعذر تحميل التسويات')
    setAdjustments(await response.json() as Adjustment[])
  }
  async function loadAdvances() {
    const response = await apiFetch(`${payrollApi}/advances`)
    if (!response.ok) throw new Error('تعذر تحميل السلف')
    setAdvances(await response.json() as Advance[])
  }
  useEffect(() => {
    const controller = new AbortController()
    apiFetch(`${workersApi}?status=active`, { signal: controller.signal })
      .then((response) => { if (!response.ok) throw new Error('تعذر تحميل قائمة الموظفين'); return response.json() as Promise<Worker[]> })
      .then(setWorkers)
      .catch((error: unknown) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setNotice(error instanceof Error ? error.message : 'تعذر تحميل الموظفين') })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (tab !== 'adjustments') return
    const controller = new AbortController()
    apiFetch(`${payrollApi}/adjustments?month=${month}`, { signal: controller.signal })
      .then((response) => { if (!response.ok) throw new Error('تعذر تحميل التسويات'); return response.json() as Promise<Adjustment[]> })
      .then(setAdjustments)
      .catch((error: unknown) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setNotice(error instanceof Error ? error.message : 'تعذر تحميل التسويات') })
    return () => controller.abort()
  }, [month, tab])
  useEffect(() => {
    if (tab !== 'advances') return
    const controller = new AbortController()
    apiFetch(`${payrollApi}/advances`, { signal: controller.signal })
      .then((response) => { if (!response.ok) throw new Error('تعذر تحميل السلف'); return response.json() as Promise<Advance[]> })
      .then(setAdvances)
      .catch((error: unknown) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setNotice(error instanceof Error ? error.message : 'تعذر تحميل السلف') })
    return () => controller.abort()
  }, [tab])

  async function saveAdjustment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const date = parseDateDmy(form.date)
    const workerId = Number(form.workerId)
    if (!date || !Number.isSafeInteger(workerId)) { setNotice('اختر موظفًا وأدخل تاريخًا بصيغة يوم/شهر/سنة'); return }
    const body: Record<string, unknown> = { workerId, adjustmentDate: date, appliesMonth: form.month, adjustmentType: form.type, reason: form.reason }
    if (form.type === 'overtime') {
      const hoursMilli = hoursToMilli(form.hours)
      const hourlyRateIqd = Number(form.rateIqd)
      if (!hoursMilli || !Number.isSafeInteger(hourlyRateIqd) || hourlyRateIqd <= 0) { setNotice('أدخل ساعات وسعر ساعة صحيحين'); return }
      body.hoursMilli = hoursMilli; body.hourlyRateIqd = hourlyRateIqd
    } else if (form.type === 'commission') {
      const orderCount = Number(form.orderCount)
      const commissionPerOrderIqd = Number(form.orderRateIqd)
      if (!Number.isSafeInteger(orderCount) || orderCount <= 0 || !Number.isSafeInteger(commissionPerOrderIqd) || commissionPerOrderIqd <= 0) { setNotice('أدخل عدد طلبات وعمولة صحيحة') ; return }
      body.orderCount = orderCount; body.commissionPerOrderIqd = commissionPerOrderIqd
    } else {
      const amountIqd = Number(form.amountIqd)
      if (!Number.isSafeInteger(amountIqd) || amountIqd <= 0) { setNotice('أدخل مبلغًا صحيحًا موجبًا بالدينار العراقي'); return }
      body.amountIqd = amountIqd
    }
    setBusy(true)
    try {
      const response = await apiFetch(`${payrollApi}/adjustments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ التسوية')
      setShowAdjustment(false); setForm(newAdjustment()); setNotice('تم حفظ التسوية وتسجيلها في سجل التدقيق'); await loadAdjustments()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'تعذر حفظ التسوية') }
    finally { setBusy(false) }
  }

  async function issueAdvance(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const issuedDate = parseDateDmy(advanceDate)
    const amountIqd = Number(advanceAmount)
    const workerId = Number(advanceWorker)
    const installmentCount = Number(advanceCount)
    if (!issuedDate || !Number.isSafeInteger(workerId) || !Number.isSafeInteger(amountIqd) || amountIqd <= 0 || !Number.isSafeInteger(installmentCount)) { setNotice('تحقق من بيانات السلفة والمبلغ والتاريخ'); return }
    setBusy(true)
    try {
      const response = await apiFetch(`${payrollApi}/advances`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workerId, issuedDate, amountIqd, startsMonth: advanceMonth, installmentCount, reason: advanceReason, paymentMethod }) })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر صرف السلفة')
      setShowAdvance(false); setAdvanceAmount(''); setAdvanceReason(''); setNotice('تم صرف السلفة وتسجيل قيد خروج نقدي وجدول الأقساط'); await loadAdvances()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'تعذر صرف السلفة') }
    finally { setBusy(false) }
  }

  async function repayAdvance(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!repayment) return
    const date = parseDateDmy(repayment.date)
    const amountIqd = Number(repayment.amount)
    if (!date || !Number.isSafeInteger(amountIqd) || amountIqd <= 0) { setNotice('أدخل مبلغ وتاريخ سداد صحيحين'); return }
    const response = await apiFetch(`${payrollApi}/advances/${repayment.advance.id}/repay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amountIqd, date, paymentMethod, reason: repayment.reason }) })
    const result = await response.json() as { error?: string }
    if (!response.ok) { setNotice(result.error || 'تعذر تسجيل السداد'); return }
    setRepayment(null); setNotice('تم تسجيل السداد كحركة داخلة وتحديث رصيد السلفة'); await loadAdvances()
  }

  async function confirmReverse(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!reverseTarget || reverseReason.trim().length < 3) { setNotice('سبب العكس مطلوب ويجب ألا يقل عن 3 أحرف'); return }
    const url = reverseTarget.kind === 'adjustment' ? `${payrollApi}/adjustments/${reverseTarget.id}/reverse` : `${payrollApi}/advances/${reverseTarget.advanceId}/events/${reverseTarget.eventId}/reverse`
    const response = await apiFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: reverseReason }) })
    const result = await response.json() as { error?: string }
    if (!response.ok) { setNotice(result.error || 'تعذر عكس الحركة'); return }
    setReverseTarget(null); setReverseReason(''); setNotice('تم إنشاء قيد عكسي مع حفظ السبب')
    if (reverseTarget.kind === 'adjustment') await loadAdjustments(); else await loadAdvances()
  }

  const outstanding = advances.reduce((sum, advance) => sum + advance.outstanding_iqd, 0)
  return <main className="adjustments-page" dir="rtl">
    <header className="topbar"><div className="brand"><span className="brand-mark">T</span><div><strong>Tarish</strong><small>التسويات والسلف</small></div></div><button type="button" className="secondary adjustments-back" onClick={onBack}><ArrowRight size={17} /> لوحة الحسابات</button></header>
    <section className="adjustments-intro"><div><p className="eyebrow">الموظفون والرواتب · المرحلة 3</p><h1>التسويات والسلف</h1><p className="muted">كل إضافة وخصم بسبب مسجل، وكل سلفة مرتبطة بحركة صندوق وجدول سداد.</p></div>{tab === 'advances' && <div className="advance-total"><span>إجمالي السلف القائمة</span><strong>{formatIqd(outstanding)}</strong></div>}</section>
    <div className="payroll-tabs"><button type="button" className={tab === 'adjustments' ? 'selected' : ''} onClick={() => setTab('adjustments')}>التسويات الشهرية</button><button type="button" className={tab === 'advances' ? 'selected' : ''} onClick={() => setTab('advances')}>سلف الرواتب</button></div>
    {tab === 'adjustments' ? <section className="adjustment-panel"><div className="adjustment-toolbar"><label>شهر التطبيق<input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label><button type="button" className="primary" onClick={() => { setForm(newAdjustment()); setShowAdjustment(true) }}><Plus size={16} /> تسوية جديدة</button></div><div className="table-wrap"><table><thead><tr><th>الموظف</th><th>التاريخ</th><th>النوع</th><th>المبلغ</th><th>السبب</th><th>الحالة</th><th></th></tr></thead><tbody>{adjustments.length ? adjustments.map((item) => <tr key={item.id} className={item.reversed ? 'adjustment-reversed' : ''}><td>{item.full_name}</td><td>{formatDateDmy(item.adjustment_date)}</td><td>{typeLabels[item.adjustment_type]}</td><td className="worker-money">{formatIqd(item.amount_iqd)}</td><td>{item.reason}</td><td>{item.reversed ? 'معكوسة' : 'نشطة'}</td><td>{!item.reversed && <button type="button" className="icon-button" title="عكس التسوية" aria-label="عكس التسوية" onClick={() => { setReverseTarget({ kind: 'adjustment', id: item.id, name: item.full_name }); setReverseReason('') }}><RotateCcw size={15} /></button>}</td></tr>) : <tr><td colSpan={7} className="empty">لا توجد تسويات في هذا الشهر</td></tr>}</tbody></table></div></section> : <section className="adjustment-panel"><div className="adjustment-toolbar"><p className="muted">أقساط مجدولة تُخصم من الرواتب في المسير الشهري.</p><button type="button" className="primary" onClick={() => setShowAdvance(true)}><Banknote size={17} /> صرف سلفة</button></div><div className="advance-list">{advances.length ? advances.map((advance) => <article className="advance-item" key={advance.id}><div className="advance-heading"><div><strong>{advance.full_name}</strong><small>تاريخ الصرف {formatDateDmy(advance.issued_date)} · {advance.reason}</small></div><div className="advance-balance"><span>المتبقي</span><b>{formatIqd(advance.outstanding_iqd)}</b></div></div><div className="advance-schedule">{advance.schedule.map((item) => <span key={item.installment_number} className={item.applies_month < month ? 'past-installment' : ''}>{item.applies_month.split('-').reverse().join('/')} · {formatIqd(item.amount_iqd)}</span>)}</div><div className="advance-actions">{advance.outstanding_iqd > 0 && <button type="button" className="secondary" onClick={() => setRepayment({ advance, amount: String(advance.outstanding_iqd), date: todayDmy(), reason: '' })}>تسجيل سداد</button>}{advance.events.filter((item) => ['issued', 'repayment'].includes(item.event_type)).map((item) => <button type="button" className="icon-button" key={item.id} title={`عكس ${eventLabels[item.event_type]}`} aria-label={`عكس ${eventLabels[item.event_type]}`} onClick={() => { setReverseTarget({ kind: 'advance', advanceId: advance.id, eventId: item.id, name: advance.full_name }); setReverseReason('') }}><RotateCcw size={15} /></button>)}</div></article>) : <div className="empty">لا توجد سلف مسجلة</div>}</div></section>}
    {notice && <div className="notice">{notice}<button type="button" onClick={() => setNotice('')}><X size={15} /></button></div>}
    {showAdjustment && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={saveAdjustment}><div className="modal-heading"><div><p className="eyebrow">إضافة إلى مسير الشهر</p><h2>تسوية جديدة</h2></div><button type="button" className="icon-button" onClick={() => setShowAdjustment(false)}><X /></button></div><label>الموظف<select required value={form.workerId} onChange={(event) => setForm({ ...form, workerId: event.target.value })}><option value="">اختر موظفًا</option>{workers.map((worker) => <option key={worker.id} value={worker.id}>{worker.full_name}</option>)}</select></label><div className="adjustment-form-grid"><label>نوع التسوية<select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value as AdjustmentType })}>{types.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label><label>التاريخ (يوم/شهر/سنة)<input required placeholder="01/10/2026" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></label><label>شهر التطبيق<input required type="month" value={form.month} onChange={(event) => setForm({ ...form, month: event.target.value })} /></label>{form.type === 'overtime' ? <><label>الساعات (حتى 3 منازل)<input required inputMode="decimal" value={form.hours} onChange={(event) => setForm({ ...form, hours: event.target.value })} placeholder="1.5" /></label><label>سعر الساعة (د.ع)<input required type="number" min="1" step="1" value={form.rateIqd} onChange={(event) => setForm({ ...form, rateIqd: event.target.value })} /></label></> : form.type === 'commission' ? <><label>عدد الطلبات<input required type="number" min="1" step="1" value={form.orderCount} onChange={(event) => setForm({ ...form, orderCount: event.target.value })} /></label><label>عمولة الطلب (د.ع)<input required type="number" min="1" step="1" value={form.orderRateIqd} onChange={(event) => setForm({ ...form, orderRateIqd: event.target.value })} /></label></> : <label>المبلغ (د.ع)<input required type="number" min="1" step="1" value={form.amountIqd} onChange={(event) => setForm({ ...form, amountIqd: event.target.value })} /></label>}<label className="wide">السبب<input required minLength={3} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></label></div><div className="modal-actions"><button type="button" className="secondary" onClick={() => setShowAdjustment(false)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ التسوية'}</button></div></form></div>}
    {showAdvance && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={issueAdvance}><div className="modal-heading"><div><p className="eyebrow">قيد صرف فوري</p><h2>سلفة على الراتب</h2></div><button type="button" className="icon-button" onClick={() => setShowAdvance(false)}><X /></button></div><label>الموظف<select required value={advanceWorker} onChange={(event) => setAdvanceWorker(event.target.value)}><option value="">اختر موظفًا</option>{workers.map((worker) => <option key={worker.id} value={worker.id}>{worker.full_name}</option>)}</select></label><label>المبلغ (د.ع)<input required type="number" min="1" step="1" value={advanceAmount} onChange={(event) => setAdvanceAmount(event.target.value)} /></label><div className="adjustment-form-grid"><label>تاريخ الصرف<input required placeholder="يوم/شهر/سنة" value={advanceDate} onChange={(event) => setAdvanceDate(event.target.value)} /></label><label>بدء الأقساط<input required type="month" value={advanceMonth} onChange={(event) => setAdvanceMonth(event.target.value)} /></label><label>عدد أشهر التقسيط<input required type="number" min="1" max="24" step="1" value={advanceCount} onChange={(event) => setAdvanceCount(event.target.value)} /></label><label>طريقة الصرف<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option>نقدي</option><option>زين كاش</option><option>تحويل مصرفي</option><option>بطاقة</option></select></label></div><label>السبب<input required minLength={3} value={advanceReason} onChange={(event) => setAdvanceReason(event.target.value)} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setShowAdvance(false)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>{busy ? 'جارٍ التسجيل…' : 'صرف السلفة'}</button></div></form></div>}
    {repayment && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={repayAdvance}><div className="modal-heading"><div><p className="eyebrow">{repayment.advance.full_name}</p><h2>تسجيل سداد سلفة</h2></div><button type="button" className="icon-button" onClick={() => setRepayment(null)}><X /></button></div><label>المبلغ (د.ع)<input required type="number" min="1" max={repayment.advance.outstanding_iqd} step="1" value={repayment.amount} onChange={(event) => setRepayment({ ...repayment, amount: event.target.value })} /></label><label>تاريخ السداد<input required placeholder="يوم/شهر/سنة" value={repayment.date} onChange={(event) => setRepayment({ ...repayment, date: event.target.value })} /></label><label>طريقة السداد<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option>نقدي</option><option>زين كاش</option><option>تحويل مصرفي</option><option>بطاقة</option></select></label><label>سبب السداد<input required minLength={3} value={repayment.reason} onChange={(event) => setRepayment({ ...repayment, reason: event.target.value })} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setRepayment(null)}>إلغاء</button><button type="submit" className="primary">تسجيل السداد</button></div></form></div>}
    {reverseTarget && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={confirmReverse}><div className="modal-heading"><div><p className="eyebrow">{reverseTarget.name}</p><h2>عكس الحركة</h2></div><button type="button" className="icon-button" onClick={() => setReverseTarget(null)}><X /></button></div><p className="muted">سيُنشأ قيد عكسي؛ السجل الأصلي لن يُحذف.</p><label>سبب العكس<input required minLength={3} value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setReverseTarget(null)}>إلغاء</button><button type="submit" className="primary">تأكيد العكس</button></div></form></div>}
  </main>
}
