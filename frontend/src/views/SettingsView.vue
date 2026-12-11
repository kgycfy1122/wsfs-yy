<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { currentUser } from '../auth/session'
import { ApiError, apiRequest, uploadFile, type ImportProgress } from '../api/client'
import AppSelect from '../components/AppSelect.vue'
import UploadDuplicateReview from '../components/UploadDuplicateReview.vue'
import type { UploadHistory, UploadReviewSummary, UploadSession } from '../api/upload-types'

interface AiProvider {
  id: string
  name: string
  baseUrl: string
}

interface AiModel {
  id: string
  name: string
}

interface AiAgent {
  id: string
  name: string
  provider: string
  providerName: string
  apiBaseUrl: string
  model: string
  hasApiKey: boolean
  isDefault: boolean
}

interface ProvidersResponse {
  providers: AiProvider[]
}

interface AgentsResponse {
  agents: AiAgent[]
}

interface ModelsResponse {
  models: AiModel[]
}

interface AgentResponse {
  agent: AiAgent
}

const canManage = computed(() =>
  currentUser.value?.role === 'admin' || currentUser.value?.role === 'super_admin',
)
type UploadKind = UploadSession['kind']
interface ImportSummary {
  rows: number
  readRows: number
  uploadedRows: number
  updatedRows: number
  duplicateRows: number
  skippedRows?: number
  batches: number
  stopped?: boolean
}
interface UploadTask {
  id: number
  kind: UploadKind
  label: string
  file: File | null
  progress: number
  importProgress: ImportProgress | null
  uploading: boolean
  error: boolean
  message: string
  importId?: string
  fileId?: string
  stopping?: boolean
  state: 'queued' | 'running' | 'finished' | 'cancelled'
  haltQueue?: boolean
}
interface UploadGroup {
  kind: UploadKind
  label: string
  tasks: UploadTask[]
  running: boolean
  stopRequested: boolean
}
let nextUploadTaskId = 0
const uploadItems = reactive<UploadGroup[]>([
  { kind: 'product-images', label: 'SPU明细上传', tasks: [], running: false, stopRequested: false },
  { kind: 'operations', label: '参谋数据上传', tasks: [], running: false, stopRequested: false },
  { kind: 'promotion', label: '推广数据上传', tasks: [], running: false, stopRequested: false },
  { kind: 'inventory', label: '商品库存上传', tasks: [], running: false, stopRequested: false },
  { kind: 'jushuitan-sales', label: '聚水潭销售上传', tasks: [], running: false, stopRequested: false },
])
const uploadTasks = computed(() => uploadItems.flatMap((group) => group.tasks))
const uploadMaxBytes = ref<number | null>(null)
const uploadConfigError = ref('')
const uploadInputs = new Map<UploadKind, HTMLInputElement>()
const uploadControllers = new Map<UploadKind, AbortController>()
const pendingReviews = ref<UploadReviewSummary[]>([])
const reconcilingReviews = reactive(new Set<string>())
const reviewErrors = reactive<Record<string, string>>({})
const uploadHistory = ref<UploadHistory>({ activeUploads: [] })
const stoppingUploads = ref(false)
const uploadActionMessage = ref('')
interface InventoryFetchState {
  running: boolean
  stage: string
  message: string
  error: string | null
  startedAt: string | null
  completedAt: string | null
  imported: { rows: number, uploadedRows: number, updatedRows: number, duplicateRows: number } | null
  schedule: { enabled: boolean, time: string, frequency: 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'interval', weekdays: number[], monthDay: number, intervalHours: number, lastStartedDate: string | null, lastStartedAt: string | null, lastSuccessAt: string | null }
}
const inventoryFetchState = ref<InventoryFetchState | null>(null)
const inventoryFetchTime = ref('08:30')
const inventoryFetchEnabled = ref(false)
const inventoryFetchFrequency = ref<InventoryFetchState['schedule']['frequency']>('daily')
const inventoryFetchWeekdays = ref<number[]>([1, 2, 3, 4, 5])
const inventoryFetchMonthDay = ref(1)
const inventoryFetchIntervalHours = ref(4)
const inventoryFetchFrequencyOptions = [
  { value: 'daily', label: '每天' },
  { value: 'weekdays', label: '工作日' },
  { value: 'weekly', label: '每周指定日' },
  { value: 'monthly', label: '每月指定日' },
  { value: 'interval', label: '按小时重复' },
]
const inventoryFetchMonthDayOptions = Array.from({ length: 31 }, (_, index) => ({ value: String(index + 1), label: `${index + 1}号` }))
const inventoryFetchIntervalOptions = Array.from({ length: 24 }, (_, index) => ({ value: String(index + 1), label: `每 ${index + 1} 小时` }))
const inventoryFetchHourOptions = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour).padStart(2, '0'), label: String(hour).padStart(2, '0') }))
const inventoryFetchMinuteOptions = Array.from({ length: 60 }, (_, minute) => ({ value: String(minute).padStart(2, '0'), label: String(minute).padStart(2, '0') }))
const inventoryFetchFrequencySelection = computed({
  get: () => inventoryFetchFrequency.value,
  set: (value: string) => { inventoryFetchFrequency.value = value as InventoryFetchState['schedule']['frequency']; inventoryScheduleDirty.value = true },
})
const inventoryFetchMonthDaySelection = computed({
  get: () => String(inventoryFetchMonthDay.value),
  set: (value: string) => { inventoryFetchMonthDay.value = Number(value); inventoryScheduleDirty.value = true },
})
const inventoryFetchIntervalSelection = computed({
  get: () => String(inventoryFetchIntervalHours.value),
  set: (value: string) => { inventoryFetchIntervalHours.value = Number(value); inventoryScheduleDirty.value = true },
})
const inventoryFetchHourSelection = computed({
  get: () => inventoryFetchTime.value.slice(0, 2),
  set: (value: string) => { inventoryFetchTime.value = `${value}:${inventoryFetchTime.value.slice(3, 5)}`; inventoryScheduleDirty.value = true },
})
const inventoryFetchMinuteSelection = computed({
  get: () => inventoryFetchTime.value.slice(3, 5),
  set: (value: string) => { inventoryFetchTime.value = `${inventoryFetchTime.value.slice(0, 2)}:${value}`; inventoryScheduleDirty.value = true },
})
const inventoryFetchSaving = ref(false)
const inventoryFetchMessage = ref('')
const inventoryFetchResultVisible = ref(false)
const inventoryFetchLoadError = ref('')
const inventoryScheduleDialogOpen = ref(false)
let inventoryFetchPoll: ReturnType<typeof setTimeout> | undefined
const busyReviews = reactive(new Set<string>())
const hasUploads = computed(() => uploadItems.some((group) => group.running) || uploadHistory.value.activeUploads.length > 0 || busyReviews.size > 0)
const isStopping = computed(() => stoppingUploads.value || uploadItems.some((group) => group.running && group.stopRequested) || uploadHistory.value.activeUploads.some((item) => item.status === 'stopping'))
let uploadPoll: ReturnType<typeof setTimeout> | undefined
let disposed = false

