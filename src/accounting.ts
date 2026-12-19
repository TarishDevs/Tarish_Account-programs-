

export type BalanceTransaction = { amount: number; direction: 'in' | 'out'; status: 'active' | 'voided' }

export function calculateTotals(transactions: BalanceTransaction[]) {
  const active = transactions.filter((transaction) => transaction.status === 'active')
  const totalIn = active.filter((transaction) => transaction.direction === 'in').reduce((sum, transaction) => sum + transaction.amount, 0)
  const totalOut = active.filter((transaction) => transaction.direction === 'out').reduce((sum, transaction) => sum + transaction.amount, 0)
  return { totalIn, totalOut, balance: totalIn - totalOut }
}
