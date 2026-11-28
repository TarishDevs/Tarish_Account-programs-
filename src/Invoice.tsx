import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, FileText, Plus, Printer, Save } from 'lucide-react'
import './Invoice.css'
import { apiFetch } from './api-client'

type InvoiceLine = { id: number; description: string; quantity: number; price: number }
type InvoiceSettings = {
  companyName: string
  contactName: string
  phone: string
  email: string
  address: string
  logoUrl: string
  numberPrefix: string
  nextNumber: string
  details: string
  footerNote: string
}

const defaultSettings: InvoiceSettings = {
  companyName: 'شركة تاريش',
  contactName: 'إدارة الحسابات',
  phone: '+964 770 000 0000',
  email: 'billing@tarish-accounting.com',
  address: 'بغداد، العراق',
  logoUrl: '',
  numberPrefix: 'INV',
  nextNumber: '1',
  details: 'فاتورة خدمات محاسبية وتجهيزات رقمية.',
  footerNote: 'شكرًا لثقتكم. يرجى التواصل للتسوية أو الاستفسار.',
}

function toNumber(value: string | number | undefined, fallback = 1) {
  const parsed = Number(value ?? fallback)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function invoiceNumber(prefix: string, nextNumber: string) {
  const numeric = toNumber(nextNumber, 1)
  return `${(prefix || 'INV').trim() || 'INV'}-${String(numeric).padStart(4, '0')}`
}

async function requestSettings(): Promise<Record<string, string>> {
  const response = await apiFetch('/api/settings')
  const payload = await response.json() as Record<string, string> & { error?: string }
  if (!response.ok) throw new Error(payload.error || 'تعذر تحميل إعدادات الفاتورة')
  return payload
}

async function saveSetting(key: string, value: string) {
  const response = await apiFetch(`/api/settings/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value }),
  })
  const payload = await response.json() as { error?: string }
  if (!response.ok) throw new Error(payload.error || 'تعذر حفظ الإعداد')
}

export default function InvoiceModule({ onBack, onNotice }: { onBack: () => void; onNotice: (message: string) => void }) {
  const [settings, setSettings] = useState<InvoiceSettings>(defaultSettings)
  const [lines, setLines] = useState<InvoiceLine[]>([
    { id: 1, description: 'خدمات محاسبية', quantity: 1, price: 0 },
  ])
  const [customerName, setCustomerName] = useState('')
  const [customerContact, setCustomerContact] = useState('')
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [dueDate, setDueDate] = useState(() => new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const values = await requestSettings()
        if (cancelled) return
        const nextSettings: InvoiceSettings = {
          ...defaultSettings,
          companyName: values.invoice_company_name || defaultSettings.companyName,
          contactName: values.invoice_contact_name || defaultSettings.contactName,
          phone: values.invoice_phone || defaultSettings.phone,
          email: values.invoice_email || defaultSettings.email,
          address: values.invoice_address || defaultSettings.address,
          logoUrl: values.invoice_logo_url || defaultSettings.logoUrl,
          numberPrefix: values.invoice_number_prefix || defaultSettings.numberPrefix,
          nextNumber: values.invoice_number_next || defaultSettings.nextNumber,
          details: values.invoice_details || defaultSettings.details,
          footerNote: values.invoice_footer_note || defaultSettings.footerNote,
        }
        setSettings(nextSettings)
      } catch (error) {
        onNotice(error instanceof Error ? error.message : 'تعذر تحميل إعدادات الفاتورة')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [onNotice])

  const subtotal = useMemo(() => lines.reduce((sum, line) => sum + (line.quantity * line.price), 0), [lines])
  const currentInvoiceNumber = useMemo(() => invoiceNumber(settings.numberPrefix, settings.nextNumber), [settings.numberPrefix, settings.nextNumber])

  function updateLine(id: number, field: 'description' | 'quantity' | 'price', value: string | number) {
    setLines((current) => current.map((line) => {
      if (line.id !== id) return line
      if (field === 'description') return { ...line, description: String(value) }
      if (field === 'quantity') return { ...line, quantity: Math.max(1, toNumber(value, line.quantity)) }
      return { ...line, price: Math.max(0, toNumber(value, line.price)) }
    }))
  }

  function addLine() {
    setLines((current) => [...current, { id: Date.now() + Math.random(), description: '', quantity: 1, price: 0 }])
  }

  function removeLine(id: number) {
    setLines((current) => current.length > 1 ? current.filter((line) => line.id !== id) : current)
  }

  async function saveInvoiceSettings(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    try {
      const fields: Array<[string, string]> = [
        ['invoice_company_name', settings.companyName],
        ['invoice_contact_name', settings.contactName],
        ['invoice_phone', settings.phone],
        ['invoice_email', settings.email],
        ['invoice_address', settings.address],
        ['invoice_logo_url', settings.logoUrl],
        ['invoice_number_prefix', settings.numberPrefix],
        ['invoice_number_next', settings.nextNumber],
        ['invoice_details', settings.details],
        ['invoice_footer_note', settings.footerNote],
      ]
      for (const [key, value] of fields) {
        await saveSetting(key, value)
      }
      onNotice('تم حفظ إعدادات الفاتورة بنجاح')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ الفاتورة')
    } finally {
      setSaving(false)
    }
  }

  async function createInvoice() {
    const nextNumber = toNumber(settings.nextNumber, 1) + 1
    try {
      await saveSetting('invoice_number_next', String(nextNumber))
      setSettings((current) => ({ ...current, nextNumber: String(nextNumber) }))
      onNotice(`تم إنشاء الفاتورة ${invoiceNumber(settings.numberPrefix, String(nextNumber - 1))}`)
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر إنشاء الفاتورة')
    }
  }

  function printInvoice() {
    window.print()
  }

  return <main dir="rtl" className="invoice-page">
    <header className="invoice-header">
      <div>
        <button type="button" className="secondary" onClick={onBack}><ArrowLeft size={16} /> العودة</button>
        <p className="eyebrow">الفواتير</p>
        <h1>منشئ الفواتير</h1>
      </div>
      <button type="button" className="primary" onClick={printInvoice}><Printer size={16} /> طباعة</button>
    </header>

    {loading ? <section className="invoice-panel"><p>جارٍ تحميل إعدادات الفاتورة…</p></section> : <>
      <form className="invoice-columns" onSubmit={(event) => void saveInvoiceSettings(event)}>
        <section className="invoice-panel">
          <div className="invoice-panel-title"><div><p className="eyebrow">البيانات الأساسية</p><h2>معلومات الشركة</h2></div><FileText size={20} /></div>
          <div className="invoice-form-grid">
            <label>اسم الشركة<input value={settings.companyName} onChange={(event) => setSettings({ ...settings, companyName: event.target.value })} /></label>
            <label>اسم جهة الاتصال<input value={settings.contactName} onChange={(event) => setSettings({ ...settings, contactName: event.target.value })} /></label>
            <label>رقم الهاتف<input value={settings.phone} onChange={(event) => setSettings({ ...settings, phone: event.target.value })} /></label>
            <label>البريد الإلكتروني<input type="email" value={settings.email} onChange={(event) => setSettings({ ...settings, email: event.target.value })} /></label>
            <label className="full-width">العنوان<textarea value={settings.address} rows={3} onChange={(event) => setSettings({ ...settings, address: event.target.value })} /></label>
            <label>رابط الشعار أو المسار<input value={settings.logoUrl} onChange={(event) => setSettings({ ...settings, logoUrl: event.target.value })} /></label>
            <label>بادئة الرقم<input value={settings.numberPrefix} onChange={(event) => setSettings({ ...settings, numberPrefix: event.target.value.toUpperCase() })} /></label>
            <label>الرقم التالي<input type="number" min="1" step="1" value={settings.nextNumber} onChange={(event) => setSettings({ ...settings, nextNumber: event.target.value })} /></label>
            <label className="full-width">تفاصيل الفاتورة<textarea value={settings.details} rows={3} onChange={(event) => setSettings({ ...settings, details: event.target.value })} /></label>
            <label className="full-width">ملاحظات السداد<textarea value={settings.footerNote} rows={3} onChange={(event) => setSettings({ ...settings, footerNote: event.target.value })} /></label>
          </div>
          <div className="invoice-actions-row">
            <button type="submit" className="primary" disabled={saving}><Save size={15} /> {saving ? 'جارٍ الحفظ…' : 'حفظ الإعدادات'}</button>
          </div>
        </section>

        <section className="invoice-panel invoice-preview-panel">
          <div className="invoice-panel-title"><div><p className="eyebrow">الفاتورة الحالية</p><h2>معاينة</h2></div></div>
          <div className="invoice-meta-row">
            <label>اسم العميل<input value={customerName} onChange={(event) => setCustomerName(event.target.value)} /></label>
            <label>جهة الاتصال<input value={customerContact} onChange={(event) => setCustomerContact(event.target.value)} /></label>
            <label>تاريخ الإصدار<input type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} /></label>
            <label>تاريخ الاستحقاق<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></label>
          </div>

          <div className="invoice-print">
            <header className="invoice-card-header">
              <div className="invoice-company">
                {settings.logoUrl ? <img src={settings.logoUrl} alt="logo" className="invoice-logo" /> : <div className="invoice-logo placeholder">Logo</div>}
                <div>
                  <strong>{settings.companyName || 'اسم الشركة'}</strong>
                  <span>{settings.contactName || 'جهة الاتصال'}</span>
                </div>
              </div>
              <div className="invoice-badge">
                <span>فاتورة</span>
                <strong>{currentInvoiceNumber}</strong>
              </div>
            </header>

            <div className="invoice-contact-box">
              <div><label>الهاتف</label><span>{settings.phone || '—'}</span></div>
              <div><label>البريد</label><span>{settings.email || '—'}</span></div>
              <div><label>العنوان</label><span>{settings.address || '—'}</span></div>
            </div>

            <div className="invoice-customer-box">
              <div><label>العميل</label><span>{customerName || '—'}</span></div>
              <div><label>جهة الاتصال</label><span>{customerContact || '—'}</span></div>
              <div><label>تاريخ الإصدار</label><span>{issueDate ? new Date(`${issueDate}T12:00:00`).toLocaleDateString('ar-IQ') : '—'}</span></div>
              <div><label>تاريخ الاستحقاق</label><span>{dueDate ? new Date(`${dueDate}T12:00:00`).toLocaleDateString('ar-IQ') : '—'}</span></div>
            </div>

            <table className="invoice-items-table">
              <thead>
                <tr>
                  <th>الوصف</th>
                  <th>الكمية</th>
                  <th>السعر</th>
                  <th>المجموع</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => <tr key={line.id}>
                  <td><input value={line.description} onChange={(event) => updateLine(line.id, 'description', event.target.value)} /></td>
                  <td><input type="number" min="1" value={line.quantity} onChange={(event) => updateLine(line.id, 'quantity', event.target.value)} /></td>
                  <td><input type="number" min="0" step="1" value={line.price} onChange={(event) => updateLine(line.id, 'price', event.target.value)} /></td>
                  <td>{new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(line.quantity * line.price)} د.ع</td>
                </tr>)}
              </tbody>
            </table>
            <div className="invoice-item-tools">
              <button type="button" className="secondary" onClick={addLine}><Plus size={14} /> إضافة سطر</button>
              {lines.length > 1 && <button type="button" className="secondary" onClick={() => removeLine(lines.at(-1)?.id ?? 0)}>حذف آخر سطر</button>}
            </div>

            <div className="invoice-summary">
              <div><span>المجموع</span><strong>{new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(subtotal)} د.ع</strong></div>
              <div><span>الضريبة</span><strong>0 د.ع</strong></div>
              <div className="grand-total"><span>الإجمالي</span><strong>{new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(subtotal)} د.ع</strong></div>
            </div>

            <div className="invoice-note-box">
              <p>{settings.details || 'تفاصيل الفاتورة'}</p>
              <small>{settings.footerNote || 'شكرًا لثقتكم'}</small>
            </div>
          </div>

          <div className="invoice-actions-row preview-actions">
            <button type="button" className="primary" onClick={() => void createInvoice()}>إنشاء فاتورة</button>
          </div>
        </section>
      </form>
    </>}
  </main>
}
