export function inventoryReturnWindow(asOf: string) {
  const date = new Date(asOf + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== asOf) throw new Error('退货观察窗口的快照日期无效')
  const move = (days: number) => new Date(date.getTime() + days * 86400000).toISOString().slice(0, 10)
  return { from: move(-44), to: move(-15) }
}

export function estimateInventoryReturnRate(refundAmount: number | null, paymentAmount: number | null) {
  for (const amount of [refundAmount, paymentAmount]) {
    if (amount !== null && (!Number.isFinite(amount) || Math.abs(amount) > Number.MAX_SAFE_INTEGER)) throw new Error('退货率估算金额无效')
  }
  if (refundAmount === null || paymentAmount === null || paymentAmount <= 0) {
    return { rate: 0, rawRate: null, source: 'default-zero' as const, adjusted: false }
  }
  const rawRate = refundAmount / paymentAmount
  // Amount refunds are a fallback estimate, not SKU return counts. Bound only the forecast input.
  const rate = Math.max(0, Math.min(1, rawRate))
  return { rate, rawRate, source: 'consult-amount' as const, adjusted: rate !== rawRate }
}