function scheduleUploadPoll() {
  if (uploadPoll) clearTimeout(uploadPoll)
  if (!disposed && hasUploads.value) uploadPoll = setTimeout(() => { void refreshUploadState().catch(() => scheduleUploadPoll()) }, 1000)
}

async function refreshUploadState() {
  const result = await apiRequest<{ maxBytes: number, reviews?: UploadReviewSummary[], history?: UploadHistory }>('settings/uploads')
  if (disposed) return
  uploadHistory.value = result.history || { activeUploads: [] }
  pendingReviews.value = result.reviews || []
  scheduleUploadPoll()
}

async function stopAllUploads() {
  if (stoppingUploads.value) return
  stoppingUploads.value = true
  uploadActionMessage.value = ''
  for (const group of uploadItems) if (group.running) group.stopRequested = true
  for (const item of uploadTasks.value) if (item.uploading) item.stopping = true
  try {
    const result = await apiRequest<UploadHistory & { uploads: UploadSession[] }>('settings/uploads/sessions/stop', { method: 'POST' })
    uploadHistory.value = result
    for (const item of uploadTasks.value) {
      if (result.uploads.some((upload) => upload.id === item.importId && upload.status === 'stopped')) uploadControllers.get(item.kind)?.abort()
    }
    uploadActionMessage.value = result.activeUploads.length ? '正在停止，已处理的数据会保留。' : '已停止上传，已导入的数据已保留。'
  } catch (error) {
    for (const item of uploadTasks.value) item.stopping = false
    uploadActionMessage.value = error instanceof ApiError ? error.message : '停止失败，请重试。'
  } finally { stoppingUploads.value = false; scheduleUploadPoll() }
}

function setReviewBusy(id: string, busy: boolean) {
  if (busy) busyReviews.add(id)
  else { busyReviews.delete(id); void refreshUploadState().catch(() => {}) }
  scheduleUploadPoll()
}

async function reconcilePromotion(review: UploadReviewSummary) {
  if (reconcilingReviews.has(review.id)) return
  reconcilingReviews.add(review.id)
  setReviewBusy(review.id, true)
  delete reviewErrors[review.id]
  try {
    const result = await apiRequest<{ imported: { rows: number, duplicateRows?: number }, review: UploadReviewSummary }>(`settings/uploads/promotion/${review.id}/review`, {
      method: 'POST', body: JSON.stringify({ mode: 'all-fields', tracked: true }),
    })
    reviewConfirmed(result.review, result.imported.rows)
  } catch (error) {
    reviewErrors[review.id] = error instanceof ApiError ? error.message : '补充导入失败，请重试。'
  } finally { reconcilingReviews.delete(review.id); setReviewBusy(review.id, false) }
}

function reviewConfirmed(summary: UploadReviewSummary, rows: number) {
  pendingReviews.value = summary.groups
    ? pendingReviews.value.map((review) => review.id === summary.id ? summary : review)
    : pendingReviews.value.filter((review) => review.id !== summary.id)
  const item = uploadTasks.value.find((item) => item.fileId === summary.id)
    ?? uploadTasks.value.find((item) => item.kind === summary.kind && item.file?.name === summary.originalName)
  if (item) {
    item.error = false
    item.message = `${summary.originalName} 已补充导入 ${rows.toLocaleString('zh-CN')} 条${summary.groups ? `，剩余 ${summary.groups.toLocaleString('zh-CN')} 组待确认` : '，重复数据已处理完成'}`
  }
}

async function loadUploadConfig() {
  if (!canManage.value) return
  uploadConfigError.value = ''
  try {
    const result = await apiRequest<{ maxBytes: number, reviews?: UploadReviewSummary[], history?: UploadHistory }>('settings/uploads')
    uploadMaxBytes.value = result.maxBytes
    pendingReviews.value = result.reviews || []
    uploadHistory.value = result.history || { activeUploads: [] }
    scheduleUploadPoll()
    for (const review of [...pendingReviews.value]) {
      if (review.kind === 'promotion') await reconcilePromotion(review)
    }
  } catch (error) {
    uploadConfigError.value = error instanceof ApiError ? error.message : '无法读取上传配置，请重试。'
  }
}

async function refreshInventoryFetchState() {
  const state = await apiRequest<InventoryFetchState>('settings/inventory-fetch')
  if (disposed) return
  inventoryFetchState.value = state
  inventoryFetchLoadError.value = ''
  if (!inventoryScheduleDirty.value) {
    inventoryFetchTime.value = state.schedule.time
    inventoryFetchEnabled.value = state.schedule.enabled
    inventoryFetchFrequency.value = state.schedule.frequency
    inventoryFetchWeekdays.value = state.schedule.weekdays
    inventoryFetchMonthDay.value = state.schedule.monthDay
    inventoryFetchIntervalHours.value = state.schedule.intervalHours
  }
  if (inventoryFetchPoll) clearTimeout(inventoryFetchPoll)
  if (state.running) inventoryFetchPoll = setTimeout(() => { void refreshInventoryFetchState().catch(() => {}) }, 1500)
}

