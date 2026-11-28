import { useEffect, useState } from 'react'
import { ArrowRight, Pencil, Plus, Search, UserRound, UsersRound, X } from 'lucide-react'
import { formatDateDmy, formatIqd, parseDateDmy } from './worker-format'
import './Workers.css'
import { apiFetch } from './api-client'

type WorkerStatus = 'active' | 'suspended' | 'left'
type Worker = {
  id: number
  full_name: string
  phone: string
  job_title: string
  worker_type: 'office' | 'captain' | 'other'
  hire_date: string
  end_date: string | null
  captain_link_id: number | null
  status: WorkerStatus
  notes: string
  base_salary_iqd: number | null
}
type SalaryRecord = { id: number; salary_iqd: number; effective_from: string; reason: string; created_by: string }
type WorkerProfile = { worker: Worker; salaryHistory: SalaryRecord[]; monthSummary: { baseSalaryIqd: number | null } }

type FormValues = {
  fullName: string
  phone: string
  jobTitle: string
  workerType: 'office' | 'captain' | 'other'
  hireDate: string
  endDate: string
  captainLinkId: string
  status: WorkerStatus
  notes: string
  salaryIqd: string
}

const api = '/api/workers'
const today = () => {
  const date = new Date()
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`
}
const blankForm = (): FormValues => ({ fullName: '', phone: '', jobTitle: '', workerType: 'office', hireDate: today(), endDate: '', captainLinkId: '', status: 'active', notes: '', salaryIqd: '' })
const statusLabels: Record<WorkerStatus, string> = { active: 'نشط', suspended: 'موقوف مؤقتًا', left: 'غادر العمل' }
const typeLabels = { office: 'مكتبي', captain: 'كابتن', other: 'أخرى' }

export default function WorkersModule({ onBack }: { onBack: () => void }) {
  const [workers, setWorkers] = useState<Worker[]>([])
  const [profile, setProfile] = useState<WorkerProfile | null>(null)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<Worker | null>(null)
  const [showWorkerForm, setShowWorkerForm] = useState(false)
  const [showSalaryForm, setShowSalaryForm] = useState(false)
  const [form, setForm] = useState<FormValues>(blankForm)
  const [salary, setSalary] = useState({ salaryIqd: '', effectiveFrom: today(), reason: '' })
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  async function loadWorkers() {
    const response = await apiFetch(api)
    if (!response.ok) throw new Error('تعذر تحميل قائمة الموظفين')
    setWorkers(await response.json() as Worker[])
  }
  async function loadProfile(id: number) {
    const response = await apiFetch(`${api}/${id}`)
    if (!response.ok) throw new Error('تعذر تحميل ملف الموظف')
    const loaded = await response.json() as WorkerProfile
    setProfile(loaded)
    return loaded
  }

  useEffect(() => {
    const controller = new AbortController()
    apiFetch(api, { signal: controller.signal })
      .then((response) => { if (!response.ok) throw new Error('تعذر تحميل قائمة الموظفين'); return response.json() as Promise<Worker[]> })
      .then(setWorkers)
      .catch((error: unknown) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setNotice(error instanceof Error ? error.message : 'تعذر تحميل الموظفين') })
    return () => controller.abort()
  }, [])

  function openCreate() {
    setEditing(null)
    setForm(blankForm())
    setShowWorkerForm(true)
  }
  function openEdit(worker: Worker) {
    setEditing(worker)
    setForm({ fullName: worker.full_name, phone: worker.phone, jobTitle: worker.job_title, workerType: worker.worker_type, hireDate: formatDateDmy(worker.hire_date), endDate: worker.end_date ? formatDateDmy(worker.end_date) : '', captainLinkId: worker.captain_link_id ? String(worker.captain_link_id) : '', status: worker.status, notes: worker.notes, salaryIqd: worker.base_salary_iqd == null ? '' : String(worker.base_salary_iqd) })
    setShowWorkerForm(true)
  }

  async function saveWorker(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const hireDate = parseDateDmy(form.hireDate)
    const endDate = form.endDate.trim() ? parseDateDmy(form.endDate) : null
    if (!hireDate || (form.endDate.trim() && !endDate)) { setNotice('أدخل التواريخ بصيغة يوم/شهر/سنة'); return }
    const salaryIqd = Number(form.salaryIqd)
    if (!editing && (!Number.isSafeInteger(salaryIqd) || salaryIqd < 0)) { setNotice('الراتب يجب أن يكون عددًا صحيحًا بالدينار العراقي'); return }
    setBusy(true)
    try {
      const payload = { ...form, hireDate, endDate, captainLinkId: form.captainLinkId.trim() ? Number(form.captainLinkId) : null, ...(editing ? {} : { salaryIqd }) }
      const response = await apiFetch(editing ? `${api}/${editing.id}` : api, { method: editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const result = await response.json() as { error?: string; id?: number }
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ بيانات الموظف')
      setNotice(editing ? 'تم تحديث بيانات الموظف وتسجيل التغيير' : 'تمت إضافة الموظف وسجل راتبه الأولي')
      setShowWorkerForm(false)
      await loadWorkers()
      if (editing && profile?.worker.id === editing.id) await loadProfile(editing.id)
      if (!editing && result.id) await loadProfile(result.id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر حفظ الموظف')
    } finally {
      setBusy(false)
    }
  }

  async function saveSalary(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!profile) return
    const effectiveFrom = parseDateDmy(salary.effectiveFrom)
    const salaryIqd = Number(salary.salaryIqd)
    if (!effectiveFrom) { setNotice('أدخل تاريخ السريان بصيغة يوم/شهر/سنة'); return }
    if (!Number.isSafeInteger(salaryIqd) || salaryIqd < 0) { setNotice('الراتب يجب أن يكون عددًا صحيحًا بالدينار العراقي'); return }
    setBusy(true)
    try {
      const response = await apiFetch(`${api}/${profile.worker.id}/salary-history`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salaryIqd, effectiveFrom, reason: salary.reason }) })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ سجل الراتب')
      setShowSalaryForm(false)
      setSalary({ salaryIqd: '', effectiveFrom: today(), reason: '' })
      setNotice('تم تسجيل الراتب الجديد دون تغيير السجلات السابقة')
      await loadWorkers()
      await loadProfile(profile.worker.id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر حفظ سجل الراتب')
    } finally {
      setBusy(false)
    }
  }

  const filtered = workers.filter((worker) => `${worker.full_name} ${worker.job_title} ${worker.phone}`.toLowerCase().includes(search.trim().toLowerCase()))
  return <main className="workers-page" dir="rtl">
    <header className="topbar"><div className="brand"><span className="brand-mark">T</span><div><strong>Tarish</strong><small>الموظفون والرواتب</small></div></div><div className="workers-actions"><button type="button" className="secondary" onClick={onBack}><ArrowRight size={17} /> لوحة الحسابات</button>{!profile && <button type="button" className="primary" onClick={openCreate}><Plus size={17} /> موظف جديد</button>}</div></header>
    {profile ? <section className="worker-profile">
      <button type="button" className="back-link" onClick={() => setProfile(null)}><ArrowRight size={16} /> قائمة الموظفين</button>
      <div className="profile-heading"><div className="profile-icon"><UserRound /></div><div className="profile-identity"><p className="eyebrow">ملف الموظف</p><h1>{profile.worker.full_name}</h1><p>{profile.worker.job_title} · {typeLabels[profile.worker.worker_type]} · {profile.worker.phone || 'لا يوجد هاتف'}</p></div><div className="profile-controls"><span className={`worker-status ${profile.worker.status}`}>{statusLabels[profile.worker.status]}</span><button type="button" className="secondary" onClick={() => openEdit(profile.worker)}><Pencil size={15} /> تعديل البيانات</button><button type="button" className="primary" onClick={() => { setSalary({ salaryIqd: '', effectiveFrom: today(), reason: '' }); setShowSalaryForm(true) }}><Plus size={16} /> تغيير الراتب</button></div></div>
      <div className="worker-summary"><article className="worker-stat"><span>الراتب الأساسي الساري</span><strong>{profile.monthSummary.baseSalaryIqd == null ? '—' : formatIqd(profile.monthSummary.baseSalaryIqd)}</strong><small>ساري حسب تاريخ هذا اليوم</small></article><article className="worker-stat"><span>الغياب والخصومات</span><strong>—</strong><small>يُسجلان في مرحلة الحضور</small></article><article className="worker-stat"><span>السلف</span><strong>—</strong><small>تُسجل في مرحلة التسويات</small></article><article className="worker-stat"><span>صافي المستحق</span><strong>—</strong><small>يُحسب عند تشغيل مسير الرواتب</small></article></div>
      <section className="worker-section"><div className="worker-section-heading"><div><p className="eyebrow">تغييرات الراتب</p><h2>سجل الرواتب الفعّال</h2></div><span className="muted">لا يتم استبدال قيمة سابقة</span></div><div className="table-wrap"><table><thead><tr><th>ساري من</th><th>الراتب الشهري</th><th>سبب التغيير</th><th>سُجل بواسطة</th></tr></thead><tbody>{profile.salaryHistory.map((item) => <tr key={item.id}><td>{formatDateDmy(item.effective_from)}</td><td className="worker-money">{formatIqd(item.salary_iqd)}</td><td>{item.reason}</td><td>{item.created_by}</td></tr>)}</tbody></table></div></section>
      <section className="worker-section worker-details"><div><span>تاريخ التعيين</span><strong>{formatDateDmy(profile.worker.hire_date)}</strong></div><div><span>تاريخ انتهاء العمل</span><strong>{profile.worker.end_date ? formatDateDmy(profile.worker.end_date) : '—'}</strong></div><div><span>رابط سجل الكابتن</span><strong>{profile.worker.captain_link_id ?? 'غير مرتبط'}</strong></div><div><span>ملاحظات</span><strong>{profile.worker.notes || '—'}</strong></div></section>
    </section> : <section className="workers-list"><div className="workers-intro"><div><p className="eyebrow">إدارة الفريق</p><h1>الموظفون والرواتب</h1><p className="muted">إدارة ملفات الموظفين وسجل الراتب حسب تاريخ السريان.</p></div><div className="worker-count"><UsersRound size={18} /> {workers.length} موظف</div></div><div className="worker-toolbar"><label className="search"><Search size={17} /><input placeholder="ابحث بالاسم أو الوظيفة أو الهاتف" value={search} onChange={(event) => setSearch(event.target.value)} /></label><select aria-label="تصفية الحالة" onChange={(event) => { const status = event.target.value; apiFetch(status === 'all' ? api : `${api}?status=${status}`).then((response) => response.json()).then(setWorkers).catch(() => setNotice('تعذر تحميل الموظفين')) }}><option value="all">كل الحالات</option><option value="active">نشط</option><option value="suspended">موقوف مؤقتًا</option><option value="left">غادر العمل</option></select></div><div className="worker-table"><table><thead><tr><th>الموظف</th><th>المسمى الوظيفي</th><th>النوع</th><th>الهاتف</th><th>الراتب الساري</th><th>الحالة</th><th></th></tr></thead><tbody>{filtered.length ? filtered.map((worker) => <tr key={worker.id}><td><button type="button" className="worker-name" onClick={() => loadProfile(worker.id).then(setProfile).catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'تعذر تحميل الملف'))}>{worker.full_name}</button></td><td>{worker.job_title}</td><td>{typeLabels[worker.worker_type]}</td><td>{worker.phone || '—'}</td><td className="worker-money">{worker.base_salary_iqd == null ? '—' : formatIqd(worker.base_salary_iqd)}</td><td><span className={`worker-status ${worker.status}`}>{statusLabels[worker.status]}</span></td><td><button type="button" className="icon-button" title="تعديل بيانات الموظف" aria-label="تعديل بيانات الموظف" onClick={() => openEdit(worker)}><Pencil size={15} /></button></td></tr>) : <tr><td colSpan={7} className="empty">{workers.length ? 'لا توجد نتائج مطابقة' : 'لا يوجد موظفون بعد'}</td></tr>}</tbody></table></div></section>}
    {notice && <div className="notice">{notice}<button type="button" onClick={() => setNotice('')}><X size={15} /></button></div>}
    {showWorkerForm && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={saveWorker}><div className="modal-heading"><div><p className="eyebrow">ملف العامل</p><h2>{editing ? 'تعديل بيانات الموظف' : 'إضافة موظف'}</h2></div><button type="button" className="icon-button" onClick={() => setShowWorkerForm(false)}><X /></button></div><div className="worker-form-grid"><label>الاسم الكامل<input required value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} /></label><label>رقم الهاتف<input inputMode="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></label><label>المسمى الوظيفي<input required placeholder="محاسب، مشغّل، كابتن..." value={form.jobTitle} onChange={(event) => setForm({ ...form, jobTitle: event.target.value })} /></label><label>نوع الموظف<select value={form.workerType} onChange={(event) => setForm({ ...form, workerType: event.target.value as FormValues['workerType'] })}><option value="office">مكتبي</option><option value="captain">كابتن</option><option value="other">أخرى</option></select></label><label>تاريخ التعيين (يوم/شهر/سنة)<input required placeholder="01/10/2026" value={form.hireDate} onChange={(event) => setForm({ ...form, hireDate: event.target.value })} /></label><label>تاريخ انتهاء العمل<input placeholder="يوم/شهر/سنة" value={form.endDate} onChange={(event) => setForm({ ...form, endDate: event.target.value })} /></label>{!editing && <label>الراتب الشهري (د.ع)<input required min="0" step="1" type="number" inputMode="numeric" value={form.salaryIqd} onChange={(event) => setForm({ ...form, salaryIqd: event.target.value })} /></label>}<label>الحالة<select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value as WorkerStatus })}><option value="active">نشط</option><option value="suspended">موقوف مؤقتًا</option><option value="left">غادر العمل</option></select></label><label>رقم سجل كابتن مرتبط (اختياري)<input inputMode="numeric" value={form.captainLinkId} onChange={(event) => setForm({ ...form, captainLinkId: event.target.value })} /></label><label className="worker-notes">ملاحظات<textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} /></label></div>{editing && <p className="muted">لتغيير الراتب أضف سجلًا جديدًا بتاريخ سريان، ولا يتم تعديل التاريخ السابق.</p>}<div className="modal-actions"><button type="button" className="secondary" onClick={() => setShowWorkerForm(false)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ الموظف'}</button></div></form></div>}
    {showSalaryForm && profile && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={saveSalary}><div className="modal-heading"><div><p className="eyebrow">{profile.worker.full_name}</p><h2>تسجيل راتب جديد</h2></div><button type="button" className="icon-button" onClick={() => setShowSalaryForm(false)}><X /></button></div><label>الراتب الشهري الجديد (د.ع)<input required type="number" min="0" step="1" inputMode="numeric" value={salary.salaryIqd} onChange={(event) => setSalary({ ...salary, salaryIqd: event.target.value })} /></label><label>تاريخ السريان (يوم/شهر/سنة)<input required placeholder="01/10/2026" value={salary.effectiveFrom} onChange={(event) => setSalary({ ...salary, effectiveFrom: event.target.value })} /></label><label>سبب التغيير<input required minLength={3} value={salary.reason} onChange={(event) => setSalary({ ...salary, reason: event.target.value })} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setShowSalaryForm(false)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'إضافة إلى السجل'}</button></div></form></div>}
  </main>
}
