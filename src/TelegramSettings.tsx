import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, Send, ShieldCheck } from 'lucide-react'
import './TelegramSettings.css'
import { apiFetch } from './api-client'

const endpoint = '/api/telegram'

type TelegramConfig = {
  chatIds: string
  tokenConfigured: boolean
  enabled: boolean
  closedEnabled: boolean
  unclosedEnabled: boolean
  sendTime: string
  morningEnabled: boolean
  morningTime: string
  monthEndEnabled: boolean
  includePayroll: boolean
  attachPdf: boolean
  pendingCount: number
  sentCount: number
  lastError: string | null
}

async function telegramRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(`${endpoint}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  const data = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(data.error || 'تعذر تنفيذ طلب تيليجرام')
  return data
}

export default function TelegramSettings({ onBack, onNotice }: { onBack: () => void; onNotice: (message: string) => void }) {
  const [config, setConfig] = useState<TelegramConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  useEffect(() => {
    let cancelled = false
    telegramRequest<TelegramConfig>('/settings')
      .then((data) => { if (!cancelled) setConfig(data) })
      .catch((error: unknown) => { if (!cancelled) onNotice(error instanceof Error ? error.message : 'تعذر تحميل إعدادات تيليجرام') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [onNotice])
  function patch<K extends keyof TelegramConfig>(key: K, value: TelegramConfig[K]) {
    setConfig((current) => current ? { ...current, [key]: value } : current)
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!config) return
    setSaving(true)
    try {
      const updated = await telegramRequest<TelegramConfig>('/settings', { method: 'PUT', body: JSON.stringify(config) })
      setConfig(updated)
      onNotice('تم حفظ إعدادات تيليجرام محلياً')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ إعدادات تيليجرام')
    } finally {
      setSaving(false)
    }
  }
  async function testMessage() {
    setTesting(true)
    try {
      await telegramRequest('/test', { method: 'POST', body: '{}' })
      onNotice('تم إرسال الرسالة التجريبية إلى المحادثات المسموحة')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر إرسال الرسالة التجريبية')
    } finally {
      setTesting(false)
    }
  }
  function toggle(key: 'enabled' | 'closedEnabled' | 'unclosedEnabled' | 'morningEnabled' | 'monthEndEnabled' | 'includePayroll' | 'attachPdf', label: string, description: string) {
    if (!config) return null
    return <label className="telegram-option" key={key}>
      <span><strong>{label}</strong><small>{description}</small></span>
      <input type="checkbox" checked={config[key]} disabled={key === 'enabled' && !config.tokenConfigured} onChange={(event) => patch(key, event.target.checked)} />
    </label>
  }
  return <main dir="rtl" className="telegram-settings-page">
    <header className="telegram-settings-heading">
      <div><button type="button" className="secondary" onClick={onBack}><ArrowLeft size={16} /> العودة للحسابات</button><p className="eyebrow">الإعدادات المحلية</p><h1>تقارير تيليجرام اليومية</h1><p className="telegram-help">إرسال محلي آمن، مع قائمة محادثات مسموحة فقط.</p></div>
      <span className={`telegram-connection ${config?.tokenConfigured ? 'configured' : ''}`}><ShieldCheck size={18} />{config?.tokenConfigured ? 'رمز البوت مهيأ' : 'غير مهيأ'}</span>
    </header>
    {loading ? <section className="telegram-card">جارٍ تحميل الإعدادات…</section> : config && <form className="telegram-card" onSubmit={(event) => void save(event)}>
      {!config.tokenConfigured && <div role="status" className="telegram-warning">الميزة معطلة حتى تضيف TELEGRAM_BOT_TOKEN إلى ملف .env المحلي ثم تعيد تشغيل التطبيق. لن يحدث خطأ إذا بقي الرمز غير موجود.</div>}
      <label className="telegram-field">معرّفات المحادثات المسموحة
        <input dir="ltr" value={config.chatIds} onChange={(event) => patch('chatIds', event.target.value)} placeholder="123456789, -1001234567890" />
      </label>
      <p className="telegram-help">أدخل أرقام المحادثات مفصولة بفواصل. لا يرسل البوت إلا لهذه القائمة، ويتجاهل سائر المحادثات والأوامر بما فيها /start.</p>
      <div className="telegram-options">
        {toggle('enabled', 'تفعيل خدمة تيليجرام', 'تشغيل الإرسال المجدول والأوامر المقروءة فقط.')}
        {toggle('closedEnabled', 'تقرير نهاية اليوم بعد الإغلاق', 'إرسال التقرير في الوقت المحدد إذا كان اليوم مغلقاً.')}
        {toggle('unclosedEnabled', 'تقرير نهاية اليوم إذا لم يُغلق', 'إرسال الأرقام المباشرة في الوقت المحدد إذا بقي اليوم مفتوحاً.')}
        <label className="telegram-option"><span><strong>وقت تقرير نهاية اليوم</strong><small>حسب توقيت بغداد. لا تُرسل التقارير اليومية الفائتة في يوم لاحق.</small></span><input type="time" value={config.sendTime} onChange={(event) => patch('sendTime', event.target.value)} /></label>
        {toggle('morningEnabled', 'رسالة صباحية', 'نتيجة الأمس، رصيد افتتاح اليوم، والمستحقات القادمة.')}
        <label className="telegram-option"><span><strong>وقت الرسالة الصباحية</strong><small>افتراضياً 08:30 بتوقيت بغداد.</small></span><input type="time" value={config.morningTime} onChange={(event) => patch('morningTime', event.target.value)} /></label>
        {toggle('monthEndEnabled', 'ملخص نهاية الشهر', 'إرسال ملخص الشهر في آخر يوم منه.')}
        {toggle('includePayroll', 'تضمين مجموع الرواتب', 'يعرض مجموعاً فقط، دون أسماء العمال أو تفاصيلهم.')}
        {toggle('attachPdf', 'إرفاق تقرير PDF يومي', 'يُنشأ التقرير محلياً ويُرسل مع الملخص اليومي.')}
      </div>
      <div className="telegram-outbox"><span>في قائمة الإرسال: <bdi dir="ltr">{config.pendingCount}</bdi></span><span>تم الإرسال: <bdi dir="ltr">{config.sentCount}</bdi></span>{config.lastError && <span className="telegram-last-error">آخر تعذر: {config.lastError}</span>}</div>
      <div className="telegram-footer"><button type="submit" className="primary" disabled={saving}>{saving ? 'جارٍ الحفظ…' : 'حفظ الإعدادات'}</button><button type="button" className="secondary" disabled={testing || !config.tokenConfigured || !config.chatIds.trim()} onClick={() => void testMessage()}><Send size={15} />{testing ? 'جارٍ الإرسال…' : 'إرسال رسالة تجريبية'}</button></div>
    </form>}
  </main>
}