const inventoryScheduleDirty = ref(false)
const inventoryScheduleSummary = computed(() => {
  const schedule = inventoryFetchState.value?.schedule
  if (!schedule) return inventoryFetchLoadError.value ? '定时规则读取失败' : '正在读取已保存规则…'
  if (!schedule.enabled) return '已保存：定时获取已关闭'
  const time = schedule.time
  const weekdays = ['日', '一', '二', '三', '四', '五', '六']
  let rule = ''
  if (schedule.frequency === 'daily') rule = '每天 ' + time
  else if (schedule.frequency === 'weekdays') rule = '工作日 ' + time
  else if (schedule.frequency === 'weekly') rule = '每周' + schedule.weekdays.map(day => weekdays[day]).join('、') + ' ' + time
  else if (schedule.frequency === 'monthly') rule = '每月' + schedule.monthDay + '号 ' + time
  else rule = '每 ' + schedule.intervalHours + ' 小时重复'
  return '已保存：' + rule
})
const inventoryScheduleButtonLabel = computed(() => inventoryFetchState.value?.schedule.enabled ? inventoryScheduleSummary.value.replace('已保存：', '') : '定时任务')
function applySavedInventorySchedule() {
  const schedule = inventoryFetchState.value?.schedule
  if (!schedule) return
  inventoryFetchTime.value = schedule.time
  inventoryFetchEnabled.value = schedule.enabled
  inventoryFetchFrequency.value = schedule.frequency
  inventoryFetchWeekdays.value = [...schedule.weekdays]
  inventoryFetchMonthDay.value = schedule.monthDay
  inventoryFetchIntervalHours.value = schedule.intervalHours
}
function openInventoryScheduleDialog() {
  if (!inventoryFetchState.value) return
  applySavedInventorySchedule()
  inventoryScheduleDirty.value = false
  inventoryFetchMessage.value = ''
  inventoryScheduleDialogOpen.value = true
}
function closeInventoryScheduleDialog() {
  applySavedInventorySchedule()
  inventoryScheduleDirty.value = false
  inventoryScheduleDialogOpen.value = false
}
function toggleInventoryFetchWeekday(day: number) {
  inventoryScheduleDirty.value = true
  inventoryFetchWeekdays.value = inventoryFetchWeekdays.value.includes(day)
    ? inventoryFetchWeekdays.value.filter(value => value !== day)
    : [...inventoryFetchWeekdays.value, day].sort((a, b) => a - b)
}

async function loadInventoryFetchState() {
  try { await refreshInventoryFetchState() }
  catch (error) { inventoryFetchLoadError.value = error instanceof ApiError ? error.message : '无法读取商品库存获取状态。' }
}

async function startInventoryFetch() {
  inventoryFetchResultVisible.value = true
  inventoryFetchMessage.value = ''
  try {
    inventoryFetchState.value = await apiRequest<InventoryFetchState>('settings/inventory-fetch/run', { method: 'POST' })
    void refreshInventoryFetchState().catch(() => {})
  } catch (error) { inventoryFetchMessage.value = error instanceof ApiError ? error.message : '启动商品库存获取失败。' }
}

async function saveInventoryFetchSchedule() {
  inventoryFetchSaving.value = true
  inventoryFetchMessage.value = ''
  if (inventoryFetchFrequency.value === 'weekly' && inventoryFetchWeekdays.value.length === 0) {
    inventoryFetchMessage.value = '每周至少选择一天。'
    inventoryFetchSaving.value = false
    return
  }
  try {
    inventoryFetchState.value = await apiRequest<InventoryFetchState>('settings/inventory-fetch/schedule', {
      method: 'PUT', body: JSON.stringify({ enabled: inventoryFetchEnabled.value, time: inventoryFetchTime.value,
        frequency: inventoryFetchFrequency.value, weekdays: inventoryFetchWeekdays.value,
        monthDay: inventoryFetchMonthDay.value, intervalHours: inventoryFetchIntervalHours.value }),
    })
    inventoryScheduleDirty.value = false
    inventoryScheduleDialogOpen.value = false
  } catch (error) { inventoryFetchMessage.value = error instanceof ApiError ? error.message : '保存定时设置失败。' }
  finally { inventoryFetchSaving.value = false }
}

function setUploadInput(kind: UploadKind, element: unknown) {
  if (element instanceof HTMLInputElement) uploadInputs.set(kind, element)
  else uploadInputs.delete(kind)
}

async function startUpload(item: UploadTask) {
  if (!item.file || item.uploading || !canManage.value || uploadMaxBytes.value === null) return
  item.error = false
  item.message = ''
  item.progress = 0
  item.importProgress = null
  item.importId = undefined
  item.fileId = undefined
  item.stopping = false
  item.haltQueue = false
  if (!/\.(csv|xls|xlsx)$/i.test(item.file.name)) {
    item.error = true
    item.message = '请选择 CSV、XLS 或 XLSX 文件。'
    return
  }
  if (!item.file.size || item.file.size > uploadMaxBytes.value) {
    item.error = true
    item.message = item.file.size ? `单个文件不能超过 ${uploadMaxBytes.value / 1024 / 1024} MB。` : '文件为空，请重新选择。'
    return
  }
  const controller = new AbortController()
  uploadControllers.set(item.kind, controller)
  item.uploading = true
  uploadActionMessage.value = ''
  try {
    const created = await apiRequest<{ upload: UploadSession }>('settings/uploads/sessions', { method: 'POST', body: JSON.stringify({ kind: item.kind, originalName: item.file.name }) })
    item.importId = created.upload.id
    if (item.stopping || disposed) {
      await apiRequest(`settings/uploads/sessions/${created.upload.id}/stop`, { method: 'POST' })
      item.message = '已停止，本次已导入 0 条。'
      item.haltQueue = true
      return
    }
    scheduleUploadPoll()
    const result = await uploadFile<{ file?: { id: string, originalName: string }, imported?: ImportSummary, review?: UploadReviewSummary, upload?: UploadSession }>(`settings/uploads/${item.kind}`, item.file,
      (percent) => { item.progress = percent }, controller.signal, (progress) => { item.importProgress = progress }, created.upload.id)
    const originalName = result.file?.originalName || item.file.name
    item.fileId = result.file?.id
    item.message = result.imported
      ? `${originalName} 本次读取 ${result.imported.readRows.toLocaleString('zh-CN')} 行，已上传 ${result.imported.uploadedRows.toLocaleString('zh-CN')}，${['promotion', 'jushuitan-sales'].includes(item.kind) ? '' : `已更新 ${result.imported.updatedRows.toLocaleString('zh-CN')}，`}重复 ${result.imported.duplicateRows.toLocaleString('zh-CN')}${['operations', 'jushuitan-sales'].includes(item.kind) && result.imported.skippedRows ? `，已跳过 ${result.imported.skippedRows.toLocaleString('zh-CN')} 行` : ''}${result.review ? `，另有 ${result.review.rows.toLocaleString('zh-CN')} 行待确认` : ''}`
      : `${originalName} 上传成功`
    if (result.upload?.status === 'stopped' || result.imported?.stopped) {
      item.message += '（已停止，以上为停止时统计）'
      item.haltQueue = true
    }
    if (result.review) pendingReviews.value.push(result.review)
  } catch (error) {
    if (disposed) return
    if (item.importId) {
      try {
        let { upload } = await apiRequest<{ upload: UploadSession }>(`settings/uploads/sessions/${item.importId}`)
        if (['uploading', 'receiving'].includes(upload.status)) await apiRequest(`settings/uploads/sessions/${item.importId}/stop`, { method: 'POST' })
        const deadline = Date.now() + 60000
        while (['uploading', 'receiving', 'processing', 'stopping'].includes(upload.status) && !disposed && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 500))
          upload = (await apiRequest<{ upload: UploadSession }>(`settings/uploads/sessions/${item.importId}`)).upload
        }
        if (upload.status === 'stopped' || upload.status === 'completed') {
          item.haltQueue = upload.status === 'stopped'
          item.message = `${upload.originalName} ${upload.status === 'stopped' ? '已停止，处理' : '导入完成，处理'} ${upload.processedRows.toLocaleString('zh-CN')} 行；请重新上传以查看新增、更新和重复明细`
          return
        }
        if (['processing', 'stopping'].includes(upload.status)) { item.haltQueue = true; item.message = '连接已结束，服务器仍在核对本次结果，请稍后查看。'; return }
      } catch { item.haltQueue = true }
    }
    item.error = true
    item.message = error instanceof ApiError ? error.message : '上传失败，请重试。'
  } finally {
    item.uploading = false
    uploadControllers.delete(item.kind)
    item.stopping = false
    if (!disposed) await refreshUploadState().catch(() => {})
  }
}

