import { useEffect, useState } from 'react'
import { ArrowRight, CheckCheck, LockKeyhole, RotateCcw, X } from 'lucide-react'
import { formatDateDmy, formatIqd, parseDateDmy } from './worker-format'
import { createPayslipsHtml } from './payroll-pdf'
import './Payroll.css'
import { apiFetch } from './api-client'

type PayrollStatus = 'draft' | 'approved' | 'partially_paid' | 'paid' | 'closed'
type PayrollWorker = {
  id: number
  worker_id: number
  worker_name: string
  job_title: string
  hire_date: string
  end_date: string | null
  salary_period_start: string | null
  salary_period_end: string | null
  active_days: number
  month_days: number
  base_salary_iqd: number
  prorated_base_iqd: number
  additions_iqd: number
  absence_deductions_iqd: number
  other_deductions_iqd: number
  advance_installments_iqd: number
  prior_balance_iqd: number
  net_salary_iqd: number
  due_total_iqd: number
  paid_iqd: number
  remaining_iqd: number
  status: PayrollStatus
}
type PayrollPayment = { id: number; worker_id: number; worker_name: string; amount_iqd: number; payment_method: string; payment_date: string; reason: string; transaction_id: number; reversed: number }
type PayrollRun = { run: { id: number; month: string; status: PayrollStatus; approved_at: string | null; closed_at: string | null; close_reason: string | null }; workers: PayrollWorker[]; totals: { dueIqd: number; paidIqd: number; remainingIqd: number }; payments: PayrollPayment[] }
type PaymentTarget = { workerId: number | null; workerName: string; maxAmount: number }

const api = '/api/payroll'
const statusLabels: Record<PayrollStatus, string> = { draft: 'مسودة', approved: 'معتمد', partially_paid: 'مدفوع جزئيًا', paid: 'مدفوع', closed: 'مغلق' }
const methods = ['نقدي', 'زين كاش', 'تحويل مصرفي']
const currentMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit' }).format(new Date())
const todayDmy = () => formatDateDmy(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()))

