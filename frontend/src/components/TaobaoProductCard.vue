<script setup lang='ts'>
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import type { HistoryState } from 'vue-router'
import type { PromotionRange, SalesPeriod, TaobaoProduct } from '../api/taobao'

const props = defineProps<{
  product: TaobaoProduct
  period: SalesPeriod
  promotionRange: PromotionRange
  metricTab: 'sales' | 'crowd' | 'keyword'
  detailState?: HistoryState
}>()

const copiedText = ref('')
const imageCandidates = computed(() => {
  const productId = encodeURIComponent(props.product.id)
  const localImage = `/product-images/${productId}/${productId}`
  return [...new Set([
    props.product.imageUrl,
    `${localImage}.webp`,
    `${localImage}.png`,
  ].filter((url): url is string => Boolean(url)))]
})
const imageSource = ref('')
const imageLoadFailed = ref(false)
const sales = computed(() => props.product.sales[props.period])
const promotion = computed(() => props.product.promotions[props.promotionRange])
const channel = computed(() => props.metricTab === 'crowd' ? promotion.value.crowd : promotion.value.keyword)
const channelName = computed(() => props.metricTab === 'crowd' ? '人群' : '关键词')
const channelRoi = computed(() => channel.value.spend && channel.value.revenue !== null ? channel.value.revenue / channel.value.spend : null)
const channelAddCost = computed(() => channel.value.spend !== null && channel.value.carts ? channel.value.spend / channel.value.carts : null)
const facts = computed(() => [
  { label: '上新日期', value: shortDate(props.product.arrivalDate) },
  { label: '季节', value: props.product.season || '—' },
  { label: '类目', value: props.product.category || '—' },
  { label: 'SPU运营状态', value: props.product.spuOperationStatus || '—' },
  { label: '排名升跌', value: signed(props.product.rankChange), tone: tone(props.product.rankChange) },
  { label: '销售升跌', value: percent(props.product.salesChange, 0), tone: tone(props.product.salesChange) },
  { label: '人群调整', value: leadingMark(props.product.crowdAdjustment) },
  { label: '关键词调整', value: leadingMark(props.product.keywordAdjustment) },
  { label: '合作等级', value: props.product.cooperationLevel || '—' },
])
const salesHero = computed(() => [
  { label: 'GMV', title: '销售额', value: compactMoney(sales.value.revenue) },
  { label: 'UV', title: 'UV价值', value: money(sales.value.uv) },
  { label: '花费', title: '推广花费', value: compactMoney(sales.value.promotionCost) },
])
const salesCrowd = computed(() => [
  { label: '访客', value: compact(sales.value.visitors) },
  { label: '人群', value: compactMoney(promotion.value.crowd.spend) },
  { label: 'CPAC', value: money(divide(promotion.value.crowd.spend, promotion.value.crowd.carts)) },
  { label: 'ROI', value: ratio(divide(promotion.value.crowd.revenue, promotion.value.crowd.spend)) },
])
const salesKeyword = computed(() => [
  { label: '退款率', value: percent(sales.value.refundRate) },
  { label: '关键词', value: compactMoney(promotion.value.keyword.spend) },
  { label: 'CPAC', value: money(divide(promotion.value.keyword.spend, promotion.value.keyword.carts)) },
  { label: 'ROI', value: ratio(divide(promotion.value.keyword.revenue, promotion.value.keyword.spend)) },
])
const meta = computed(() => [
  { label: '货号', value: props.product.productNo || '—' },
  { label: '商品ID', value: props.product.id },
  { label: '价格', value: money(props.product.fixedPrice) },
])
const promotionMeta = computed(() => [
  { label: '商品ID', value: props.product.id },
  { label: '负责人', value: props.product.designer || '—' },
])
const diagnosis = computed(() => props.metricTab === 'crowd' ? props.product.crowdDiagnosis : props.product.keywordDiagnosis)

watch(imageCandidates, (candidates) => {
  imageSource.value = candidates[0] ?? ''
  imageLoadFailed.value = false
}, { immediate: true })