async function runUploadQueue(group: UploadGroup) {
  if (group.running || disposed || stoppingUploads.value) return
  group.running = true
  group.stopRequested = false
  try {
    for (const task of group.tasks) {
      if (task.state !== 'queued') continue
      if (group.stopRequested || disposed) break
      task.state = 'running'
      await startUpload(task)
      task.state = 'finished'
      if (task.haltQueue) group.stopRequested = true
    }
  } finally {
    for (const task of group.tasks) if (task.state === 'queued') {
      task.state = 'cancelled'
      task.message = `${task.file?.name} 已取消，尚未上传`
    }
    group.running = false
    group.stopRequested = false
    scheduleUploadPoll()
  }
}

function retryUpload(group: UploadGroup, task: UploadTask) {
  if (group.running || stoppingUploads.value) return
  task.state = 'queued'
  task.error = false
  task.message = ''
  void runUploadQueue(group)
}

function selectUploadFile(item: UploadGroup, event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length || item.running || stoppingUploads.value) return
  item.tasks = files.map((file) => ({ id: ++nextUploadTaskId, kind: item.kind, label: item.label,
    file, progress: 0, importProgress: null, uploading: false, error: false, message: '', state: 'queued' }))
  void runUploadQueue(item)
}
const providers = ref<AiProvider[]>([])
const agents = ref<AiAgent[]>([])
const models = ref<AiModel[]>([])
const formOpen = ref(false)
const editingId = ref<string | null>(null)
const isLoading = ref(false)
const isSaving = ref(false)
const isLoadingModels = ref(false)
const message = ref('')
const messageIsError = ref(false)
const selectedModel = ref('')
const customModel = ref('')
const apiKey = ref('')
const form = reactive({ name: '', provider: '', apiBaseUrl: '', isDefault: false })

const editingAgent = computed(() => agents.value.find((agent) => agent.id === editingId.value) ?? null)
const customModelSelected = computed(() => selectedModel.value === '__custom__')
const providerOptions = computed(() => [
  { value: '', label: '选择服务商', disabled: true },
  ...providers.value.map((provider) => ({ value: provider.id, label: provider.name })),
])
const modelOptions = computed(() => [
  { value: '', label: '选择模型或手动填写', disabled: true },
  ...(selectedModel.value && selectedModel.value !== '__custom__' && !models.value.some((model) => model.id === selectedModel.value)
    ? [{ value: selectedModel.value, label: selectedModel.value }]
    : []),
  ...models.value.map((model) => ({ value: model.id, label: model.name })),
  { value: '__custom__', label: '手动填写模型 ID' },
])

function setMessage(text: string, isError = false) {
  message.value = text
  messageIsError.value = isError
}

async function loadPage() {
  if (!canManage.value) return
  isLoading.value = true
  try {
    const [providerResult, agentResult] = await Promise.all([
      apiRequest<ProvidersResponse>('ai/providers'),
      apiRequest<AgentsResponse>('ai/agents'),
    ])
    providers.value = providerResult.providers
    agents.value = agentResult.agents
  } catch (error) {
    setMessage(error instanceof ApiError ? error.message : '暂时无法读取智能体配置。', true)
  } finally {
    isLoading.value = false
  }
}

function resetForm() {
  editingId.value = null
  form.name = ''
  form.provider = providers.value[0]?.id ?? ''
  form.apiBaseUrl = providers.value[0]?.baseUrl ?? ''
  form.isDefault = agents.value.length === 0
  selectedModel.value = ''
  customModel.value = ''
  apiKey.value = ''
  models.value = []
  setMessage('')
}

function startCreate() {
  resetForm()
  formOpen.value = true
}

function startEdit(agent: AiAgent) {
  resetForm()
  editingId.value = agent.id
  form.name = agent.name
  form.provider = agent.provider
  form.apiBaseUrl = agent.apiBaseUrl
  form.isDefault = agent.isDefault
  selectedModel.value = agent.model
  formOpen.value = true
}

function changeProvider() {
  form.apiBaseUrl = providers.value.find((provider) => provider.id === form.provider)?.baseUrl ?? ''
  models.value = []
  selectedModel.value = ''
  customModel.value = ''
}

function closeForm() {
  if (isSaving.value || isLoadingModels.value) return
  formOpen.value = false
  resetForm()
}