export default function PayrollModule({ onBack }: { onBack: () => void }) {
  const [month, setMonth] = useState(currentMonth())
  const [data, setData] = useState<PayrollRun | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [paymentTarget, setPaymentTarget] = useState<PaymentTarget | null>(null)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(todayDmy())
  const [paymentMethod, setPaymentMethod] = useState('نقدي')
  const [paymentReason, setPaymentReason] = useState('صرف راتب')
  const [payAllConfirm, setPayAllConfirm] = useState(false)
  const [closeMonthOpen, setCloseMonthOpen] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const [reopenReason, setReopenReason] = useState('')
  const [reopenOpen, setReopenOpen] = useState(false)
  const [reversePayment, setReversePayment] = useState<PayrollPayment | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [slipWorkerId, setSlipWorkerId] = useState('all')
  const [reportBusy, setReportBusy] = useState(false)
  const [savedReport, setSavedReport] = useState<{ path: string; folder: string } | null>(null)

  async function load() {
    const response = await apiFetch(`${api}/run?month=${month}`)
    const result = await response.json() as PayrollRun & { error?: string }
    if (!response.ok) throw new Error(result.error || 'تعذر تحميل مسير الرواتب')
    setData(result)
  }
  useEffect(() => {
    const controller = new AbortController()
    apiFetch(`${api}/run?month=${month}`, { signal: controller.signal })
      .then(async (response) => { const result = await response.json() as PayrollRun & { error?: string }; if (!response.ok) throw new Error(result.error || 'تعذر تحميل مسير الرواتب'); return result })
      .then(setData)
      .catch((error: unknown) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setNotice(error instanceof Error ? error.message : 'تعذر تحميل مسير الرواتب') })
    return () => controller.abort()
  }, [month])

  async function request(path: string, body: unknown, successMessage: string) {
    setBusy(true)
    try {
      const response = await apiFetch(`${api}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const result = await response.json() as { error?: string; lowDrawerWarning?: boolean; drawerBalanceIqd?: number }
      if (!response.ok) throw new Error(result.error || 'تعذر تنفيذ العملية')
      setNotice(result.lowDrawerWarning ? `تنبيه: رصيد الصندوق ${formatIqd(result.drawerBalanceIqd ?? 0)} أقل من مبلغ الصرف.` : successMessage)
      await load()
      return result
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تنفيذ العملية')
      return null
    } finally { setBusy(false) }
  }

  async function approveRun() {
    if (!data || !window.confirm(`اعتماد كشف رواتب ${data.run.month.split('-').reverse().join('/')}؟ سيُقفل احتساب الرواتب والسلف لهذا الشهر.`)) return
    await request('/run/approve', { month }, 'تم اعتماد مسير الرواتب')
  }
  async function pay(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!paymentTarget) return
    const paymentDateIso = parseDateDmy(paymentDate)
    const amountIqd = Number(paymentAmount)
    if (!paymentDateIso || !Number.isSafeInteger(amountIqd) || amountIqd <= 0) { setNotice('أدخل مبلغًا صحيحًا وتاريخًا بصيغة يوم/شهر/سنة'); return }
    const result = await request('/run/pay', { month, workerId: paymentTarget.workerId, amountIqd, paymentMethod, paymentDate: paymentDateIso, reason: paymentReason }, 'تم تسجيل دفعة الراتب')
    if (result) setPaymentTarget(null)
  }
  async function payAll(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const paymentDateIso = parseDateDmy(paymentDate)
    if (!paymentDateIso || paymentReason.trim().length < 3) { setNotice('أدخل تاريخ دفع صحيحًا وسببًا من 3 أحرف على الأقل'); return }
    const result = await request('/run/pay-all', { month, paymentMethod, paymentDate: paymentDateIso, reason: paymentReason }, 'تم دفع رواتب الموظفين المتبقية')
    if (result) setPayAllConfirm(false)
  }
  async function closeMonth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const remaining = data?.totals.remainingIqd ?? 0
    if (remaining > 0 && closeReason.trim().length < 3) { setNotice('سبب تجاوز الرواتب غير المدفوعة مطلوب'); return }
    const result = await request('/run/close', { month, overrideReason: closeReason }, 'تم إغلاق الشهر وإنشاء مسودة الشهر التالي')
    if (result) { setCloseMonthOpen(false); setCloseReason('') }
  }
  async function reopenMonth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = await request('/run/reopen', { month, reason: reopenReason }, 'تمت إعادة فتح المسير بسبب مسجل')
    if (result) { setReopenOpen(false); setReopenReason('') }
  }
  async function reverse(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!reversePayment) return
    const result = await request(`/payments/${reversePayment.id}/reverse`, { reason: reverseReason }, 'تم عكس دفعة الراتب وإعادة المستحق')
    if (result) { setReversePayment(null); setReverseReason('') }
  }

  async function exportPayroll(kind: 'excel' | 'payslip') {
    setReportBusy(true)
    try {
      if (kind === 'excel') {
        const response = await apiFetch(`${api}/reports/monthly.xlsx?month=${month}`)
        const result = response.ok ? null : await response.json() as { error?: string }
        if (!response.ok) throw new Error(result?.error || 'تعذر إنشاء كشف الرواتب')
        const bytes = Array.from(new Uint8Array(await response.arrayBuffer()))
        const saved = await window.tarishDesktop.saveExcel({ filename: `Tarish_Payroll_${month}.xlsx`, bytes })
        if (saved.cancelled || !saved.path || !saved.folder) { setNotice('تم إلغاء حفظ الملف'); return }
        setSavedReport({ path: saved.path, folder: saved.folder }); setNotice('تم حفظ كشف الرواتب بصيغة Excel')
      } else {
        const response = await apiFetch(`${api}/reports/monthly-data?month=${month}`)
        const report = await response.json() as Parameters<typeof createPayslipsHtml>[0] & { error?: string }
        if (!response.ok) throw new Error(report.error || 'تعذر إعداد قسائم الرواتب')
        const workerId = slipWorkerId === 'all' ? undefined : Number(slipWorkerId)
        const filename = workerId == null ? `Tarish_Payslips_${month}.pdf` : `Tarish_Payslip_${month}_${report.workers.find((worker) => worker.worker_id === workerId)?.worker_name || workerId}.pdf`
        const saved = await window.tarishDesktop.savePdf({ filename, html: createPayslipsHtml(report, workerId), generatedAt: report.generatedAt })
        if (saved.cancelled || !saved.path || !saved.folder) { setNotice('تم إلغاء حفظ الملف'); return }
        setSavedReport({ path: saved.path, folder: saved.folder }); setNotice('تم حفظ قسيمة الراتب بصيغة PDF')
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر إنشاء التقرير')
    } finally { setReportBusy(false) }
  }

  const run = data?.run
  const editable = run?.status === 'draft'
  const payable = run && ['approved', 'partially_paid'].includes(run.status)
  const openBalance = data?.totals.remainingIqd ?? 0
  return <main className="payroll-page" dir="rtl">
    <header className="topbar"><div className="brand"><span className="brand-mark">T</span><div><strong>Tarish</strong><small>مسير الرواتب</small></div></div><button type="button" className="secondary" onClick={onBack}><ArrowRight size={17} /> الموظفون والرواتب</button></header>
    <section className="payroll-intro"><div><p className="eyebrow">المرحلة 4 · إدارة الرواتب</p><h1>كشف رواتب شهر {month.split('-').reverse().join('/')}</h1><p className="muted">المعادلة: الأساسي بعد التناسب + الإضافات − الغياب − الخصومات − أقساط السلف. صافي الراتب لا يقل عن صفر.</p></div><label>الشهر<input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label></section>
    {data && <><section className="payroll-summary"><article><span>إجمالي المستحق</span><strong>{formatIqd(data.totals.dueIqd)}</strong></article><article><span>المدفوع</span><strong>{formatIqd(data.totals.paidIqd)}</strong></article><article className="payroll-remaining"><span>المتبقي</span><strong>{formatIqd(data.totals.remainingIqd)}</strong></article><article><span>الحالة</span><strong><i className={`payroll-status ${run?.status}`}>{statusLabels[run?.status ?? 'draft']}</i></strong></article></section>
      <section className="payroll-panel"><div className="payroll-toolbar"><div><h2>الموظفون</h2><p className="muted">كل المبالغ محفوظة بالدينار الصحيح، مع فصل الرصيد السابق عن صافي الشهر.</p></div><div className="payroll-actions"><button type="button" className="secondary" disabled={reportBusy} onClick={() => exportPayroll('excel')}>كشف Excel</button><select aria-label="اختيار قسيمة الموظف" value={slipWorkerId} onChange={(event) => setSlipWorkerId(event.target.value)}><option value="all">كل الموظفين</option>{data.workers.map((worker) => <option key={worker.worker_id} value={worker.worker_id}>{worker.worker_name}</option>)}</select><button type="button" className="secondary" disabled={reportBusy} onClick={() => exportPayroll('payslip')}>{slipWorkerId === 'all' ? 'قسائم PDF للجميع' : 'قسيمة PDF'}</button>{editable && <button type="button" className="primary" disabled={busy || data.workers.length === 0} onClick={approveRun}><CheckCheck size={16} /> مراجعة واعتماد</button>}{payable && <button type="button" className="primary" disabled={busy || openBalance <= 0} onClick={() => { setPaymentReason('صرف راتب'); setPaymentDate(todayDmy()); setPayAllConfirm(true) }}>دفع الكل</button>}{run?.status === 'closed' ? <button type="button" className="secondary" onClick={() => setReopenOpen(true)}>إعادة فتح بسبب</button> : run?.status !== 'draft' && <button type="button" className="secondary" onClick={() => setCloseMonthOpen(true)}><LockKeyhole size={15} /> إغلاق الشهر</button>}</div></div><div className="payroll-table"><table><thead><tr><th>الموظف</th><th>الأساسي</th><th>أيام الدوام</th><th>الإضافات</th><th>خصم الغياب</th><th>خصومات أخرى</th><th>أقساط السلف</th><th>صافي الشهر</th><th>رصيد سابق</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th><th></th></tr></thead><tbody>{data.workers.length ? data.workers.map((worker) => <tr key={worker.worker_id}><td><strong>{worker.worker_name}</strong><small>{worker.job_title}</small></td><td className="worker-money">{formatIqd(worker.prorated_base_iqd)}{worker.active_days !== worker.month_days && <small className="proration-hint">{worker.active_days}/{worker.month_days} يوم · من {worker.salary_period_start ? formatDateDmy(worker.salary_period_start) : '—'} إلى {worker.salary_period_end ? formatDateDmy(worker.salary_period_end) : '—'}</small>}</td><td>{worker.active_days}/{worker.month_days}</td><td className="worker-money">{formatIqd(worker.additions_iqd)}</td><td className="deduction-money">{formatIqd(worker.absence_deductions_iqd)}</td><td className="deduction-money">{formatIqd(worker.other_deductions_iqd)}</td><td className="deduction-money">{formatIqd(worker.advance_installments_iqd)}</td><td className="worker-money">{formatIqd(worker.net_salary_iqd)}</td><td className="worker-money">{formatIqd(worker.prior_balance_iqd)}</td><td className="worker-money">{formatIqd(worker.paid_iqd)}</td><td className="worker-money">{formatIqd(worker.remaining_iqd)}</td><td><i className={`payroll-status ${editable ? 'draft' : worker.status}`}>{editable ? 'مسودة' : statusLabels[worker.status]}</i></td><td>{payable && worker.remaining_iqd > 0 && <button type="button" className="secondary" onClick={() => { setPaymentTarget({ workerId: worker.worker_id, workerName: worker.worker_name, maxAmount: worker.remaining_iqd }); setPaymentAmount(String(worker.remaining_iqd)); setPaymentReason('صرف راتب'); setPaymentDate(todayDmy()) }}>دفع</button>}</td></tr>) : <tr><td colSpan={13} className="empty">لا يوجد موظفون مؤهلون لهذا الشهر</td></tr>}</tbody><tfoot><tr><th>الإجمالي</th><th>—</th><th>—</th><th>{formatIqd(data.workers.reduce((sum, line) => sum + line.additions_iqd, 0))}</th><th>{formatIqd(data.workers.reduce((sum, line) => sum + line.absence_deductions_iqd, 0))}</th><th>{formatIqd(data.workers.reduce((sum, line) => sum + line.other_deductions_iqd, 0))}</th><th>{formatIqd(data.workers.reduce((sum, line) => sum + line.advance_installments_iqd, 0))}</th><th>{formatIqd(data.workers.reduce((sum, line) => sum + line.net_salary_iqd, 0))}</th><th>{formatIqd(data.workers.reduce((sum, line) => sum + line.prior_balance_iqd, 0))}</th><th>{formatIqd(data.totals.paidIqd)}</th><th>{formatIqd(data.totals.remainingIqd)}</th><th colSpan={2}></th></tr></tfoot></table></div></section>
      <section className="payroll-panel payment-history"><div className="payroll-toolbar"><div><h2>دفعات هذا الشهر</h2><p className="muted">كل دفعة مرتبطة بقيد خروج من الصندوق.</p></div></div><div className="payroll-table"><table><thead><tr><th>الموظف</th><th>التاريخ</th><th>المبلغ</th><th>الطريقة</th><th>السبب</th><th>الحالة</th><th></th></tr></thead><tbody>{data.payments.length ? data.payments.map((payment) => <tr key={payment.id} className={payment.reversed ? 'payment-reversed' : ''}><td>{payment.worker_name}</td><td>{formatDateDmy(payment.payment_date)}</td><td className="worker-money">{formatIqd(payment.amount_iqd)}</td><td>{payment.payment_method}</td><td>{payment.reason}</td><td>{payment.reversed ? 'معكوسة' : 'نشطة'}</td><td>{!payment.reversed && run?.status !== 'closed' && <button type="button" className="icon-button" title="عكس الدفعة" aria-label="عكس الدفعة" onClick={() => { setReversePayment(payment); setReverseReason('') }}><RotateCcw size={15} /></button>}</td></tr>) : <tr><td colSpan={7} className="empty">لا توجد دفعات مسجلة</td></tr>}</tbody></table></div></section>
    </>}
    {notice && <div className="notice">{notice}{savedReport && <><button type="button" onClick={() => window.tarishDesktop.openFile(savedReport.path)}>فتح الملف</button><button type="button" onClick={() => window.tarishDesktop.openFolder(savedReport.folder)}>فتح المجلد</button></>}<button type="button" onClick={() => setNotice('')}><X size={15} /></button></div>}
    {paymentTarget && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={pay}><div className="modal-heading"><div><p className="eyebrow">{paymentTarget.workerId ? paymentTarget.workerName : `دفع جماعي · ${month}`}</p><h2>دفع الراتب</h2></div><button type="button" className="icon-button" onClick={() => setPaymentTarget(null)}><X /></button></div><label>المبلغ (د.ع)<input autoFocus required type="number" min="1" max={paymentTarget.maxAmount} step="1" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} /></label><label>تاريخ الدفع<input required placeholder="يوم/شهر/سنة" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} /></label><label>طريقة الدفع<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>{methods.map((method) => <option key={method}>{method}</option>)}</select></label><label>السبب<input required minLength={3} value={paymentReason} onChange={(event) => setPaymentReason(event.target.value)} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setPaymentTarget(null)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>تأكيد الدفع</button></div></form></div>}
    {payAllConfirm && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={payAll}><div className="modal-heading"><div><p className="eyebrow">تأكيد جماعي</p><h2>دفع رواتب الموظفين</h2></div><button type="button" className="icon-button" onClick={() => { setPayAllConfirm(false); setPaymentTarget(null) }}><X /></button></div><p className="muted">سيتم دفع الرصيد المتبقي لكل موظف بإجمالي {formatIqd(openBalance)}.</p><label>تاريخ الدفع<input required placeholder="يوم/شهر/سنة" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} /></label><label>طريقة الدفع<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>{methods.map((method) => <option key={method}>{method}</option>)}</select></label><label>سبب الصرف<input required minLength={3} value={paymentReason} onChange={(event) => setPaymentReason(event.target.value)} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => { setPayAllConfirm(false); setPaymentTarget(null) }}>رجوع</button><button type="submit" className="primary" disabled={busy}>تأكيد دفع الكل</button></div></form></div>}
    {closeMonthOpen && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={closeMonth}><div className="modal-heading"><div><p className="eyebrow">تجميد المسير</p><h2>إغلاق شهر {month}</h2></div><button type="button" className="icon-button" onClick={() => setCloseMonthOpen(false)}><X /></button></div>{openBalance > 0 && <p className="muted">يوجد رصيد غير مدفوع بمقدار {formatIqd(openBalance)}. يلزم سبب للتجاوز.</p>}<label>سبب التجاوز (عند وجود رصيد غير مدفوع)<input minLength={openBalance > 0 ? 3 : undefined} value={closeReason} onChange={(event) => setCloseReason(event.target.value)} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setCloseMonthOpen(false)}>إلغاء</button><button type="submit" className="primary">إغلاق الشهر</button></div></form></div>}
    {reopenOpen && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={reopenMonth}><div className="modal-heading"><div><p className="eyebrow">إعادة فتح مقفلة بالتدقيق</p><h2>إعادة فتح شهر {month}</h2></div><button type="button" className="icon-button" onClick={() => setReopenOpen(false)}><X /></button></div><label>سبب إعادة الفتح<input required minLength={3} value={reopenReason} onChange={(event) => setReopenReason(event.target.value)} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setReopenOpen(false)}>إلغاء</button><button type="submit" className="primary">إعادة الفتح</button></div></form></div>}
    {reversePayment && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={reverse}><div className="modal-heading"><div><p className="eyebrow">{reversePayment.worker_name}</p><h2>عكس دفعة راتب</h2></div><button type="button" className="icon-button" onClick={() => setReversePayment(null)}><X /></button></div><label>سبب العكس<input required minLength={3} value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setReversePayment(null)}>إلغاء</button><button type="submit" className="primary">تأكيد العكس</button></div></form></div>}
  </main>
}
