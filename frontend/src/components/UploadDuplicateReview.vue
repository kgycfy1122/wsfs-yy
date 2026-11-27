<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ApiError, apiRequest } from '../api/client'
import type { UploadReview, UploadReviewSummary } from '../api/upload-types'

const props = defineProps<{ review: UploadReviewSummary }>()
const emit = defineEmits<{ confirmed: [summary: UploadReviewSummary, rows: number], busy: [value: boolean] }>()
const data = ref<UploadReview | null>(null)
const choices = ref<Record<string, string>>({})
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const errorAction = ref<'load' | 'confirm'>('load')
const selectedCount = computed(() => Object.keys(choices.value).length)
let controller: AbortController | undefined
let disposed = false
const path = `settings/uploads/${props.review.kind}/${props.review.id}/review`

async function load(group = data.value?.groupIndex ?? 0, page = 1) {
  controller?.abort()
  const requestController = new AbortController()
  controller = requestController
  loading.value = true
  error.value = ''
  errorAction.value = 'load'
  try {
    const result = await apiRequest<UploadReview>(`${path}?group=${group}&page=${page}`, { signal: requestController.signal })
    if (!requestController.signal.aborted) data.value = result
  } catch (cause) {
    if (!requestController.signal.aborted) error.value = cause instanceof ApiError ? cause.message : '无法读取重复记录，请重试。'
  } finally {
    if (!requestController.signal.aborted) loading.value = false
  }
}

async function confirm() {
  if (!selectedCount.value || saving.value) return
  saving.value = true
  emit('busy', true)
  error.value = ''
  errorAction.value = 'confirm'
  try {
    const entries = Object.entries(choices.value)
    for (let offset = 0; offset < entries.length; offset += 100) {
      const selections = entries.slice(offset, offset + 100).map(([groupId, rowId]) => ({ groupId, rowId }))
      const result = await apiRequest<{ imported: { rows: number, stopped?: boolean }, review: UploadReviewSummary, resolvedGroupIds?: string[] }>(path, {
        method: 'POST', body: JSON.stringify({ selections, tracked: true }),
      })
      for (const groupId of result.resolvedGroupIds || selections.map((selection) => selection.groupId)) delete choices.value[groupId]
      emit('confirmed', result.review, result.imported.rows)
      if (disposed || !result.review.groups) return
      if (result.imported.stopped) { await load(); error.value = '已停止，已导入的数据已保留。'; return }
    }
    await load()
  } catch (cause) {
    error.value = cause instanceof ApiError ? cause.message : '补充导入失败，请重试。'
  } finally { saving.value = false; emit('busy', false) }
}

onMounted(() => { void load() })
onBeforeUnmount(() => { disposed = true; controller?.abort() })
</script>

