import { useCallback, useEffect, useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import { ArrowLeft, Cloud, HardDrive, KeyRound, Plus, RefreshCw, ShieldCheck, UserRound, UsersRound } from 'lucide-react'
import TelegramSettings from './TelegramSettings'
import { apiFetch, clearClientSession, getClientMode, getSelectedProfile, restartClient } from './api-client'
import './Settings.css'

type Profile = { id: string; name: string; role?: 'owner' | 'staff'; initialBalance?: number }
type Account = { id: number; username: string; active: number; role: 'owner' | 'staff' }
const accentPresets = [
  { name: 'ليموني', color: '#d6f25d' },
  { name: 'أخضر', color: '#25866a' },
  { name: 'أزرق', color: '#3978bd' },
  { name: 'بنفسجي', color: '#8056b3' },
  { name: 'مرجاني', color: '#d66c55' },
  { name: 'ذهبي', color: '#c18a24' },
]

function defaultCardColor(): string {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? '#202824' : '#ffffff'
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init)
  const data = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(data.error || 'تعذر تنفيذ الطلب')
  return data
}

export default function Settings({ onBack, onNotice, onOpenInvoice, accentColor, onAccentColorChange, textColor, onTextColorChange, subtextColor, onSubtextColorChange, cardColor, cardColorCustomized, onCardColorChange, onCardColorCustomizedChange }: {
  onBack: () => void
  onNotice: (message: string) => void
  onOpenInvoice?: () => void
  accentColor: string
  onAccentColorChange: (color: string) => void
  textColor: string
  onTextColorChange: (color: string) => void
  subtextColor: string
  onSubtextColorChange: (color: string) => void
  cardColor: string
  cardColorCustomized: boolean
  onCardColorChange: (color: string) => void
  onCardColorCustomizedChange: (customized: boolean) => void
}) {
  const mode = getClientMode()
  const currentProfileId = getSelectedProfile()
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [owner, setOwner] = useState(false)
  const [profileName, setProfileName] = useState('')
  const [initialBalance, setInitialBalance] = useState('')
  const [username, setUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [passwordTarget, setPasswordTarget] = useState<Account | null>(null)
  const [selfPassword, setSelfPassword] = useState({ current: '', next: '' })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [showTelegram, setShowTelegram] = useState(false)
  const [accentDraft, setAccentDraft] = useState(accentColor)
  const [savedAccent, setSavedAccent] = useState(accentColor)
  const [textColorDraft, setTextColorDraft] = useState(textColor)
  const [savedTextColor, setSavedTextColor] = useState(textColor)
  const [subtextColorDraft, setSubtextColorDraft] = useState(subtextColor)
  const [savedSubtextColor, setSavedSubtextColor] = useState(subtextColor)
  const [cardColorDraft, setCardColorDraft] = useState(cardColor)
  const [savedCardColor, setSavedCardColor] = useState(cardColor)
  const [cardColorDraftCustomized, setCardColorDraftCustomized] = useState(cardColorCustomized)
  const [savedCardColorCustomized, setSavedCardColorCustomized] = useState(cardColorCustomized)
  const [invoiceSettings, setInvoiceSettings] = useState({
    companyName: '',
    contactName: '',
    phone: '',
    email: '',
    address: '',
    logoUrl: '',
    numberPrefix: 'INV',
    nextNumber: '1',
    details: '',
    footerNote: '',
  })

  const load = useCallback(async () => {
    try {
      const [list, settings] = await Promise.all([
        requestJson<Profile[]>('/api/profiles'),
        requestJson<Record<string, string>>('/api/settings'),
      ])
      setProfiles(list)
      setInvoiceSettings({
        companyName: settings.invoice_company_name || '',
        contactName: settings.invoice_contact_name || '',
        phone: settings.invoice_phone || '',
        email: settings.invoice_email || '',
        address: settings.invoice_address || '',
        logoUrl: settings.invoice_logo_url || '',
        numberPrefix: settings.invoice_number_prefix || 'INV',
        nextNumber: settings.invoice_number_next || '1',
        details: settings.invoice_details || '',
        footerNote: settings.invoice_footer_note || '',
      })
      const currentAccent = /^#[\da-f]{6}$/i.test(settings.app_accent_color || '') ? settings.app_accent_color : '#d6f25d'
      setAccentDraft(currentAccent)
      setSavedAccent(currentAccent)
      onAccentColorChange(currentAccent)
      const defaultTextColor = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e5ece7' : '#17211f'
      const currentTextColor = /^#[\da-f]{6}$/i.test(settings.app_text_color || '') ? settings.app_text_color : defaultTextColor
      setTextColorDraft(currentTextColor)
      setSavedTextColor(currentTextColor)
      onTextColorChange(currentTextColor)
      const defaultSubtextColor = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#a9b6ad' : '#738079'
      const currentSubtextColor = /^#[\da-f]{6}$/i.test(settings.app_subtext_color || '') ? settings.app_subtext_color : defaultSubtextColor
      setSubtextColorDraft(currentSubtextColor)
      setSavedSubtextColor(currentSubtextColor)
      onSubtextColorChange(currentSubtextColor)
      const currentCardColor = /^#[\da-f]{6}$/i.test(settings.app_card_color || '') ? settings.app_card_color : defaultCardColor()
      const hasCardColor = /^#[\da-f]{6}$/i.test(settings.app_card_color || '')
      setCardColorDraft(currentCardColor)
      setSavedCardColor(currentCardColor)
      setCardColorDraftCustomized(hasCardColor)
      setSavedCardColorCustomized(hasCardColor)
      onCardColorChange(currentCardColor)
      onCardColorCustomizedChange(hasCardColor)
      if (mode === 'online') {
        const session = await requestJson<{ profiles: Profile[] }>('/api/auth/me')
        const membership = session.profiles.find((profile) => profile.id === currentProfileId)
        const isOwner = membership?.role === 'owner'
        setOwner(isOwner)
        if (isOwner) setAccounts(await requestJson<Account[]>('/api/users'))
      }
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر تحميل الإعدادات')
    } finally {
      setLoading(false)
    }
  }, [currentProfileId, mode, onAccentColorChange, onCardColorChange, onCardColorCustomizedChange, onNotice, onSubtextColorChange, onTextColorChange])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  async function createProfile(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      await requestJson('/api/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: profileName, initialBalance: Number(initialBalance || 0) }),
      })
      onNotice('تم إنشاء الملف المالي ورصيد افتتاحي محفوظ في السجل')
      setProfileName('')
      setInitialBalance('')
      await load()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر إنشاء الملف المالي')
    } finally {
      setBusy(false)
    }
  }

  async function createUser(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      await requestJson('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: newPassword }),
      })
      setUsername('')
      setNewPassword('')
      onNotice('تم إنشاء حساب الموظف؛ أرسل له اسم المستخدم وكلمة المرور بأمان')
      await load()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر إنشاء الحساب')
    } finally {
      setBusy(false)
    }
  }

  async function changeAccountPassword(event: FormEvent) {
    event.preventDefault()
    if (!passwordTarget) return
    setBusy(true)
    try {
      await requestJson(`/api/users/${passwordTarget.id}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: newPassword }),
      })
      setPasswordTarget(null)
      setNewPassword('')
      onNotice('تم تغيير كلمة المرور وإبطال جلسات الحساب السابقة')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر تغيير كلمة المرور')
    } finally {
      setBusy(false)
    }
  }

  async function toggleAccount(account: Account) {
    try {
      await requestJson(`/api/users/${account.id}/active`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !account.active }),
      })
      await load()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر تحديث حالة الحساب')
    }
  }

  async function updateOwnPassword(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      await requestJson('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: selfPassword.current, password: selfPassword.next }),
      })
      clearClientSession()
      onNotice('تم تغيير كلمة المرور. سجّل الدخول مجددًا.')
      restartClient()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر تغيير كلمة المرور')
    } finally {
      setBusy(false)
    }
  }

  async function logout() {
    try {
      if (mode === 'online') await requestJson('/api/auth/logout', { method: 'POST' })
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر إنهاء الجلسة على الخادم')
      return
    }
    clearClientSession()
    restartClient()
  }

  async function saveInvoiceSettings(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const payload: Array<[string, string]> = [
        ['invoice_company_name', invoiceSettings.companyName],
        ['invoice_contact_name', invoiceSettings.contactName],
        ['invoice_phone', invoiceSettings.phone],
        ['invoice_email', invoiceSettings.email],
        ['invoice_address', invoiceSettings.address],
        ['invoice_logo_url', invoiceSettings.logoUrl],
        ['invoice_number_prefix', invoiceSettings.numberPrefix],
        ['invoice_number_next', invoiceSettings.nextNumber],
        ['invoice_details', invoiceSettings.details],
        ['invoice_footer_note', invoiceSettings.footerNote],
      ]
      for (const [key, value] of payload) {
        await requestJson(`/api/settings/${key}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ value }),
        })
      }
      onNotice('تم حفظ إعدادات الفاتورة')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ إعدادات الفاتورة')
    } finally {
      setBusy(false)
    }
  }

  async function saveAccentColor() {
    setBusy(true)
    try {
      await requestJson('/api/settings/app_accent_color', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: accentDraft }),
      })
      setSavedAccent(accentDraft)
      onAccentColorChange(accentDraft)
      onNotice('تم حفظ لون التطبيق')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ لون التطبيق')
    } finally {
      setBusy(false)
    }
  }

  async function saveTextColor() {
    setBusy(true)
    try {
      await requestJson('/api/settings/app_text_color', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: textColorDraft }),
      })
      setSavedTextColor(textColorDraft)
      onTextColorChange(textColorDraft)
      onNotice('تم حفظ لون النص')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ لون النص')
    } finally {
      setBusy(false)
    }
  }

  async function saveSubtextColor() {
    setBusy(true)
    try {
      await requestJson('/api/settings/app_subtext_color', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: subtextColorDraft }),
      })
      setSavedSubtextColor(subtextColorDraft)
      onSubtextColorChange(subtextColorDraft)
      onNotice('تم حفظ لون النص الثانوي')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ لون النص الثانوي')
    } finally {
      setBusy(false)
    }
  }

  async function saveCardColor() {
    setBusy(true)
    try {
      await requestJson('/api/settings/app_card_color', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: cardColorDraft }),
      })
      setSavedCardColor(cardColorDraft)
      setSavedCardColorCustomized(true)
      onCardColorChange(cardColorDraft)
      onCardColorCustomizedChange(true)
      setCardColorDraftCustomized(true)
      onNotice('تم حفظ لون البطاقات')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'تعذر حفظ لون البطاقات')
    } finally {
      setBusy(false)
    }
  }

  if (showTelegram) return <TelegramSettings onBack={() => setShowTelegram(false)} onNotice={onNotice} />

  return <main dir="rtl" className="settings-page">
    <header className="settings-header"><div><button type="button" className="secondary" onClick={onBack}><ArrowLeft size={16} /> العودة للحسابات</button><p className="eyebrow">الإعدادات</p><h1>الملفات والاتصال</h1></div>
      <span className={`settings-mode ${mode}`}><i />{mode === 'online' ? <><Cloud size={15} /> متصل</> : <><HardDrive size={15} /> محلي</>}</span>
    </header>
    {loading ? <section className="settings-panel">جارٍ تحميل الإعدادات…</section> : <>
      <section className="settings-panel settings-color-panel">
        <div className="settings-panel-title"><div><p className="eyebrow">المظهر</p><h2>لون التطبيق</h2></div><span className="settings-color-preview" style={{ backgroundColor: accentDraft }} /></div>
        <p className="muted">اختر لون الأزرار والعناصر البارزة. يتغير المظهر فورًا، ويُحفظ الاختيار في قاعدة البيانات المحلية.</p>
        <div className="settings-color-options">
          <div className="settings-color-presets" aria-label="ألوان جاهزة">
            {accentPresets.map((preset) => <button key={preset.color} type="button" className={`settings-color-swatch${accentDraft === preset.color ? ' selected' : ''}`} aria-label={preset.name} title={preset.name} aria-pressed={accentDraft === preset.color}
              style={{ backgroundColor: preset.color } as CSSProperties} onClick={() => { setAccentDraft(preset.color); onAccentColorChange(preset.color) }} />)}
          </div>
          <label className="settings-custom-color">لون مخصص<input aria-label="اختر لونًا مخصصًا" type="color" value={accentDraft} onChange={(event) => { setAccentDraft(event.target.value); onAccentColorChange(event.target.value) }} /></label>
          <button type="button" className="primary" disabled={busy || accentDraft === savedAccent} onClick={() => void saveAccentColor()}>حفظ اللون</button>
        </div>
      </section>
      <section className="settings-panel settings-color-panel">
        <div className="settings-panel-title"><div><p className="eyebrow">المظهر</p><h2>لون النص</h2></div><span className="settings-color-preview" style={{ backgroundColor: textColorDraft }} /></div>
        <p className="muted">لون العناوين والنصوص الأساسية. يظهر التغيير فورًا؛ اضغط حفظ اللون للاحتفاظ به.</p>
        <div className="settings-color-options">
          <label className="settings-custom-color">اختر لون النص<input aria-label="اختر لون النص" type="color" value={textColorDraft} onChange={(event) => { setTextColorDraft(event.target.value); onTextColorChange(event.target.value) }} /></label>
          <button type="button" className="primary" disabled={busy || textColorDraft === savedTextColor} onClick={() => void saveTextColor()}>حفظ لون النص</button>
        </div>
      </section>
      <section className="settings-panel settings-color-panel">
        <div className="settings-panel-title"><div><p className="eyebrow">المظهر</p><h2>لون النص الثانوي</h2></div><span className="settings-color-preview" style={{ backgroundColor: subtextColorDraft }} /></div>
        <p className="muted">لون الشروح والتفاصيل الأقل بروزًا. يظهر التغيير فورًا؛ اضغط حفظ اللون للاحتفاظ به.</p>
        <div className="settings-color-options">
          <label className="settings-custom-color">اختر لون النص الثانوي<input aria-label="اختر لون النص الثانوي" type="color" value={subtextColorDraft} onChange={(event) => { setSubtextColorDraft(event.target.value); onSubtextColorChange(event.target.value) }} /></label>
          <button type="button" className="primary" disabled={busy || subtextColorDraft === savedSubtextColor} onClick={() => void saveSubtextColor()}>حفظ لون النص الثانوي</button>
        </div>
      </section>
      <section className="settings-panel settings-color-panel">
        <div className="settings-panel-title"><div><p className="eyebrow">المظهر</p><h2>لون البطاقات</h2></div><span className="settings-color-preview" style={{ backgroundColor: cardColorDraft }} /></div>
        <p className="muted">يُطبّق هذا اللون على بطاقات التطبيق كلها. يظهر التغيير فورًا؛ اضغط حفظ اللون للاحتفاظ به.</p>
        <div className="settings-color-options">
          <label className="settings-custom-color">اختر لون البطاقات<input aria-label="اختر لون البطاقات" type="color" value={cardColorDraft} onChange={(event) => { setCardColorDraft(event.target.value); setCardColorDraftCustomized(true); onCardColorChange(event.target.value); onCardColorCustomizedChange(true) }} /></label>
          <button type="button" className="primary" disabled={busy || (cardColorDraft === savedCardColor && cardColorDraftCustomized === savedCardColorCustomized)} onClick={() => void saveCardColor()}>حفظ لون البطاقات</button>
        </div>
      </section>

      <section className="settings-panel">
        <div className="settings-panel-title"><div><p className="eyebrow">مساحة العمل</p><h2>الملفات المالية</h2></div><ShieldCheck size={20} /></div>
        <p className="muted">كل ملف مالي محفوظ في قاعدة بيانات منفصلة. الرصيد الافتتاحي يُسجل كحركة دخل ولا يُحذف من السجل.</p>
        <div className="settings-profile-list">{profiles.map((profile) => <div className="settings-profile" key={profile.id}>
          <span><strong>{profile.name}</strong>{profile.id === currentProfileId && <small>الملف الحالي</small>}</span>
          {profile.id !== currentProfileId && <button type="button" className="secondary" onClick={() => { localStorage.setItem('tarish.profileId', profile.id); restartClient() }}>اختيار</button>}
        </div>)}</div>
        {(mode === 'local' || owner) && <form className="settings-inline-form" onSubmit={(event) => void createProfile(event)}>
          <label>اسم الملف<input required maxLength={80} value={profileName} onChange={(event) => setProfileName(event.target.value)} /></label>
          <label>الرصيد الافتتاحي (د.ع)<input required type="number" min="0" step="1" value={initialBalance} onChange={(event) => setInitialBalance(event.target.value)} /></label>
          <button type="submit" className="primary" disabled={busy}><Plus size={15} /> إنشاء ملف</button>
        </form>}
      </section>

      {mode === 'online' && <>
        {owner && <section className="settings-panel">
          <div className="settings-panel-title"><div><p className="eyebrow">إدارة الوصول</p><h2>حسابات الموظفين</h2></div><UsersRound size={20} /></div>
          <p className="muted">للمسؤول صلاحية إدارة جميع الملفات المالية والحسابات. يُمنح كل موظف صلاحية على الملف الذي أُنشئ حسابه ضمنه.</p>
          <div className="settings-account-list">{accounts.map((account) => <div className="settings-account" key={account.id}>
            <UserRound size={18} /><span><strong>{account.username}</strong><small>{account.role === 'owner' ? 'مالك' : 'موظف'} · {account.active ? 'نشط' : 'موقوف'}</small></span>
            {account.role === 'staff' && <>
              <button type="button" className="secondary" onClick={() => { setPasswordTarget(account); setNewPassword('') }}>كلمة مرور</button>
              <button type="button" className="secondary" onClick={() => void toggleAccount(account)}>{account.active ? 'إيقاف' : 'تفعيل'}</button>
            </>}
          </div>)}</div>
          <form className="settings-inline-form" onSubmit={(event) => void createUser(event)}>
            <label>اسم مستخدم جديد<input dir="ltr" required minLength={3} maxLength={40} pattern="[A-Za-z0-9._-]+" autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} /></label>
            <label>كلمة المرور (12 حرفًا على الأقل)<input dir="ltr" required minLength={12} maxLength={256} type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
            <button type="submit" className="primary" disabled={busy}><Plus size={15} /> إضافة موظف</button>
          </form>
          {passwordTarget && <form className="settings-reset-form" onSubmit={(event) => void changeAccountPassword(event)}>
            <p>تعيين كلمة مرور جديدة لـ <bdi dir="ltr">{passwordTarget.username}</bdi></p>
            <label>كلمة المرور الجديدة<input dir="ltr" required minLength={12} maxLength={256} type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
            <button type="button" className="secondary" onClick={() => setPasswordTarget(null)}>إلغاء</button><button type="submit" className="primary" disabled={busy}>حفظ</button>
          </form>}
        </section>}
        <section className="settings-panel">
          <div className="settings-panel-title"><div><p className="eyebrow">حماية الحساب</p><h2>تغيير كلمة المرور</h2></div><KeyRound size={20} /></div>
          <form className="settings-inline-form" onSubmit={(event) => void updateOwnPassword(event)}>
            <label>الحالية<input dir="ltr" required type="password" autoComplete="current-password" value={selfPassword.current} onChange={(event) => setSelfPassword({ ...selfPassword, current: event.target.value })} /></label>
            <label>الجديدة (12 حرفًا على الأقل)<input dir="ltr" required minLength={12} maxLength={256} type="password" autoComplete="new-password" value={selfPassword.next} onChange={(event) => setSelfPassword({ ...selfPassword, next: event.target.value })} /></label>
            <button type="submit" className="primary" disabled={busy}>تغيير كلمة المرور</button>
          </form>
        </section>
      </>}

      <section className="settings-panel">
        <div className="settings-panel-title"><div><p className="eyebrow">الفواتير</p><h2>إعدادات الفاتورة</h2></div><KeyRound size={20} /></div>
        <p className="muted">هذه القيم تُستخدم تلقائياً في منشئ الفواتير، بما في ذلك رقم الفاتورة، بيانات التواصل، الشعار، وملاحظات الورقة.</p>
        <form className="settings-inline-form" onSubmit={(event) => void saveInvoiceSettings(event)}>
          <label>اسم الشركة<input value={invoiceSettings.companyName} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, companyName: event.target.value })} /></label>
          <label>اسم جهة الاتصال<input value={invoiceSettings.contactName} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, contactName: event.target.value })} /></label>
          <label>رقم الهاتف<input value={invoiceSettings.phone} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, phone: event.target.value })} /></label>
          <label>البريد الإلكتروني<input type="email" value={invoiceSettings.email} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, email: event.target.value })} /></label>
          <label>العنوان<input value={invoiceSettings.address} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, address: event.target.value })} /></label>
          <label>رابط الشعار أو مسار الصورة<input value={invoiceSettings.logoUrl} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, logoUrl: event.target.value })} /></label>
          <label>بادئة رقم الفاتورة<input value={invoiceSettings.numberPrefix} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, numberPrefix: event.target.value.toUpperCase() })} /></label>
          <label>رقم الفاتورة التالي<input type="number" min="1" step="1" value={invoiceSettings.nextNumber} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, nextNumber: event.target.value })} /></label>
          <label>تفاصيل الفاتورة<textarea value={invoiceSettings.details} rows={3} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, details: event.target.value })} /></label>
          <label>ملاحظات السداد<textarea value={invoiceSettings.footerNote} rows={3} onChange={(event) => setInvoiceSettings({ ...invoiceSettings, footerNote: event.target.value })} /></label>
          <button type="submit" className="primary" disabled={busy}>حفظ إعدادات الفاتورة</button>
        </form>
      </section>

      <section className="settings-panel settings-actions">
        <div className="settings-panel-title"><div><p className="eyebrow">جلسة التطبيق</p><h2>إعادة التشغيل والاتصال</h2></div><RefreshCw size={20} /></div>
        <p className="muted">إعادة التشغيل تعيدك إلى شاشة اختيار الوضع. لن تحذف الملفات أو الحركات.</p>
        <div className="settings-buttons"><button type="button" className="secondary" onClick={() => setShowTelegram(true)}>إعدادات تيليجرام</button>
          {onOpenInvoice && <button type="button" className="secondary" onClick={onOpenInvoice}>منشئ الفواتير</button>}
          {mode === 'online' && <button type="button" className="secondary" onClick={() => void logout()}>تسجيل الخروج</button>}
          <button type="button" className="primary" onClick={restartClient}><RefreshCw size={15} /> إعادة التشغيل واختيار الوضع</button>
        </div>
      </section>
    </>}
  </main>
}