async function loadModels() {
  if (!form.provider) {
    setMessage('请先选择服务商。', true)
    return
  }
  if (!apiKey.value && !editingId.value) {
    setMessage('请先填写 API Key。', true)
    return
  }

  isLoadingModels.value = true
  setMessage('')
  try {
    const result = await apiRequest<ModelsResponse>('ai/agents/models', {
      method: 'POST',
      body: JSON.stringify({
        provider: form.provider,
        apiBaseUrl: form.apiBaseUrl.trim(),
        ...(apiKey.value ? { apiKey: apiKey.value } : { agentId: editingId.value }),
      }),
    })
    models.value = result.models
    if (models.value.some((model) => model.id === selectedModel.value)) {
      customModel.value = ''
    } else if (selectedModel.value && selectedModel.value !== '__custom__') {
      customModel.value = selectedModel.value
      selectedModel.value = '__custom__'
    }
    if (models.value.length === 0) setMessage('服务商未返回模型，请手动填写模型 ID。')
  } catch (error) {
    setMessage(error instanceof ApiError ? error.message : '读取模型失败，请检查 API Key。', true)
  } finally {
    isLoadingModels.value = false
  }
}

function selectModel(value: string) {
  selectedModel.value = value
  if (value === '__custom__') customModel.value = ''
}

async function saveAgent() {
  const model = customModelSelected.value ? customModel.value.trim() : selectedModel.value.trim()
  if (!form.name.trim() || !form.provider || !model) {
    setMessage('请填写名称并选择模型。', true)
    return
  }
  if (!editingId.value && !apiKey.value.trim()) {
    setMessage('请填写 API Key。', true)
    return
  }
  if (editingAgent.value && editingAgent.value.provider !== form.provider && !apiKey.value.trim()) {
    setMessage('更换服务商后，请填写新的 API Key。', true)
    return
  }

  isSaving.value = true
  setMessage('')
  try {
    const payload = {
      name: form.name.trim(),
      provider: form.provider,
      apiBaseUrl: form.apiBaseUrl.trim(),
      model,
      isDefault: form.isDefault,
      ...(apiKey.value.trim() ? { apiKey: apiKey.value.trim() } : {}),
    }
    const path = editingId.value ? `ai/agents/${editingId.value}` : 'ai/agents'
    const response = await apiRequest<AgentResponse>(path, {
      method: editingId.value ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    })
    const index = agents.value.findIndex((agent) => agent.id === response.agent.id)
    if (index === -1) agents.value.unshift(response.agent)
    else agents.value[index] = response.agent
    if (response.agent.isDefault) {
      agents.value = agents.value.map((agent) => ({ ...agent, isDefault: agent.id === response.agent.id }))
    }
    formOpen.value = false
    resetForm()
    setMessage('智能体配置已保存。')
  } catch (error) {
    setMessage(error instanceof ApiError ? error.message : '保存失败，请稍后重试。', true)
  } finally {
    isSaving.value = false
  }
}

async function removeAgent(agent: AiAgent) {
  if (!window.confirm(`删除“${agent.name}”的配置？`)) return
  try {
    await apiRequest<void>(`ai/agents/${agent.id}`, { method: 'DELETE' })
    agents.value = agents.value.filter((item) => item.id !== agent.id)
    setMessage('智能体配置已删除。')
  } catch (error) {
    setMessage(error instanceof ApiError ? error.message : '删除失败，请稍后重试。', true)
  }
}

function providerName(providerId: string) {
  return providers.value.find((provider) => provider.id === providerId)?.name ?? providerId
}

onMounted(() => {
  void loadPage()
  void loadUploadConfig()
  if (canManage.value) void loadInventoryFetchState()
})

onBeforeRouteLeave(() => {
  inventoryFetchResultVisible.value = false
  inventoryFetchMessage.value = ''
})

onBeforeUnmount(() => {
  disposed = true
  if (uploadPoll) clearTimeout(uploadPoll)
  if (inventoryFetchPoll) clearTimeout(inventoryFetchPoll)
  uploadControllers.forEach((controller) => controller.abort())
})
</script>

