<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { X, Check } from '@lucide/vue'
import { currentUser } from '../auth/session'
import { getRuleSettings, getRuleStatus, saveRuleSettings, type PromotionRules, type RuleSettings } from '../api/taobao-rules'
import { getOperationsSettings, saveOperationsSettings, type OperationsRules, type OperationsSettings } from '../api/taobao-rules'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: []; updated: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const tab = ref<'promotion' | 'operations'>('promotion')
const section = ref('early')
const settings = ref<RuleSettings | null>(null)
const draft = ref<PromotionRules | null>(null)
const loading = ref(false), editing = ref(false), saving = ref(false), recalculating = ref(false)
const error = ref(''), notice = ref(''), visible = ref(false)
const operationsSettings = ref<OperationsSettings | null>(null), operationsDraft = ref<OperationsRules | null>(null)
const operationsLoading = ref(false), operationsEditing = ref(false), operationsSaving = ref(false)
const operationsError = ref('')
const operationsParameters = [
  { key: 'low', label: 'D滞销款上界 / C慢销款下界' },
  { key: 'middle', label: 'B潜力款下界' },
  { key: 'high', label: 'A优质款下界' },
] as const
const levelConditions = computed(() => {
  const level = operationsDraft.value?.productLevel
  return level ? [
    { condition: `销售系数 < ${level.low}`, label: 'D滞销款' },
    { condition: `销售系数 > ${level.high}`, label: 'A优质款' },
    { condition: `销售系数 > ${level.middle}`, label: 'B潜力款' },
    { condition: `销售系数 > ${level.low}`, label: 'C慢销款' },
  ] : []
})
const canEdit = computed(() => ['admin','super_admin'].includes(currentUser.value?.role ?? ''))
const sections = computed(() => settings.value?.source.sections ?? [])
const selected = computed(() => sections.value.find(s => s.key === section.value))
const parameters = computed(() => settings.value?.parameters.filter(p => p.section === section.value) ?? [])
const matrixKey = computed(() => section.value === 'early' ? 'preheatMatrix' : section.value === 'main' ? 'mainMatrix' : section.value === 'category' ? 'categoryMatrix' : null)
const matrixRows = computed(() => section.value === 'early' ? ['低效','慢速','中速','快速','高效'] : section.value === 'main' ? ['弃品（急降×普通）','告急（急降×潜力）','危机（急降×爆款）','萎缩（下坡×普通）','走弱（下坡×潜力）','退潮（下坡×爆款）','平庸（平滑×普通）','稳定（平滑×潜力）','长销（平滑×爆款）','起量（爬坡×普通）','上行（爬坡×潜力）','强势（爬坡×爆款）','黑马（爆增×普通）','爆发（爆增×潜力）','巅峰（爆增×爆款）'] : ['增长类','平滑类','下降类'])
const matrixColumns = computed(() => section.value === 'early' ? ['优质','潜力','常规','一般','低质'] : section.value === 'category' ? ['优','高','中','差'] : ['差','中','高','优'])
const matrixActions = computed(() => settings.value?.actions.filter(action => section.value === 'early' || (action !== '💙提升消耗' && (section.value !== 'category' || action !== '🚫停止推广'))) ?? [])
let closeTimer: ReturnType<typeof setTimeout> | undefined, toastTimer: ReturnType<typeof setTimeout> | undefined, pollTimer: ReturnType<typeof setTimeout> | undefined
let frame = 0, disposed = false
let returnFocus: HTMLElement | null = null
let pollVersion = 0
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

