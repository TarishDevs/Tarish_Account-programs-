import { useEffect, useState } from 'react'
import { ArrowRight, CalendarDays, Check, Settings2, X } from 'lucide-react'
import { formatDateDmy, formatIqd, parseDateDmy } from './worker-format'
import './Attendance.css'
import { apiFetch } from './api-client'

type Status = 'present' | 'unexcused_absence' | 'excused_absence' | 'paid_leave' | 'half_day' | 'late'
type Deduction = { attendance_date: string; deduction_type: string; amount_iqd: number; reason: string }
type DayCell = { date: string; day: number; weekday: number; weeklyOff: boolean; holidayName: string | null; nonWorking: boolean; status: Status; note: string; deductions: Deduction[] }
type AttendanceWorker = { id: number; full_name: string; job_title: string; status: string; base_salary_iqd: number | null; totalDeductionsIqd: number; marks: DayCell[] }
type Rules = { dailyRateBasis: 'fixed30' | 'working_days'; unexcusedMultiplierMilli: number; excusedMultiplierMilli: number; halfDayMultiplierMilli: number; graceAbsences: number; lateMode: 'disabled' | 'fixed' | 'every_n'; lateFixedIqd: number; lateEveryCount: number; lateEveryDaysMilli: number; weeklyOffDays: number[] }
type Holiday = { holiday_date: string; name: string }
type AttendanceData = { month: string; days: Omit<DayCell, 'status' | 'note' | 'deductions'>[]; config: Rules; holidays: Holiday[]; workers: AttendanceWorker[] }
type WorkerRuleForm = { workerId: number; name: string; daily_rate_basis: string; unexcused_multiplier_milli: string; excused_multiplier_milli: string; half_day_multiplier_milli: string; grace_absences: string; late_mode: string; late_fixed_iqd: string; late_every_count: string; late_every_days_milli: string }
type OverrideForm = { workerId: number; name: string; date: string; amountIqd: string; note: string }

const api = '/api/attendance'
const statusLabels: Record<Status, string> = { present: 'حاضر', unexcused_absence: 'غائب بدون إذن', excused_absence: 'غائب بإذن', paid_leave: 'إجازة مدفوعة', half_day: 'نصف يوم', late: 'تأخير' }
const weekdays = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
const isoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit' }).format(new Date())
const emptyRuleForm = (workerId: number, name: string): WorkerRuleForm => ({ workerId, name, daily_rate_basis: '', unexcused_multiplier_milli: '', excused_multiplier_milli: '', half_day_multiplier_milli: '', grace_absences: '', late_mode: '', late_fixed_iqd: '', late_every_count: '', late_every_days_milli: '' })

