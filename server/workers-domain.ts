export type WorkerStatus = 'active' | 'suspended' | 'left'
export type WorkerType = 'office' | 'captain' | 'other'

export type WorkerInput = {
  fullName: string
  phone: string
  jobTitle: string
  workerType: WorkerType
  hireDate: string
  endDate: string | null
  captainLinkId: number | null
  status: WorkerStatus
  notes: string
  salaryIqd: number
}

export type SalaryRecord = { id?: number; salary_iqd: number; effective_from: string; reason: string }

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validateWorkerInput(input: Record<string, unknown>): { value?: WorkerInput; error?: string } {
  const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : ''
  const phone = typeof input.phone === 'string' ? input.phone.trim() : ''
  const jobTitle = typeof input.jobTitle === 'string' ? input.jobTitle.trim() : ''
  const workerType = input.workerType
  const status = input.status ?? 'active'
  const hireDate = input.hireDate
  const endDate = input.endDate === '' || input.endDate == null ? null : input.endDate
  const captainLinkId = input.captainLinkId === '' || input.captainLinkId == null ? null : Number(input.captainLinkId)
  const salaryIqd = input.salaryIqd
  if (!fullName) return { error: 'اسم الموظف مطلوب' }
  if (!jobTitle) return { error: 'المسمى الوظيفي مطلوب' }
  if (!['office', 'captain', 'other'].includes(String(workerType))) return { error: 'نوع الموظف غير صحيح' }
  if (!['active', 'suspended', 'left'].includes(String(status))) return { error: 'حالة الموظف غير صحيحة' }
  if (!isIsoDate(hireDate)) return { error: 'تاريخ التعيين غير صحيح' }
  if (endDate !== null && !isIsoDate(endDate)) return { error: 'تاريخ انتهاء العمل غير صحيح' }
  if (endDate !== null && String(endDate) < hireDate) return { error: 'تاريخ انتهاء العمل يسبق تاريخ التعيين' }
  if (status === 'left' && endDate === null) return { error: 'تاريخ انتهاء العمل مطلوب للموظف المغادر' }
  if (typeof salaryIqd !== 'number' || !Number.isSafeInteger(salaryIqd) || salaryIqd < 0) return { error: 'الراتب يجب أن يكون عددًا صحيحًا غير سالب بالدينار العراقي' }
  if (captainLinkId !== null && (!Number.isSafeInteger(captainLinkId) || captainLinkId <= 0)) return { error: 'رابط سجل الكابتن غير صحيح' }
  return { value: { fullName, phone, jobTitle, workerType: workerType as WorkerType, hireDate, endDate: endDate as string | null, captainLinkId, status: status as WorkerStatus, notes: typeof input.notes === 'string' ? input.notes.trim() : '', salaryIqd } }
}

export function validateSalaryChange(input: Record<string, unknown>): { salaryIqd?: number; effectiveFrom?: string; reason?: string; error?: string } {
  const salaryIqd = input.salaryIqd
  const effectiveFrom = input.effectiveFrom
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (typeof salaryIqd !== 'number' || !Number.isSafeInteger(salaryIqd) || salaryIqd < 0) return { error: 'الراتب يجب أن يكون عددًا صحيحًا غير سالب بالدينار العراقي' }
  if (!isIsoDate(effectiveFrom)) return { error: 'تاريخ سريان الراتب غير صحيح' }
  if (reason.length < 3) return { error: 'سبب تغيير الراتب مطلوب ويجب ألا يقل عن 3 أحرف' }
  return { salaryIqd, effectiveFrom, reason }
}

export function salaryForDate(records: SalaryRecord[], date: string): number | null {
  const applicable = records
    .filter((record) => record.effective_from <= date)
    .sort((left, right) => right.effective_from.localeCompare(left.effective_from) || (right.id ?? 0) - (left.id ?? 0))
  return applicable[0]?.salary_iqd ?? null
}