function advanceImageSource() {
  const currentIndex = imageCandidates.value.indexOf(imageSource.value)
  if (currentIndex >= 0 && currentIndex < imageCandidates.value.length - 1) {
    imageSource.value = imageCandidates.value[currentIndex + 1]!
    return
  }
  imageLoadFailed.value = true
}

function shortDate(value: string | null) {
  return value ? value.slice(2, 10).replace(/-/g, '/') : '—'
}
function compact(value: number | null) {
  if (value === null) return '—'
  if (Math.abs(value) >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(1)}W`
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
}
function compactMoney(value: number | null) {
  return value === null ? '—' : `¥${compact(value)}`
}
function money(value: number | null) {
  if (value === null) return '—'
  const absolute = Math.abs(value)
  if (absolute >= 100_000_000) return `¥${(value / 100_000_000).toFixed(2)}亿`
  if (absolute >= 10_000) return `¥${(value / 10_000).toFixed(2)}W`
  return `¥${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
}
function ratio(value: number | null) {
  return value === null ? '—' : value.toFixed(2)
}
function divide(numerator: number | null, denominator: number | null) {
  return numerator !== null && denominator !== null && denominator > 0 ? numerator / denominator : null
}
function percent(value: number | null, digits = 1) {
  return value === null ? '—' : `${(value * 100).toFixed(digits)}%`
}
function signed(value: number | null) {
  if (value === null) return '—'
  return `${value > 0 ? '+' : ''}${value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`
}
function tone(value: number | null) {
  return value === null || value === 0 ? '' : value > 0 ? 'positive' : 'negative'
}
function leadingMark(value: string | null) {
  return value?.trim().match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u)?.[0] ?? '—'
}
async function copyValue(event: MouseEvent, value: string, key: string) {
  event.preventDefault()
  event.stopPropagation()
  if (!value || value === '—') return
  try {
    await navigator.clipboard.writeText(value)
  } catch {
    const field = document.createElement('textarea')
    field.value = value
    field.style.position = 'fixed'
    field.style.opacity = '0'
    document.body.append(field)
    field.select()
    document.execCommand('copy')
    field.remove()
  }
  copiedText.value = key
  window.setTimeout(() => { if (copiedText.value === key) copiedText.value = '' }, 900)
}
</script>