async function load() {
  if (loading.value) return
  loading.value = true; error.value = ''
  try {
    const result = await getRuleSettings()
    if (disposed) return
    settings.value = result; draft.value = clone(result.rules)
    await resumeStatus(result.version)
  } catch (e) { error.value = e instanceof Error ? e.message : '规则读取失败 请重试' }
  finally { loading.value = false }
}
function toast(message: string) {
  clearTimeout(toastTimer); notice.value = message
  toastTimer = setTimeout(() => { notice.value = '' }, 3000)
}
async function resumeStatus(version: number) {
  try {
    const result = await getRuleStatus()
    if (disposed || result.version !== version) return
    if (result.pending) { recalculating.value = true; pollVersion = version; schedulePoll() }
  } catch { /* Reading rules remains usable if the status request needs retrying. */ }
}
function schedulePoll() { clearTimeout(pollTimer); if (!disposed) pollTimer = setTimeout(() => { void checkStatus() }, 2000) }
async function checkStatus() {
  try {
    const result = await getRuleStatus()
    if (disposed) return
    if (result.version !== pollVersion || result.status === 'completed' || result.status === 'idle') {
      recalculating.value = false; emit('updated'); toast('诊断已更新'); return
    }
    if (result.status === 'failed' && !result.pending) { recalculating.value = false; error.value = '规则已保存 诊断重新生成失败 请重试'; return }
  } catch { if (disposed) return }
  schedulePoll()
}
async function save() {
  if (!settings.value || !draft.value || saving.value || !editing.value) return
  saving.value = true; error.value = ''
  try {
    const result = await saveRuleSettings(settings.value.version, draft.value)
    if (disposed) return
    settings.value = { ...settings.value, ...result }; draft.value = clone(result.rules); editing.value = false
    recalculating.value = result.recalculating
    toast(result.recalculating ? '规则已保存 正在更新诊断' : '规则已保存')
    if (result.recalculating) { pollVersion = result.version; schedulePoll() } else emit('updated')
  } catch (e) { error.value = e instanceof Error ? e.message : '保存失败 请重试' }
  finally { saving.value = false }
}
function cancelEditing() { if (!saving.value && settings.value) { draft.value = clone(settings.value.rules); editing.value = false; error.value = '' } }
function toggleMonth(key: 'categoryMonths' | 'seasonalMonths', category: string, month: number) {
  if (!editing.value || saving.value || !draft.value) return
  const values = draft.value[key][category]!
  draft.value[key][category] = values.includes(month) ? values.filter(m => m !== month) : [...values, month].sort((a,b)=>a-b)
}
async function loadOperations() {
  if (operationsLoading.value || operationsEditing.value) return
  operationsLoading.value = true; operationsError.value = ''
  try {
    const result = await getOperationsSettings()
    if (disposed) return
    operationsSettings.value = result; operationsDraft.value = clone(result.rules)
  } catch (e) { operationsError.value = e instanceof Error ? e.message : '运营规则读取失败 请重试' }
  finally { operationsLoading.value = false }
}
async function saveOperations() {
  if (!operationsSettings.value || !operationsDraft.value || operationsSaving.value || !operationsEditing.value) return
  const { low, middle, high } = operationsDraft.value.productLevel
  if (![low, middle, high].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000000) || !(low < middle && middle < high)) {
    operationsError.value = '分界值须为非负数 且低档小于中档 中档小于高档'; return
  }
  operationsSaving.value = true; operationsError.value = ''
  try {
    const result = await saveOperationsSettings(operationsSettings.value.version, operationsDraft.value)
    if (disposed) return
    operationsSettings.value = result; operationsDraft.value = clone(result.rules); operationsEditing.value = false
    toast('运营规则已保存'); emit('updated')
    if (!result.refreshed) operationsError.value = '规则已保存 商品等级刷新失败 请刷新看板后重试'
  } catch (e) { operationsError.value = e instanceof Error ? e.message : '保存失败 请重试' }
  finally { operationsSaving.value = false }
}
function cancelOperationsEditing() {
  if (!operationsSaving.value && operationsSettings.value) {
    operationsDraft.value = clone(operationsSettings.value.rules); operationsEditing.value = false; operationsError.value = ''
  }
}
function requestClose() { if (!saving.value && !operationsSaving.value) emit('close') }
function tabKeydown(event: KeyboardEvent) {
  if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
  event.preventDefault()
  tab.value = event.key === 'Home' ? 'promotion' : event.key === 'End' ? 'operations' : tab.value === 'promotion' ? 'operations' : 'promotion'
  dialog.value?.querySelector<HTMLElement>(`#${tab.value}-rules-tab`)?.focus()
}
function finishClose() { if (!props.open && dialog.value?.open) { dialog.value.close(); returnFocus?.focus({ preventScroll: true }) } }
function backdrop(event: MouseEvent) {
  if (!dialog.value || event.target !== dialog.value) return
  const rect = dialog.value.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) requestClose()
}
watch(() => props.open, async open => {
  clearTimeout(closeTimer); cancelAnimationFrame(frame)
  await nextTick()
  if (!dialog.value || open !== props.open) return
  if (open) {
    if (!dialog.value.open) { returnFocus = document.activeElement as HTMLElement; dialog.value.showModal() }
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { visible.value = true }) })
    if (!editing.value) void load()
  } else { visible.value = false; closeTimer = setTimeout(finishClose, 180) }
}, { immediate: true })
watch([() => props.open, tab], ([open, selectedTab]) => {
  if (open && selectedTab === 'operations') void loadOperations()
}, { immediate: true })
onBeforeUnmount(() => { disposed = true; clearTimeout(closeTimer); clearTimeout(toastTimer); clearTimeout(pollTimer); cancelAnimationFrame(frame); dialog.value?.close() })
</script>