<template>
  <section id='file-uploads' class='settings-panel upload-panel' aria-labelledby='uploads-title'>
    <div class='settings-heading'>
      <h2 id='uploads-title'>文件上传</h2>
      <span class='upload-formats'>CSV / XLS / XLSX<span v-if='uploadMaxBytes'> · 最大 {{ uploadMaxBytes / 1024 / 1024 }} MB / 文件</span></span>
    </div>
    <div v-if='canManage' class='upload-actions'>
      <button class='quiet-button' type='button' :disabled='!hasUploads || isStopping' @click='stopAllUploads'>{{ isStopping ? '正在停止…' : '停止本次上传' }}</button>
      <span v-if='uploadActionMessage' role='status'>{{ uploadActionMessage }}</span>
    </div>
    <p v-if='!canManage' class='settings-notice'>仅管理员可以上传文件。</p>
    <p v-if='uploadConfigError' class='settings-notice settings-notice-error' role='alert'>
      {{ uploadConfigError }} <button class='upload-retry' type='button' @click='loadUploadConfig'>重试</button>
    </p>
    <div class='upload-list'>
      <div v-for='item in uploadItems' :key='item.kind' class='upload-row' :aria-busy='item.running'>
        <input :ref='(element) => setUploadInput(item.kind, element)' class='upload-input' type='file' multiple accept='.csv,.xls,.xlsx' :aria-label='item.label' :disabled='!canManage || uploadMaxBytes === null || item.running || stoppingUploads' @change='selectUploadFile(item, $event)' />
        <button class='quiet-button upload-button' type='button' :disabled='!canManage || uploadMaxBytes === null || item.running || stoppingUploads' @click='uploadInputs.get(item.kind)?.click()'>{{ item.label }}</button>
        <template v-if="item.kind === 'inventory' && canManage">
          <div class='inventory-fetch-actions'>
            <button class='quiet-button' type='button' :disabled='inventoryFetchState?.running || !inventoryFetchState' @click='startInventoryFetch'>{{ inventoryFetchState?.running ? '正在获取…' : '立即获取' }}</button>
            <button class='quiet-button' type='button' :disabled='!inventoryFetchState' @click='openInventoryScheduleDialog'>{{ inventoryScheduleButtonLabel }}</button>
          </div>
          <span v-if="inventoryFetchResultVisible && inventoryFetchState?.stage === 'completed'" class='upload-result inventory-fetch-result' role='status'>{{ inventoryFetchState.message }}</span>
        </template>
        <div class='upload-feedback' aria-live='polite'>
          <div v-for='task in item.tasks' :key='task.id' class='upload-file-result'>
            <template v-if='task.uploading'>
              <span class='upload-filename' :title='task.file?.name'>{{ task.file?.name }}</span>
              <div class='upload-progress-line' :class='{ "upload-import-progress": task.importProgress }'>
                <progress :value='task.importProgress ? task.importProgress.processedRows / task.importProgress.totalRows * 100 : task.progress' max='100' :aria-label='`${task.file?.name}上传进度`' />
                <span v-if='task.stopping'>正在停止，已处理的数据会保留…</span>
                <span v-else-if='task.importProgress'>正在导入第 {{ task.importProgress.batch }}/{{ task.importProgress.totalBatches }} 批 · 已处理 {{ task.importProgress.processedRows.toLocaleString('zh-CN') }}/{{ task.importProgress.totalRows.toLocaleString('zh-CN') }} 条</span>
                <span v-else>{{ task.progress === 100 ? '正在校验并导入…' : `${task.progress}%` }}</span>
              </div>
            </template>
            <span v-else-if='task.state === "queued"' class='upload-filename' :title='task.file?.name'>{{ task.file?.name }} · 等待上传</span>
            <span v-else-if='task.message' class='upload-result' :class='{ "upload-result-error": task.error }'>
              <span v-if='task.error' class='upload-filename' :title='task.file?.name'>{{ task.file?.name }}</span>
              {{ task.message }}
              <button v-if='(task.error || task.state === "cancelled") && task.file' class='upload-retry' type='button' :disabled='item.running || stoppingUploads' :aria-label='`重试 ${task.file.name}`' @click='retryUpload(item, task)'>重试</button>
            </span>
          </div>
        </div>
      </div>
    </div>
    <template v-for='review in pendingReviews' :key='review.id'>
      <div v-if='review.kind === "promotion"' class='settings-notice' :aria-busy='reconcilingReviews.has(review.id)' aria-live='polite'>
        {{ review.originalName }} · {{ reviewErrors[review.id] || '正在按五字段键更新导入…' }}
        <button v-if='reviewErrors[review.id]' class='upload-retry' type='button' @click='reconcilePromotion(review)'>重试</button>
      </div>
      <UploadDuplicateReview v-else :review='review' @confirmed='reviewConfirmed' @busy='setReviewBusy(review.id, $event)' />
    </template>
  </section>
  <Teleport to='body'>
    <div v-if='inventoryScheduleDialogOpen' class='schedule-backdrop' @click.self='closeInventoryScheduleDialog' @keydown.esc='closeInventoryScheduleDialog'>
      <section class='schedule-dialog' role='dialog' aria-modal='true' aria-labelledby='inventory-schedule-title'>
        <header class='schedule-dialog-header'><h2 id='inventory-schedule-title'>商品库存定时任务</h2><button class='icon-button' type='button' aria-label='关闭' @click='closeInventoryScheduleDialog'>×</button></header>
        <label class='schedule-enable'><input v-model='inventoryFetchEnabled' type='checkbox' @change='inventoryScheduleDirty = true' />启用定时获取</label>
        <div class='schedule-form-row'><label for='inventory-frequency'>执行频率</label><AppSelect id='inventory-frequency' v-model='inventoryFetchFrequencySelection' :options='inventoryFetchFrequencyOptions' aria-label='执行频率' :disabled='!inventoryFetchEnabled' :z-index='1101' /></div>
        <div v-if="inventoryFetchFrequency === 'weekly'" class='schedule-form-row'><span>执行日期</span><div class='schedule-weekdays' aria-label='选择星期'><button v-for='(day, index) in ["日", "一", "二", "三", "四", "五", "六"]' :key='index' class='weekday-chip' :class='{ selected: inventoryFetchWeekdays.includes(index) }' type='button' :disabled='!inventoryFetchEnabled' :aria-pressed='inventoryFetchWeekdays.includes(index)' @click='toggleInventoryFetchWeekday(index)'>{{ day }}</button></div></div>
        <div v-if="inventoryFetchFrequency === 'monthly'" class='schedule-form-row'><label for='inventory-month-day'>每月日期</label><AppSelect id='inventory-month-day' v-model='inventoryFetchMonthDaySelection' :options='inventoryFetchMonthDayOptions' aria-label='每月日期' :disabled='!inventoryFetchEnabled' :z-index='1101' /></div>
        <div v-if="inventoryFetchFrequency === 'interval'" class='schedule-form-row'><label for='inventory-interval'>重复间隔</label><AppSelect id='inventory-interval' v-model='inventoryFetchIntervalSelection' :options='inventoryFetchIntervalOptions' aria-label='重复间隔' :disabled='!inventoryFetchEnabled' :z-index='1101' /></div>
        <div v-if="inventoryFetchFrequency !== 'interval'" class='schedule-form-row'><span>执行时间（北京时间）</span><div class='schedule-time-fields'><AppSelect v-model='inventoryFetchHourSelection' :options='inventoryFetchHourOptions' aria-label='小时' :disabled='!inventoryFetchEnabled' :z-index='1101' /><span aria-hidden='true'>:</span><AppSelect v-model='inventoryFetchMinuteSelection' :options='inventoryFetchMinuteOptions' aria-label='分钟' :disabled='!inventoryFetchEnabled' :z-index='1101' /></div></div>
        <p v-if='inventoryFetchMessage' class='settings-notice settings-notice-error' role='alert'>{{ inventoryFetchMessage }}</p>
        <footer class='schedule-dialog-actions'><button class='quiet-button' type='button' :disabled='inventoryFetchSaving' @click='closeInventoryScheduleDialog'>取消</button><button class='primary-button' type='button' :disabled='inventoryFetchSaving || !inventoryFetchState' @click='saveInventoryFetchSchedule'>{{ inventoryFetchSaving ? '保存中…' : '保存设置' }}</button></footer>
      </section>
    </div>
  </Teleport>
  <section class='settings-panel' aria-labelledby='agents-title'>
    <div class='settings-heading'>
      <h2 id='agents-title'>AI 智能体</h2>
      <button v-if='canManage' class='primary-button' type='button' @click='startCreate'>添加智能体</button>
    </div>

    <p v-if='!canManage' class='settings-notice' role='status'>仅管理员可以管理智能体配置。</p>
    <p v-else-if='message && !formOpen' class='settings-notice' :class='{ "settings-notice-error": messageIsError }' role='status'>{{ message }}</p>
    <p v-if='isLoading' class='settings-state'>正在读取配置…</p>
    <p v-else-if='canManage && agents.length === 0 && !formOpen' class='settings-state'>尚未添加智能体</p>

    <div v-if='canManage && agents.length' class='agent-list'>
      <article v-for='agent in agents' :key='agent.id' class='agent-row'>
        <div class='agent-mark' aria-hidden='true'>AI</div>
        <div class='agent-copy'>
          <div class='agent-name-line'>
            <strong>{{ agent.name }}</strong>
            <span v-if='agent.isDefault' class='agent-default'>默认</span>
          </div>
          <span>{{ providerName(agent.provider) }} · {{ agent.model }}</span>
          <span class='agent-key-state'>{{ agent.hasApiKey ? 'API Key 已配置' : '未配置 API Key' }}</span>
        </div>
        <div class='agent-actions'>
          <button type='button' class='quiet-button' @click='startEdit(agent)'>编辑</button>
          <button type='button' class='quiet-button danger-button' @click='removeAgent(agent)'>删除</button>
        </div>
      </article>
    </div>

    <form v-if='formOpen' class='agent-form' @submit.prevent='saveAgent'>
      <div class='form-heading'>
        <h3>{{ editingId ? '编辑智能体' : '添加智能体' }}</h3>
        <button class='icon-button' type='button' aria-label='关闭' :disabled='isSaving || isLoadingModels' @click='closeForm'>×</button>
      </div>

      <div class='form-grid'>
        <label class='field'>
          <span>名称</span>
          <input v-model='form.name' type='text' maxlength='80' placeholder='例如：经营分析' required />
        </label>

        <label class='field'>
          <span>服务商</span>
          <AppSelect
            v-model='form.provider'
            :options='providerOptions'
            size='medium'
            aria-label='服务商'
            @update:model-value='changeProvider'
          />
        </label>

        <label class='field field-wide'>
          <span>API 地址</span>
          <input v-model='form.apiBaseUrl' type='url' maxlength='512' placeholder='https://api.example.com/v1' required />
        </label>

        <label class='field field-wide'>
          <span>API Key <small v-if='editingAgent'>{{ editingAgent.hasApiKey ? '已配置，留空保留原值' : '' }}</small></span>
          <input
            v-model='apiKey'
            type='password'
            autocomplete='new-password'
            autocapitalize='off'
            spellcheck='false'
            :placeholder='editingAgent?.hasApiKey ? "输入新密钥以替换" : "粘贴服务商 API Key"'
            :required='!editingId'
          />
        </label>

        <div class='field field-wide model-field'>
          <label for='agent-model'>模型</label>
          <div class='model-controls'>
            <AppSelect
              id='agent-model'
              :model-value='selectedModel'
              :options='modelOptions'
              :disabled='isLoadingModels'
              size='medium'
              aria-label='模型'
              @update:model-value='selectModel'
            />
            <button class='quiet-button model-load-button' type='button' :disabled='isLoadingModels' @click='loadModels'>{{ isLoadingModels ? '读取中…' : '读取模型' }}</button>
          </div>
          <input v-if='customModelSelected' v-model='customModel' class='custom-model-input' type='text' maxlength='255' placeholder='输入模型 ID' required />
        </div>

        <label class='default-choice'>
          <input v-model='form.isDefault' type='checkbox' />
          <span>设为默认智能体</span>
        </label>
      </div>

      <p v-if='message' class='settings-notice' :class='{ "settings-notice-error": messageIsError }' role='status'>{{ message }}</p>

      <div class='form-actions'>
        <button class='quiet-button' type='button' :disabled='isSaving || isLoadingModels' @click='closeForm'>取消</button>
        <button class='primary-button' type='submit' :disabled='isSaving'>{{ isSaving ? '保存中…' : '保存配置' }}</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.settings-panel.upload-panel { border-radius: 18px; }