<template>
  <details class='duplicate-review' open>
    <summary>
      <strong>重复数据待确认</strong>
      <span class='review-filename'>{{ review.originalName }}</span>
      <span>{{ review.groups.toLocaleString('zh-CN') }} 组 · {{ review.rows.toLocaleString('zh-CN') }} 条已跳过</span>
    </summary>
    <div class='review-body' :aria-busy='loading || saving'>
      <div v-if='data?.group' class='review-toolbar'>
        <div class='review-group-key'>
          <span v-for='(value, index) in data.group.key' :key='index'>{{ value }}</span>
        </div>
        <div class='review-pagination'>
          <button type='button' :disabled='loading || saving || data.groupIndex === 0' @click='load(data.groupIndex - 1)'>上一组</button>
          <span>{{ data.groupIndex + 1 }} / {{ data.groups }} 组</span>
          <button type='button' :disabled='loading || saving || data.groupIndex + 1 >= data.groups' @click='load(data.groupIndex + 1)'>下一组</button>
        </div>
      </div>
      <div v-if='data?.group' class='review-table-scroll' tabindex='0' aria-label='重复记录对比' :class='{ "is-loading": loading }'>
        <table>
          <caption class='visually-hidden'>第 {{ data.groupIndex + 1 }} 组重复记录</caption>
          <thead>
            <tr><th scope='col' class='choice-column'>选择</th><th scope='col'>来源行</th><th v-for='(header, index) in data.headers' :key='header' scope='col' :class='{ "is-different": data.group.differentColumns.includes(index) }'>{{ header }}</th></tr>
          </thead>
          <tbody>
            <tr v-for='candidate in data.group.candidates' :key='candidate.id' :class='{ "is-selected": choices[data.group.id] === candidate.id }'>
              <td class='choice-column'><input v-model='choices[data.group.id]' type='radio' :name='`review-${review.id}-${data.group.id}`' :value='candidate.id' :disabled='loading || saving' :aria-label='`选择${candidate.location}`' /></td>
              <th scope='row' class='source-column'>{{ candidate.location }}</th>
              <td v-for='(value, index) in candidate.values' :key='index' :class='{ "is-different": data.group.differentColumns.includes(index) }'>{{ value ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class='review-state'>{{ loading ? '正在读取重复记录…' : data ? '重复记录已处理完成。' : '暂时无法读取重复记录。' }}</p>
      <div v-if='data?.group && data.group.candidatePages > 1' class='review-pagination review-row-pages'>
        <span>共 {{ data.group.totalRows.toLocaleString('zh-CN') }} 条候选记录</span>
        <button type='button' :disabled='loading || saving || data.group.candidatePage === 1' @click='load(data.groupIndex, data.group.candidatePage - 1)'>上页</button>
        <span>{{ data.group.candidatePage }} / {{ data.group.candidatePages }} 页</span>
        <button type='button' :disabled='loading || saving || data.group.candidatePage === data.group.candidatePages' @click='load(data.groupIndex, data.group.candidatePage + 1)'>下页</button>
      </div>
      <p v-if='error' class='review-error' role='alert'>{{ error }} <button v-if='!saving' type='button' @click='errorAction === "confirm" ? confirm() : load()'>重试</button></p>
      <div class='review-actions'>
        <span v-if='selectedCount'>已选 {{ selectedCount.toLocaleString('zh-CN') }} 条</span>
        <button class='review-confirm' type='button' :disabled='!selectedCount || loading || saving' @click='confirm'>{{ saving ? '正在补充导入…' : '确认导入' }}</button>
      </div>
    </div>
  </details>
</template>

<style scoped>
.duplicate-review { min-width: 0; margin-top: 16px; border-top: 1px solid var(--divider); color: var(--on-surface); font-size: 12px; }
summary { padding: 16px 0 8px; cursor: pointer; overflow-wrap: anywhere; }
summary strong { margin-right: 12px; font-size: 13.5px; }
summary > span { margin-right: 12px; color: var(--on-surface-muted); }
.review-filename { word-break: break-all; }
.review-body { min-width: 0; padding-top: 8px; }
.review-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.review-group-key { display: flex; flex-wrap: wrap; gap: 4px 16px; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
.review-group-key span { max-width: 100%; }
.review-pagination { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--on-surface-muted); flex-wrap: wrap; }
button { height: 32px; padding: 0 12px; border: 1px solid var(--divider); border-radius: 8px; background: var(--surface); color: var(--on-surface); font: inherit; cursor: pointer; }
button:hover:not(:disabled) { background: var(--surface-alt); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, input:focus-visible, summary:focus-visible, .review-table-scroll:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.review-table-scroll { max-width: 100%; max-height: 420px; overflow: auto; border: 1px solid var(--divider); border-radius: 8px; }
.review-table-scroll.is-loading { opacity: .6; pointer-events: none; }
table { border-collapse: separate; border-spacing: 0; width: 100%; font-size: 12px; line-height: 1.5; text-align: left; }
th, td { padding: 10px 12px; border-bottom: 1px solid var(--divider); white-space: nowrap; }
thead th { position: sticky; top: 0; z-index: 2; background: var(--surface-alt); font-size: 11.5px; color: var(--on-surface-muted); font-weight: 500; }
tbody th { font-weight: 400; }
tbody tr:last-child > * { border-bottom: 0; }
tbody td.is-different { background: var(--surface-alt); font-weight: 600; }
tbody tr.is-selected > * { background: #FBEDE6; }
.choice-column { position: sticky; left: 0; z-index: 1; text-align: center; background: var(--surface); }
thead .choice-column { z-index: 3; background: var(--surface-alt); }
input[type='radio'] { width: 16px; height: 16px; margin: 0; accent-color: var(--primary); cursor: pointer; vertical-align: middle; }
.source-column { min-width: 160px; max-width: 280px; white-space: normal; overflow-wrap: anywhere; }
.review-row-pages { justify-content: flex-end; margin-top: 12px; }
.review-state { min-height: 80px; color: var(--on-surface-muted); }
.review-error { color: var(--error); line-height: 1.6; overflow-wrap: anywhere; }
.review-error button { margin-left: 8px; }
.review-actions { display: flex; justify-content: flex-end; align-items: center; gap: 16px; margin-top: 12px; }
.review-confirm { color: var(--on-primary); background: var(--primary); border-color: var(--primary); }
.review-confirm:hover:not(:disabled) { background: var(--primary-variant); }
.visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (max-width: 640px) { summary > span { display: block; margin-top: 4px; } .review-toolbar { align-items: flex-start; flex-direction: column; } .source-column { min-width: 128px; max-width: 180px; } }
</style>
