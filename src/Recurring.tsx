import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, Plus, RefreshCw, Repeat2, X } from 'lucide-react'
import './Recurring.css'
import { apiFetch } from './api-client'

const api = '/api/recurring'
const amount = (value: number) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} د.ع`
const dateLabel = (date: string) => date.split('-').reverse().join('/')
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date())

type Template = {
  id: number
  name: string
  type: 'in' | 'out'
  category: string
  amount_iqd: number
  payment_method: string
  captain_id: number | null
  worker_id: number | null
  merchant_name: string | null
  note: string
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly'
  interval: number
  day_of_week: number | null
  day_of_month: number | 'last' | null
  start_date: string
  end_date: string | null
  mode: 'auto_post' | 'ask_first'
  remind_days_before: number
  status: 'active' | 'paused' | 'ended'
  next_due_date: string
}

type RecurringRun = {
  id: number
  template_id: number
  template_name: string
  due_date: string
  status: 'posted' | 'skipped' | 'pending' | 'failed'
  amount_iqd: number
  note: string
  type: 'in' | 'out'
}

type Upcoming = {
  items: (Template & { template_id: number; due_date: string; overdue: boolean; days_until: number })[]
  expectedOut7Days: number
  expectedIn7Days: number
  expectedOut30Days: number
  expectedIn30Days: number
  overdueExpectedOut: number
  overdueExpectedIn: number
}

type TemplateForm = Omit<Template, 'id' | 'next_due_date'> & { id?: number }

function emptyForm(): TemplateForm {
  return {
    name: '', type: 'out', category: '', amount_iqd: 0, payment_method: 'نقدي',
    captain_id: null, worker_id: null, merchant_name: null, note: '', frequency: 'monthly',
    interval: 1, day_of_week: null, day_of_month: 1, start_date: today(), end_date: null,
    mode: 'auto_post', remind_days_before: 0, status: 'active',
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(`${api}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  const payload = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(payload.error || 'تعذر تنفيذ العملية')
  return payload
}

