import { useState } from 'react'
import { ArrowLeft, Building2, HardDrive, RefreshCw } from 'lucide-react'
import { apiFetch, clearSelectedProfile, getSelectedProfile, selectProfile, setLocalServerMode } from './api-client'
import './Startup.css'

type Profile = { id: string; name: string }

export default function Startup({ onReady }: { onReady: () => void }) {
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [choosingProfile, setChoosingProfile] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  async function openLocal() {
    setBusy(true)
    setNotice('')
    try {
      setLocalServerMode()
      const response = await apiFetch('/api/profiles')
      const result = await response.json() as Profile[] & { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر تحميل الملفات المحلية')
      setProfiles(result)
      const selected = result.find((profile) => profile.id === getSelectedProfile())
      if (selected) {
        onReady()
        return
      }
      clearSelectedProfile()
      setChoosingProfile(true)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تحميل الملفات المحلية')
    } finally {
      setBusy(false)
    }
  }

  function enterProfile(profile: Profile) {
    selectProfile(profile.id)
    onReady()
  }

  return <main dir="rtl" className="startup-page">
    <section className="startup-card">
      <div className="startup-brand"><span className="brand-mark">T</span><div><strong>Tarish Core</strong><small>دفتر الحسابات المحلي</small></div></div>
      {!choosingProfile ? <>
        <p className="eyebrow">مساحة عمل محلية</p><h1>بياناتك على هذا الجهاز</h1>
        <p className="muted">تُحفظ الحسابات والملفات المالية محليًا في قاعدة بيانات SQLite.</p>
        <div className="startup-choices">
          <button type="button" className="startup-choice" disabled={busy} onClick={() => void openLocal()}>
            {busy ? <RefreshCw size={23} /> : <HardDrive size={23} />}<strong>فتح الملفات المحلية</strong><span>استخدم Tarish على هذا الجهاز فقط.</span>
          </button>
        </div>
      </> : <>
        <p className="eyebrow">وضع محلي · دون حساب</p><h1>اختر ملفًا ماليًا</h1>
        <div className="startup-profiles">{profiles.map((profile) => <button type="button" className="startup-profile" key={profile.id} onClick={() => enterProfile(profile)}><Building2 size={18} /><span>{profile.name}</span><ArrowLeft size={16} /></button>)}</div>
        <button type="button" className="secondary" onClick={() => setChoosingProfile(false)}><ArrowLeft size={15} /> رجوع</button>
      </>}
      {notice && <p role="alert" className="startup-notice">{notice}</p>}
      {busy && <p className="startup-hint"><RefreshCw size={15} /> جارٍ تحميل الملفات المحلية…</p>}
    </section>
  </main>
}
