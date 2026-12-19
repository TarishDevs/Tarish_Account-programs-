import { useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, Building2, Cloud, HardDrive, RefreshCw } from 'lucide-react'
import {
  apiFetch, clearClientSession, clearSelectedProfile, getSavedServerUrl, getSelectedProfile,
  selectProfile, setLocalServerMode, setOnlineServerMode, setOnlineServerSession,
} from './api-client'
import './Startup.css'

type Profile = { id: string; name: string; role?: 'owner' | 'staff' }
type ServerStatus = { setupRequired: boolean; setupSecretConfigured: boolean; existingProfileCount: number }
type AuthResponse = { token: string; profiles: Profile[]; error?: string }
type Screen = 'home' | 'local-profiles' | 'server-connect' | 'server-login' | 'server-setup' | 'remote-profiles'

async function responseJson<T>(response: Response): Promise<T & { error?: string }> {
  return response.json() as Promise<T & { error?: string }>
}

export default function Startup({ onReady }: { onReady: () => void }) {
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [screen, setScreen] = useState<Screen>('home')
  const [serverUrl, setServerUrl] = useState(getSavedServerUrl() || 'https://tarish.iq')
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [setupSecret, setSetupSecret] = useState('')
  const [profileName, setProfileName] = useState('')
  const [initialBalance, setInitialBalance] = useState('0')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [showPasswordHelp, setShowPasswordHelp] = useState(false)

  async function openLocal() {
    setBusy(true)
    setNotice('')
    try {
      setLocalServerMode()
      const response = await apiFetch('/api/profiles')
      const result = await responseJson<Profile[]>(response)
      if (!response.ok) throw new Error(result.error || 'تعذر تحميل الملفات المحلية')
      setProfiles(result)
      const selected = result.find((profile) => profile.id === getSelectedProfile())
      if (selected) {
        onReady()
        return
      }
      clearSelectedProfile()
      setScreen('local-profiles')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تحميل الملفات المحلية')
    } finally {
      setBusy(false)
    }
  }

  async function connectToServer(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    try {
      setOnlineServerMode(serverUrl)
      const response = await apiFetch('/api/auth/status')
      const status = await responseJson<ServerStatus>(response)
      if (!response.ok) throw new Error(status.error || 'تعذر الاتصال بالخادم')
      setServerStatus(status)
      if (status.setupRequired) {
        if (!status.setupSecretConfigured) throw new Error('إعداد الخادم ناقص: يجب على مدير الخادم ضبط رمز الإعداد الآمن أولاً')
        setScreen('server-setup')
      } else {
        setScreen('server-login')
      }
    } catch (error) {
      clearClientSession()
      setNotice(error instanceof Error ? error.message : 'تعذر الاتصال بالخادم')
    } finally {
      setBusy(false)
    }
  }

  function chooseProfile(profile: Profile) {
    selectProfile(profile.id)
    onReady()
  }

  function acceptSession(session: AuthResponse) {
    if (!session.profiles.length) throw new Error('لا يوجد ملف مالي مخصص لهذا الحساب. اطلب من المسؤول منحك صلاحية الوصول.')
    setOnlineServerSession(session.token)
    setProfiles(session.profiles)
    setPassword('')
    setSetupSecret('')
    if (session.profiles.length === 1) {
      chooseProfile(session.profiles[0])
    } else {
      setScreen('remote-profiles')
    }
  }

  async function login(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    try {
      const response = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })
      const result = await responseJson<AuthResponse>(response)
      if (!response.ok) throw new Error(result.error || 'تعذر تسجيل الدخول')
      acceptSession(result)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تسجيل الدخول')
    } finally {
      setBusy(false)
    }
  }

  async function setupAdmin(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    try {
      const response = await apiFetch('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupSecret,
          username,
          password,
          profileName: serverStatus?.existingProfileCount ? undefined : profileName,
          initialBalance: Number(initialBalance),
        }),
      })
      const result = await responseJson<AuthResponse>(response)
      if (!response.ok) throw new Error(result.error || 'تعذر إعداد حساب المسؤول')
      acceptSession(result)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر إعداد حساب المسؤول')
    } finally {
      setBusy(false)
    }
  }

  function goHome() {
    clearClientSession()
    setNotice('')
    setShowPasswordHelp(false)
    setScreen('home')
  }

  return <main dir="rtl" className="startup-page">
    <section className="startup-card">
      <div className="startup-brand"><span className="brand-mark">T</span><div><strong>Tarish Core</strong><small>الحسابات المحلية والمشتركة</small></div></div>
      {screen === 'home' && <>
        <p className="eyebrow">اختر مساحة العمل</p><h1>كيف تريد الاتصال؟</h1>
        <p className="muted">البيانات المحلية تبقى على هذا الجهاز. الاتصال بالخادم يشارك الملفات المالية بين المستخدمين وفق صلاحياتهم.</p>
        <div className="startup-choices">
          <button type="button" className="startup-choice" disabled={busy} onClick={() => void openLocal()}>
            {busy ? <RefreshCw size={23} /> : <HardDrive size={23} />}<strong>الملفات المحلية</strong><span>استخدم بيانات هذا الجهاز فقط.</span>
          </button>
          <button type="button" className="startup-choice" disabled={busy} onClick={() => { setNotice(''); setScreen('server-connect') }}>
            <Cloud size={23} /><strong>الاتصال بخادم الشركة</strong><span>مزامنة مباشرة للبيانات عبر الخادم الآمن.</span>
          </button>
        </div>
      </>}

      {screen === 'local-profiles' && <>
        <p className="eyebrow">وضع محلي · دون حساب</p><h1>اختر ملفًا ماليًا</h1>
        <div className="startup-profiles">{profiles.map((profile) => <button type="button" className="startup-profile" key={profile.id} onClick={() => chooseProfile(profile)}><Building2 size={18} /><span>{profile.name}</span><ArrowLeft size={16} /></button>)}</div>
        <button type="button" className="secondary" onClick={goHome}><ArrowLeft size={15} /> رجوع</button>
      </>}

      {screen === 'server-connect' && <>
        <p className="eyebrow">خادم الشركة · HTTPS</p><h1>عنوان الخادم</h1>
        <p className="muted">استخدم عنوان HTTPS الذي تم إعداد شهادة الأمان له. لا تستخدم عنوان IP غير مشفر.</p>
        <form className="startup-form" onSubmit={(event) => void connectToServer(event)}>
          <label>عنوان الخادم<input dir="ltr" type="url" required placeholder="https://tarish.iq" value={serverUrl} onChange={(event) => setServerUrl(event.target.value)} /></label>
          <div className="startup-actions"><button type="button" className="secondary" onClick={goHome}>رجوع</button><button type="submit" className="primary" disabled={busy}>{busy ? <RefreshCw size={16} /> : <Cloud size={16} />} اتصال آمن</button></div>
        </form>
      </>}

      {screen === 'server-login' && <>
        <p className="eyebrow">اتصال آمن بالخادم</p><h1>تسجيل الدخول</h1>
        <form className="startup-form" onSubmit={(event) => void login(event)}>
          <label>اسم المستخدم<input dir="ltr" required minLength={3} maxLength={40} autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} /></label>
          <label>كلمة المرور<input dir="ltr" required minLength={12} maxLength={256} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          <div className="startup-actions"><button type="button" className="secondary" onClick={() => setScreen('server-connect')}>تغيير الخادم</button><button type="submit" className="primary" disabled={busy}>{busy ? <RefreshCw size={16} /> : null} دخول</button></div>
          <button type="button" className="startup-forgot-link" aria-expanded={showPasswordHelp} onClick={() => setShowPasswordHelp((visible) => !visible)}>نسيت كلمة المرور؟</button>
          {showPasswordHelp && <p className="startup-password-help" role="status">تواصل مع مالك الملف المالي ليعيّن كلمة مرور جديدة من الإعدادات. إذا كنت المالك، فتواصل مع مسؤول الخادم.</p>}
        </form>
      </>}

      {screen === 'server-setup' && <>
        <p className="eyebrow">الإعداد الأول · المسؤول</p><h1>إنشاء حساب المسؤول</h1>
        <p className="muted">{serverStatus?.existingProfileCount ? 'سيحصل المسؤول على صلاحية إدارة جميع الملفات المالية الموجودة على الخادم.' : 'سيُنشأ ملف مالي جديد، ويمكن إضافة المستخدمين والملفات الأخرى لاحقًا.'}</p>
        <form className="startup-form" onSubmit={(event) => void setupAdmin(event)}>
          <label>رمز الإعداد المؤقت<input dir="ltr" required type="password" autoComplete="off" value={setupSecret} onChange={(event) => setSetupSecret(event.target.value)} /></label>
          <label>اسم مستخدم المسؤول<input dir="ltr" required minLength={3} maxLength={40} pattern="[A-Za-z0-9._-]+" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} /></label>
          <label>كلمة المرور (12 حرفًا على الأقل)<input dir="ltr" required minLength={12} maxLength={256} type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {!serverStatus?.existingProfileCount && <>
            <label>اسم الملف المالي<input required maxLength={80} value={profileName} onChange={(event) => setProfileName(event.target.value)} /></label>
            <label>الرصيد الافتتاحي (د.ع)<input required type="number" min="0" step="1" value={initialBalance} onChange={(event) => setInitialBalance(event.target.value)} /></label>
          </>}
          <div className="startup-actions"><button type="button" className="secondary" onClick={() => setScreen('server-connect')}>رجوع</button><button type="submit" className="primary" disabled={busy}>{busy ? <RefreshCw size={16} /> : null} إعداد آمن</button></div>
        </form>
      </>}

      {screen === 'remote-profiles' && <>
        <p className="eyebrow">تم التحقق من الحساب</p><h1>اختر ملفًا ماليًا</h1>
        <p className="muted">ستظهر لك الملفات التي منحك المسؤول صلاحية الوصول إليها فقط.</p>
        <div className="startup-profiles">{profiles.map((profile) => <button type="button" className="startup-profile" key={profile.id} onClick={() => chooseProfile(profile)}><Building2 size={18} /><span>{profile.name}<small>{profile.role === 'owner' ? 'مسؤول الملف' : 'مستخدم'}</small></span><ArrowLeft size={16} /></button>)}</div>
        <button type="button" className="secondary" onClick={goHome}><ArrowLeft size={15} /> رجوع</button>
      </>}

      {notice && <p role="alert" className="startup-notice">{notice}</p>}
      {busy && <p className="startup-hint"><RefreshCw size={15} /> جارٍ الاتصال…</p>}
    </section>
  </main>
}