export default function AttendanceModule({ onBack }: { onBack: () => void }) {
  const [month, setMonth] = useState(isoToday())
  const [data, setData] = useState<AttendanceData | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [holidayDate, setHolidayDate] = useState('')
  const [holidayName, setHolidayName] = useState('')
  const [rules, setRules] = useState<Rules | null>(null)
  const [workerRule, setWorkerRule] = useState<WorkerRuleForm | null>(null)
  const [override, setOverride] = useState<OverrideForm | null>(null)

  async function load() {
    const response = await apiFetch(`${api}?month=${month}`)
    const result = await response.json() as AttendanceData & { error?: string }
    if (!response.ok) throw new Error(result.error || 'تعذر تحميل الحضور')
    setData(result)
    setRules(result.config)
  }
  useEffect(() => {
    const controller = new AbortController()
    apiFetch(`${api}?month=${month}`, { signal: controller.signal })
      .then((response) => { if (!response.ok) throw new Error('تعذر تحميل الحضور'); return response.json() as Promise<AttendanceData> })
      .then((result) => { setData(result); setRules(result.config) })
      .catch((error: unknown) => { if (!(error instanceof DOMException && error.name === 'AbortError')) setNotice(error instanceof Error ? error.message : 'تعذر تحميل الحضور') })
    return () => controller.abort()
  }, [month])

  async function saveMark(workerId: number, mark: DayCell, status: Status) {
    const response = await apiFetch(`${api}/${workerId}/${mark.date}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, note: mark.note }) })
    const result = await response.json() as { error?: string }
    if (!response.ok) { setNotice(result.error || 'تعذر حفظ الحضور'); return }
    setNotice(`تم تحديث حضور ${formatDateDmy(mark.date)}`)
    await load()
  }

  async function saveRules(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!rules) return
    setBusy(true)
    try {
      const response = await apiFetch(`${api}/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rules) })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ قواعد الحضور')
      setNotice('تم حفظ قواعد الحضور والخصم')
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر حفظ القواعد')
    } finally { setBusy(false) }
  }

  async function saveHoliday(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const date = parseDateDmy(holidayDate)
    if (!date) { setNotice('أدخل تاريخ العطلة بصيغة يوم/شهر/سنة'); return }
    const response = await apiFetch(`${api}/holidays`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date, name: holidayName }) })
    const result = await response.json() as { error?: string }
    if (!response.ok) { setNotice(result.error || 'تعذر حفظ العطلة'); return }
    setHolidayDate(''); setHolidayName(''); setNotice('تم حفظ العطلة الرسمية'); await load()
  }

  async function removeHoliday(date: string) {
    const response = await apiFetch(`${api}/holidays/${date}`, { method: 'DELETE' })
    const result = await response.json() as { error?: string }
    if (!response.ok) { setNotice(result.error || 'تعذر حذف العطلة'); return }
    setNotice('تم حذف العطلة وتسجيل التغيير'); await load()
  }

  async function saveWorkerRule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!workerRule) return
    const payload = Object.fromEntries(Object.entries(workerRule).filter(([key]) => key !== 'workerId' && key !== 'name').map(([key, value]) => [key, value === '' ? null : ['daily_rate_basis', 'late_mode'].includes(key) ? value : Number(value)]))
    const response = await apiFetch(`${api}/workers/${workerRule.workerId}/rules`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    const result = await response.json() as { error?: string }
    if (!response.ok) { setNotice(result.error || 'تعذر حفظ قواعد الموظف'); return }
    setWorkerRule(null); setNotice('تم حفظ القواعد الخاصة بالموظف'); await load()
  }

  async function openWorkerRule(workerId: number, name: string) {
    const response = await apiFetch(`${api}/workers/${workerId}/rules`)
    const result = await response.json() as Record<string, string | number | null>
    if (!response.ok) { setNotice(typeof result.error === 'string' ? result.error : 'تعذر تحميل قواعد الموظف'); return }
    const blank = emptyRuleForm(workerId, name)
    setWorkerRule({
      ...blank,
      daily_rate_basis: result.daily_rate_basis == null ? '' : String(result.daily_rate_basis),
      unexcused_multiplier_milli: result.unexcused_multiplier_milli == null ? '' : String(result.unexcused_multiplier_milli),
      excused_multiplier_milli: result.excused_multiplier_milli == null ? '' : String(result.excused_multiplier_milli),
      half_day_multiplier_milli: result.half_day_multiplier_milli == null ? '' : String(result.half_day_multiplier_milli),
      grace_absences: result.grace_absences == null ? '' : String(result.grace_absences),
      late_mode: result.late_mode == null ? '' : String(result.late_mode),
      late_fixed_iqd: result.late_fixed_iqd == null ? '' : String(result.late_fixed_iqd),
      late_every_count: result.late_every_count == null ? '' : String(result.late_every_count),
      late_every_days_milli: result.late_every_days_milli == null ? '' : String(result.late_every_days_milli),
    })
  }

  async function saveOverride(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!override) return
    const amountIqd = Number(override.amountIqd)
    if (!Number.isSafeInteger(amountIqd) || amountIqd < 0 || override.note.trim().length < 3) { setNotice('أدخل خصمًا صحيحًا وملاحظة من 3 أحرف على الأقل'); return }
    const response = await apiFetch(`${api}/${override.workerId}/${override.date}/deduction-override`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amountIqd, note: override.note }) })
    const result = await response.json() as { error?: string }
    if (!response.ok) { setNotice(result.error || 'تعذر تعديل الخصم'); return }
    setOverride(null); setNotice('تم تسجيل الخصم المعدل مع حفظ القيد السابق'); await load()
  }

  const activeDeductions = (data?.workers ?? []).flatMap((worker) => worker.marks.flatMap((mark) => mark.deductions.map((deduction) => ({ worker, mark, deduction }))))
  return <main className="attendance-page" dir="rtl">
    <header className="topbar"><div className="brand"><span className="brand-mark">T</span><div><strong>Tarish</strong><small>الحضور والخصومات</small></div></div><button type="button" className="secondary attendance-back" onClick={onBack}><ArrowRight size={17} /> الموظفون والرواتب</button></header>
    <section className="attendance-intro"><div><p className="eyebrow">إدارة الدوام</p><h1>الحضور والغياب</h1><p className="muted">الافتراضي حاضر؛ علّم الاستثناءات فقط. كل خصم محفوظ بسبب وتاريخ.</p></div><label className="attendance-month">شهر الدوام<input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label></section>
    <section className="attendance-settings"><div className="attendance-settings-heading"><div><p className="eyebrow">الإعدادات</p><h2>قواعد الدوام والخصم</h2></div><Settings2 size={18} /></div>{rules && <form className="attendance-rule-form" onSubmit={saveRules}><label>أساس اليوم<select value={rules.dailyRateBasis} onChange={(event) => setRules({ ...rules, dailyRateBasis: event.target.value as Rules['dailyRateBasis'] })}><option value="fixed30">الراتب ÷ 30</option><option value="working_days">أيام العمل الفعلية بالشهر</option></select></label><label>معامل الغياب بدون إذن<input type="number" min="0" step="0.1" value={rules.unexcusedMultiplierMilli / 1000} onChange={(event) => setRules({ ...rules, unexcusedMultiplierMilli: Math.round(Number(event.target.value) * 1000) })} /></label><label>معامل الغياب بإذن<input type="number" min="0" step="0.1" value={rules.excusedMultiplierMilli / 1000} onChange={(event) => setRules({ ...rules, excusedMultiplierMilli: Math.round(Number(event.target.value) * 1000) })} /></label><label>معامل نصف اليوم<input type="number" min="0" step="0.1" value={rules.halfDayMultiplierMilli / 1000} onChange={(event) => setRules({ ...rules, halfDayMultiplierMilli: Math.round(Number(event.target.value) * 1000) })} /></label><label>أيام السماح للغياب<input type="number" min="0" max="31" step="1" value={rules.graceAbsences} onChange={(event) => setRules({ ...rules, graceAbsences: Number(event.target.value) })} /></label><label>قاعدة التأخير<select value={rules.lateMode} onChange={(event) => setRules({ ...rules, lateMode: event.target.value as Rules['lateMode'] })}><option value="disabled">بدون خصم</option><option value="fixed">مبلغ ثابت لكل تأخير</option><option value="every_n">خصم بعد عدد مرات</option></select></label>{rules.lateMode === 'fixed' && <label>الخصم الثابت (د.ع)<input type="number" min="0" step="1" value={rules.lateFixedIqd} onChange={(event) => setRules({ ...rules, lateFixedIqd: Number(event.target.value) })} /></label>}{rules.lateMode === 'every_n' && <><label>عدد مرات التأخير<input type="number" min="1" max="31" step="1" value={rules.lateEveryCount} onChange={(event) => setRules({ ...rules, lateEveryCount: Number(event.target.value) })} /></label><label>أيام الخصم عند بلوغ العدد<input type="number" min="0" step="0.1" value={rules.lateEveryDaysMilli / 1000} onChange={(event) => setRules({ ...rules, lateEveryDaysMilli: Math.round(Number(event.target.value) * 1000) })} /></label></>}<fieldset className="off-days"><legend>العطلة الأسبوعية</legend>{weekdays.map((name, day) => <label key={day}><input type="checkbox" checked={rules.weeklyOffDays.includes(day)} onChange={(event) => setRules({ ...rules, weeklyOffDays: event.target.checked ? [...rules.weeklyOffDays, day].sort() : rules.weeklyOffDays.filter((value) => value !== day) })} />{name}</label>)}</fieldset><button className="primary" type="submit" disabled={busy}><Check size={16} /> حفظ القواعد</button></form>}</section>
    <section className="holiday-panel"><div className="attendance-settings-heading"><div><p className="eyebrow">التقويم</p><h2>العطل الرسمية</h2></div><CalendarDays size={18} /></div><form className="holiday-form" onSubmit={saveHoliday}><input required placeholder="اسم العطلة" value={holidayName} onChange={(event) => setHolidayName(event.target.value)} /><input required placeholder="يوم/شهر/سنة" value={holidayDate} onChange={(event) => setHolidayDate(event.target.value)} /><button className="secondary" type="submit">إضافة عطلة</button></form><div className="holiday-list">{data?.holidays.map((holiday) => <div key={holiday.holiday_date}><span>{formatDateDmy(holiday.holiday_date)} · {holiday.name}</span><button type="button" className="icon-button" aria-label="حذف العطلة" onClick={() => removeHoliday(holiday.holiday_date)}><X size={14} /></button></div>)}</div></section>
    <section className="attendance-grid-panel"><div className="attendance-settings-heading"><div><p className="eyebrow">شبكة الشهر</p><h2>دوام {month.split('-').reverse().join('/')}</h2></div><span className="muted">الخصومات المحتسبة: {formatIqd((data?.workers ?? []).reduce((sum, worker) => sum + worker.totalDeductionsIqd, 0))}</span></div><div className="attendance-scroll"><table className="attendance-grid"><thead><tr><th className="attendance-worker-col">الموظف</th>{data?.days.map((day) => <th key={day.date} className={day.nonWorking ? 'non-working' : ''} title={day.holidayName || weekdays[day.weekday]}><span>{day.day}</span><small>{weekdays[day.weekday].slice(0, 2)}</small></th>)}<th>الخصم</th><th>قواعد</th></tr></thead><tbody>{data?.workers.map((worker) => <tr key={worker.id}><th className="attendance-worker-col"><strong>{worker.full_name}</strong><small>{worker.job_title}</small></th>{worker.marks.map((mark) => <td key={mark.date} className={mark.nonWorking ? 'non-working' : ''}><select aria-label={`${worker.full_name} ${formatDateDmy(mark.date)}`} title={mark.holidayName || statusLabels[mark.status]} value={mark.status} disabled={mark.nonWorking} className={`attendance-status ${mark.status}`} onChange={(event) => saveMark(worker.id, mark, event.target.value as Status)}>{Object.entries(statusLabels).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></td>)}<td className="worker-money">{formatIqd(worker.totalDeductionsIqd)}</td><td><button type="button" className="icon-button" title="قواعد خصم خاصة" aria-label="قواعد خصم خاصة" onClick={() => openWorkerRule(worker.id, worker.full_name)}><Settings2 size={15} /></button></td></tr>)}</tbody></table></div></section>
    <section className="deduction-list"><div className="attendance-settings-heading"><div><p className="eyebrow">التفاصيل</p><h2>سطور الخصم المسجلة</h2></div></div><div className="table-wrap"><table><thead><tr><th>الموظف</th><th>التاريخ</th><th>السبب</th><th>المبلغ</th><th></th></tr></thead><tbody>{activeDeductions.length ? activeDeductions.map(({ worker, mark, deduction }, index) => <tr key={`${worker.id}-${mark.date}-${index}`}><td>{worker.full_name}</td><td>{formatDateDmy(deduction.attendance_date)}</td><td>{deduction.reason}</td><td className="worker-money">{formatIqd(deduction.amount_iqd)}</td><td><button type="button" className="secondary" onClick={() => setOverride({ workerId: worker.id, name: worker.full_name, date: deduction.attendance_date, amountIqd: String(deduction.amount_iqd), note: '' })}> تعديل بملاحظة</button></td></tr>) : <tr><td colSpan={5} className="empty">لا توجد خصومات مسجلة لهذا الشهر</td></tr>}</tbody></table></div></section>
    {workerRule && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={saveWorkerRule}><div className="modal-heading"><div><p className="eyebrow">قواعد خاصة</p><h2>{workerRule.name}</h2></div><button type="button" className="icon-button" onClick={() => setWorkerRule(null)}><X /></button></div><p className="muted">اترك الحقل فارغًا لاستخدام القاعدة العامة.</p><div className="attendance-rule-form"><label>أساس اليوم<select value={workerRule.daily_rate_basis} onChange={(event) => setWorkerRule({ ...workerRule, daily_rate_basis: event.target.value })}><option value="">القاعدة العامة</option><option value="fixed30">الراتب ÷ 30</option><option value="working_days">أيام العمل الفعلية</option></select></label><label>معامل الغياب بدون إذن ×1000<input type="number" min="0" step="1" value={workerRule.unexcused_multiplier_milli} onChange={(event) => setWorkerRule({ ...workerRule, unexcused_multiplier_milli: event.target.value })} /></label><label>معامل الغياب بإذن ×1000<input type="number" min="0" step="1" value={workerRule.excused_multiplier_milli} onChange={(event) => setWorkerRule({ ...workerRule, excused_multiplier_milli: event.target.value })} /></label><label>معامل نصف اليوم ×1000<input type="number" min="0" step="1" value={workerRule.half_day_multiplier_milli} onChange={(event) => setWorkerRule({ ...workerRule, half_day_multiplier_milli: event.target.value })} /></label><label>أيام السماح<input type="number" min="0" step="1" value={workerRule.grace_absences} onChange={(event) => setWorkerRule({ ...workerRule, grace_absences: event.target.value })} /></label><label>قاعدة التأخير<select value={workerRule.late_mode} onChange={(event) => setWorkerRule({ ...workerRule, late_mode: event.target.value })}><option value="">القاعدة العامة</option><option value="disabled">بدون خصم</option><option value="fixed">مبلغ ثابت لكل تأخير</option><option value="every_n">بعد عدد مرات</option></select></label><label>خصم ثابت للتأخير (د.ع)<input type="number" min="0" step="1" value={workerRule.late_fixed_iqd} onChange={(event) => setWorkerRule({ ...workerRule, late_fixed_iqd: event.target.value })} /></label><label>عدد مرات التأخير<input type="number" min="1" step="1" value={workerRule.late_every_count} onChange={(event) => setWorkerRule({ ...workerRule, late_every_count: event.target.value })} /></label><label>أيام الخصم بعد التأخير ×1000<input type="number" min="0" step="1" value={workerRule.late_every_days_milli} onChange={(event) => setWorkerRule({ ...workerRule, late_every_days_milli: event.target.value })} /></label></div><div className="modal-actions"><button type="button" className="secondary" onClick={() => setWorkerRule(null)}>إلغاء</button><button className="primary" type="submit">حفظ القواعد</button></div></form></div>}
    {override && <div className="modal-backdrop"><form className="modal worker-modal" onSubmit={saveOverride}><div className="modal-heading"><div><p className="eyebrow">تصحيح الخصم</p><h2>{override.name} · {formatDateDmy(override.date)}</h2></div><button type="button" className="icon-button" onClick={() => setOverride(null)}><X /></button></div><label>قيمة الخصم المعدلة (د.ع)<input required type="number" min="0" step="1" value={override.amountIqd} onChange={(event) => setOverride({ ...override, amountIqd: event.target.value })} /></label><label>سبب/ملاحظة التعديل<input required minLength={3} value={override.note} onChange={(event) => setOverride({ ...override, note: event.target.value })} /></label><div className="modal-actions"><button type="button" className="secondary" onClick={() => setOverride(null)}>إلغاء</button><button className="primary" type="submit">حفظ القيد العكسي والتعديل</button></div></form></div>}
    {notice && <div className="notice">{notice}<button type="button" onClick={() => setNotice('')}><X size={15} /></button></div>}
  </main>
}
