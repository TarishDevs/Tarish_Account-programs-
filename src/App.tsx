import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Banknote, CalendarDays, ClipboardCheck,
  FileSpreadsheet, FileText, Pencil, Plus, Repeat2, Search, Settings2, ShieldCheck, Smartphone, Undo2, UsersRound, Wallet, X,
} from 'lucide-react'
import './App.css'
import { createPdfHtml } from './pdf-report'
import WorkersModule from './Workers'
import AttendanceModule from './Attendance'
import AdjustmentsModule from './Adjustments'
import PayrollModule from './Payroll'
import InvoiceModule from './Invoice'
import DebtsModule from './Debts'
import RecurringModule, { RecurringWidget } from './Recurring'
import Settings from './Settings'
import { apiFetch } from './api-client'

type Direction = 'in' | 'out'
type Status = 'active' | 'voided'
type Transaction = {
  id: number
  amount: number
  occurred_at: string
  business_date: string
  direction: Direction
  category: string
  payment_method: string
  description: string
  reference: string
  status: Status
  can_edit: number
  recurring_template_id?: number | null
}
type DailySummary = {
  date: string
  today: string
  isClosed: boolean
  closedAt: string | null
  openingBalance: number
  totalIn: number
  totalOut: number
  closingBalance: number
  activeCount: number
  cancelledCount: number
  cancelledValue: number
  floatsGiven: number
  floatsSettled: number
  floatsOutstanding: number
  floatTrackingAvailable: boolean
  totalVariance: number | null
  cashCountIqd: number | null
  cashDifferenceIqd: number | null
  transactionCount: number
  driftWarning: boolean
}
type MonthlyDay = { date: string; totalIn: number; totalOut: number; activeCount: number }
type MonthlySummary = {
  month: string
  totalIn: number
  totalOut: number
  activeCount: number
  openingBalance: number
  closingBalance: number
  categories: { category: string; direction: Direction; amount: number }[]
  days: MonthlyDay[]
}
type RecurringMonthlySummary = {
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

const api = '/api'
const defaultAccentColor = '#d6f25d'
function defaultTextColor(): string {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e5ece7' : '#17211f'
}
function defaultSubtextColor(): string {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? '#a9b6ad' : '#738079'
}
function defaultCardColor(): string {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? '#202824' : '#ffffff'
}
const transactionCategories = ['التأمينات', 'شحن محفظة', 'استرجاع تأمينات', 'سعر طلب', 'أخرى']
const categoryDirections: Record<string, Direction> = {
  التأمينات: 'in',
  'شحن محفظة': 'in',
  'استرجاع تأمينات': 'out',
  'شحن بطائق': 'in',
  'شحن بطاقة': 'in',
}
const money = (value: number) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)} د.ع`
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

function accentInk(color: string): string {
  const channels = color.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i)
  if (!channels) return '#173b32'
  const [red, green, blue] = channels.slice(1).map((value) => parseInt(value, 16) / 255)
  const luminance = [red, green, blue].map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
  return luminance > 0.42 ? '#173b32' : '#ffffff'
}

function businessDateNow(rollover = '00:00'): string {
  const [hours, minutes] = rollover.split(':').map(Number)
  return new Date(Date.now() + 3 * 60 * 60 * 1000 - (hours * 60 + minutes) * 60 * 1000).toISOString().slice(0, 10)
}

function shiftDate(date: string, amount: number): string {
  const shifted = new Date(`${date}T12:00:00.000Z`)
  shifted.setUTCDate(shifted.getUTCDate() + amount)
  return shifted.toISOString().slice(0, 10)
}

function displayDate(date: string): string {
  const [year, month, day] = date.split('-')
  return `${day}/${month}/${year}`
}

function weekdayName(date: string): string {
  return new Intl.DateTimeFormat('ar-IQ', { weekday: 'long', timeZone: 'Asia/Baghdad' }).format(new Date(`${date}T12:00:00+03:00`))
}

function displayTime(date: string): string {
  return new Intl.DateTimeFormat('ar-IQ', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Baghdad' }).format(new Date(date))
}

function App() {
  const initialToday = businessDateNow()
  const firstDay = useRef(initialToday)
  const [today, setToday] = useState(initialToday)
  const [dayRollover, setDayRollover] = useState('00:00')
  const [accentColor, setAccentColor] = useState(defaultAccentColor)
  const [textColor, setTextColor] = useState(defaultTextColor)
  const [subtextColor, setSubtextColor] = useState(defaultSubtextColor)
  const [cardColor, setCardColor] = useState(defaultCardColor)
  const [cardColorCustomized, setCardColorCustomized] = useState(false)
  const [selectedDay, setSelectedDay] = useState(initialToday)
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [summary, setSummary] = useState<DailySummary | null>(null)
  const [debtsTotal, setDebtsTotal] = useState<number | null>(null)
  const [previousSummary, setPreviousSummary] = useState<DailySummary | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [monthly, setMonthly] = useState<MonthlySummary | null>(null)
  const [monthlyLoading, setMonthlyLoading] = useState(true)
  const summaryRequestId = useRef(0)
  const transactionsRequestId = useRef(0)
  const monthlyRequestId = useRef(0)
  const debtsRequestId = useRef(0)
  const dashboardRefreshInProgress = useRef(false)
  const [currency, setCurrency] = useState('IQD')
  const [filter, setFilter] = useState({ search: '', direction: 'all', status: 'all' })
  const [showForm, setShowForm] = useState(false)
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null)
  const [notice, setNotice] = useState('')
  const [pendingVoid, setPendingVoid] = useState<number | null>(null)
  const [voidReason, setVoidReason] = useState('إلغاء العملية')
  const [showExport, setShowExport] = useState(false)
  const [exportPeriod, setExportPeriod] = useState('daily')
  const [exportFormat, setExportFormat] = useState('both')
  const [exportFrom, setExportFrom] = useState(initialToday)
  const [exportTo, setExportTo] = useState(initialToday)
  const [includeCancelled, setIncludeCancelled] = useState(true)
  const [includeFloats, setIncludeFloats] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [savedExport, setSavedExport] = useState<{ path: string; folder: string } | null>(null)
  const [showWorkers, setShowWorkers] = useState(false)
  const [showAttendance, setShowAttendance] = useState(false)
  const [showAdjustments, setShowAdjustments] = useState(false)
  const [showPayroll, setShowPayroll] = useState(false)
  const [showInvoice, setShowInvoice] = useState(false)
  const [showDebts, setShowDebts] = useState(false)
  const [showRecurring, setShowRecurring] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showCloseDialog, setShowCloseDialog] = useState(false)
  const [cashCount, setCashCount] = useState('')
  const latestSummary = useRef<DailySummary | null>(null)
  const [animationStart, setAnimationStart] = useState<DailySummary | null>(null)
  const isPastDay = selectedDay < today
  const currentSummary = summary?.date === selectedDay ? summary : null
  const currentMonthlySummary = monthly?.month === selectedDay.slice(0, 7) ? monthly : null
  const previousDaySummary = previousSummary?.date === shiftDate(selectedDay, -1) ? previousSummary : null
  const selectedDayClosed = !currentSummary || currentSummary.isClosed
  const dashboardActive = !showWorkers && !showAttendance && !showAdjustments && !showPayroll
    && !showInvoice && !showDebts && !showRecurring && !showSettings

  useEffect(() => {
    document.documentElement.style.setProperty('--app-accent', accentColor)
    document.documentElement.style.setProperty('--app-accent-ink', accentInk(accentColor))
  }, [accentColor])

  useEffect(() => {
    document.documentElement.style.setProperty('--app-text-color', textColor)
  }, [textColor])

  useEffect(() => {
    const root = document.documentElement
    if (cardColorCustomized) root.style.setProperty('--app-card-color', cardColor)
    else root.style.removeProperty('--app-card-color')
  }, [cardColor, cardColorCustomized])

  useEffect(() => {
    document.documentElement.style.setProperty('--app-subtext-color', subtextColor)
  }, [subtextColor])

  function monthlyCategoryTotal(categories: string[], direction: Direction): number | null {
    if (!currentMonthlySummary) return null
    const categorySet = new Set(categories)
    return currentMonthlySummary.categories
      .filter((item) => categorySet.has(item.category) && item.direction === direction)
      .reduce((sum, item) => sum + item.amount, 0)
  }

  const loadTransactions = useCallback(async (date: string) => {
    const requestId = ++transactionsRequestId.current
    const previousDate = shiftDate(date, -1)
    const [response, previousResponse] = await Promise.all([
      apiFetch(`${api}/transactions?date=${encodeURIComponent(date)}`),
      apiFetch(`${api}/transactions?date=${encodeURIComponent(previousDate)}`),
    ])
    if (!response.ok || !previousResponse.ok) throw new Error('تعذر تحميل الحركات')
    const [current, previous] = await Promise.all([
      response.json() as Promise<Transaction[]>,
      previousResponse.json() as Promise<Transaction[]>,
    ])
    if (requestId === transactionsRequestId.current) setTransactions([...current, ...previous])
  }, [])

  async function loadSettings() {
    const response = await apiFetch(`${api}/settings`)
    if (!response.ok) throw new Error('تعذر تحميل الإعدادات المحلية')
    const settings = await response.json() as Record<string, string>
    setCurrency(settings.currency || 'IQD')
    setAccentColor(/^#[\da-f]{6}$/i.test(settings.app_accent_color || '') ? settings.app_accent_color : defaultAccentColor)
    setTextColor(/^#[\da-f]{6}$/i.test(settings.app_text_color || '') ? settings.app_text_color : defaultTextColor())
    setSubtextColor(/^#[\da-f]{6}$/i.test(settings.app_subtext_color || '') ? settings.app_subtext_color : defaultSubtextColor())
    const storedCardColor = settings.app_card_color || ''
    const hasCardColor = /^#[\da-f]{6}$/i.test(storedCardColor)
    setCardColor(hasCardColor ? storedCardColor : defaultCardColor())
    setCardColorCustomized(hasCardColor)
    const rollover = settings.day_rollover_time || '00:00'
    setDayRollover(rollover)
    const currentBusinessDay = businessDateNow(rollover)
    setToday(currentBusinessDay)
    setSelectedDay((current) => current === firstDay.current ? currentBusinessDay : current)
  }

  const refreshSummary = useCallback(async (date: string) => {
    const requestId = ++summaryRequestId.current
    try {
      const previousDate = shiftDate(date, -1)
      const [response, previousResponse] = await Promise.all([
        apiFetch(`${api}/summary/daily?date=${encodeURIComponent(date)}`),
        apiFetch(`${api}/summary/daily?date=${encodeURIComponent(previousDate)}`),
      ])
      const data = await response.json() as DailySummary & { error?: string }
      const previous = await previousResponse.json() as DailySummary & { error?: string }
      if (!response.ok) throw new Error(data.error || 'تعذر تحميل ملخص اليوم')
      if (!previousResponse.ok) throw new Error(previous.error || 'تعذر تحميل مقارنة اليوم السابق')
      if (requestId !== summaryRequestId.current) return
      setAnimationStart(latestSummary.current)
      latestSummary.current = data
      setSummary(data)
      setPreviousSummary(previous)
      setToday(data.today)
    } catch (error) {
      if (requestId === summaryRequestId.current) setNotice(error instanceof Error ? error.message : 'تعذر تحميل ملخص اليوم')
    } finally {
      if (requestId === summaryRequestId.current) setSummaryLoading(false)
    }
  }, [])

  const loadMonthly = useCallback(async (month: string) => {
    const requestId = ++monthlyRequestId.current
    try {
      const response = await apiFetch(`${api}/summary/monthly?month=${encodeURIComponent(month)}`)
      const data = await response.json() as MonthlySummary & { error?: string }
      if (!response.ok) throw new Error(data.error || 'تعذر تحميل ملخص الشهر')
      if (requestId === monthlyRequestId.current) setMonthly(data)
    } catch (error) {
      if (requestId === monthlyRequestId.current) setNotice(error instanceof Error ? error.message : 'تعذر تحميل ملخص الشهر')
    } finally {
      if (requestId === monthlyRequestId.current) setMonthlyLoading(false)
    }
  }, [])

  const loadDebtsTotal = useCallback(async () => {
    const requestId = ++debtsRequestId.current
    try {
      const response = await apiFetch(`${api}/debts`)
      const debtors = await response.json() as { outstanding_iqd: number }[] & { error?: string }
      if (!response.ok) throw new Error(debtors.error || 'تعذر تحميل إجمالي الديون')
      if (requestId === debtsRequestId.current) {
        setDebtsTotal(debtors.reduce((sum, debtor) => sum + debtor.outstanding_iqd, 0))
      }
    } catch (error) {
      if (requestId === debtsRequestId.current) setNotice(error instanceof Error ? error.message : 'تعذر تحميل إجمالي الديون')
    }
  }, [])

  const refreshDashboard = useCallback(async (date: string) => {
    await Promise.all([
      loadTransactions(date).catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'تعذر تحميل الحركات')),
      refreshSummary(date),
      loadMonthly(date.slice(0, 7)),
      loadDebtsTotal(),
    ])
  }, [loadDebtsTotal, loadMonthly, loadTransactions, refreshSummary])

  useEffect(() => {
    void loadSettings().catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'تعذر تحميل الإعدادات المحلية'))
  }, [])

  useEffect(() => {
    void loadTransactions(selectedDay).catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'تعذر تحميل الحركات'))
  }, [loadTransactions, selectedDay])

  useEffect(() => {
    const timer = window.setInterval(() => setToday(businessDateNow(dayRollover)), 60_000)
    return () => window.clearInterval(timer)
  }, [dayRollover])

  useEffect(() => {
    void refreshSummary(selectedDay)
  }, [refreshSummary, selectedDay])

  useEffect(() => {
    void loadDebtsTotal()
  }, [loadDebtsTotal, showDebts])

  useEffect(() => {
    void loadMonthly(selectedDay.slice(0, 7))
  }, [loadMonthly, selectedDay])

  useEffect(() => {
    if (!dashboardActive) return
    let active = true
    const refresh = () => {
      if (!active || dashboardRefreshInProgress.current || document.visibilityState === 'hidden') return
      dashboardRefreshInProgress.current = true
      void refreshDashboard(selectedDay).finally(() => {
        dashboardRefreshInProgress.current = false
      })
    }
    const timer = window.setInterval(refresh, 5_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [dashboardActive, refreshDashboard, selectedDay])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        const next = shiftDate(selectedDay, -1)
        if (next <= today && next !== selectedDay) {
          setSummaryLoading(true)
          setMonthlyLoading(true)
          setSelectedDay(next)
        }
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        const next = shiftDate(selectedDay, 1)
        if (next <= today && next !== selectedDay) {
          setSummaryLoading(true)
          setMonthlyLoading(true)
          setSelectedDay(next)
        }
      } else if (event.key.toLowerCase() === 't') {
        if (selectedDay !== today) {
          setSummaryLoading(true)
          setMonthlyLoading(true)
          setSelectedDay(today)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedDay, today])

  const visible = useMemo(() => transactions.filter((item) => {
    const query = filter.search.toLowerCase()
    return item.business_date === selectedDay
      && (filter.direction === 'all' || item.direction === filter.direction)
      && (filter.status === 'all' || item.status === filter.status)
      && (!query || `${item.description} ${item.category} ${item.reference}`.toLowerCase().includes(query))
  }), [transactions, filter, selectedDay])
  function selectDay(date: string) {
    if (date === selectedDay) return
    if (date > today) {
      setNotice('لا يمكن اختيار تاريخ مستقبلي')
      return
    }
    setSummaryLoading(true)
    setMonthlyLoading(true)
    setSelectedDay(date)
  }

  function changeMonth(nextMonth: string) {
    const dayNumber = Number(selectedDay.slice(-2))
    const [year, monthNumber] = nextMonth.split('-').map(Number)
    const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
    const target = `${nextMonth}-${String(Math.min(dayNumber, lastDay)).padStart(2, '0')}`
    selectDay(target > today ? today : target)
  }

  function openDailyExport() {
    setExportPeriod('daily')
    setShowExport(true)
  }

  function openTransactionForm(transaction: Transaction | null = null) {
    setNotice('')
    setEditingTransaction(transaction)
    setShowForm(true)
  }

  function voidTransaction(id: number) {
    setVoidReason('إلغاء العملية')
    setPendingVoid(id)
  }

  async function confirmVoid() {
    if (pendingVoid === null) return
    try {
      const response = await apiFetch(`${api}/transactions/${pendingVoid}/void`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: voidReason.trim() || 'إلغاء العملية' }),
      })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر إلغاء الحركة')
      setNotice('تم إلغاء العملية مع حفظها في السجل')
      setPendingVoid(null)
      setSummaryLoading(true)
      await refreshDashboard(selectedDay)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر إلغاء الحركة')
    }
  }

  async function restoreTransaction(id: number) {
    if (!window.confirm('هل تريد استعادة هذه الحركة؟ ستعود الحركة الأصلية إلى الحساب مع الاحتفاظ بسجل الإلغاء والتدقيق.')) return
    try {
      const response = await apiFetch(`${api}/transactions/${id}/restore`, { method: 'POST' })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذرت استعادة الحركة')
      setNotice('تمت استعادة الحركة الأصلية مع الاحتفاظ بسجل التدقيق')
      setSummaryLoading(true)
      await refreshDashboard(selectedDay)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذرت استعادة الحركة')
    }
  }

  async function closeSelectedDay() {
    const count = Number(cashCount)
    if (!Number.isSafeInteger(count) || count < 0) {
      setNotice('أدخل عدّ النقد كعدد صحيح موجب أو صفر بالدينار العراقي')
      return
    }
    try {
      const response = await apiFetch(`${api}/summary/daily/${selectedDay}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cashCountIqd: count }),
      })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر إغلاق اليوم')
      setShowCloseDialog(false)
      setCashCount('')
      setNotice(`تم إغلاق يوم ${displayDate(selectedDay)} وحفظ لقطة الإغلاق`)
      setSummaryLoading(true)
      await refreshDashboard(selectedDay)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر إغلاق اليوم')
    }
  }

  async function exportReport() {
    if (exportPeriod === 'custom' && (!exportFrom || !exportTo || exportFrom > exportTo)) {
      setNotice('اختر فترة صحيحة للتقرير')
      return
    }
    setExporting(true)
    setSavedExport(null)
    const query = new URLSearchParams({ period: exportPeriod, includeCancelled: String(includeCancelled), includeFloats: String(includeFloats) })
    if (exportPeriod === 'daily') query.set('date', selectedDay)
    if (exportPeriod === 'custom') {
      query.set('from', exportFrom)
      query.set('to', exportTo)
    }
    let report: Parameters<typeof createPdfHtml>[0]
    try {
      const dataResponse = await apiFetch(`${api}/export-data?${query}`)
      report = await dataResponse.json() as Parameters<typeof createPdfHtml>[0]
      if (!dataResponse.ok) throw new Error('error' in report ? String(report.error) : 'تعذر إعداد التقرير')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر إعداد التقرير')
      setExporting(false)
      return
    }
    const iso = (display: string) => display.split('/').reverse().join('-')
    const fromIso = iso(report.from)
    const toIso = iso(report.to)
    const stem = fromIso === toIso ? `Tarish_Accounting_${fromIso}` : `Tarish_Accounting_${fromIso}_to_${toIso}`
    try {
      const outputs: { cancelled: boolean; path?: string; folder?: string }[] = []
      if (exportFormat === 'excel' || exportFormat === 'both') {
        const response = await apiFetch(`${api}/export/${exportPeriod}?${query}`)
        if (!response.ok) throw new Error('تعذر إنشاء ملف Excel')
        const bytes = Array.from(new Uint8Array(await response.arrayBuffer()))
        outputs.push(await window.tarishDesktop.saveExcel({ filename: `${stem}.xlsx`, bytes }))
      }
      if (outputs.every((output) => !output.cancelled) && (exportFormat === 'pdf' || exportFormat === 'both')) {
        outputs.push(await window.tarishDesktop.savePdf({ filename: `${stem}.pdf`, html: createPdfHtml(report), generatedAt: report.generatedAt }))
      }
      const saved = outputs.filter((output) => !output.cancelled && output.path && output.folder).at(-1)
      if (saved?.path && saved.folder) {
        setSavedExport({ path: saved.path, folder: saved.folder })
        setNotice(outputs.some((output) => output.cancelled) ? 'تم حفظ الملف الأول وإلغاء حفظ الملف الثاني' : 'تم حفظ التقرير بنجاح')
      } else setNotice('تم إلغاء حفظ التقرير')
      setShowExport(false)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر حفظ التقرير')
    } finally {
      setExporting(false)
    }
  }

  if (showWorkers) return <WorkersModule onBack={() => setShowWorkers(false)} />
  if (showAttendance) return <AttendanceModule onBack={() => setShowAttendance(false)} />
  if (showAdjustments) return <AdjustmentsModule onBack={() => setShowAdjustments(false)} />
  if (showPayroll) return <PayrollModule onBack={() => setShowPayroll(false)} />
  if (showInvoice) return <InvoiceModule onBack={() => setShowInvoice(false)} onNotice={setNotice} />
  if (showDebts) return <DebtsModule onBack={() => setShowDebts(false)} />
  if (showRecurring) return <RecurringModule onBack={() => setShowRecurring(false)} onNotice={setNotice} />
  if (showSettings) return <Settings onBack={() => setShowSettings(false)} onNotice={setNotice} onOpenInvoice={() => { setShowSettings(false); setShowInvoice(true) }} accentColor={accentColor} onAccentColorChange={setAccentColor} textColor={textColor} onTextColorChange={setTextColor} subtextColor={subtextColor} onSubtextColorChange={setSubtextColor} cardColor={cardColor} cardColorCustomized={cardColorCustomized} onCardColorChange={setCardColor} onCardColorCustomizedChange={setCardColorCustomized} />

  return <main dir="rtl" className={isPastDay ? 'dashboard past-day' : 'dashboard'}>
    <header className="topbar">
      <div className="brand"><span className="brand-mark">T</span><div><strong>Tarish</strong><small>دفتر الحسابات المحلي</small></div></div>
      <nav className="top-navigation" aria-label="أقسام التطبيق">
        <button type="button" className="secondary" onClick={() => setShowWorkers(true)}><UsersRound size={17} /> الموظفون والرواتب</button>
        <button type="button" className="secondary" onClick={() => setShowAttendance(true)}><ClipboardCheck size={17} /> الحضور</button>
        <button type="button" className="secondary" onClick={() => setShowAdjustments(true)}><Banknote size={17} /> التسويات والسلف</button>
        <button type="button" className="secondary" onClick={() => setShowInvoice(true)}><FileText size={17} /> الفواتير</button>
        <button type="button" className="primary" onClick={() => setShowPayroll(true)}>مسير الرواتب</button>
        <button type="button" className="secondary recurring-nav" onClick={() => setShowRecurring(true)}><Repeat2 size={16} /> المتكررة</button>
      </nav>
      <div className="top-actions">
        <button type="button" className="icon-button" title="الإعدادات" aria-label="الإعدادات" onClick={() => setShowSettings(true)}><Settings2 size={19} /></button>
        <button type="button" className="primary" disabled={selectedDayClosed} title={selectedDayClosed ? 'اليوم مغلق ولا يمكن إضافة حركات إليه' : undefined} onClick={() => openTransactionForm()}><Plus size={18} /> حركة جديدة</button>
      </div>
    </header>

    <section className="intro">
      <div><p className="eyebrow">دفتر Tarish · Baghdad</p><h1>الحسابات اليومية</h1><p className="muted">كل ما دخل وخرج، واضح أمامك.</p></div>
      <div className="export-menu"><span><FileSpreadsheet size={16} /> التقارير</span><button type="button" onClick={openDailyExport}>تصدير اليوم المحدد</button></div>
    </section>

    <section className={`daily-section ${isPastDay ? 'historical' : ''}`} aria-busy={summaryLoading}>
      <div className="daily-heading">
        <div>
          <p className="eyebrow">{isPastDay ? 'عرض تاريخي · إجماليات الشهر محفوظة' : `إجماليات شهر ${selectedDay.slice(0, 7)}`}</p>
          <h2>{isPastDay ? <>نظرة يوم {weekdayName(selectedDay)} <bdi dir="ltr">{displayDate(selectedDay)}</bdi></> : 'نظرة اليوم'}</h2>
          <small className="live-refresh-indicator"><i /> تحديث تلقائي كل 5 ثوانٍ</small>
        </div>
        <div className="day-navigator" aria-label="التنقل بين الأيام">
          <button type="button" className="secondary" aria-label="اليوم السابق" title="اليوم السابق (←)" onClick={() => selectDay(shiftDate(selectedDay, -1))}><ArrowRight size={17} /> السابق</button>
          <label className="day-picker"><CalendarDays size={17} />          <span>{weekdayName(selectedDay)} <bdi dir="ltr">{displayDate(selectedDay)}</bdi></span>
            <input aria-label="اختر التاريخ" type="date" value={selectedDay} max={today} onChange={(event) => event.target.value && selectDay(event.target.value)} />
          </label>
          <button type="button" className="secondary" aria-label="اليوم التالي" title="اليوم التالي (→)" disabled={selectedDay >= today} onClick={() => selectDay(shiftDate(selectedDay, 1))}>التالي <ArrowLeft size={17} /></button>
          <button type="button" className="today-button" onClick={() => selectDay(today)}>اليوم <kbd>T</kbd></button>
        </div>
      </div>

      {isPastDay && <div className="past-banner"><span>أنت تعرض يوماً سابقاً — الحركات الجديدة تتطلب تأكيداً، ويوم الإغلاق للقراءة فقط.</span><button type="button" className="secondary" onClick={() => selectDay(today)}>العودة لليوم</button></div>}
      {currentSummary?.driftWarning && <div role="alert" className="daily-warning">الأرقام تغيّرت بعد الإغلاق. الأرقام المعروضة هي لقطة الإغلاق، والتفاصيل الحية متاحة في التنبيه.</div>}
      {summaryLoading && currentSummary && <div className="loading-line" aria-live="polite">جارٍ تحديث أرقام اليوم…</div>}

      {currentSummary ? <div className="stats">
        <Stat label="رصيد بداية الشهر" value={currentMonthlySummary?.openingBalance ?? null} hasPrevious={false} detail="رصيد مستمر من الأشهر السابقة" icon={<Wallet />} accent="dark" />
        <Stat label="إجمالي الداخل هذا الشهر" value={currentMonthlySummary?.totalIn ?? null} hasPrevious={false} detail="المقبوضات المسجلة خلال الشهر" icon={<ArrowDownLeft />} accent="green" />
        <Stat label="إجمالي الخارج هذا الشهر" value={currentMonthlySummary?.totalOut ?? null} hasPrevious={false} detail="المدفوعات المسجلة خلال الشهر" icon={<ArrowUpRight />} accent="orange" />
        <Stat label="التأمينات هذا الشهر" value={monthlyCategoryTotal(['التأمينات'], 'in')} hasPrevious={false} detail="إجمالي دخل التأمينات للشهر" icon={<ShieldCheck />} accent="blue" />
        <Stat label="شحن المحفظة هذا الشهر" value={monthlyCategoryTotal(['شحن محفظة', 'شحن بطائق', 'شحن بطاقة'], 'in')} hasPrevious={false} detail="إجمالي دخل شحن المحفظة للشهر" icon={<Smartphone />} accent="orange" />
        <Stat label="استرجاع التأمينات هذا الشهر" value={monthlyCategoryTotal(['استرجاع تأمينات'], 'out')} hasPrevious={false} detail="إجمالي مبالغ الاسترجاع للشهر" icon={<Undo2 />} accent="orange" />
        <Stat label={isPastDay ? 'الرصيد اليومي' : 'الرصيد الحالي'} value={currentSummary.closingBalance} initialValue={animationStart?.closingBalance} previous={previousDaySummary?.closingBalance} hasPrevious={Boolean(previousDaySummary?.transactionCount)} detail={currentSummary.isClosed ? 'لقطة الرصيد المحفوظة · لا يُصفّر شهريًا' : 'الرصيد بعد حركات اليوم · مستمر بين الأشهر'} icon={<Wallet />} accent="blue" />
        <Stat label="الصندوق المتوقع" value={currentSummary.closingBalance} initialValue={animationStart?.closingBalance} hasPrevious={Boolean(previousDaySummary?.transactionCount)} detail="رأس المال + كل الداخل − كل الخارج · جميع طرق الدفع" icon={<Banknote />} accent="dark" />
        <Stat label="الديون المستحقة لنا" value={debtsTotal} hasPrevious={false} detail="الرصيد غير المسدد · مستمر بين الأشهر" icon={<Banknote />} accent="green" onClick={() => setShowDebts(true)} />
        <Stat label="حركات الشهر" value={currentMonthlySummary?.activeCount ?? null} hasPrevious={false} detail="عدد الحركات النشطة خلال الشهر" icon={<FileSpreadsheet />} accent="blue" count />
      </div> : <div className="stats stats-loading" aria-label="جارٍ تحميل ملخص اليوم">{[0, 1, 2, 3, 4].map((item) => <div className="stat-skeleton" key={item}><i /><span /><b /></div>)}</div>}

      {currentSummary && <div className="daily-details">
        <div className={`close-status ${currentSummary.isClosed ? 'closed' : 'open'}`}>
          <span className="status-dot" />
          <strong>{currentSummary.isClosed ? `مغلق${currentSummary.closedAt ? ` الساعة ${displayTime(currentSummary.closedAt)}` : ''}` : 'غير مغلق'}</strong>
          {!currentSummary.isClosed && <button type="button" className="close-day-action" onClick={() => setShowCloseDialog(true)}>إغلاق هذا اليوم</button>}
        </div>
        <div className="detail-item"><span>العهد المصروفة</span><b dir="ltr">{money(currentSummary.floatsGiven)}</b></div>
        <div className="detail-item"><span>العهد المستقرة</span><b dir="ltr">{money(currentSummary.floatsSettled)}</b></div>
        <div className="detail-item"><span>العهد القائمة عند نهاية اليوم</span><b dir="ltr">{money(currentSummary.floatsOutstanding)}</b></div>
        <div className="detail-item"><span>إجمالي الفرق</span><b dir="ltr">{currentSummary.totalVariance === null ? '—' : money(currentSummary.totalVariance)}</b></div>
        <div className="detail-item"><span>فرق عدّ النقد</span><b dir="ltr">{currentSummary.cashDifferenceIqd === null ? '—' : money(currentSummary.cashDifferenceIqd)}</b></div>
        {!currentSummary.floatTrackingAvailable && <small className="float-unavailable">لا تتوفر بيانات عهد الكباتن بعد.</small>}
      </div>}
      {currentSummary?.cancelledCount ? <button type="button" className="cancelled-note" onClick={() => setFilter((current) => ({ ...current, status: 'voided' }))}>
        فيها {integer.format(currentSummary.cancelledCount)} حركة ملغاة بقيمة <bdi dir="ltr">{money(currentSummary.cancelledValue)}</bdi> · عرضها في الجدول
      </button> : null}
      {currentSummary && currentSummary.transactionCount === 0 && <p className="no-day-transactions">لا توجد حركات لهذا اليوم</p>}
    </section>

    <MonthlySection month={selectedDay.slice(0, 7)} selectedDay={selectedDay} today={today} monthly={monthly} loading={monthlyLoading || monthly?.month !== selectedDay.slice(0, 7)}
      onMonthChange={changeMonth} onSelectDay={selectDay} />

    <RecurringWidget onOpen={() => setShowRecurring(true)} onNotice={setNotice} />

    <button type="button" className="debts-shortcut" onClick={() => setShowDebts(true)}>
      <span className="debts-shortcut-icon"><Banknote size={22} /></span>
      <span><strong>ديون</strong><small>إضافة أسماء ومبالغ مستحقة وتسجيل التسديدات — يشمل السائقين غير المسجلين كموظفين</small></span>
      <ArrowLeft size={18} />
    </button>

    <section className="workspace">
      <div className="section-heading"><div><p className="eyebrow">السجل المالي</p><h2>حركات <bdi dir="ltr">{displayDate(selectedDay)}</bdi></h2></div>
        <button type="button" className="primary table-add" disabled={selectedDayClosed} title={selectedDayClosed ? 'هذا اليوم مغلق' : undefined} onClick={() => openTransactionForm()}><Plus size={17} /> حركة جديدة</button>
      </div>
      <div className="filters">
        <label className="search"><Search size={17} /><input placeholder="ابحث في الوصف أو التصنيف..." value={filter.search} onChange={(event) => setFilter((current) => ({ ...current, search: event.target.value }))} /></label>
        <input aria-label="تاريخ الحركات" type="date" value={selectedDay} max={today} onChange={(event) => event.target.value && selectDay(event.target.value)} />
        <select aria-label="نوع الحركة" value={filter.direction} onChange={(event) => setFilter((current) => ({ ...current, direction: event.target.value }))}><option value="all">كل الأنواع</option><option value="in">داخل</option><option value="out">خارج</option></select>
        <select aria-label="حالة الحركة" value={filter.status} onChange={(event) => setFilter((current) => ({ ...current, status: event.target.value }))}><option value="all">كل الحالات</option><option value="active">نشطة</option><option value="voided">ملغاة</option></select>
      </div>
      <div className="table-wrap"><table><thead><tr><th>العملية</th><th>التصنيف</th><th>طريقة الدفع</th><th>التاريخ</th><th>المبلغ</th><th>الحالة</th><th></th></tr></thead>
        <tbody>{visible.length ? visible.map((item) => <tr key={item.id}>
          <td><div className="transaction-name"><span className={`direction ${item.direction}`}>{item.direction === 'in' ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}</span>
            <span><b>{item.description || 'بدون وصف'}</b><small>{item.recurring_template_id ? <><span className="recurring-badge" title="حركة متكررة">🔁 متكررة · </span>{item.reference || 'لا يوجد مرجع'}</> : item.reference || 'لا يوجد مرجع'}</small></span></div></td>
          <td>{item.category}</td><td>{item.payment_method}</td>
          <td><bdi dir="ltr">{new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad' }).format(new Date(item.occurred_at))}</bdi></td>
          <td dir="ltr" className={item.direction === 'in' ? 'amount-in' : 'amount-out'}>{item.direction === 'in' ? '+' : '-'}{money(item.amount)}</td>
          <td><span className={`status ${item.status}`}>{item.status === 'active' ? 'نشطة' : 'ملغاة'}</span></td>
          <td className="transaction-actions">{item.status === 'active' && <>
            {item.can_edit === 1 && <button type="button" className="edit-transaction" title={selectedDayClosed ? 'تحذير: اليوم مغلق — التعديل مسموح لكن سيتم تسجيله في سجل التدقيق' : 'تعديل الحركة'} aria-label={`تعديل الحركة: ${item.description || item.category}`} disabled={item.can_edit !== 1} onClick={() => openTransactionForm(item)}><Pencil size={15} /></button>}
            <button type="button" className="void" title={selectedDayClosed ? 'اليوم مغلق ولا يمكن تعديل حركاته' : 'إلغاء الحركة'} aria-label={`إلغاء الحركة: ${item.description || item.category}`} disabled={selectedDayClosed} onClick={() => voidTransaction(item.id)}><X size={16} /></button>
          </>}{item.status === 'voided' && <button type="button" className="restore-transaction" title={selectedDayClosed ? 'اليوم مغلق ولا يمكن استعادة حركاته' : 'استعادة الحركة الأصلية'} aria-label={`استعادة الحركة: ${item.description || item.category}`} disabled={selectedDayClosed} onClick={() => void restoreTransaction(item.id)}><Undo2 size={16} /></button>}</td>
        </tr>) : <tr><td colSpan={7} className="empty">لا توجد حركات لهذا التاريخ</td></tr>}</tbody>
      </table></div>
    </section>

    {notice && <div role="status" className="notice">{notice}{savedExport && <><button type="button" onClick={() => window.tarishDesktop.openFile(savedExport.path)}>فتح الملف</button><button type="button" onClick={() => window.tarishDesktop.openFolder(savedExport.folder)}>فتح المجلد</button></>}<button type="button" aria-label="إغلاق التنبيه" onClick={() => setNotice('')}><X size={15} /></button></div>}

    {showCloseDialog && <div className="modal-backdrop"><form className="modal" onSubmit={(event) => { event.preventDefault(); void closeSelectedDay() }}>
      <div className="modal-heading"><div><p className="eyebrow">حفظ لقطة ثابتة</p><h2>إغلاق يوم {displayDate(selectedDay)}</h2></div><button type="button" className="icon-button" onClick={() => setShowCloseDialog(false)}><X /></button></div>
      <p className="muted">سيُحفظ رصيد اليوم وعدّ النقد للرجوع إليهما لاحقاً. لن تُلغى أي حركة.</p>
      <label>عدّ النقد الفعلي (د.ع)<input autoFocus required min="0" step="1" inputMode="numeric" type="number" value={cashCount} onChange={(event) => setCashCount(event.target.value)} /></label>
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setShowCloseDialog(false)}>إلغاء</button><button type="submit" className="primary">حفظ وإغلاق اليوم</button></div>
    </form></div>}

    {showExport && <div className="modal-backdrop"><div className="modal export-modal" role="dialog" aria-modal="true">
      <div className="modal-heading"><div><p className="eyebrow">تقارير الحسابات</p><h2>تصدير تقرير</h2></div><button type="button" className="icon-button" onClick={() => setShowExport(false)}><X /></button></div>
      <label>الفترة<select value={exportPeriod} onChange={(event) => setExportPeriod(event.target.value)}><option value="daily">يوم محدد</option><option value="weekly">هذا الأسبوع</option><option value="monthly">هذا الشهر</option><option value="custom">فترة مخصصة</option></select></label>
      {exportPeriod === 'daily' && <p className="export-selected-date">تقرير يوم {weekdayName(selectedDay)} {displayDate(selectedDay)}</p>}
      {exportPeriod === 'custom' && <div className="form-grid"><label>من<input type="date" value={exportFrom} onChange={(event) => setExportFrom(event.target.value)} /></label><label>إلى<input type="date" value={exportTo} onChange={(event) => setExportTo(event.target.value)} /></label></div>}
      <label>صيغة الملف<select value={exportFormat} onChange={(event) => setExportFormat(event.target.value)}><option value="excel">Excel فقط</option><option value="pdf">PDF للطباعة فقط</option><option value="both">Excel وPDF</option></select></label>
      <label className="check-option"><input type="checkbox" checked={includeCancelled} onChange={(event) => setIncludeCancelled(event.target.checked)} /> تضمين الحركات الملغاة</label>
      <label className="check-option"><input type="checkbox" checked={includeFloats} onChange={(event) => setIncludeFloats(event.target.checked)} /> تضمين ملخص العهد</label>
      <p className="muted">ستختار مكان الحفظ لكل ملف، ويمكنك فتح الملف أو مجلده بعد الإنشاء.</p>
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setShowExport(false)}>إلغاء</button><button type="button" className="primary" disabled={exporting} onClick={() => void exportReport()}>{exporting ? 'جارٍ إعداد التقرير…' : 'إنشاء التقرير'}</button></div>
    </div></div>}

    {showForm && <TransactionForm key={editingTransaction?.id ?? 'new'} currency={currency} selectedDay={selectedDay} selectedDayClosed={selectedDayClosed} isPastDay={isPastDay} transaction={editingTransaction}
      onClose={() => { setShowForm(false); setEditingTransaction(null) }} onSaved={async () => {
        setShowForm(false)
        setNotice(editingTransaction ? 'تم تعديل الحركة نفسها مع حفظ تفاصيلها السابقة في سجل التدقيق' : 'تم حفظ الحركة في قاعدة البيانات المحلية')
        setEditingTransaction(null)
        setSummaryLoading(true)
        await refreshDashboard(selectedDay)
      }} onError={setNotice} />}

    {pendingVoid !== null && <div className="modal-backdrop"><form className="modal" onSubmit={(event) => { event.preventDefault(); void confirmVoid() }}>
      <div className="modal-heading"><div><p className="eyebrow">سجل تدقيق محفوظ</p><h2>إلغاء الحركة</h2></div><button type="button" className="icon-button" onClick={() => setPendingVoid(null)}><X /></button></div>
      <label>سبب الإلغاء<input required minLength={3} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} /></label>
      <div className="modal-actions"><button type="button" className="secondary" onClick={() => setPendingVoid(null)}>إبقاء الحركة</button><button type="submit" className="primary">تأكيد الإلغاء</button></div>
    </form></div>}
  </main>
}