.upload-formats { color: var(--on-surface-muted); font-size: 11.5px; }
.upload-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; margin-top: 16px; }
.upload-actions .quiet-button { min-height: 32px; height: 32px; border-radius: 8px; }
.upload-actions > span { min-width: 0; color: var(--on-surface-muted); font-size: 12px; overflow-wrap: anywhere; }
.upload-list { margin-top: 16px; border-top: 1px solid var(--divider); }
.upload-row { display: flex; min-height: 64px; align-items: center; gap: 24px; padding: 12px 0; border-bottom: 1px solid var(--divider); }
.upload-row:last-child { border-bottom: 0; padding-bottom: 0; }
.upload-input { display: none; }
.upload-row .upload-button { flex: 0 0 144px; min-height: 34px; height: 34px; border-radius: 18px; }
.inventory-fetch-actions { display: flex; flex: 0 0 auto; min-width: 0; align-items: center; flex-wrap: nowrap; gap: 8px; white-space: nowrap; }
.inventory-fetch-actions .quiet-button { min-height: 32px; height: 32px; border-radius: 8px; white-space: nowrap; }
.schedule-enable { display: flex; align-items: center; gap: 8px; color: var(--on-surface); font-size: 13.5px; }
.schedule-enable input { width: 16px; height: 16px; accent-color: var(--primary); }
.schedule-backdrop { position: fixed; z-index: 1000; inset: 0; display: grid; place-items: center; padding: 20px; background: rgb(20 21 25 / 42%); }
.schedule-dialog { display: grid; width: min(100%, 440px); gap: 18px; padding: 22px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 18px; box-shadow: 0 18px 55px rgb(20 21 25 / 20%); }
.schedule-dialog-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.schedule-dialog-header h2 { margin: 0; font-size: 19px; }
.schedule-form-row { display: flex; min-height: 34px; align-items: center; justify-content: space-between; gap: 12px; color: var(--on-surface-muted); font-size: 13px; }
.schedule-dialog :deep(.app-select) { width: 160px; max-width: 60%; }
.schedule-dialog :deep(.app-select__trigger) { width: 100%; min-height: 34px; border-radius: 10px; font-size: 12px; }
.schedule-dialog :deep(.app-select__popover) { z-index: 1101; }
.schedule-time-fields { display: flex; align-items: center; gap: 5px; }
.schedule-time-fields :deep(.app-select) { width: 66px; flex: 0 0 66px; }

