export type ClientMode = 'local' | 'online'

const serverUrlKey = 'tarish.serverUrl'
const modeKey = 'tarish.mode'
const tokenKey = 'tarish.sessionToken'
const profileKey = 'tarish.profileId'
const localServer = 'http://localhost:3001'

export function getSavedServerUrl(): string {
  return localStorage.getItem(serverUrlKey) || ''
}

export function getClientMode(): ClientMode | null {
  const mode = localStorage.getItem(modeKey)
  return mode === 'local' || mode === 'online' ? mode : null
}

export function setClientMode(mode: ClientMode): void {
  localStorage.setItem(modeKey, mode)
}

export function setServerUrl(value: string): void {
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new Error('أدخل عنوان الخادم بصيغة صحيحة')
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
    throw new Error('الاتصال بالخادم عبر الإنترنت يتطلب HTTPS')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error('أدخل النطاق الأساسي للخادم دون مسار أو بيانات دخول')
  }
  localStorage.setItem(serverUrlKey, parsed.origin)
}

export function setLocalServerMode(): void {
  localStorage.setItem(serverUrlKey, localServer)
  localStorage.setItem(modeKey, 'local')
  localStorage.removeItem(tokenKey)
}

export function setOnlineServerMode(serverUrl: string): void {
  setServerUrl(serverUrl)
  localStorage.setItem(modeKey, 'online')
  localStorage.removeItem(tokenKey)
  localStorage.removeItem(profileKey)
}

export function setOnlineServerSession(token: string): void {
  localStorage.setItem(modeKey, 'online')
  localStorage.setItem(tokenKey, token)
}

export function selectProfile(profileId: string): void {
  localStorage.setItem(profileKey, profileId)
}

export function getSelectedProfile(): string | null {
  return localStorage.getItem(profileKey)
}

export function clearSelectedProfile(): void {
  localStorage.removeItem(profileKey)
}

export function clearClientSession(): void {
  localStorage.removeItem(modeKey)
  localStorage.removeItem(tokenKey)
  localStorage.removeItem(profileKey)
}

export function resetClientSelection(): void {
  localStorage.removeItem(modeKey)
}

export function apiUrl(path: string): string {
  const mode = getClientMode()
  const base = mode === 'local' ? localServer : getSavedServerUrl()
  if (!base) throw new Error('اختر وضع الاتصال بالخادم أولًا')
  return `${base}${path.startsWith('/') ? path : `/${path}`}`
}

export async function apiFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const path = input instanceof URL ? input.toString() : input
  const url = path.startsWith('/api/') ? apiUrl(path) : path
  const headers = new Headers(init?.headers)
  const mode = getClientMode()
  const token = localStorage.getItem(tokenKey)
  const profileId = localStorage.getItem(profileKey)
  if (mode === 'online' && token) headers.set('Authorization', `Bearer ${token}`)
  if (profileId) headers.set('X-Tarish-Profile', profileId)
  return fetch(url, { ...init, headers })
}

export function restartClient(): void {
  resetClientSelection()
  if (window.tarishDesktop?.restart) void window.tarishDesktop.restart()
  else window.location.reload()
}