<template>
  <Teleport to='body'>
    <dialog ref='dialog' class='rules-dialog' :class='{ visible }' aria-labelledby='rules-title' @cancel.prevent='requestClose' @click='backdrop'>
      <header class='rules-header'>
        <h2 id='rules-title'>规则设定</h2>
        <button type='button' class='rules-close' aria-label='关闭规则设定' :disabled='saving || operationsSaving' @click='requestClose'><X :size='16' /></button>
      </header>
      <div class='rules-tabs' role='tablist' aria-label='规则类型' @keydown='tabKeydown'>
        <button id='promotion-rules-tab' type='button' role='tab' :aria-selected='tab === "promotion"' :tabindex='tab === "promotion" ? 0 : -1' aria-controls='promotion-rules-panel' @click='tab = "promotion"'>推广诊断</button>
        <button id='operations-rules-tab' type='button' role='tab' :aria-selected='tab === "operations"' :tabindex='tab === "operations" ? 0 : -1' aria-controls='operations-rules-panel' @click='tab = "operations"'>运营规则</button>
      </div>
      <form v-show='tab === "promotion"' id='promotion-rules-panel' class='rules-form' role='tabpanel' aria-labelledby='promotion-rules-tab' @submit.prevent='save'>
        <p v-if='error' class='rules-error' role='alert'>{{ error }} <button v-if='!editing && !saving' type='button' @click='load'>重新读取</button></p>
        <p v-if='loading && !settings' class='rules-state' role='status'>正在读取规则</p>
        <template v-if='settings && draft'>
          <div class='rules-workspace' :aria-busy='loading'>
            <nav class='rules-navigation' aria-label='推广诊断规则分组'>
              <button v-for='item in sections' :key='item.key' type='button' :aria-current='section === item.key ? "true" : undefined' @click='section = item.key'>{{ item.label }}</button>
            </nav>
            <section class='rules-content' :aria-label='selected?.label'>
              <h3>{{ selected?.label }}</h3>
              <fieldset v-if='parameters.length' class='rules-parameters' :disabled='!editing || saving'>
                <label v-for='param in parameters' :key='param.key'>
                  <span>{{ param.label }}</span>
                  <div class='rules-number'><input v-model.number='draft.values[param.key]' type='number' :min='param.min' :max='param.max' :step='param.unit === "天" ? 1 : "any"' required :aria-label='param.label' /><span v-if='param.unit'>{{ param.unit }}</span></div>
                </label>
              </fieldset>
              <div v-if='matrixKey' class='rules-table-wrap'>
                <table class='rules-matrix'>
                  <caption>诊断建议矩阵</caption>
                  <thead><tr><th scope='col'>{{ section === 'early' ? '效率 / 潜力' : '趋势 / ROI' }}</th><th v-for='col in matrixColumns' :key='col' scope='col'>{{ col }}</th></tr></thead>
                  <tbody><tr v-for='(row, i) in draft[matrixKey]' :key='i'><th scope='row'>{{ matrixRows[i] }}</th><td v-for='(_action, j) in row' :key='j'>
                    <select v-if='editing' v-model='draft[matrixKey][i]![j]' :aria-label='`${matrixRows[i]} ${matrixColumns[j]}诊断建议`' :disabled='saving'><option v-for='action in matrixActions' :key='action' :value='action'>{{ action }}</option></select>
                    <span v-else>{{ row[j] }}</span>
                  </td></tr></tbody>
                </table>
              </div>
              <template v-if='section === "months"'>
                <div v-for='kind in (["categoryMonths", "seasonalMonths"] as const)' :key='kind' class='rules-table-wrap'>
                  <table class='rules-months'><caption>{{ kind === 'categoryMonths' ? '品类可推月份' : '未维护品类的季节兜底' }}</caption>
                    <thead><tr><th scope='col'>{{ kind === 'categoryMonths' ? '品类' : '季节' }}</th><th v-for='month in 12' :key='month' scope='col'>{{ month }}月</th></tr></thead>
                    <tbody><tr v-for='(months, category) in draft[kind]' :key='category'><th scope='row'>{{ category }}</th><td v-for='month in 12' :key='month'>
                      <input v-if='editing' type='checkbox' :checked='months.includes(month)' :aria-label='`${category} ${month}月可推`' :disabled='saving' @change='toggleMonth(kind, category, month)' />
                      <span v-else :aria-label='months.includes(month) ? "可推" : "不可推"'>{{ months.includes(month) ? '✓' : '' }}</span>
                    </td></tr></tbody>
                  </table>
                </div>
              </template>
              <p v-if='section === "main" || section === "keyword"' class='rules-boundary'>表格未定义的边界仍保留待确认状态 包括钱袋3最高ROI等值与最高销售额以上档位 增长率最高分界等值 以及关键词放量最高ROI等值</p>
              <p v-if='section === "category"' class='rules-boundary'>下调预算同时降级至钱袋4 ROI分档沿用钱袋3中的对应渠道阈值</p>
              <details class='rules-source'><summary>查看表格原始规则</summary>
                <p class='rules-source-name'>{{ settings.source.filename }}</p>
                <div v-for='cell in selected?.cells' :key='cell.cell'><span>{{ cell.cell }}</span><p>{{ cell.text }}</p></div>
              </details>
            </section>
          </div>
          <footer class='rules-footer'>
            <span>{{ recalculating ? '正在更新诊断' : settings.version ? `规则版本 ${settings.version}` : '表格初始规则' }}</span>
            <div v-if='canEdit'>
              <template v-if='editing'><button type='button' class='rules-button' :disabled='saving' @click='cancelEditing'>取消</button><button type='submit' class='rules-button rules-primary' :disabled='saving'>{{ saving ? '保存中' : '保存并生效' }}</button></template>
              <button v-else type='button' class='rules-button rules-primary' :disabled='loading || recalculating' @click='editing = true'>编辑规则</button>
            </div>
          </footer>
        </template>
      </form>
      <form v-show='tab === "operations"' id='operations-rules-panel' class='rules-form' role='tabpanel' aria-labelledby='operations-rules-tab' @submit.prevent='saveOperations'>
        <p v-if='operationsError' class='rules-error' role='alert'>{{ operationsError }} <button v-if='!operationsEditing && !operationsSaving' type='button' @click='loadOperations'>重新读取</button></p>
        <p v-if='operationsLoading && !operationsSettings' class='rules-state' role='status'>正在读取运营规则</p>
        <template v-if='operationsSettings && operationsDraft'>
          <div class='rules-workspace' :aria-busy='operationsLoading'>
            <nav class='rules-navigation' aria-label='运营规则分组'><button type='button' aria-current='true'>商品等级</button></nav>
            <section class='rules-content' aria-label='商品等级规则'>
              <h3>商品等级</h3>
              <fieldset class='rules-parameters' :disabled='!operationsEditing || operationsSaving'>
                <label v-for='param in operationsParameters' :key='param.key'><span>{{ param.label }}</span><div class='rules-number'><input v-model.number='operationsDraft.productLevel[param.key]' type='number' min='0' max='1000000' step='any' required :aria-label='param.label' /></div></label>
              </fieldset>
              <table class='rules-levels'>
                <thead><tr><th scope='col'>判断条件</th><th scope='col'>商品等级</th></tr></thead>
                <tbody><tr v-for='item in levelConditions' :key='item.label'><td>{{ item.condition }}</td><td>{{ item.label }}</td></tr></tbody>
              </table>
              <p class='rules-boundary'>按顺序匹配 销售系数等于 {{ operationsDraft.productLevel.low }} 或缺少数据时留空</p>
            </section>
          </div>
          <footer class='rules-footer'>
            <span>{{ operationsSettings.version ? `规则版本 ${operationsSettings.version}` : '图片初始规则' }}</span>
            <div v-if='canEdit'>
              <template v-if='operationsEditing'><button type='button' class='rules-button' :disabled='operationsSaving' @click='cancelOperationsEditing'>取消</button><button type='submit' class='rules-button rules-primary' :disabled='operationsSaving'>{{ operationsSaving ? '保存中' : '保存并生效' }}</button></template>
              <button v-else type='button' class='rules-button rules-primary' :disabled='operationsLoading' @click='operationsEditing = true'>编辑规则</button>
            </div>
          </footer>
        </template>
      </form>
      <Transition name='rules-toast'><div v-if='notice' class='rules-toast' role='status'><Check :size='16' /><span>{{ notice }}</span></div></Transition>
    </dialog>
  </Teleport>
