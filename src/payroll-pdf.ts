type SlipWorker = {
  worker_id: number
  worker_name: string
  job_title: string
  active_days: number
  month_days: number
  salary_period_start: string | null
  salary_period_end: string | null
  prorated_base_iqd: number
  additions_iqd: number
  absence_deductions_iqd: number
  other_deductions_iqd: number
  advance_installments_iqd: number
  prior_balance_iqd: number
  net_salary_iqd: number
  paid_iqd: number
  remaining_iqd: number
}
type SlipReport = {
  month: string
  generatedAt: string
  workers: SlipWorker[]
  adjustments: { worker_id: number; adjustment_date: string; adjustment_type: string; amount_iqd: number; reason: string; reversed: number }[]
  attendance: { worker_id?: number; worker_name: string; attendance_date: string; status: string; amount_iqd: number; reason: string }[]
  payments: { worker_id: number; amount_iqd: number; payment_method: string; payment_date: string; reason: string; reversed: number }[]
  advances: { worker_id: number; issued_date: string; principal_iqd: number; outstanding_iqd: number; reason: string; payment_method: string }[]
}

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
const money = (value: number) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} د.ع`
const dateDmy = (date: string) => date ? date.split('-').reverse().join('/') : '—'
const line = (name: string, value: number, meta = '') => `<tr><td>${escapeHtml(name)}${meta ? `<small>${escapeHtml(meta)}</small>` : ''}</td><td class="amount">${escapeHtml(money(value))}</td></tr>`

export function createPayslipsHtml(report: SlipReport, workerId?: number): string {
  const workers = workerId == null ? report.workers : report.workers.filter((worker) => worker.worker_id === workerId)
  const slips = workers.map((worker) => {
    const adjustments = report.adjustments.filter((item) => item.worker_id === worker.worker_id && !item.reversed)
    const attendance = report.attendance.filter((item) => item.worker_id === worker.worker_id && (item.status !== 'حاضر' || item.amount_iqd > 0))
    const payments = report.payments.filter((item) => item.worker_id === worker.worker_id && !item.reversed)
    const advances = report.advances.filter((item) => item.worker_id === worker.worker_id)
    const adjustmentLines = adjustments.map((item) => line(item.adjustment_type, item.amount_iqd, `${dateDmy(item.adjustment_date)} · ${item.reason}`)).join('')
    const attendanceLines = attendance.map((item) => line(item.status, item.amount_iqd, `${dateDmy(item.attendance_date)} · ${item.reason}`)).join('')
    const paymentLines = payments.map((item) => line('دفعة راتب', -item.amount_iqd, `${dateDmy(item.payment_date)} · ${item.payment_method} · ${item.reason}`)).join('')
    const advanceLines = advances.map((item) => line('سلفة مصروفة', item.outstanding_iqd, `${dateDmy(item.issued_date)} · المتبقي ${money(item.outstanding_iqd)} · ${item.reason}`)).join('')
    return `<article class="payslip"><header><div class="brand-mark">T</div><div><h1>Tarish Accounting</h1><p>قسيمة راتب شهر ${escapeHtml(report.month.split('-').reverse().join('/'))}</p></div><div class="generated">تاريخ الطباعة<br>${escapeHtml(report.generatedAt)}</div></header><section class="worker-head"><div><small>اسم الموظف</small><strong>${escapeHtml(worker.worker_name)}</strong></div><div><small>المسمى الوظيفي</small><strong>${escapeHtml(worker.job_title)}</strong></div><div><small>فترة الاستحقاق</small><strong>${escapeHtml(worker.active_days)}/${escapeHtml(worker.month_days)} يوم</strong></div></section><table class="details"><thead><tr><th>البيان</th><th>المبلغ</th></tr></thead><tbody>${line('الراتب الأساسي بعد التناسب', worker.prorated_base_iqd, worker.active_days !== worker.month_days ? `${dateDmy(worker.salary_period_start || '')} - ${dateDmy(worker.salary_period_end || '')}` : '')}${adjustmentLines}${attendanceLines}${line('إجمالي الإضافات', worker.additions_iqd)}${line('خصم الغياب', -worker.absence_deductions_iqd)}${line('خصومات أخرى', -worker.other_deductions_iqd)}${line('أقساط السلف', -worker.advance_installments_iqd)}${advanceLines}${line('رصيد سابق', worker.prior_balance_iqd)}${paymentLines}</tbody></table><section class="net"><div><span>صافي راتب الشهر</span><strong>${escapeHtml(money(worker.net_salary_iqd))}</strong></div><div><span>الإجمالي المستحق مع الرصيد السابق</span><strong>${escapeHtml(money(worker.net_salary_iqd + worker.prior_balance_iqd))}</strong></div><div><span>المدفوع</span><strong>${escapeHtml(money(worker.paid_iqd))}</strong></div><div><span>المتبقي</span><strong>${escapeHtml(money(worker.remaining_iqd))}</strong></div></section><footer><div>المحاسب</div><div>توقيع الموظف</div><div>المدير</div></footer></article>`
  }).join('')
  const empty = '<p class="empty">لا توجد قسائم راتب لهذه الفترة</p>'
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
@font-face{font-family:Cairo;src:url(data:font/woff2;base64,__CAIRO_ARABIC_FONT__) format('woff2');font-weight:400;unicode-range:U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF}@font-face{font-family:Cairo;src:url(data:font/woff2;base64,__CAIRO_LATIN_FONT__) format('woff2');font-weight:400;unicode-range:U+0000-024F,U+2000-206F}
@page{size:A4 portrait;margin:12mm 14mm 15mm}*{box-sizing:border-box}body{font-family:Cairo,Tahoma,sans-serif;color:#263238;font-size:10px;margin:0;direction:rtl}.payslip{min-height:260mm;page-break-after:always;break-after:page}.payslip:last-child{page-break-after:auto;break-after:auto}header{display:flex;align-items:center;gap:12px;padding-bottom:10px;border-bottom:2px solid #b7791f}.brand-mark{width:40px;height:40px;display:grid;place-items:center;background:#263238;color:#f1c36e;border-radius:9px;font-size:22px;font-weight:bold}h1{font-size:18px;margin:0}header p{margin:3px 0 0;color:#66736f}.generated{margin-right:auto;text-align:left;color:#66736f;font-size:9px}.worker-head{display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px;margin:12px 0}.worker-head div,.net div{padding:8px;border:1px solid #e0e5e1;border-radius:4px}.worker-head small,.worker-head strong{display:block}.worker-head small,.net span{color:#69766f;font-size:9px}.worker-head strong{margin-top:3px;font-size:11px}.details{width:100%;border-collapse:collapse}.details th{text-align:right;background:#263238;color:white;padding:7px}.details td{border-bottom:1px solid #e5e9e6;padding:6px}.details td:last-child{direction:ltr;text-align:left;unicode-bidi:isolate;white-space:nowrap;font-variant-numeric:tabular-nums}.details small{display:block;color:#78867e;font-size:8px}.net{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-top:12px}.net div{display:flex;justify-content:space-between;gap:8px}.net strong{direction:ltr;unicode-bidi:isolate;white-space:nowrap}.net div:first-child{background:#fff8e9;border-color:#ebd3a9}.net div:first-child strong{color:#805000}footer{display:flex;justify-content:space-between;gap:18px;margin-top:34px}footer div{width:28%;border-top:1px solid #758078;text-align:center;padding-top:5px;font-size:9px;color:#66736f}.empty{text-align:center;padding:20px}</style></head><body>${slips || empty}</body></html>`
}
