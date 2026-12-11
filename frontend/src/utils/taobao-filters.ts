export interface DimensionFilterDraft {
  minSales: string | number
  maxSales: string | number
  minPromotion: string | number
  maxPromotion: string | number
  spuStatuses: string[]
  cooperations: string[]
  diagnosisTab: 'crowd' | 'keyword'
  diagnosisStatuses: string[]
  bagAdjustmentTab: 'crowd' | 'keyword'
  bagAdjustments: string[]
}

export const adjustmentOptions = [
  { value: '💚增加预算', label: '增加预算' }, { value: '💙提升消耗', label: '提升消耗' },
  { value: '🤎优化价格', label: '优化价格' }, { value: '💛维持预算', label: '维持预算' },
  { value: '❤️下调预算', label: '下调预算' }, { value: '🚫停止推广', label: '停止推广' },
]

export const cooperationOptions = [
  { value: '__none__', label: '空' },
  ...['爆款', '主推', '次推', '普通款', '搭配款', '暂停', '停止'].map((value) => ({ value, label: value })),
]

export const bagAdjustmentOptions = ['钱袋2', '钱袋3', '钱袋4', '钱袋5'].map(value => ({ value, label: value }))

export function bagAdjustmentValue(value: string | null | undefined) {
  const bag = value?.trim().match(/^钱袋\s*([2-5])(?=\s*[:：]|\s*$)/)?.[1]
  return bag ? `钱袋${bag}` : ''
}

export const diagnosisOptions = adjustmentOptions.map((option) => ({
  value: adjustmentText(option.value).slice(0, 2),
  label: option.label.slice(0, 2),
  icon: option.value.match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u)?.[0] ?? '',
}))

export function emptyDimensionFilters(): DimensionFilterDraft {
  return { minSales: '', maxSales: '', minPromotion: '', maxPromotion: '', spuStatuses: [], cooperations: [], diagnosisTab: 'crowd', diagnosisStatuses: [], bagAdjustmentTab: 'crowd', bagAdjustments: [] }
}

export function toggleValue(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

export function adjustmentText(value: string) { return value.replace(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*\s*/u, '') }
export function adjustmentMatchesStatus(value: string | null, status: string) { return Boolean(value && adjustmentText(value).includes(status)) }

export function spuStatusValue(value: string | null) {
  const status = value?.trim()
  if (!status) return '__none__'
  if (status.includes('部分淘汰')) return '部分淘汰'
  if (status.includes('淘汰')) return '淘汰款'
  return status
}

export function withinRange(value: number | null, min: string | number, max: string | number) {
  if ((min !== '' || max !== '') && value === null) return false
  if (min !== '' && value !== null && value < Number(min)) return false
  if (max !== '' && value !== null && value > Number(max)) return false
  return true
}

export function dimensionRangeHint(values: Array<number | null>) {
  const present = values.filter((value): value is number => value !== null && Number.isFinite(value))
  if (!present.length) return '暂无数据'
  return `0.00～${Math.max(...present).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function taobaoSortOptions(channel: 'sales' | 'crowd' | 'keyword') {
  return channel === 'sales' ? [
    { value: 'rankChange', label: '排名升跌' }, { value: 'salesChange', label: '销售升跌' },
    { value: 'sales', label: '销售额' }, { value: 'uvValue', label: 'UV价值' },
    { value: 'visitors', label: '访客量' }, { value: 'refundRate', label: '退款率' },
    { value: 'promotionCost', label: '总花费' },
    { value: 'crowdSpend', label: '人群花费' }, { value: 'keywordSpend', label: '关键词花费' },
  ] : [
    { value: 'spend', label: channel === 'crowd' ? '人群花费' : '关键词花费' },
    { value: 'addToCartCost', label: '加购成本' }, { value: 'roi', label: 'ROI' },
  ]
}