function MonthlySection({ month, selectedDay, today, monthly, loading, onMonthChange, onSelectDay }: {
  month: string
  selectedDay: string
  today: string
  monthly: MonthlySummary | null
  loading: boolean
  onMonthChange: (month: string) => void
  onSelectDay: (date: string) => void
}) {
  const [recurringState, setRecurringState] = useState<{ month: string; data?: RecurringMonthlySummary; error?: string }>({ month: '' })
  useEffect(() => {
    let cancelled = false
    let requestId = 0
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      const currentRequestId = ++requestId
      void apiFetch(`${api}/recurring/report?month=${encodeURIComponent(month)}`)
        .then(async (response) => {
          const data = await response.json() as RecurringMonthlySummary & { error?: string }
          if (!response.ok) throw new Error(data.error || 'تعذر تحميل ملخص المعاملات المتكررة')
          if (!cancelled && currentRequestId === requestId) setRecurringState({ month, data })
        })
        .catch((error: unknown) => {
          if (!cancelled && currentRequestId === requestId) setRecurringState({ month, error: error instanceof Error ? error.message : 'تعذر تحميل ملخص المعاملات المتكررة' })
        })
    }
    refresh()
    const timer = window.setInterval(refresh, 10_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [month])
  const recurring = recurringState.month === month ? recurringState.data : undefined
  const recurringError = recurringState.month === month ? recurringState.error : undefined
  const [year, monthNumber] = month.split('-').map(Number)
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const monthStart = new Date(Date.UTC(year, monthNumber - 1, 1))
  const monthTitle = new Intl.DateTimeFormat('ar-IQ', { month: 'long', year: 'numeric', timeZone: 'Asia/Baghdad' }).format(monthStart)
  const data = new Map((monthly?.days ?? []).map((day) => [day.date, day]))
  const maxValue = Math.max(1, ...[...data.values()].flatMap((day) => [day.totalIn, day.totalOut]))
  function shiftMonth(amount: number) {
    const date = new Date(Date.UTC(year, monthNumber - 1 + amount, 1))
    onMonthChange(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  return <section className="monthly-section">
    <div className="monthly-heading"><div><p className="eyebrow">ملخص الشهر</p><h2>نظرة الشهر · {monthTitle}</h2></div>
      <div className="month-controls"><button type="button" className="secondary" aria-label="الشهر السابق" onClick={() => shiftMonth(-1)}><ArrowRight size={17} /></button>
        <button type="button" className="secondary" aria-label="الشهر التالي" disabled={`${month}-01` >= `${today.slice(0, 7)}-01`} onClick={() => shiftMonth(1)}><ArrowLeft size={17} /></button></div>
    </div>
    <div className="monthly-totals">
      <div><span>إجمالي الداخل</span><strong dir="ltr">{money(monthly?.totalIn ?? 0)}</strong></div>
      <div><span>إجمالي الخارج</span><strong dir="ltr">{money(monthly?.totalOut ?? 0)}</strong></div>
      <div><span>الحركات النشطة</span><strong>{integer.format(monthly?.activeCount ?? 0)}</strong></div>
    </div>
    <div className="recurring-monthly-summary" aria-live="polite">
      <strong>المتكررة · مخطط / مرحّل</strong>
      {recurringError ? <span role="status">{recurringError}</span> : recurring ? <>
        <span>داخل <bdi dir="ltr">{money(recurring.plannedIn)}</bdi> / <bdi dir="ltr">{money(recurring.postedIn)}</bdi></span>
        <span>خارج <bdi dir="ltr">{money(recurring.plannedOut)}</bdi> / <bdi dir="ltr">{money(recurring.postedOut)}</bdi></span>
        <span>استحقاقات بانتظار التأكيد: {integer.format(recurring.pendingCount)}</span>
      </> : <span>جارٍ تحميل المستحقات الشهرية…</span>}
    </div>
    {loading && <div className="monthly-loading">جارٍ تحميل بيانات الشهر…</div>}
    <div className="monthly-chart" role="group" aria-label={`الحركات اليومية في ${monthTitle}`}>
      {Array.from({ length: dayCount }, (_, index) => {
        const date = `${month}-${String(index + 1).padStart(2, '0')}`
        const day = data.get(date)
        const disabled = date > today
        const inHeight = ((day?.totalIn ?? 0) / maxValue) * 100
        const outHeight = ((day?.totalOut ?? 0) / maxValue) * 100
        return <button type="button" key={date} disabled={disabled} className={date === selectedDay ? 'chart-day selected' : 'chart-day'}
          aria-label={`${displayDate(date)}: داخل ${money(day?.totalIn ?? 0)} وخارج ${money(day?.totalOut ?? 0)}`}
          aria-pressed={date === selectedDay} onClick={() => onSelectDay(date)}>
          <span className="chart-bars"><i className="chart-in" style={{ height: `${inHeight}%` }} /><i className="chart-out" style={{ height: `${outHeight}%` }} /></span>
          <small>{index + 1}</small>
        </button>
      })}
    </div>
    <div className="chart-legend"><span><i className="legend-in" /> الداخل</span><span><i className="legend-out" /> الخارج</span><small>اختر يوماً من الرسم لعرض ملخصه</small></div>
  </section>
}

function Stat({ label, value, initialValue, previous, hasPrevious, detail, icon, accent, count = false, onClick }: {
  label: string
  value: number | null
  initialValue?: number
  previous?: number
  hasPrevious: boolean
  detail: string
  icon: ReactNode
  accent: string
  count?: boolean
  onClick?: () => void
}) {
  const difference = value === null ? 0 : value - (previous ?? value)
  const content = <>
    <div className="stat-icon">{icon}</div><div><span>{label}</span>
      <strong dir="ltr">{value === null ? '—' : <AnimatedValue value={value} initialValue={initialValue} format={count ? (number) => integer.format(number) : money} />}</strong>
      <small className="stat-detail">{detail}</small>
      <small className={`stat-comparison ${hasPrevious ? difference >= 0 ? 'positive' : 'negative' : ''}`}>
        {!hasPrevious ? '—' : <>{difference > 0 ? '▲' : difference < 0 ? '▼' : '•'} {count ? integer.format(Math.abs(difference)) : money(Math.abs(difference))} مقارنة بالأمس</>}
      </small>
    </div>
  </>
  return onClick
    ? <button type="button" className={`stat ${accent} stat-button`} onClick={onClick}>{content}</button>
    : <article className={`stat ${accent}`}>{content}</article>
}

function AnimatedValue({ value, initialValue, format }: { value: number; initialValue?: number; format: (value: number) => string }) {
  const [displayValue, setDisplayValue] = useState(initialValue ?? value)
  const current = useRef(initialValue ?? value)
  useEffect(() => {
    const start = current.current
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      current.current = value
      return
    }
    const startAt = performance.now()
    let frame = 0
    function tick(now: number) {
      const progress = Math.min(1, (now - startAt) / 280)
      const eased = 1 - (1 - progress) ** 3
      const next = Math.round(start + (value - start) * eased)
      current.current = next
      setDisplayValue(next)
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value])
  const renderedValue = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? value : displayValue
  return <bdi>{format(renderedValue)}</bdi>
}

function TransactionForm({ onClose, onSaved, onError, currency, selectedDay, selectedDayClosed, isPastDay, transaction }: {
  onClose: () => void
  onSaved: () => Promise<void>
  onError: (message: string) => void
  currency: string
  selectedDay: string
  selectedDayClosed: boolean
  isPastDay: boolean
  transaction: Transaction | null
}) {
  const [form, setForm] = useState(() => transaction
    ? { amount: String(transaction.amount), direction: transaction.direction, category: transaction.category, paymentMethod: transaction.payment_method, description: transaction.description, reference: transaction.reference }
    : { amount: '', direction: 'out', category: 'أخرى', paymentMethod: 'نقدي', description: '', reference: '' })
  const [saving, setSaving] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (transaction) {
      const closedWarning = selectedDayClosed ? 'تحذير: هذا اليوم مغلق. سيتم حفظ التعديل في سجل التدقيق مع تفاصيل التغيير. ' : ''
      if (!window.confirm(`${closedWarning}سيتم تعديل نفس الحركة مع حفظ تفاصيلها السابقة في سجل التدقيق. هل تريد المتابعة؟`)) return
    } else if (isPastDay && !window.confirm(`هل تؤكد تسجيل حركة في اليوم السابق ${displayDate(selectedDay)}؟ سيتم تسجيل التأكيد في سجل التدقيق.`)) return
    setSaving(true)
    try {
      const occurredAt = new Date(`${selectedDay}T12:00:00+03:00`).toISOString()
      const response = await apiFetch(transaction ? `${api}/transactions/${transaction.id}/edit` : `${api}/transactions`, {
        method: transaction ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(transaction
          ? { ...form, amount: Number(form.amount) }
          : { ...form, amount: Number(form.amount), occurredAt, confirmPastDay: isPastDay }),
      })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ الحركة')
      await onSaved()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'تعذر حفظ الحركة')
    } finally {
      setSaving(false)
    }
  }
  return <div className="modal-backdrop"><form className="modal" onSubmit={(event) => void submit(event)}>
    <div className="modal-heading"><div><p className="eyebrow">{transaction ? 'تعديل الحركة · الاحتفاظ بسجل التدقيق' : `إضافة إلى السجل · ${displayDate(selectedDay)}`}</p><h2>{transaction ? 'تعديل حركة مالية' : 'حركة مالية جديدة'}</h2></div><button type="button" className="icon-button" onClick={onClose}><X /></button></div>
    {transaction && <p className="past-form-note">سيبقى رقم الحركة نفسه، وستُحفظ تفاصيلها السابقة في سجل التدقيق.</p>}
    {transaction && selectedDayClosed && <p className="past-form-note" style={{ borderColor: '#f59e0b', background: '#fff7ed', color: '#92400e' }}>تحذير: هذا اليوم مغلق، ويمكنك تعديل الحركات، لكن التعديل سيتم تسجيله في سجل التدقيق.</p>}
    {!transaction && isPastDay && <p className="past-form-note">ستُسجل الحركة في اليوم المحدد بعد تأكيدك.</p>}
    <label>نوع الحركة<select value={form.direction} onChange={(event) => setForm((current) => ({ ...current, direction: event.target.value }))}><option value="out">مصروف / خارج</option><option value="in">دخل / داخل</option></select></label>
    <label>المبلغ ({currency})<input required min="1" step="1" type="number" value={form.amount} onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value }))} placeholder="100,000" /></label>
    <div className="form-grid"><label>التصنيف<select required value={form.category} onChange={(event) => {
      const category = event.target.value
      setForm((current) => ({ ...current, category, direction: categoryDirections[category] ?? current.direction }))
    }}><option value="">اختر التصنيف</option>
      {form.category && !transactionCategories.includes(form.category) && <option value={form.category}>{form.category.startsWith('شحن بطاقة') || form.category === 'شحن بطائق' ? `${form.category} (تصنيف قديم)` : form.category}</option>}
      {transactionCategories.map((category) => <option key={category} value={category}>{category}</option>)}
    </select></label>
      <label>طريقة الدفع<select value={form.paymentMethod} onChange={(event) => setForm((current) => ({ ...current, paymentMethod: event.target.value }))}><option>نقدي</option><option>تحويل بنكي</option><option>بطاقة</option><option>شيك</option></select></label></div>
    <label>الوصف<input value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} placeholder="مثال: شراء مستلزمات" /></label>
    <label>المرجع أو الملاحظات<textarea value={form.reference} onChange={(event) => setForm((current) => ({ ...current, reference: event.target.value }))} /></label>
    <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>إلغاء</button><button className="primary" type="submit" disabled={saving}>{transaction ? <Pencil size={16} /> : <Plus size={17} />} {saving ? 'جارٍ الحفظ…' : transaction ? 'حفظ التعديل' : 'حفظ الحركة'}</button></div>
  </form></div>
}

export default App
