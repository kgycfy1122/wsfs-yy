import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { TaobaoGalleryProduct } from '../api/taobao'
import { adjustmentText } from './taobao-filters'

export function yesterdayDiagnosisDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const part = (type: string) => parts.find(item => item.type === type)!.value
  const date = new Date(`${part('year')}-${part('month')}-${part('day')}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

export function useYesterdayDiagnosisDate() {
  const date = ref(yesterdayDiagnosisDate())
  let timer: ReturnType<typeof setInterval> | undefined
  onMounted(() => { timer = setInterval(() => { date.value = yesterdayDiagnosisDate() }, 60_000) })
  onBeforeUnmount(() => { if (timer) clearInterval(timer) })
  return date
}

export function matchesYesterdayAdjustment(product: TaobaoGalleryProduct, channel: 'sales' | 'crowd' | 'keyword', value: string, date = yesterdayDiagnosisDate()) {
  const diagnosisDate = channel === 'keyword' ? product.keywordDiagnosisDate : product.crowdDiagnosisDate
  const adjustment = channel === 'keyword' ? product.keywordAdjustment : product.crowdAdjustment
  return diagnosisDate === date && Boolean(adjustment?.includes(adjustmentText(value)))
}