<template>
  <article class='product-card'>
    <RouterLink :to='{ name: "taobao-product-detail", params: { recordId: product.recordId }, state: detailState }' class='product-image' :aria-label='`查看 ${product.productNo || product.name} 商品详情`'>
      <img v-if='imageSource && !imageLoadFailed' :src='imageSource' :alt='product.name' loading='lazy' @error='advanceImageSource' />
      <div v-else class='product-image-empty'><span aria-hidden='true'>淘</span><span>{{ product.productNo || '暂无商品图片' }}</span></div>
      <ul class='product-image-facts'>
        <li v-for='fact in facts' :key='fact.label' :class='fact.tone' :title='`${fact.label}：${fact.value}`'>{{ fact.value }}</li>
      </ul>
    </RouterLink>

    <div class='product-card-content'>
      <template v-if='metricTab === "sales"'>
        <div class='product-hero-metrics'>
          <button v-for='item in salesHero' :key='item.label' type='button' :title='`${item.title}：${item.value}`' @click='copyValue($event, item.value, item.label)' :class='{ copied: copiedText === item.label }'><strong>{{ item.value }}</strong><span>{{ item.label }}</span></button>
        </div>
        <div class='product-meta-row'>
          <button v-for='item in meta' :key='item.label' type='button' :class='{ "product-code": item.label === "货号" }' :title='`${item.label}：${item.value}`' @click='copyValue($event, item.value, item.label)'>{{ item.value }}</button>
        </div>
        <div class='product-metric-row'>
          <button v-for='item in salesCrowd' :key='item.label' type='button' :title='`${item.label}：${item.value}`' @click='copyValue($event, item.value, item.label)'><span>{{ item.label }}</span><strong>{{ item.value }}</strong></button>
        </div>
        <div class='product-metric-row'>
          <button v-for='item in salesKeyword' :key='item.label' type='button' :title='`${item.label}：${item.value}`' @click='copyValue($event, item.value, item.label)'><span>{{ item.label }}</span><strong>{{ item.value }}</strong></button>
        </div>
      </template>

      <template v-else>
        <div class='product-hero-metrics promotion-metrics'>
          <button type='button' :title='`${channelName}推广花费：${compactMoney(channel.spend)}`' @click='copyValue($event, compactMoney(channel.spend), "spend")'><strong>{{ compactMoney(channel.spend) }}</strong><span>{{ channelName }}花费</span></button>
          <button type='button' :title='`加购成本：${money(channelAddCost)}`' @click='copyValue($event, money(channelAddCost), "addCost")'><strong>{{ money(channelAddCost) }}</strong><span>CPAC</span></button>
          <button type='button' :title='`ROI：${ratio(channelRoi)}`' @click='copyValue($event, ratio(channelRoi), "roi")'><strong>{{ ratio(channelRoi) }}</strong><span>ROI</span></button>
        </div>
        <div class='product-meta-row promotion-meta-row'>
          <button v-for='item in promotionMeta' :key='item.label' type='button' :title='`${item.label}：${item.value}`' @click='copyValue($event, item.value, item.label)'>
            <span>{{ item.label }}</span><strong>{{ item.value }}</strong>
          </button>
        </div>
        <div class='product-diagnosis'><span>诊断结果</span><button v-if='diagnosis' type='button' :title='`${diagnosis}，点击复制`' @click='copyValue($event, diagnosis, "diagnosis")'>{{ diagnosis }}</button><p v-else>暂无诊断</p></div>
      </template>
    </div>
  </article>
</template>

