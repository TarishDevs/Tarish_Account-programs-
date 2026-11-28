type PdfLine = {
  dateLabel: string
  timeLabel: string
  typeLabel: string
  category: string
  merchant_name?: string | null
  reference: string
  payment_method: string
  direction: 'in' | 'out'
  amount: number
  status: 'active' | 'voided'
  statusLabel: string
  cancellationReason: string
  description: string
}

type PdfReport = {
  title: string
  from: string
  to: string
  generatedAt: string
  lines: PdfLine[]
  openingBalance: number | null
  summary: { totalIn: number; totalOut: number; closingBalance: number; activeCount: number; cancelledCount: number; cancelledValue: number }
  includeFloats: boolean
  recurringSummary?: {
    plannedCount: number
    plannedInCount: number
    plannedOutCount: number
    plannedIn: number
    plannedOut: number
    postedCount: number
    postedInCount: number
    postedOutCount: number
    postedIn: number
    postedOut: number
    pendingCount: number
  }
  warning?: string
}

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
const amount = (value: number) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} د.ع`

export function createPdfHtml(report: PdfReport): string {
  const entries = report.lines.length ? report.lines.map((line) => `<tr class="${line.status === 'voided' ? 'cancelled' : ''}"><td>${escapeHtml(line.dateLabel)}</td><td>${escapeHtml(line.timeLabel)}</td><td>${escapeHtml(line.typeLabel)}</td><td>${escapeHtml(line.category)}</td><td>${escapeHtml(line.merchant_name || line.reference || '—')}</td><td dir="ltr" class="amount in">${line.direction === 'in' ? escapeHtml(amount(line.amount)) : '—'}</td><td dir="ltr" class="amount out">${line.direction === 'out' ? escapeHtml(amount(line.amount)) : '—'}</td><td>${escapeHtml(line.statusLabel)}</td></tr>`).join('') : '<tr><td colspan="8" class="empty">لا توجد حركات في هذه الفترة</td></tr>'
  const cancelled = report.lines.filter((line) => line.status === 'voided')
  const cancelledRows = cancelled.length ? cancelled.map((line) => `<li><strong>${escapeHtml(line.dateLabel)} - ${escapeHtml(line.typeLabel)} - ${escapeHtml(amount(line.amount))}</strong><span>${escapeHtml(line.cancellationReason || 'لم يُذكر سبب')}</span></li>`).join('') : '<li>لا توجد حركات ملغاة في هذه الفترة</li>'
  const floatMessage = report.includeFloats ? 'لا توجد بيانات عهد للكباتن في قاعدة البيانات الحالية.' : 'تم استبعاد العهد حسب الاختيار.'
  const recurring = report.recurringSummary ? `<h2>المعاملات المتكررة · المخطط والمنفذ</h2><section class="summary"><div class="metric"><span>المخطط · داخل</span><strong>${escapeHtml(amount(report.recurringSummary.plannedIn))} (${report.recurringSummary.plannedInCount})</strong></div><div class="metric"><span>المخطط · خارج</span><strong>${escapeHtml(amount(report.recurringSummary.plannedOut))} (${report.recurringSummary.plannedOutCount})</strong></div><div class="metric"><span>المرحّل · داخل</span><strong>${escapeHtml(amount(report.recurringSummary.postedIn))} (${report.recurringSummary.postedInCount})</strong></div><div class="metric"><span>المرحّل · خارج</span><strong>${escapeHtml(amount(report.recurringSummary.postedOut))} (${report.recurringSummary.postedOutCount})</strong></div><div class="metric"><span>بانتظار التأكيد أو فاشل</span><strong>${report.recurringSummary.pendingCount}</strong></div></section>` : ''
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
@font-face{font-family:Cairo;src:url(data:font/woff2;base64,__CAIRO_ARABIC_FONT__) format('woff2');font-weight:400;unicode-range:U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF} @font-face{font-family:Cairo;src:url(data:font/woff2;base64,__CAIRO_LATIN_FONT__) format('woff2');font-weight:400;unicode-range:U+0000-024F,U+2000-206F}
@page{size:A4 portrait;margin:14mm 12mm 17mm}*{box-sizing:border-box}body{font-family:Cairo,Tahoma,sans-serif;color:#263238;font-size:10px;margin:0;direction:rtl}header{display:flex;align-items:center;gap:12px;border-bottom:2px solid #b7791f;padding-bottom:10px;margin-bottom:12px}.logo{width:38px;height:38px;border-radius:9px;background:#263238;color:#fff;display:grid;place-items:center;font-size:22px;font-weight:bold}h1{font-size:19px;margin:0}h2{font-size:13px;margin:14px 0 7px}.period,.muted{color:#66736f}.summary{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:10px 0 13px}.metric{border:1px solid #dce3df;border-radius:4px;padding:7px}.metric span{display:block;color:#66736f;margin-bottom:4px}.metric strong{font-size:12px;direction:ltr;unicode-bidi:isolate;display:inline-block}.warning{border:1px solid #b42318;background:#fff1f0;color:#8c1d18;padding:8px;margin:8px 0}.table{width:100%;border-collapse:collapse;font-size:8px}.table th{background:#263238;color:#fff;padding:6px 4px;text-align:right}.table td{padding:5px 4px;border-bottom:1px solid #e1e6e3;vertical-align:top}.table thead{display:table-header-group}tr,li{break-inside:avoid;page-break-inside:avoid}.amount{direction:ltr;unicode-bidi:isolate;white-space:nowrap;text-align:left}.in{color:#16744a}.out{color:#b42318}.cancelled{color:#707875;background:#f1f3f2;text-decoration:line-through}.cancelled td:nth-child(8){color:#b42318;font-weight:bold;text-decoration:none}.empty{text-align:center;padding:18px!important}.cancellations{padding:0;list-style:none}.cancellations li{display:flex;justify-content:space-between;gap:10px;border-bottom:1px solid #e1e6e3;padding:5px 0}.signature{display:flex;justify-content:space-around;margin-top:30px;break-inside:avoid}.signature span{border-top:1px solid #66736f;width:35%;text-align:center;padding-top:5px}.floats{border:1px solid #dce3df;padding:8px}.note{color:#66736f;font-size:9px}
</style></head><body><header><div class="logo">T</div><div><h1>Tarish Accounting</h1><div>${escapeHtml(report.title)} <span class="period">| الفترة: ${escapeHtml(report.from)} إلى ${escapeHtml(report.to)}</span></div><div class="muted">وقت إعداد التقرير: ${escapeHtml(report.generatedAt)}</div></div></header>${report.warning ? `<div class="warning">${escapeHtml(report.warning)}</div>` : ''}<section class="summary"><div class="metric"><span>الرصيد الافتتاحي</span><strong>${report.openingBalance === null ? 'غير مسجل' : escapeHtml(amount(report.openingBalance))}</strong></div><div class="metric"><span>إجمالي الداخل</span><strong>${escapeHtml(amount(report.summary.totalIn))}</strong></div><div class="metric"><span>إجمالي الخارج</span><strong>${escapeHtml(amount(report.summary.totalOut))}</strong></div><div class="metric"><span>الرصيد اليومي</span><strong>${escapeHtml(amount(report.summary.closingBalance))}</strong></div><div class="metric"><span>الحركات النشطة</span><strong>${report.summary.activeCount}</strong></div><div class="metric"><span>الحركات الملغاة</span><strong>${report.summary.cancelledCount} / ${escapeHtml(amount(report.summary.cancelledValue))}</strong></div></section>${recurring}<h2>الحركات</h2><table class="table"><thead><tr><th>التاريخ</th><th>الوقت</th><th>النوع</th><th>التصنيف</th><th>التاجر / الطلب</th><th>داخل</th><th>خارج</th><th>الحالة</th></tr></thead><tbody>${entries}</tbody></table><h2>الحركات الملغاة وأسبابها</h2><ul class="cancellations">${cancelledRows}</ul><h2>ملخص عهد الكباتن</h2><div class="floats">${escapeHtml(floatMessage)}</div>${report.from === report.to ? '<div class="signature"><span>المحاسب</span><span>المدير</span></div>' : ''}</body></html>`
}
