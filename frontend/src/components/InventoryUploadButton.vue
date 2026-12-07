<script setup lang='ts'>
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { RefreshCw, Square, Upload } from '@lucide/vue'
import { ApiError, apiRequest, uploadFile, type ImportProgress } from '../api/client'
import type { UploadSession } from '../api/upload-types'

const emit = defineEmits<{ uploaded: [] }>()
const input = ref<HTMLInputElement | null>(null)
const selected = shallowRef<File | null>(null)
const busy = ref(false), stopping = ref(false), failed = ref(false), message = ref(''), progress = ref(0)
const importProgress = shallowRef<ImportProgress | null>(null)
let controller: AbortController | undefined, sessionId: string | undefined, disposed = false

async function start(file: File) {
  if (busy.value) return
  selected.value = file; busy.value = true; failed.value = false; message.value = ''; stopping.value = false
  progress.value = 0; importProgress.value = null; sessionId = undefined
  controller = new AbortController()
  try {
    if (!/\.(csv|xls|xlsx)$/i.test(file.name)) throw new Error('请选择 CSV、XLS 或 XLSX 文件。')
    const { maxBytes } = await apiRequest<{ maxBytes: number }>('settings/uploads', { signal: controller.signal })
    if (!file.size || file.size > maxBytes) throw new Error(file.size ? `文件不能超过 ${maxBytes / 1024 / 1024} MB。` : '文件为空，请重新选择。')
    const created = await apiRequest<{ upload: UploadSession }>('settings/uploads/sessions', {
      method: 'POST', body: JSON.stringify({ kind: 'inventory', originalName: file.name }), signal: controller.signal,
    })
    sessionId = created.upload.id
    if (disposed || stopping.value) {
      await apiRequest(`settings/uploads/sessions/${sessionId}/stop`, { method: 'POST' })
      if (!disposed) message.value = '已停止上传。'
      return
    }
    const result = await uploadFile<{ imported: { uploadedRows: number; updatedRows: number; duplicateRows: number; stopped?: boolean } }>(
      'settings/uploads/inventory', file, value => { progress.value = value }, controller.signal,
      value => { importProgress.value = value }, sessionId)
    if (disposed) return
    const data = result.imported
    message.value = `${data.stopped ? '已停止，已处理部分保留' : '上传完成'}：新增 ${data.uploadedRows.toLocaleString('zh-CN')}，更新 ${data.updatedRows.toLocaleString('zh-CN')}，重复 ${data.duplicateRows.toLocaleString('zh-CN')}。`
    emit('uploaded')
  } catch (error) {
    if (disposed) return
    if (stopping.value && sessionId) {
      try {
        const { upload } = await apiRequest<{ upload: UploadSession }>(`settings/uploads/sessions/${sessionId}`)
        if (['stopped', 'completed'].includes(upload.status)) {
          message.value = `已停止，已处理 ${upload.processedRows.toLocaleString('zh-CN')} 行，已导入数据保留。`
          emit('uploaded'); return
        }
      } catch { /* Keep the original error and the selected file for retry. */ }
    }
    failed.value = true
    message.value = error instanceof ApiError || error instanceof Error ? error.message : '库存上传失败，请重试。'
  } finally { if (!disposed) { busy.value = false; stopping.value = false }; controller = undefined }
}
function choose(event: Event) {
  const element = event.target as HTMLInputElement, file = element.files?.[0]
  element.value = ''
  if (file) void start(file)
}
async function stop() {
  if (!busy.value || stopping.value) return
  stopping.value = true
  if (!sessionId) return
  try {
    const result = await apiRequest<{ uploads: UploadSession[] }>(`settings/uploads/sessions/${sessionId}/stop`, { method: 'POST' })
    if (result.uploads.some(upload => upload.status === 'stopped')) controller?.abort()
  } catch (error) { stopping.value = false; failed.value = true; message.value = error instanceof Error ? error.message : '停止失败，请重试。' }
}
onBeforeUnmount(() => { disposed = true; controller?.abort() })
</script>

<template>
  <div class='inventory-upload-control'>
    <input ref='input' class='file-input' type='file' accept='.csv,.xls,.xlsx' aria-label='选择商品库存表格' :disabled='busy' @change='choose' />
    <button class='upload-button' type='button' :disabled='busy' :aria-busy='busy' @click='input?.click()'>
      <Upload :size='14' aria-hidden='true' />
      {{ stopping ? '正在停止…' : busy ? importProgress ? `导入 ${importProgress.processedRows.toLocaleString('zh-CN')}/${importProgress.totalRows.toLocaleString('zh-CN')}` : `上传 ${progress}%` : '库存上传' }}
    </button>
    <button v-if='busy' class='icon-button' type='button' :disabled='stopping' aria-label='停止本次库存上传' title='停止本次库存上传' @click='stop'><Square :size='13' /></button>
    <span v-if='message' class='upload-message' :class='{ error: failed }' :role='failed ? "alert" : "status"'>{{ message }}</span>
    <button v-if='failed && selected && !busy' class='icon-button' type='button' aria-label='重试库存上传' title='重试库存上传' @click='start(selected!)'><RefreshCw :size='14' /></button>
  </div>
</template>

<style scoped>
.inventory-upload-control { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.file-input { display: none; }
.upload-button, .icon-button { display: inline-flex; height: 32px; align-items: center; justify-content: center; gap: 6px; padding: 0 12px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }
.upload-button { min-width: 96px; }
.icon-button { width: 32px; padding: 0; flex: 0 0 32px; }
.upload-button:hover:not(:disabled), .icon-button:hover:not(:disabled) { color: var(--inventory-accent-strong); border-color: var(--inventory-accent); }
button:disabled { opacity: .6; cursor: wait; }
.upload-message { max-width: 420px; color: var(--on-surface-muted); font-size: 11.5px; overflow-wrap: anywhere; }
.upload-message.error { color: var(--error); }
</style>