<style scoped>
.product-card { --product-card-background: color-mix(in srgb, var(--surface-alt) 80%, var(--background)); display: flex; width: min(100%, 302px); height: 512px; min-width: 0; flex-direction: column; overflow: hidden; color: var(--on-surface); background: var(--product-card-background); border: 1px solid var(--divider-subtle); border-radius: 10px; transition: border-color 140ms ease, box-shadow 140ms ease; }
.product-card:hover { border-color: var(--secondary); box-shadow: 0 6px 18px rgb(20 21 25 / 8%); }
.product-image { position: relative; display: block; width: 100%; height: 341px; flex: 0 0 341px; align-self: stretch; overflow: hidden; background: var(--product-card-background); container-type: inline-size; }
.product-image img { display: block; width: 100%; height: 100%; object-fit: cover; transform: scale(1.16); transition: transform 220ms ease; }
.product-card:hover .product-image img { transform: scale(1.189); }
.product-image-empty { display: grid; width: 100%; height: 100%; align-content: center; justify-items: center; gap: 8px; color: var(--on-surface-muted); font-size: 11px; }
.product-image-empty span:first-child { display: grid; width: 42px; height: 42px; place-items: center; color: var(--on-primary); background: var(--primary); border-radius: 10px; font-size: 16px; font-weight: 650; }
.product-image-facts { position: absolute; top: 3.5%; right: 3%; bottom: 3.5%; display: flex; width: min(70px, calc(100% - 8px)); flex-direction: column; align-items: flex-end; justify-content: space-between; gap: clamp(0px, 0.7cqw, 2px); margin: 0; padding: 0; list-style: none; pointer-events: none; }
.product-image-facts li { max-width: 100%; overflow: hidden; color: #fff; font-size: clamp(8px, 3.6cqw, 11px); font-weight: 750; line-height: 1.35; text-align: center; text-overflow: ellipsis; text-shadow: 0 1px 3px rgb(0 0 0 / 70%); white-space: nowrap; }
.product-image-facts li.positive { color: #b9edc6; }
.product-image-facts li.negative { color: #ffc8c0; }
.product-card-content { display: flex; min-height: 0; flex: 1; flex-direction: column; justify-content: center; gap: 7px; padding: 5px 10px; background: var(--surface); border-top: 1px solid var(--divider-subtle); }
.product-hero-metrics { display: grid; min-height: 58px; grid-template-columns: repeat(3, minmax(0, 1fr)); padding: 6px 3px; background: var(--secondary-soft); border: 1px solid color-mix(in srgb, var(--primary) 20%, var(--divider)); border-radius: 7px; }
.product-hero-metrics button { display: grid; min-width: 0; align-content: center; gap: 4px; padding: 2px 3px; color: var(--on-surface); background: transparent; border: 0; border-radius: 4px; cursor: copy; text-align: center; }
.product-hero-metrics button + button { border-left: 1px solid color-mix(in srgb, var(--primary) 16%, var(--divider)); border-radius: 0; }
.product-hero-metrics button:hover, .product-hero-metrics button.copied { background: color-mix(in srgb, var(--secondary-soft) 72%, var(--surface)); }
.product-hero-metrics strong { overflow: hidden; color: var(--on-surface); font-size: 15px; font-weight: 700; line-height: 1.15; text-overflow: ellipsis; white-space: nowrap; }
.product-hero-metrics span { color: var(--on-surface-muted); font-size: 10px; }
.product-meta-row { display: grid; grid-template-columns: 80px minmax(0, 1fr) 68px; gap: 6px; }
.product-meta-row button { min-width: 0; overflow: hidden; padding: 2px; color: var(--on-surface); background: transparent; border: 0; border-radius: 4px; cursor: copy; font-size: 10px; text-align: center; text-overflow: ellipsis; white-space: nowrap; }
.product-meta-row button:hover { background: var(--surface); }
.product-meta-row button.product-code { background: var(--surface-alt); font-weight: 600; }
.product-meta-row:not(.promotion-meta-row) button { background: var(--surface-alt); }
.product-meta-row:not(.promotion-meta-row) button:hover { background: var(--secondary-soft-hover); }
.promotion-meta-row { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.promotion-meta-row button { display: flex; min-width: 0; min-height: 28px; align-items: center; justify-content: center; gap: 4px; overflow: visible; padding: 3px 2px; text-overflow: clip; white-space: normal; }
.promotion-meta-row button span { flex: 0 0 auto; color: var(--on-surface-muted); font-size: 9px; line-height: 1.2; }
.promotion-meta-row button strong { min-width: 0; color: var(--on-surface); font-size: 10px; font-weight: 650; line-height: 1.25; overflow-wrap: anywhere; text-align: left; }
.product-metric-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
.product-metric-row button { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: baseline; gap: 2px; padding: 2px 1px; color: var(--on-surface); background: transparent; border: 0; border-radius: 4px; cursor: copy; white-space: nowrap; }
.product-metric-row button:hover { background: var(--surface-alt); }
.product-metric-row span { min-width: 0; color: var(--on-surface-muted); font-size: 8px; line-height: 12px; text-align: right; white-space: nowrap; }
.product-metric-row strong { min-width: 0; overflow: hidden; font-size: 9px; font-weight: 600; line-height: 12px; text-align: left; text-overflow: ellipsis; white-space: nowrap; }
.promotion-metrics span { font-size: 9px; }
.promotion-metrics strong { font-size: 14px; }
.product-diagnosis { display: grid; gap: 3px; min-height: 42px; padding-top: 5px; border-top: 1px solid var(--divider-subtle); }
.product-diagnosis > span { color: var(--on-surface-muted); font-size: 9px; }
.product-diagnosis button, .product-diagnosis p { display: -webkit-box; overflow: hidden; margin: 0; padding: 0; color: var(--on-surface); background: transparent; border: 0; font: inherit; font-size: 11px; font-weight: 550; line-height: 1.4; text-align: left; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
.product-diagnosis button { cursor: copy; }
@media (max-width: 520px) { .product-card { width: 100%; height: 442px; } .product-image { height: 271px; flex-basis: 271px; } }
</style>