export function RecurringWidget({ onOpen, onNotice }: { onOpen: () => void; onNotice: (message: string) => void }) {
  const [upcoming, setUpcoming] = useState<Upcoming | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<number | null>(null)
  const [pendingCount, setPendingCount] = useState(0)
  const load = useCallback(async () => {
    try {
      const [items, pending] = await Promise.all([
        request<Upcoming>('/upcoming'),
        request<RecurringRun[]>('/runs?status=pending'),
      ])
      setUpcoming(items)
      setPendingCount(pending.length)
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر تحميل المستحقات المتكررة')
    } finally {
      setLoading(false)
    }
  }, [onNotice])
  useEffect(() => {
    let cancelled = false
    Promise.all([
      request<Upcoming>('/upcoming'),
      request<RecurringRun[]>('/runs?status=pending'),
    ]).then(([items, pending]) => {
      if (cancelled) return
      setUpcoming(items)
      setPendingCount(pending.length)
    }).catch((error: unknown) => {
      if (!cancelled) onNotice(error instanceof Error ? error.message : 'تعذر تحميل المستحقات المتكررة')
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [onNotice])
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void load()
    }
    const timer = window.setInterval(refresh, 10_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [load])
  async function postNow(id: number, dueDate: string) {
    setBusy(id)
    try {
      await request(`/templates/${id}/post-now`, { method: 'POST', body: JSON.stringify({ due_date: dueDate }) })
      onNotice('تم ترحيل الاستحقاق')
      await load()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر ترحيل الاستحقاق')
    } finally {
      setBusy(null)
    }
  }
  const visibleItems = upcoming?.items.slice(0, 12) ?? []
  return <section className="recurring-widget">
    <div className="recurring-widget-heading">
      <div><p className="eyebrow">المعاملات المتكررة</p><h2><Repeat2 size={20} /> المستحقات القادمة</h2></div>
      <button type="button" className="secondary" onClick={onOpen}>إدارة الكل <ArrowLeft size={15} /></button>
    </div>
    {loading ? <p className="recurring-muted">جارٍ تحميل الاستحقاقات…</p> : <>
      <div className="recurring-widget-totals">
        <span>خلال 7 أيام · خارج <bdi dir="ltr">{amount(upcoming?.expectedOut7Days ?? 0)}</bdi></span>
        <span>داخل <bdi dir="ltr">{amount(upcoming?.expectedIn7Days ?? 0)}</bdi></span>
        <span>خلال 30 يوماً · خارج <bdi dir="ltr">{amount(upcoming?.expectedOut30Days ?? 0)}</bdi> · داخل <bdi dir="ltr">{amount(upcoming?.expectedIn30Days ?? 0)}</bdi></span>
        {(upcoming?.overdueExpectedOut || upcoming?.overdueExpectedIn) ? <span className="recurring-overdue-total">متأخر · خارج <bdi dir="ltr">{amount(upcoming.overdueExpectedOut)}</bdi> · داخل <bdi dir="ltr">{amount(upcoming.overdueExpectedIn)}</bdi></span> : null}
        {pendingCount > 0 && <button type="button" onClick={onOpen}>بانتظار التأكيد: {pendingCount}</button>}
      </div>
      {visibleItems.length ? <div className="recurring-widget-list">{visibleItems.map((item) => <article key={`${item.template_id}-${item.due_date}`} className={item.overdue ? 'recurring-upcoming overdue' : 'recurring-upcoming'}>
        <div><strong>{item.name}</strong><span>{dateLabel(item.due_date)} · {item.type === 'out' ? 'خارج' : 'داخل'} · <bdi dir="ltr">{amount(item.amount_iqd)}</bdi>{item.overdue && <em>متأخر</em>}</span></div>
        <button type="button" className="secondary" disabled={busy === item.template_id} onClick={() => void postNow(item.template_id, item.due_date)}>{busy === item.template_id ? 'جارٍ الترحيل…' : 'رحّل الآن'}</button>
      </article>)}</div> : <p className="recurring-muted">لا توجد استحقاقات خلال الثلاثين يوماً القادمة.</p>}
    </>}
  </section>
}

export default function RecurringModule({ onBack, onNotice }: { onBack: () => void; onNotice: (message: string) => void }) {
  const [templates, setTemplates] = useState<Template[]>([])
  const [pending, setPending] = useState<RecurringRun[]>([])
  const [delayed, setDelayed] = useState<RecurringRun[]>([])
  const [postedRuns, setPostedRuns] = useState<RecurringRun[]>([])
  const [form, setForm] = useState<TemplateForm | null>(null)
  const [preview, setPreview] = useState<string[]>([])
  const [previewFor, setPreviewFor] = useState('')
  const [busy, setBusy] = useState(false)
  const [amountEdits, setAmountEdits] = useState<Record<number, string>>({})
  const [skips, setSkips] = useState<Record<number, string>>({})
  const [reloadKey, setReloadKey] = useState(0)
  const query = useMemo(() => {
    if (!form) return ''
    const params = new URLSearchParams({
      name: form.name || 'معاملة',
      type: form.type,
      category: form.category || 'عام',
      amount_iqd: String(form.amount_iqd || 1),
      payment_method: form.payment_method,
      frequency: form.frequency,
      interval: String(form.interval),
      start_date: form.start_date,
      mode: form.mode,
      remind_days_before: String(form.remind_days_before),
    })
    if (form.day_of_week !== null) params.set('day_of_week', String(form.day_of_week))
    if (form.day_of_month !== null) params.set('day_of_month', String(form.day_of_month))
    if (form.end_date) params.set('end_date', form.end_date)
    return params.toString()
  }, [form])

  useEffect(() => {
    let cancelled = false
    Promise.all([
      request<Template[]>('/templates'),
      request<RecurringRun[]>('/runs?status=pending'),
      request<RecurringRun[]>('/runs?status=failed'),
      request<RecurringRun[]>('/runs?status=delayed'),
      request<RecurringRun[]>('/runs?status=posted'),
    ]).then(([rows, pendingRows, failedRows, delayedRows, postedRows]) => {
      if (cancelled) return
      setTemplates(rows)
      setPending([...pendingRows, ...failedRows])
      setDelayed(delayedRows)
      setPostedRuns(postedRows.filter((run) => !run.note.startsWith('مستحقة بتاريخ ')).slice(-10).reverse())
    }).catch((error: unknown) => onNotice(error instanceof Error ? error.message : 'تعذر تحميل المعاملات المتكررة'))
    return () => { cancelled = true }
  }, [reloadKey, onNotice])

  useEffect(() => {
    if (!form || !query) return
    const timer = window.setTimeout(() => {
      void request<{ dates: string[] }>(`/preview?${query}`)
        .then((result) => { setPreview(result.dates); setPreviewFor(query) })
        .catch((error: unknown) => onNotice(error instanceof Error ? error.message : 'تعذر حساب مواعيد الاستحقاق'))
    }, 180)
    return () => window.clearTimeout(timer)
  }, [form, query, onNotice])

  function reload() { setReloadKey((key) => key + 1) }
  function patch<K extends keyof TemplateForm>(key: K, value: TemplateForm[K]) {
    setForm((current) => current ? { ...current, [key]: value } : current)
  }
  function choosePreset(preset: 'rent' | 'internet' | 'generator' | 'subscription') {
    const values = {
      rent: { name: 'إيجار المكتب', category: 'إيجار', frequency: 'monthly' as const, day_of_month: 1 },
      internet: { name: 'اشتراك الإنترنت', category: 'اتصالات', frequency: 'monthly' as const, day_of_month: 1 },
      generator: { name: 'وقود المولدة', category: 'وقود', frequency: 'weekly' as const, day_of_week: 0 },
      subscription: { name: 'اشتراكات الخدمات', category: 'اشتراكات', frequency: 'monthly' as const, day_of_month: 'last' as const },
    }[preset]
    setForm({ ...emptyForm(), ...values })
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!form) return
    setBusy(true)
    try {
      const payload = { ...form, amount_iqd: Number(form.amount_iqd), end_date: form.end_date || null }
      if (form.id) await request(`/templates/${form.id}`, { method: 'PUT', body: JSON.stringify(payload) })
      else await request('/templates', { method: 'POST', body: JSON.stringify(payload) })
      setForm(null)
      onNotice('تم حفظ المعاملة المتكررة')
      reload()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ المعاملة المتكررة')
    } finally {
      setBusy(false)
    }
  }
  async function templateAction(id: number, action: 'pause' | 'resume' | 'end') {
    if (action === 'end' && !window.confirm('سيتم إنهاء القالب مع الاحتفاظ بسجل جميع الاستحقاقات. هل تريد المتابعة؟')) return
    try {
      await request(`/templates/${id}/${action}`, { method: 'POST', body: '{}' })
      onNotice(action === 'end' ? 'تم إنهاء القالب وحفظ تاريخه' : action === 'pause' ? 'تم إيقاف القالب مؤقتاً' : 'تم استئناف القالب')
      reload()
    } catch (error) { onNotice(error instanceof Error ? error.message : 'تعذر تحديث القالب') }
  }
  async function resolveRun(id: number, action: 'confirm' | 'skip') {
    try {
      const body = action === 'confirm'
        ? { amount_iqd: Number(amountEdits[id] || pending.find((run) => run.id === id)?.amount_iqd) }
        : { reason: skips[id]?.trim() || 'تم تخطي الاستحقاق بناءً على قرار المستخدم' }
      await request(`/runs/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) })
      onNotice(action === 'confirm' ? 'تم تأكيد وترحيل الاستحقاق' : 'تم تخطي الاستحقاق مع حفظه في السجل')
      reload()
    } catch (error) { onNotice(error instanceof Error ? error.message : 'تعذر معالجة الاستحقاق') }
  }
  async function cancelPosted(run: RecurringRun) {
    const reason = window.prompt(`سبب إلغاء الحركة المتكررة «${run.template_name}»؟`)
    if (!reason || reason.trim().length < 3) return
    try {
      await request(`/runs/${run.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) })
      onNotice('تم عكس الحركة وحفظ سبب الإلغاء في سجل التدقيق')
      reload()
    } catch (error) { onNotice(error instanceof Error ? error.message : 'تعذر إلغاء الحركة المتكررة') }
  }
  const activeCount = templates.filter((template) => template.status === 'active').length
  return <main dir="rtl" className="recurring-page">
    <header className="recurring-page-heading">
      <div><button type="button" className="secondary" onClick={onBack}><ArrowLeft size={16} /> العودة للحسابات</button><p className="eyebrow">إدارة الالتزامات الثابتة</p><h1>المعاملات المتكررة</h1><p className="recurring-muted">قوالب تحفظ تاريخها، وترحيلات لا تتكرر مرتين.</p></div>
      <button type="button" className="primary" onClick={() => setForm(emptyForm())}><Plus size={17} /> قالب جديد</button>
    </header>
    <div className="recurring-overview"><div><span>القوالب النشطة</span><strong>{activeCount}</strong></div><div><span>بانتظار التأكيد / فشل</span><strong>{pending.length}</strong></div><div><span>استحقاقات مؤجلة عن يوم مغلق</span><strong>{delayed.length}</strong></div></div>
    {pending.length > 0 && <section className="recurring-panel">
      <div className="recurring-panel-heading"><div><p className="eyebrow">مراجعة الاستحقاقات</p><h2>بانتظار التأكيد</h2></div><button className="secondary" type="button" onClick={reload}><RefreshCw size={15} /> تحديث</button></div>
      {pending.map((run) => <article className="recurring-run" key={run.id}>
        <div><strong>{run.template_name}</strong><span>{dateLabel(run.due_date)} · {run.type === 'in' ? 'داخل' : 'خارج'} · <bdi dir="ltr">{amount(run.amount_iqd)}</bdi></span>{run.note && <small>{run.note}</small>}</div>
        <label className="run-amount">مبلغ هذه المرة<input type="number" min="1" step="1" value={amountEdits[run.id] ?? run.amount_iqd} onChange={(event) => setAmountEdits({ ...amountEdits, [run.id]: event.target.value })} /></label>
        <label className="run-skip">سبب التخطي<input value={skips[run.id] ?? ''} onChange={(event) => setSkips({ ...skips, [run.id]: event.target.value })} placeholder="اختياري" /></label>
        <div className="run-actions"><button type="button" className="primary" onClick={() => void resolveRun(run.id, 'confirm')}>تأكيد الترحيل</button><button type="button" className="secondary" onClick={() => void resolveRun(run.id, 'skip')}>تخطي</button></div>
      </article>)}
    </section>}
    {delayed.length > 0 && <section className="recurring-panel"><div className="recurring-panel-heading"><div><p className="eyebrow">حُفظت خارج اليوم المغلق</p><h2>ترحيلات مؤجلة</h2></div></div>
      {delayed.slice(0, 8).map((run) => <div className="recurring-delayed" key={run.id}><strong>{run.template_name}</strong><span>{dateLabel(run.due_date)} · <bdi dir="ltr">{amount(run.amount_iqd)}</bdi></span><small>{run.note}</small><button type="button" className="secondary" onClick={() => void cancelPosted(run)}>عكس الترحيل</button></div>)}
    </section>}
    {postedRuns.length > 0 && <section className="recurring-panel"><div className="recurring-panel-heading"><div><p className="eyebrow">الحركات المرحلة</p><h2>سجل آخر الترحيلات</h2></div></div>
      {postedRuns.map((run) => <div className="recurring-delayed" key={run.id}><strong>{run.template_name}</strong><span>{dateLabel(run.due_date)} · <bdi dir="ltr">{amount(run.amount_iqd)}</bdi></span><button type="button" className="secondary" onClick={() => void cancelPosted(run)}>عكس مع تسجيل السبب</button></div>)}
    </section>}
    <section className="recurring-panel">
      <div className="recurring-panel-heading"><div><p className="eyebrow">كل القوالب وسجلها</p><h2>القوالب المتكررة</h2></div><button type="button" className="secondary" onClick={reload}><RefreshCw size={15} /> تحديث</button></div>
      {templates.length ? templates.map((template) => <article className={`recurring-template ${template.status}`} key={template.id}>
        <div className="recurring-template-main"><strong>{template.name}</strong><span>{template.category} · {template.type === 'in' ? 'دخل ثابت' : 'مصروف ثابت'} · <bdi dir="ltr">{amount(template.amount_iqd)}</bdi></span><small>{frequencyName(template)} · القادم {dateLabel(template.next_due_date)} · {template.mode === 'auto_post' ? 'ترحيل تلقائي' : 'يتطلب التأكيد'}</small></div>
        <span className={`recurring-status ${template.status}`}>{template.status === 'active' ? 'نشط' : template.status === 'paused' ? 'متوقف مؤقتاً' : 'منتهٍ'}</span>
        <div className="recurring-template-actions">
          {template.status !== 'ended' && <button type="button" className="secondary" onClick={() => setForm({ ...template })}>تعديل</button>}
          {template.status === 'active' && <button type="button" className="secondary" onClick={() => void templateAction(template.id, 'pause')}>إيقاف</button>}
          {template.status === 'paused' && <button type="button" className="secondary" onClick={() => void templateAction(template.id, 'resume')}>استئناف</button>}
          {template.status !== 'ended' && <button type="button" className="icon-button" aria-label="إنهاء القالب" title="إنهاء مع حفظ التاريخ" onClick={() => void templateAction(template.id, 'end')}><X size={16} /></button>}
        </div>
      </article>) : <p className="recurring-muted">لا توجد قوالب بعد. ابدأ بإضافة قالب جديد.</p>}
    </section>

    {form && <div className="modal-backdrop"><form className="modal recurring-form" onSubmit={(event) => void save(event)}>
      <div className="modal-heading"><div><p className="eyebrow">معاملة متكررة · تاريخ محفوظ</p><h2>{form.id ? 'تعديل القالب' : 'قالب جديد'}</h2></div><button type="button" className="icon-button" onClick={() => setForm(null)}><X /></button></div>
      {!form.id && <div className="recurring-presets"><span>بداية سريعة</span><button type="button" className="secondary" onClick={() => choosePreset('rent')}>إيجار</button><button type="button" className="secondary" onClick={() => choosePreset('internet')}>إنترنت</button><button type="button" className="secondary" onClick={() => choosePreset('generator')}>وقود مولدة</button><button type="button" className="secondary" onClick={() => choosePreset('subscription')}>اشتراكات</button></div>}
      <label>اسم المعاملة<input required maxLength={120} value={form.name} onChange={(event) => patch('name', event.target.value)} /></label>
      <div className="form-grid"><label>نوعها<select value={form.type} onChange={(event) => patch('type', event.target.value as TemplateForm['type'])}><option value="out">مصروف / خارج</option><option value="in">دخل / داخل</option></select></label><label>التصنيف<input required value={form.category} onChange={(event) => patch('category', event.target.value)} /></label></div>
      {form.category.includes('رواتب') && <p className="recurring-warning">تنبيه: لا تنشئ قالباً للرواتب إذا كان مسير الرواتب يديرها بالفعل.</p>}
      <div className="form-grid"><label>المبلغ بالدينار<input required min="1" step="1" type="number" value={form.amount_iqd || ''} onChange={(event) => patch('amount_iqd', Number(event.target.value))} /></label><label>طريقة الدفع<select value={form.payment_method} onChange={(event) => patch('payment_method', event.target.value)}><option>نقدي</option><option>تحويل بنكي</option><option>بطاقة</option><option>شيك</option></select></label></div>
      <div className="form-grid"><label>معرّف الكابتن (اختياري)<input min="1" step="1" type="number" value={form.captain_id ?? ''} onChange={(event) => patch('captain_id', event.target.value ? Number(event.target.value) : null)} /></label><label>معرّف العامل (اختياري)<input min="1" step="1" type="number" value={form.worker_id ?? ''} onChange={(event) => patch('worker_id', event.target.value ? Number(event.target.value) : null)} /></label></div>
      <label>اسم التاجر (اختياري)<input value={form.merchant_name ?? ''} onChange={(event) => patch('merchant_name', event.target.value || null)} /></label>
      <div className="form-grid"><label>التكرار<select value={form.frequency} onChange={(event) => {
        const frequency = event.target.value as TemplateForm['frequency']
        setForm((current) => current ? {
          ...current,
          frequency,
          day_of_week: frequency === 'weekly' ? current.day_of_week ?? 0 : null,
          day_of_month: frequency === 'monthly' ? current.day_of_month ?? 1 : null,
        } : current)
      }}><option value="daily">يومي</option><option value="weekly">أسبوعي</option><option value="monthly">شهري</option><option value="yearly">سنوي</option></select></label><label>كل (N)<input required min="1" max="365" step="1" type="number" value={form.interval} onChange={(event) => patch('interval', Number(event.target.value))} /></label></div>
      {form.frequency === 'weekly' && <label>يوم الأسبوع<select value={form.day_of_week ?? 0} onChange={(event) => patch('day_of_week', Number(event.target.value))}>{['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'].map((day, index) => <option value={index} key={day}>{day}</option>)}</select></label>}
      {form.frequency === 'monthly' && <label>يوم الشهر<select value={form.day_of_month ?? 'last'} onChange={(event) => patch('day_of_month', event.target.value === 'last' ? 'last' : Number(event.target.value))}><option value="last">آخر يوم من الشهر</option>{Array.from({ length: 31 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}</select></label>}
      <div className="form-grid"><label>تاريخ البداية<input type="date" required value={form.start_date} onChange={(event) => patch('start_date', event.target.value)} /></label><label>تاريخ الانتهاء (اختياري)<input type="date" value={form.end_date ?? ''} onChange={(event) => patch('end_date', event.target.value || null)} /></label></div>
      <div className="form-grid"><label>طريقة الترحيل<select value={form.mode} onChange={(event) => patch('mode', event.target.value as TemplateForm['mode'])}><option value="auto_post">ترحيل تلقائي</option><option value="ask_first">بانتظار التأكيد</option></select></label><label>تذكير قبل (أيام)<input min="0" max="365" step="1" type="number" value={form.remind_days_before} onChange={(event) => patch('remind_days_before', Number(event.target.value))} /></label></div>
      <label>ملاحظات<textarea value={form.note} onChange={(event) => patch('note', event.target.value)} /></label>
      <div className="recurring-preview"><strong>المواعيد الستة القادمة</strong>{previewFor === query && preview.length ? <div>{preview.map((date) => <span key={date}>{dateLabel(date)}</span>)}</div> : <small>جارٍ حساب مواعيد التكرار…</small>}</div>
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setForm(null)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ القالب'}</button></div>
    </form></div>}
  </main>
}

function frequencyName(template: Pick<Template, 'frequency' | 'interval'>) {
  const names = { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري', yearly: 'سنوي' }
  return template.interval === 1 ? names[template.frequency] : `كل ${template.interval} ${names[template.frequency]}`
}
