import type { TaobaoProduct } from '../api/taobao'

export const taobaoPlanFilterOptions = [
  { value: '', label: '计划类型' },
  { value: 'crowd|主推', label: '人群主推' },
  { value: 'crowd|动销', label: '人群动销' },
  { value: 'crowd|测款', label: '人群测款' },
  { value: 'crowd|放量', label: '人群放量' },
  { value: 'keyword|主推', label: '关键词主推' },
  { value: 'keyword|动销', label: '关键词动销' },
  { value: 'keyword|放量', label: '关键词放量' },
]

export function matchesTaobaoPlan(product: Pick<TaobaoProduct, 'crowdPlan' | 'keywordPlan'>, value: string) {
  if (!value) return true
  const [channel, kind] = value.split('|')
  const plan = channel === 'crowd' ? product.crowdPlan : channel === 'keyword' ? product.keywordPlan : null
  return Boolean(plan && (!kind || plan.includes(kind)))
}