</template>

<style scoped>
.rules-dialog { position: fixed; inset: 0; box-sizing: border-box; width: min(1120px, calc(100vw - 32px)); height: min(800px, calc(100dvh - 48px)); max-height: calc(100dvh - 48px); margin: auto; padding: 0; overflow: hidden; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 18px; box-shadow: 0 16px 48px #14151924; opacity: 0; transform: translateY(10px) scale(.98); transition: opacity 180ms ease-out, transform 180ms ease-out; }
.rules-dialog[open] { display: flex; flex-direction: column; }
.rules-dialog.visible { opacity: 1; transform: none; transition-duration: 240ms; }
.rules-dialog::backdrop { background: #141519; opacity: 0; transition: opacity 180ms ease-out; }
.rules-dialog.visible::backdrop { opacity: .32; transition-duration: 240ms; }
.rules-header { display: flex; align-items: center; justify-content: space-between; flex: 0 0 auto; padding: 16px 20px 12px; }
.rules-header h2 { margin: 0; font-size: 19px; font-weight: 600; }
.rules-close { display: grid; width: 32px; height: 32px; place-items: center; padding: 0; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 50%; cursor: pointer; }
.rules-close:hover { background: var(--surface-alt); }
.rules-tabs { display: flex; gap: 24px; padding: 0 20px; border-bottom: 1px solid var(--divider-subtle); }
.rules-tabs button { height: 40px; padding: 0; color: var(--on-surface-muted); background: transparent; border: 0; border-bottom: 2px solid transparent; font: inherit; font-size: 13.5px; cursor: pointer; }
.rules-tabs button[aria-selected='true'] { color: var(--primary); border-color: var(--primary); font-weight: 600; }
.rules-form { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
.rules-workspace { display: grid; grid-template-columns: 190px minmax(0, 1fr); flex: 1 1 auto; min-height: 0; }
.rules-navigation { display: flex; flex-direction: column; gap: 4px; padding: 16px 8px; overflow: auto; background: var(--surface-alt); border-right: 1px solid var(--divider-subtle); }
.rules-navigation button { flex: 0 0 auto; padding: 10px 12px; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 12px; text-align: left; font: inherit; font-size: 12px; cursor: pointer; }
.rules-navigation button[aria-current='true'] { color: var(--primary); background: var(--surface); }
.rules-content { min-width: 0; overflow: auto; padding: 20px; }
.rules-content h3 { margin: 0 0 20px; font-size: 16.5px; font-weight: 600; }
.rules-parameters { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 16px 24px; min-width: 0; margin: 0 0 24px; padding: 0; border: 0; }
.rules-parameters label { display: flex; min-width: 0; flex-direction: column; gap: 8px; color: var(--on-surface-variant); font-size: 12px; }
.rules-number { display: flex; align-items: center; gap: 8px; }
.rules-number input { box-sizing: border-box; width: 100%; min-width: 0; height: 32px; padding: 0 10px; color: var(--on-surface); border: 1px solid var(--divider); border-radius: 12px; background: var(--surface); font: inherit; font-size: 12px; }
.rules-number input:disabled { color: var(--on-surface); opacity: 1; background: var(--surface-alt); border-color: transparent; -webkit-text-fill-color: var(--on-surface); }
.rules-number > span { min-width: 18px; color: var(--on-surface-muted); }
.rules-table-wrap { max-width: 100%; overflow: auto; margin-bottom: 24px; }
table { width: 100%; border-collapse: collapse; font-size: 12px; text-align: left; }
caption { padding-bottom: 12px; color: var(--on-surface-variant); font-weight: 600; text-align: left; }
th,td { padding: 10px 8px; border-bottom: 1px solid var(--divider-subtle); white-space: nowrap; font-weight: 400; }
thead th { color: var(--on-surface-muted); background: var(--surface-alt); }
tbody th { color: var(--on-surface-variant); }
.rules-matrix select { width: 116px; height: 32px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 8px; font: inherit; font-size: 12px; }
.rules-months th, .rules-months td { padding: 8px 6px; text-align: center; }
.rules-months th:first-child { text-align: left; }
.rules-months input { width: 16px; height: 16px; accent-color: var(--primary); cursor: pointer; }
.rules-months td span { display: inline-block; min-width: 16px; color: var(--primary); }
.rules-source { padding: 12px 0; border-top: 1px solid var(--divider-subtle); color: var(--on-surface-muted); font-size: 12px; }
.rules-source summary { cursor: pointer; }
.rules-source-name { color: var(--on-surface-subtle); overflow-wrap: anywhere; }
.rules-source > div { margin-top: 16px; }
.rules-source > div > span { color: var(--on-surface-subtle); }
.rules-source > div > p { margin: 8px 0 0; white-space: pre-wrap; line-height: 1.8; color: var(--on-surface-variant); }
.rules-boundary { margin: 12px 0 20px; font-size: 12px; line-height: 1.7; color: var(--on-surface-muted); }
.rules-footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex: 0 0 auto; padding: 12px 20px; border-top: 1px solid var(--divider-subtle); }
.rules-footer > span { color: var(--on-surface-muted); font-size: 12px; }
.rules-footer > div { display: flex; gap: 8px; }
.rules-button { height: 32px; padding: 0 16px; color: var(--on-surface-variant); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; font: inherit; font-size: 12px; cursor: pointer; }
.rules-primary { color: var(--on-primary); background: var(--primary); border-color: var(--primary); }
button:disabled { cursor: default; opacity: .6; }
button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.rules-state { display: grid; min-height: 160px; place-items: center; margin: 0; color: var(--on-surface-muted); font-size: 13.5px; }
.rules-error { flex: 0 0 auto; margin: 0; padding: 12px 20px; color: var(--error); font-size: 12px; }
.rules-error button { color: inherit; background: transparent; border: 0; cursor: pointer; text-decoration: underline; }
.rules-toast { position: fixed; top: 24px; left: 50%; z-index: 150; display: flex; align-items: center; gap: 8px; max-width: calc(100vw - 32px); padding: 10px 16px; background: var(--surface); border: 1px solid var(--divider); border-radius: 12px; box-shadow: 0 8px 24px #1415191f; color: var(--on-surface-variant); font-size: 13.5px; transform: translateX(-50%); pointer-events: none; }
.rules-toast svg { color: var(--primary); }
.rules-toast-enter-active { transition: opacity 240ms ease-out,transform 240ms ease-out; }
.rules-toast-leave-active { transition: opacity 180ms ease-out,transform 180ms ease-out; }
.rules-toast-enter-from { opacity: 0; transform: translate(-50%,-10px) scale(.98); }
.rules-toast-leave-to { opacity: 0; transform: translate(-50%,-4px) scale(.99); }
@media (max-width: 720px) { .rules-dialog { width: calc(100vw - 16px); height: calc(100dvh - 24px); max-height: calc(100dvh - 24px); } .rules-workspace { display: flex; flex-direction: column; } .rules-navigation { flex-direction: row; flex: 0 0 auto; padding: 8px; border-right: 0; border-bottom: 1px solid var(--divider-subtle); } .rules-navigation button { white-space: nowrap; padding: 8px 12px; } .rules-content { padding: 16px; } .rules-parameters { grid-template-columns: minmax(0,1fr); } }
@media (prefers-reduced-motion: reduce) { .rules-dialog,.rules-dialog::backdrop,.rules-toast-enter-active,.rules-toast-leave-active { transition: none; } }
</style>
