export type AdjustmentType = 'penalty' | 'bonus' | 'overtime' | 'commission' | 'allowance' | 'settlement'

export function isPayrollMonth(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

export function calculateOvertimeIqd(hoursMilli: number, hourlyRateIqd: number): number {
  if (!Number.isSafeInteger(hoursMilli) || hoursMilli <= 0 || !Number.isSafeInteger(hourlyRateIqd) || hourlyRateIqd <= 0) throw new Error('ساعات العمل الإضافي وسعر الساعة يجب أن يكونا أعدادًا صحيحة موجبة')
  const amount = (BigInt(hoursMilli) * BigInt(hourlyRateIqd) + 500n) / 1000n
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('قيمة العمل الإضافي تتجاوز الحد الآمن')
  return Number(amount)
}

export function calculateCommissionIqd(orderCount: number, ratePerOrderIqd: number): number {
  if (!Number.isSafeInteger(orderCount) || orderCount <= 0 || !Number.isSafeInteger(ratePerOrderIqd) || ratePerOrderIqd <= 0) throw new Error('عدد الطلبات وعمولة الطلب يجب أن يكونا عددين صحيحين موجبين')
  const amount = BigInt(orderCount) * BigInt(ratePerOrderIqd)
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('قيمة العمولة تتجاوز الحد الآمن')
  return Number(amount)
}

export function buildInstallmentSchedule(principalIqd: number, count: number, startsMonth: string): { number: number; month: string; amountIqd: number }[] {
  if (!Number.isSafeInteger(principalIqd) || principalIqd <= 0) throw new Error('مبلغ السلفة يجب أن يكون عددًا صحيحًا موجبًا بالدينار العراقي')
  if (!Number.isSafeInteger(count) || count < 1 || count > 24) throw new Error('عدد الأقساط يجب أن يكون بين 1 و24')
  if (!isPayrollMonth(startsMonth)) throw new Error('شهر بدء القسط غير صحيح')
  const base = BigInt(principalIqd) / BigInt(count)
  const remainder = BigInt(principalIqd) % BigInt(count)
  const [year, month] = startsMonth.split('-').map(Number)
  return Array.from({ length: count }, (_, index) => {
    const due = new Date(Date.UTC(year, month - 1 + index, 1))
    const amountIqd = Number(base + (index === count - 1 ? remainder : 0n))
    return { number: index + 1, month: `${due.getUTCFullYear()}-${String(due.getUTCMonth() + 1).padStart(2, '0')}`, amountIqd }
  })
}
