/** Text may contain a quantity, but an ambiguous range/specification is not a minimum. */
export function parseInventoryMinimum(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const text = String(value).normalize('NFKC').replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, '')
  const matches = [...text.matchAll(/\d+(?:\.\d+)?[百千万亿]?|[零〇一二两三四五六七八九十百千万亿]+/g)]
  if (matches.length !== 1 || /[-−]\s*[\d零〇一二两三四五六七八九十百千万亿]/.test(text)) return null
  const raw = matches[0]![0], digit = /^(\d+(?:\.\d+)?)([百千万亿])?$/.exec(raw)
  let quantity = 0
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000, 亿: 100000000 }
  if (digit) quantity = Number(digit[1]) * (digit[2] ? units[digit[2]]! : 1)
  else {
    const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
    if (![...raw].some(char => char in units)) quantity = Number(raw.split('').map(char => digits[char]).join(''))
    else {
      let section = 0, number = 0, lastUnit = 10000, lastLargeUnit = Infinity
      for (const char of raw) {
        if (char in digits) number = digits[char]!
        else if (units[char]! < 10000) {
          if (units[char]! >= lastUnit) return null
          lastUnit = units[char]!; section += (number || 1) * units[char]!; number = 0
        } else {
          if (units[char]! >= lastLargeUnit) return null
          lastLargeUnit = units[char]!; lastUnit = 10000
          quantity += (section + number || 1) * units[char]!; section = 0; number = 0
        }
      }
      quantity += section + number
    }
  }
  return Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 999999999 ? quantity : null
}

export function inventoryOrderSource(values: unknown): 'self' | 'external' {
  // Explicit source tokens only; 自制 is not silently reclassified as 自研.
  const sources = String(values ?? '').split(/[\s,，;；|/_]+/)
  return sources.some(source => /^(自研|跟卖)(款)?$/.test(source)) ? 'self' : 'external'
}

export function calculateInventoryOrder(need: number | null, minimum: unknown, source: unknown, negativeSku: boolean) {
  if (need === null || !Number.isFinite(need) || need < 0) return null
  const moq = parseInventoryMinimum(minimum), self = inventoryOrderSource(source) === 'self'
  const floor = moq ?? (self ? 100 : 20)
  const quantity = moq ? Math.ceil(need / moq) * moq
    : self ? need < 30 ? 0 : Math.max(100, Math.ceil(need / 50) * 50)
      : need > 0 ? Math.max(20, Math.ceil(need / 10) * 10) : 0
  const result = quantity === 0 && negativeSku ? floor : quantity
  return Number.isSafeInteger(result) && result <= 999999999 ? result : null
}

export function allocateInventoryOrder(total: number, items: Array<{ sku: string; gap: number | null; finalQuantity?: number | null }>) {
  const fixed = items.reduce((sum, item) => sum + (item.finalQuantity ?? 0), 0)
  const remaining = Math.max(0, total - fixed)
  const pending = items.filter(item => item.finalQuantity === null || item.finalQuantity === undefined)
  const gap = pending.reduce((sum, item) => sum + Math.max(0, item.gap ?? 0), 0)
  if (remaining > 0 && gap <= 0) return { quantities: items.map(item => item.finalQuantity ?? null), unallocated: remaining, difference: total - fixed }
  const shares = pending.map(item => ({ sku: item.sku, value: gap ? remaining * Math.max(0, item.gap ?? 0) / gap : 0 }))
  const quantities = new Map(shares.map(item => [item.sku, Math.floor(item.value)]))
  let residue = remaining - [...quantities.values()].reduce((sum, value) => sum + value, 0)
  shares.sort((a, b) => (b.value - Math.floor(b.value)) - (a.value - Math.floor(a.value)) || a.sku.localeCompare(b.sku, 'en'))
  for (const item of shares) { if (residue-- <= 0) break; quantities.set(item.sku, quantities.get(item.sku)! + 1) }
  return { quantities: items.map(item => item.finalQuantity ?? quantities.get(item.sku) ?? 0), unallocated: 0, difference: Math.min(0, total - fixed) }
}