.schedule-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--divider); }
.schedule-dialog-actions button { min-height: 34px; border-radius: 17px; }
.schedule-time { width: 94px; height: 32px; padding: 0 6px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 8px; font: inherit; font-size: 12px; }
.schedule-select { max-width: 125px; height: 32px; padding: 0 7px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 8px; font: inherit; font-size: 12px; }
.schedule-day { width: 68px; }
.schedule-hours { width: 100px; }
.schedule-weekdays { display: inline-flex; gap: 3px; }
.weekday-chip { width: 25px; height: 25px; padding: 0; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 50%; font: inherit; font-size: 11.5px; cursor: pointer; }
.weekday-chip.selected { color: var(--primary-strong); background: var(--selected-surface); border-color: var(--primary); }
.weekday-chip:disabled { opacity: .5; cursor: default; }
.upload-feedback { min-width: 0; flex: 1; font-size: 12px; line-height: 1.5; color: var(--on-surface-muted); overflow-wrap: anywhere; }
.upload-file-result + .upload-file-result { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--divider-subtle); }
.upload-filename { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.upload-progress-line { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.upload-progress-line progress { width: 160px; max-width: 60%; height: 4px; accent-color: var(--primary); }
.upload-import-progress { align-items: stretch; flex-direction: column; gap: 4px; }
.upload-import-progress progress { width: 100%; max-width: 240px; }
.upload-import-progress span { font-size: 11.5px; overflow-wrap: anywhere; }
.upload-result { color: var(--on-surface); }
.inventory-fetch-result { font-size: 12px; }
.upload-result-error { color: var(--error); }
.upload-retry { margin-left: 8px; padding: 0; border: 0; background: transparent; color: var(--on-surface); font: inherit; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.upload-retry:disabled { opacity: .5; cursor: default; }
.upload-button:focus-visible, .upload-retry:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
@media (max-width: 640px) {
  .upload-panel .settings-heading { align-items: flex-start; flex-direction: column; gap: 8px; }
  .upload-row { gap: 12px; }
  .upload-row .upload-button { flex-basis: 128px; }
}

.settings-panel {
  margin-top: 14px;
  padding: 22px;
  background: var(--surface);
  border: 1px solid rgb(255 255 255 / 86%);
  border-radius: 22px;
  box-shadow: 0 8px 24px rgb(20 21 25 / 4%);
}

.settings-heading,
.form-heading,
.agent-row,
.agent-name-line,
.agent-actions,
.model-controls,
.form-actions {
  display: flex;
  align-items: center;
}

.settings-heading,
.form-heading {
  justify-content: space-between;
  gap: 16px;
}

.settings-heading h2,
.form-heading h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.primary-button,
.quiet-button,
.icon-button {
  display: inline-flex;
  min-height: 38px;
  align-items: center;
  justify-content: center;
  padding: 0 14px;
  border: 1px solid var(--divider);
  border-radius: 10px;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.primary-button {
  color: var(--on-primary);
  background: var(--primary);
  border-color: var(--primary);
  font-weight: 600;
}

.primary-button:hover:not(:disabled) {
  background: var(--primary-variant);
  border-color: var(--primary-variant);
}

.quiet-button,
.icon-button {
  color: var(--on-surface);
  background: var(--surface);
}

.quiet-button:hover:not(:disabled),
.icon-button:hover:not(:disabled) {
  background: var(--surface-alt);
}

.danger-button {
  color: var(--error);
}

.icon-button {
  width: 36px;
  min-height: 36px;
  padding: 0;
  font-size: 22px;
}

.primary-button:disabled,
.quiet-button:disabled,
.icon-button:disabled {
  opacity: 0.58;
  cursor: default;
}

.agent-list {
  margin-top: 18px;
  border-top: 1px solid var(--divider);
}

.agent-row {
  min-width: 0;
  gap: 14px;
  padding: 16px 4px;
  border-bottom: 1px solid var(--divider-subtle);
}

.agent-mark {
  display: grid;
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  place-items: center;
  color: var(--on-secondary);
  background: var(--secondary);
  border-radius: 12px;
  font-size: 11px;
  font-weight: 700;
}

.agent-copy {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 4px;
}

.agent-name-line {
  min-width: 0;
  gap: 8px;
}

.agent-name-line strong {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-copy > span {
  overflow-wrap: anywhere;
  color: var(--on-surface-muted);
  font-size: 11px;
}

.agent-key-state {
  color: var(--on-surface-subtle) !important;
}

.agent-default {
  padding: 3px 7px;
  color: var(--on-secondary-soft);
  background: var(--secondary-soft);
  border-radius: 999px;
  font-size: 10px;
  white-space: nowrap;
}

.agent-actions {
  flex: 0 0 auto;
  gap: 6px;
}

.settings-state,
.settings-notice {
  margin: 16px 0 0;
  color: var(--on-surface-muted);
  font-size: 12px;
  line-height: 1.55;
}

.settings-notice-error {
  color: var(--error);
}

.agent-form {
  margin-top: 18px;
  padding: 18px;
  background: #fafafb;
  border: 1px solid var(--divider-subtle);
  border-radius: 16px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-top: 18px;
}

.field {
  display: grid;
  min-width: 0;
  gap: 7px;
  color: var(--on-surface);
  font-size: 12px;
  font-weight: 600;
}

.field small {
  margin-left: 6px;
  color: var(--on-surface-muted);
  font-size: 10px;
  font-weight: 400;
}

.field-wide {
  grid-column: 1 / -1;
}

.field input,
.custom-model-input {
  width: 100%;
  min-width: 0;
  height: 42px;
  padding: 0 12px;
  color: var(--on-surface);
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 10px;
  font: inherit;
  font-size: 12px;
  font-weight: 400;
  outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.field input:focus,
.custom-model-input:focus {
  border-color: var(--secondary);
  box-shadow: 0 0 0 3px rgb(34 112 47 / 12%);
}

.model-controls {
  min-width: 0;
  gap: 8px;
}

.model-controls :deep(.app-select) { flex: 1; }

.model-load-button {
  flex: 0 0 auto;
}

.custom-model-input {
  margin-top: 2px;
}

.default-choice {
  display: inline-flex;
  width: fit-content;
  align-items: center;
  gap: 8px;
  color: var(--on-surface);
  font-size: 12px;
  cursor: pointer;
}

.default-choice input {
  width: 16px;
  height: 16px;
  accent-color: var(--primary);
}

.form-actions {
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--divider);
}

@media (max-width: 640px) {
  .settings-panel {
    padding: 17px;
    border-radius: 16px;
  }

  .agent-row {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .agent-copy {
    flex-basis: calc(100% - 58px);
  }

  .agent-actions {
    width: 100%;
    justify-content: flex-end;
  }

  .agent-form {
    padding: 14px;
  }

  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .field-wide {
    grid-column: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .primary-button,
  .quiet-button,
  .icon-button,
  .field input,
  .custom-model-input {
    transition: none;
  }
}
</style>
