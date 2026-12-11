<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { ArrowDown, ArrowUp, Check, Columns3, ImagePlus, Pencil, Pin, PinOff, Plus, RefreshCw, Save, Trash2, Upload, X } from '@lucide/vue'
import AppSelect from '../components/AppSelect.vue'
import AppMultiSelect from '../components/AppMultiSelect.vue'
import AppDateRange from '../components/AppDateRange.vue'
import AppConfirmDialog from '../components/AppConfirmDialog.vue'
import AppFillPicker from '../components/AppFillPicker.vue'
import { ApiError } from '../api/client'
import { calculateLaunchTotal, deletePlan, fetchPlans, saveCategoryColumns, savePlan, savePlans, setPlanPinned, uploadPlanningFile, uploadTrendAttachment, type EnterprisePlan, type PlanInput, type PlanningResult } from '../api/enterprise-planning'

const trendColumns = [
  { key: 'tops', label: '趋势&需求(上装)' },
  { key: 'bottoms', label: '趋势&需求(下装)' },
  { key: 'outerwear', label: '趋势&需求(外套)' },
] as const
const result = ref<PlanningResult | null>(null)
const loading = ref(true), saving = ref(false)
const importing = ref(false), importProgress = ref(0), importError = ref('')
const importInput = ref<HTMLInputElement | null>(null), selectedImport = ref<File | null>(null)
let importRequest: AbortController | null = null
const loadError = ref(''), saveError = ref(''), notice = ref('')
const deleting = ref(''), deleteError = ref('')
const pendingDelete = ref<EnterprisePlan | null>(null)
const deleteDescription = computed(() => pendingDelete.value
  ? `确认删除${pendingDelete.value.launchDate ? '上新时间为 ' + dateLabel(pendingDelete.value.launchDate) + ' 的规划' : '这条规划'}（记录 ${pendingDelete.value.id}）？删除后无法恢复。` : '')
const addButton = ref<HTMLButtonElement | null>(null)
const cancelButton = ref<HTMLButtonElement | null>(null)
const activeView = ref<'planning' | 'review'>('planning')
const year = ref(''), season = ref('')
const creatingInline = ref(false)
const bulkEditing = ref(false)
const bulkForms = reactive<Record<string, PlanInput>>({})
const columnFillForm = reactive<Record<string, string>>({})
const columnsDialog = ref(false), columnsSaving = ref(false), columnsError = ref(''), pinning = ref('')
const categoryDraft = ref<{ original: string | null; name: string; includeInTotal: boolean }[]>([])
const attachmentInput = ref<HTMLInputElement | null>(null), attachmentUploading = ref('')
const attachmentTarget = ref<{ plan: EnterprisePlan; field: 'tops' | 'bottoms' | 'outerwear' } | null>(null)
const lightboxImage = ref<{ name: string; url: string } | null>(null)
const imageLightboxClose = ref<HTMLButtonElement | null>(null)
let imageReturnFocus: HTMLElement | null = null
const tableScroller = ref<HTMLDivElement | null>(null)
const tableViewportWidth = ref(0)
let tableResizeObserver: ResizeObserver | null = null
const form = reactive<PlanInput>(emptyForm())
let originalForm = '', request: AbortController | null = null, debounce: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let returnFocus: HTMLElement | null = null
let restoreAfterDelete = false, deleteFocusId: string | undefined
const categoryColumns = computed(() => result.value?.categoryOrder ?? [])
const gridColumns = computed(() => [
  { key: 'warmupDate', label: '预热时间', className: 'frozen warmup-column' },
  { key: 'launchDate', label: '上新时间', className: 'launch-column' },
  { key: 'launchTotal', label: '上新总量', className: 'total-column' },
  { key: 'seasons', label: '核心季节', className: 'season-column' },
  { key: 'marketingFocus', label: '营销重点', className: 'text-column' },
  { key: 'notes', label: '备注', className: 'text-column' },
  ...categoryColumns.value.map(name => ({ key: 'category:' + name, label: name, className: 'category-column' })),
  ...trendColumns.map(column => ({ key: 'trend:' + column.key, label: column.label, className: 'text-column' })),
  { key: 'trendNotes', label: '趋势备注', className: 'text-column' },
])
const activeColumnFills = computed(() => bulkEditing.value ? columnFillForm : result.value?.columnFills ?? {})
const columnFillsChanged = computed(() => JSON.stringify(Object.entries(columnFillForm).sort()) !== JSON.stringify(Object.entries(result.value?.columnFills ?? {}).sort()))
const seasonOptions = computed(() => (result.value?.seasons ?? []).map(value => ({ value, label: value })))
const yearOptions = computed(() => [{ value: '', label: '全部年份' }, ...(result.value?.years ?? []).map(value => ({ value, label: `${value}年` }))])
const rows = computed(() => result.value?.plans ?? [])
const filtered = computed(() => Boolean(year.value || season.value))
const bulkChanges = computed(() => rows.value.filter(plan => bulkForms[plan.id] && JSON.stringify(bulkForms[plan.id]) !== JSON.stringify(planInput(plan))))
const dirty = computed(() => (creatingInline.value && JSON.stringify(form) !== originalForm) || (bulkEditing.value && (bulkChanges.value.length > 0 || columnFillsChanged.value)))
const gridLocked = computed(() => bulkEditing.value || creatingInline.value || saving.value || importing.value || Boolean(deleting.value) || Boolean(attachmentUploading.value))
const gridRows = computed(() => [
  ...rows.value.map(plan => ({ plan, input: bulkEditing.value ? bulkForms[plan.id]! : null, isDraft: false })),
  ...(creatingInline.value ? [{ plan: null, input: form, isDraft: true }] : []),
])
const columnCount = computed(() => categoryColumns.value.length + 10 + (bulkEditing.value || creatingInline.value ? 1 : 0))
const columnWidths = computed(() => {
  const measure = (label: string, values: string[], minimum = 80, maximum = 240) => Math.min(maximum, Math.max(minimum, ...[label, ...values].map(value => Math.max(...value.split('\n').map(line => [...line].reduce((width, char) => width + (/[^\x00-\xff]/.test(char) ? 12 : 7), 0))) + 20)))
  const editingGrid = bulkEditing.value || creatingInline.value
  const widths = [editingGrid ? 144 : 116, editingGrid ? 136 : 124,
    measure('上新总量', rows.value.map(plan => String(launchTotal(plan) ?? ''))),
    measure('核心季节', rows.value.map(plan => plan.seasons.join(' / ')), editingGrid ? 128 : 88, 200),
    measure('营销重点', rows.value.map(plan => plan.marketingFocus), 100),
    measure('备注', rows.value.map(plan => plan.notes), 80),
    ...categoryColumns.value.map(category => measure(category, rows.value.map(plan => plan.categoryPlans[category] || ''), 80, 176)),
    ...trendColumns.map(column => {
      const contentWidth = Math.max(0, ...rows.value.map(plan => {
        const value = bulkEditing.value ? bulkForms[plan.id]?.trendDemands[column.key] ?? plan.trendDemands[column.key] : plan.trendDemands[column.key]
        const content = trendContent(value)
        return content.images.length * 36 + (editingGrid ? 112 : 20)
      }))
      return Math.max(measure(column.label, rows.value.map(plan => trendContent(plan.trendDemands[column.key]).text), 132), contentWidth)
    }),
    measure('趋势备注', rows.value.map(plan => plan.trendNotes), 100),
    ...(editingGrid ? [creatingInline.value ? 140 : 112] : []),
  ].map((width, index) => editingGrid && index < gridColumns.value.length ? width + 24 : width)
  const flexibleStart = 6 + categoryColumns.value.length
  const flexibleCount = 4
  const remaining = tableViewportWidth.value - widths.reduce((total, width) => total + width, 0)
  if (remaining > 0) {
    const addition = remaining / flexibleCount
    for (let index = flexibleStart; index < flexibleStart + flexibleCount; index++) widths[index] = (widths[index] ?? 0) + addition
  }
  return widths
})

function cellStyle(key: string, input?: PlanInput | null) {
  const color = input?.rowFill || activeColumnFills.value[key]
  return color ? { backgroundColor: color, '--cell-fill': color } : undefined
}
function setColumnFill(key: string, color: string | null) {
  if (!bulkEditing.value || saving.value || deleting.value) return
  if (color) columnFillForm[key] = color
  else delete columnFillForm[key]
}
function setRowFill(id: string, color: string | null) {
  if (bulkEditing.value && !saving.value && !deleting.value && bulkForms[id]) bulkForms[id].rowFill = color
}

function calculatedWarmup(launchDate: string | null) {
  if (!launchDate) return null
  const date = new Date(launchDate + 'T00:00:00Z')
  if (Number.isNaN(date.getTime())) return null
  date.setUTCDate(date.getUTCDate() - 7)
  return date.toISOString().slice(0, 10)
}
function warmupDate(input: PlanInput) { return input.warmupOverride || calculatedWarmup(input.launchDate) }
function launchTotal(input: PlanInput) { return calculateLaunchTotal(input, result.value?.launchTotalCategories ?? categoryColumns.value) }
function validLaunchTotal(input: PlanInput) {
  const total = launchTotal(input)
  return total === null || (Number.isSafeInteger(total) && total <= 4294967295)
}
function planInput(plan: PlanInput): PlanInput {
  const categoryPlans = Object.fromEntries(categoryColumns.value
    .filter(category => plan.categoryPlans[category])
    .map(category => [category, plan.categoryPlans[category]!]))
  return { warmupOverride: plan.warmupOverride, launchDate: plan.launchDate, launchTotal: launchTotal(plan),
    seasons: [...plan.seasons], marketingFocus: plan.marketingFocus, categoryPlans,
    trendDemands: { ...plan.trendDemands }, trendNotes: plan.trendNotes, notes: plan.notes, rowFill: plan.rowFill ?? null }
}

function emptyForm(): PlanInput {
  return { warmupOverride: null, launchDate: null, launchTotal: null, seasons: [], marketingFocus: '', categoryPlans: {}, trendDemands: { tops: '', bottoms: '', outerwear: '' }, trendNotes: '', notes: '', rowFill: null }
}

function choosePlanningFile() {
  if (!gridLocked.value && !loading.value) importInput.value?.click()
}
async function selectPlanningFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || gridLocked.value || loading.value) return
  selectedImport.value = file
  await importSelectedFile()
}
async function importSelectedFile() {
  const file = selectedImport.value
  if (!file || gridLocked.value || loading.value) return
  importError.value = ''; notice.value = ''
  if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { importError.value = '请选择 CSV、XLS 或 XLSX 文件'; return }
  importing.value = true; importProgress.value = 0
  const controller = new AbortController()
  importRequest = controller
  try {
    const summary = await uploadPlanningFile(file, value => { importProgress.value = value }, controller.signal)
    selectedImport.value = null
    await load()
    notice.value = '已新增 ' + summary.addedRows + ' 条规划' + (filtered.value ? ' 可调整筛选查看' : '')
    if (!loadError.value && !filtered.value) {
      await nextTick()
      if (tableScroller.value) tableScroller.value.scrollTop = tableScroller.value.scrollHeight
    }
  } catch (error) {
    if (!controller.signal.aborted) importError.value = error instanceof ApiError ? error.message : '上传失败 文件已保留 请重试'
  } finally { importing.value = false; importRequest = null }
}

async function load() {
  request?.abort()
  const controller = new AbortController()
  request = controller
  loading.value = true; loadError.value = ''; deleteError.value = ''
  try {
    const response = await fetchPlans({ search: '', year: year.value, season: season.value }, controller.signal)
    if (request !== controller) return
    result.value = response
  } catch (error) {
    if (controller.signal.aborted) return
    loadError.value = error instanceof ApiError ? error.message : '读取规划失败，请重试。'
  } finally {
    if (request === controller) { loading.value = false; request = null }
  }
}

function queueLoad() {
  request?.abort()
  clearTimeout(debounce)
  loading.value = true
  debounce = setTimeout(() => { void load() }, 240)
}
watch([year, season], queueLoad)
watch(notice, value => {
  clearTimeout(noticeTimer)
  if (value) noticeTimer = setTimeout(() => { notice.value = '' }, 3000)
})

function canDiscard() {
  return !dirty.value || window.confirm('有尚未保存的规划内容，确认放弃修改吗？')
}

async function focusDraft() {
  await nextTick()
  const scroller = tableScroller.value
  if (scroller) { scroller.scrollLeft = 0; scroller.scrollTop = scroller.scrollHeight }
  scroller?.querySelector<HTMLButtonElement>('.draft-launch button[aria-haspopup="dialog"]')?.focus({ preventScroll: true })
}

async function startCreate() {
  if (saving.value || deleting.value || !result.value) return
  if (creatingInline.value) { await focusDraft(); return }
  if (!canDiscard()) return
  bulkEditing.value = false
  returnFocus = document.activeElement as HTMLElement | null
  Object.assign(form, emptyForm())
  originalForm = JSON.stringify(form)
  saveError.value = ''; notice.value = ''
  creatingInline.value = true
  await focusDraft()
}

async function cancelCreate() {
  if (saving.value || !canDiscard()) return
  creatingInline.value = false; saveError.value = ''
  await nextTick()
  returnFocus?.focus({ preventScroll: true })
}

async function save() {
  if (saving.value || !creatingInline.value) return
  saveError.value = ''; notice.value = ''
  if (!validLaunchTotal(form)) {
    saveError.value = '品类合计的上新总量不能超过4294967295。'; return
  }
  const input = planInput(form)
  if (new Blob([JSON.stringify(input)]).size > 15500) {
    saveError.value = '规划内容过长，请精简后再保存。'; return
  }
  saving.value = true
  try {
    const { plan } = await savePlan(input, null)
    notice.value = '规划已保存'
    creatingInline.value = false
    await load()
    if (!loadError.value && !rows.value.some(row => row.id === plan.id)) {
      notice.value = '规划已保存 可调整筛选查看'
    }
    await nextTick()
    if (rows.value.some(row => row.id === plan.id) && tableScroller.value) tableScroller.value.scrollTop = tableScroller.value.scrollHeight
    returnFocus?.focus({ preventScroll: true })
  } catch (error) { saveError.value = error instanceof ApiError ? error.message : '保存失败，输入已保留，请重试。' }
  finally { saving.value = false }
}

function resetFilters() { year.value = ''; season.value = '' }
function dateLabel(value: string | null) { return value ? value.replaceAll('-', '.') : '' }
function trendContent(value: string) {
  const images: { name: string; url: string }[] = [], lines: string[] = []
  for (const line of value.split('\n')) {
    const image = /^\[([^\]\r\n]{1,200})\]\((\/api\/enterprise-planning\/attachments\/[a-f0-9]{64}\.(?:png|jpg|webp))\)$/.exec(line)
    if (image) images.push({ name: image[1]!, url: image[2]! })
    else lines.push(line)
  }
  return { images, text: lines.join('\n') }
}
function updateTrendText(input: PlanInput, field: 'tops' | 'bottoms' | 'outerwear', event: Event) {
  const text = (event.target as HTMLTextAreaElement).value
  const images = trendContent(input.trendDemands[field]).images
  const imageLines = images.map(image => `[${image.name}](${image.url})`)
  input.trendDemands[field] = [text, ...imageLines].filter(Boolean).join('\n')
}
function captureGridPosition() {
  const scroller = tableScroller.value
  if (!scroller) return null
  const header = scroller.querySelector<HTMLElement>('thead th')
  const headerBounds = header?.getBoundingClientRect()
  const row = [...scroller.querySelectorAll<HTMLTableRowElement>('tbody tr[data-plan-id]')]
    .find(element => element.getBoundingClientRect().bottom > (headerBounds?.bottom ?? scroller.getBoundingClientRect().top) + 1)
  const column = [...scroller.querySelectorAll<HTMLTableCellElement>('thead th[data-column-key]:not(.frozen)')]
    .find(element => element.getBoundingClientRect().right > (headerBounds?.right ?? scroller.getBoundingClientRect().left) + 1)
  return {
    top: scroller.scrollTop, left: scroller.scrollLeft,
    atBottom: scroller.scrollHeight > scroller.clientHeight && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2,
    atRight: scroller.scrollWidth > scroller.clientWidth && scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft <= 2,
    rowId: row?.dataset.planId, rowOffset: row && headerBounds ? Math.max(0, row.getBoundingClientRect().top - headerBounds.bottom) : 0,
    columnKey: column?.dataset.columnKey, columnOffset: column && headerBounds ? column.getBoundingClientRect().left - headerBounds.right : 0,
  }
}
function restoreGridPosition(position: ReturnType<typeof captureGridPosition>) {
  const scroller = tableScroller.value
  if (!scroller || !position) return
  const headerBounds = scroller.querySelector('thead th')?.getBoundingClientRect()
  const row = [...scroller.querySelectorAll<HTMLElement>('tbody tr[data-plan-id]')].find(element => element.dataset.planId === position.rowId)
  const column = [...scroller.querySelectorAll<HTMLElement>('thead th[data-column-key]')].find(element => element.dataset.columnKey === position.columnKey)
  const top = position.atBottom ? scroller.scrollHeight - scroller.clientHeight
    : row && headerBounds ? scroller.scrollTop + row.getBoundingClientRect().top - headerBounds.bottom - position.rowOffset : position.top
  const left = position.atRight ? scroller.scrollWidth - scroller.clientWidth
    : column && headerBounds ? scroller.scrollLeft + column.getBoundingClientRect().left - headerBounds.right - position.columnOffset : position.left
  scroller.scrollTo({ top, left, behavior: 'instant' })
}
async function startBulkEdit() {
  if (loading.value || saving.value || deleting.value || !result.value || !canDiscard()) return
  editPosition = captureGridPosition()
  returnFocus = document.activeElement as HTMLElement | null
  creatingInline.value = false
  for (const key of Object.keys(bulkForms)) delete bulkForms[key]
  for (const plan of rows.value) bulkForms[plan.id] = planInput(plan)
  for (const key of Object.keys(columnFillForm)) delete columnFillForm[key]
  Object.assign(columnFillForm, result.value.columnFills ?? {})
  bulkEditing.value = true; saveError.value = ''; notice.value = ''
  await nextTick()
  if (!textareaFrame) textareaFrame = requestAnimationFrame(fitPendingTextareas)
}
function openColumnManager() {
  if (!result.value || gridLocked.value) return
  categoryDraft.value = result.value.categoryOrder.map(name => ({ original: name, name, includeInTotal: result.value!.launchTotalCategories.includes(name) }))
  columnsError.value = ''; columnsDialog.value = true
}
function addCategoryColumn() {
  categoryDraft.value.push({ original: null, name: '', includeInTotal: false })
}
function removeCategoryColumn(index: number) {
  if (categoryDraft.value.length <= 1) return
  categoryDraft.value.splice(index, 1)
}
function moveCategoryColumn(index: number, offset: number) {
  const target = index + offset
  if (target < 0 || target >= categoryDraft.value.length) return
  const [item] = categoryDraft.value.splice(index, 1)
  categoryDraft.value.splice(target, 0, item!)
}
async function saveColumns() {
  if (!result.value || columnsSaving.value) return
  const names = categoryDraft.value.map(item => item.name.trim())
  if (names.some(name => !name) || new Set(names).size !== names.length) { columnsError.value = '列名不能为空，且不能重复。'; return }
  const renames = Object.fromEntries(categoryDraft.value.filter(item => item.original && item.original !== item.name.trim()).map(item => [item.original!, item.name.trim()]))
  const totalCategories = categoryDraft.value.filter(item => item.includeInTotal).map(item => item.name.trim())
  columnsSaving.value = true; columnsError.value = ''
  try {
    await saveCategoryColumns(names, totalCategories, renames, result.value.categoryVersion)
    columnsDialog.value = false
    notice.value = '品类列已保存'
    await load()
  } catch (error) { columnsError.value = error instanceof ApiError ? error.message : '保存失败，请重试。' }
  finally { columnsSaving.value = false }
}
async function togglePinned(plan: EnterprisePlan) {
  if (pinning.value || gridLocked.value || loading.value) return
  pinning.value = plan.id; saveError.value = ''
  try {
    const { plan: updated } = await setPlanPinned(plan, !plan.pinned)
    if (result.value) result.value = { ...result.value, plans: [...result.value.plans.filter(item => item.id !== updated.id), updated]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (BigInt(a.id) < BigInt(b.id) ? -1 : 1)) }
  } catch (error) { saveError.value = error instanceof ApiError ? error.message : '置顶操作失败，请重试。' }
  finally { pinning.value = '' }
}
function requestAttachment(plan: EnterprisePlan, field: 'tops' | 'bottoms' | 'outerwear') {
  if (creatingInline.value || loading.value || saving.value || deleting.value) return
  attachmentTarget.value = { plan, field }
  attachmentInput.value?.click()
}
async function uploadAttachment(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const target = attachmentTarget.value
  attachmentTarget.value = null
  if (!file || !target || creatingInline.value || saving.value || deleting.value) return
  if (!/\.(png|jpe?g|webp)$/i.test(file.name)) { saveError.value = '请选择 PNG、JPG 或 WebP 图片。'; return }
  attachmentUploading.value = target.plan.id; saveError.value = ''; notice.value = ''
  try {
    const { plan } = await uploadTrendAttachment(target.plan, target.field, file)
    const previous = rows.value.find(row => row.id === plan.id)
    const localInput = bulkForms[plan.id]
    if (bulkEditing.value && previous && localInput) {
      const previousValue = previous.trendDemands[target.field]
      const uploadedValue = plan.trendDemands[target.field]
      if (localInput.trendDemands[target.field] === previousValue) {
        localInput.trendDemands[target.field] = uploadedValue
      } else {
        const existingUrls = new Set(trendContent(previousValue).images.map(image => image.url))
        const addedImages = trendContent(uploadedValue).images.filter(image => !existingUrls.has(image.url))
        const additions = addedImages.filter(image => !localInput.trendDemands[target.field].includes(image.url))
          .map(image => `[${image.name}](${image.url})`)
        if (additions.length) localInput.trendDemands[target.field] += `${localInput.trendDemands[target.field] ? '\n' : ''}${additions.join('\n')}`
      }
    }
    if (result.value) result.value = { ...result.value, plans: result.value.plans.map(row => row.id === plan.id ? plan : row) }
    notice.value = '图片附件已添加'
  } catch (error) { saveError.value = error instanceof ApiError ? error.message : '图片上传失败，请重试。' }
  finally { attachmentUploading.value = '' }
}
async function openImage(image: { name: string; url: string }, event: MouseEvent) {
  imageReturnFocus = event.currentTarget as HTMLElement
  lightboxImage.value = image
  await nextTick()
  imageLightboxClose.value?.focus({ preventScroll: true })
}
async function closeImage() {
  if (!lightboxImage.value) return
  lightboxImage.value = null
  await nextTick()
  imageReturnFocus?.focus({ preventScroll: true })
  imageReturnFocus = null
}
function onLightboxKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && lightboxImage.value) { event.preventDefault(); void closeImage() }
}
watch(lightboxImage, image => {
  if (image) window.addEventListener('keydown', onLightboxKeydown)
  else window.removeEventListener('keydown', onLightboxKeydown)
})
async function cancelBulkEdit() {
  if (saving.value || deleting.value || attachmentUploading.value || !canDiscard()) return
  bulkEditing.value = false; saveError.value = ''
  await load()
  await nextTick(); returnFocus?.focus({ preventScroll: true })
}
async function saveAll() {
  if (saving.value || deleting.value || attachmentUploading.value || !bulkEditing.value) return
  saveError.value = ''; notice.value = ''
  const changes = bulkChanges.value.map(plan => ({ ...bulkForms[plan.id]!, launchTotal: launchTotal(bulkForms[plan.id]!), id: plan.id, version: plan.version }))
  const fills = columnFillsChanged.value ? { columnFills: { ...columnFillForm }, fillVersion: result.value?.fillVersion ?? 0 } : undefined
  if (!changes.length && !fills) { bulkEditing.value = false; await load(); return }
  if (changes.some(input => !validLaunchTotal(input))) {
    saveError.value = '品类合计的上新总量不能超过4294967295。'; return
  }
  if (changes.some(input => new Blob([JSON.stringify(input)]).size > 15500)) {
    saveError.value = '单条规划内容过长，请精简后再保存。'; return
  }
  saving.value = true
  try {
    await savePlans(changes, fills)
    bulkEditing.value = false
    notice.value = changes.length ? `已保存 ${changes.length} 条规划${fills ? '及列填色' : ''}` : '列填色已保存'
    await load()
    await nextTick(); returnFocus?.focus({ preventScroll: true })
  } catch (error) { saveError.value = error instanceof ApiError ? error.message : '保存失败，全部输入已保留，请重试。' }
  finally { saving.value = false }
}
function requestDelete(plan: EnterprisePlan) {
  if (loading.value || saving.value || deleting.value || creatingInline.value || !bulkEditing.value) return
  pendingDelete.value = plan; deleteError.value = ''
}
function cancelDelete() {
  if (deleting.value) return
  pendingDelete.value = null; deleteError.value = ''
}
async function removePlan() {
  const plan = pendingDelete.value
  if (!plan || loading.value || saving.value || deleting.value || creatingInline.value || !bulkEditing.value) return
  const index = rows.value.findIndex(row => row.id === plan.id)
  const nextId = rows.value[index + 1]?.id || rows.value[index - 1]?.id
  deleting.value = plan.id; deleteError.value = ''; notice.value = ''
  let removed = false
  try {
    await deletePlan(plan)
    removed = true
    pendingDelete.value = null
    delete bulkForms[plan.id]
    if (result.value) result.value = { ...result.value, plans: result.value.plans.filter(row => row.id !== plan.id), total: Math.max(0, result.value.total - 1) }
    notice.value = '规划已删除'
  } catch (error) {
    deleteError.value = error instanceof ApiError ? error.message : '删除失败，记录已保留，请重试。'
  } finally {
    deleting.value = ''
    if (removed) {
      restoreAfterDelete = true; deleteFocusId = nextId
    }
  }
}
async function afterDeleteDialogClosed() {
  if (!restoreAfterDelete) return
  restoreAfterDelete = false
  await nextTick()
  const nextButton = deleteFocusId ? tableScroller.value?.querySelector<HTMLButtonElement>(`button[data-plan-delete="${deleteFocusId}"]`) : null
  const target = nextButton ?? cancelButton.value ?? addButton.value
  target?.focus({ preventScroll: true })
  deleteFocusId = undefined
}
// Measure all textareas together so switching the whole table to editing only lays out once per phase.
const pendingTextareas = new Set<HTMLTextAreaElement>()
let textareaFrame = 0
let editPosition: ReturnType<typeof captureGridPosition> = null
const vFitContent = {
  mounted: queueTextareaFit,
  updated: queueTextareaFit,
  beforeUnmount(element: HTMLTextAreaElement) { pendingTextareas.delete(element) },
}
function queueTextareaFit(element: HTMLTextAreaElement) {
  pendingTextareas.add(element)
  if (!textareaFrame) textareaFrame = requestAnimationFrame(fitPendingTextareas)
}
function fitPendingTextareas() {
  textareaFrame = 0
  const elements = [...pendingTextareas].filter(element => element.isConnected)
  pendingTextareas.clear()
  for (const element of elements) element.style.height = 'auto'
  const heights = elements.map(element => Math.max(30, element.scrollHeight + 2))
  elements.forEach((element, index) => { element.style.height = `${heights[index]}px` })
  if (editPosition) {
    const position = editPosition
    editPosition = null
    restoreGridPosition(position)
  }
}
function beforeUnload(event: BeforeUnloadEvent) { if (dirty.value || deleting.value || importing.value || attachmentUploading.value) { event.preventDefault(); event.returnValue = '' } }
onBeforeRouteLeave(() => !saving.value && !deleting.value && !importing.value && !attachmentUploading.value && canDiscard())
onMounted(() => {
  void load()
  if (tableScroller.value) {
    tableResizeObserver = new ResizeObserver(([entry]) => { tableViewportWidth.value = entry?.contentRect.width ?? 0 })
    tableResizeObserver.observe(tableScroller.value)
    tableViewportWidth.value = tableScroller.value.clientWidth
  }
  window.addEventListener('beforeunload', beforeUnload)
})
onBeforeUnmount(() => { tableResizeObserver?.disconnect(); importRequest?.abort(); request?.abort(); clearTimeout(debounce); clearTimeout(noticeTimer); cancelAnimationFrame(textareaFrame); pendingTextareas.clear(); window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('keydown', onLightboxKeydown) })
</script>

<template>
  <section class='planning-page' aria-label='企业规划'>
    <div class='planning-filters'>
      <div class='planning-tabs' role='tablist' aria-label='企业规划视图'>
        <button type='button' role='tab' :aria-selected='activeView === "planning"' :class='{ active: activeView === "planning" }' @click='activeView = "planning"'>商品企划</button>
        <button type='button' role='tab' :aria-selected='activeView === "review"' :class='{ active: activeView === "review" }' @click='activeView = "review"'>上新复盘</button>
      </div>
      <AppSelect v-if='activeView === "planning"' v-model='year' :disabled='gridLocked' :options='yearOptions' aria-label='筛选规划年份' />
      <AppSelect v-if='activeView === "planning"' v-model='season' :disabled='gridLocked' :options='[{ value: "", label: "全部季节" }, ...seasonOptions]' aria-label='筛选核心季节' />
      <button v-if='activeView === "planning" && filtered' :disabled='gridLocked' class='text-button' type='button' @click='resetFilters'>清除筛选</button>
      <div v-if='activeView === "planning"' class='planning-actions'>
        <span class='planning-count' role='status'>{{ loading ? '读取中…' : loadError ? '读取失败' : `共 ${result?.total ?? 0} 条规划` }}</span>
        <button class='plan-icon' type='button' aria-label='刷新规划' title='刷新规划' :disabled='loading || gridLocked' @click='load'><RefreshCw :size='15' :class='{ spinning: loading }' /></button>
        <button class='plan-button' type='button' :disabled='loading || gridLocked || !result' @click='openColumnManager'><Columns3 :size='14' aria-hidden='true' />管理品类列</button>
        <input ref='importInput' class='sr-only' tabindex='-1' type='file' accept='.xlsx,.xls,.csv' aria-label='上传企业规划文件' :disabled='loading || gridLocked' @change='selectPlanningFile' />
        <input ref='attachmentInput' class='sr-only' tabindex='-1' type='file' accept='image/png,image/jpeg,image/webp' aria-label='选择图片附件' :disabled='loading || creatingInline || saving || Boolean(deleting)' @change='uploadAttachment' />
        <button v-if='!bulkEditing && !creatingInline' class='plan-button' type='button' title='上传 Excel 或 CSV 文件' :disabled='loading || gridLocked || !result' :aria-busy='importing' @click='choosePlanningFile'><Upload :size='14' aria-hidden='true' />{{ importing ? (importProgress < 100 ? '上传中 ' + importProgress + '%' : '创建中…') : '上传规划' }}</button>
        <template v-if='bulkEditing'>
          <button ref='cancelButton' class='plan-button' type='button' :disabled='saving || Boolean(deleting) || Boolean(attachmentUploading)' @click='cancelBulkEdit'>取消</button>
          <button class='plan-button primary' type='button' :disabled='saving || Boolean(deleting) || Boolean(attachmentUploading)' @click='saveAll'><Save :size='14' aria-hidden='true' />{{ saving ? '保存中…' : '保存' }}</button>
        </template>
        <template v-else>
        <button class='plan-button' type='button' :disabled='loading || importing || saving || Boolean(deleting) || !result' @click='startBulkEdit'><Pencil :size='14' aria-hidden='true' />编辑</button>
        <button ref='addButton' class='plan-button primary' type='button' :disabled='loading || !result || saving || importing || Boolean(deleting)' @click='startCreate'><Plus :size='15' aria-hidden='true' />新增规划</button>
        </template>
      </div>
    </div>
    <div v-if='importError' class='plan-error' role='alert'><span>{{ importError }}</span><button class='plan-button' type='button' :disabled='gridLocked || loading' @click='importSelectedFile'>重试</button></div>
    <div v-if='loadError' class='plan-error' role='alert'>{{ loadError }}<button class='plan-button' type='button' @click='load'>重试</button></div>
    <p v-if='(creatingInline || bulkEditing) && saveError' id='planning-create-error' class='plan-error' role='alert'>{{ saveError }}</p>
    <p v-if='saveError && !creatingInline && !bulkEditing' class='plan-error' role='alert'>{{ saveError }}</p>

    <div v-if='activeView === "planning"' class='planning-workspace'>
      <form class='planning-grid' novalidate @submit.prevent='bulkEditing ? saveAll() : creatingInline && save()'>
        <div ref='tableScroller' class='plan-table-scroll' :aria-busy='loading' tabindex='0' aria-label='规划表，可上下及左右滚动'>
          <table class='plan-table' :class='{ "editing-grid": bulkEditing || creatingInline }' :style='{ width: columnWidths.reduce((total, width) => total + width, 0) + "px" }'>
            <caption class='sr-only'>企业规划品类矩阵</caption>
            <colgroup><col v-for='(width, index) in columnWidths' :key='index' :style='{ width: width + "px" }' /></colgroup>
            <thead>
              <tr>
                <th v-for='column in gridColumns' :key='column.key' :class='column.className' :style='cellStyle(column.key)' :data-column-key='column.key' scope='col'><div class='column-heading'><span>{{ column.label }}</span><AppFillPicker v-if='bulkEditing' :label='`列${column.label}`' :value='columnFillForm[column.key] ?? null' :colors='result?.fillPalette ?? []' :disabled='saving || Boolean(deleting)' @change='setColumnFill(column.key, $event)' /></div></th>
                <th v-if='bulkEditing || creatingInline' class='row-actions' scope='col'>{{ bulkEditing ? '操作' : '' }}</th>
              </tr>
            </thead>
            <tbody v-if='loading && !result' class='plan-skeleton' aria-label='正在读取规划'>
              <tr v-for='row in 5' :key='row'><td v-for='col in columnCount' :key='col'><span></span></td></tr>
            </tbody>
            <tbody v-else>
              <tr v-for='entry in gridRows' :key='entry.plan?.id ?? "draft"' :data-plan-id='entry.plan?.id' :aria-label='entry.isDraft ? "新增规划填写行" : `规划记录${entry.plan?.id}`' :class='{ "is-loading": loading, "draft-row": entry.isDraft, "editable-row": Boolean(entry.input) }'>
                <template v-if='entry.input'>
                  <th class='frozen warmup-column' :style='cellStyle("warmupDate", entry.input)' scope='row'>
                    <div class='draft-name-fields'>
                      <AppDateRange :start='warmupDate(entry.input) ?? ""' end='' mode='single' label='预热时间' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}预热时间`' :disabled='saving || Boolean(deleting)' @update:start='entry.input.warmupOverride = $event || null' />
                    </div>
                  </th>
                  <td :style='cellStyle("launchDate", entry.input)' :class='{ "draft-launch": entry.isDraft }'><AppDateRange :start='entry.input.launchDate ?? ""' end='' mode='single' label='上新时间' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}上新时间`' :disabled='saving || Boolean(deleting)' @update:start='entry.input.launchDate = $event || null' /></td>
                  <td :style='cellStyle("launchTotal", entry.input)' class='number-cell' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}上新总量`'>{{ launchTotal(entry.input) ?? '' }}</td>
                  <td :style='cellStyle("seasons", entry.input)'><AppMultiSelect v-model='entry.input.seasons' :options='seasonOptions' :label='entry.input.seasons.join(" / ") || "选择季节"' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}核心季节`' :disabled='saving || Boolean(deleting)' /></td>
                  <td :style='cellStyle("marketingFocus", entry.input)'><textarea v-model='entry.input.marketingFocus' v-fit-content class='draft-input' rows='1' maxlength='1000' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}营销重点`' :disabled='saving || Boolean(deleting)' /></td>
                  <td :style='cellStyle("notes", entry.input)'><textarea v-model='entry.input.notes' v-fit-content class='draft-input' rows='1' maxlength='1000' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}备注`' :disabled='saving || Boolean(deleting)' /></td>
                  <td v-for='category in categoryColumns' :key='category' :style='cellStyle("category:" + category, entry.input)'><textarea v-model='entry.input.categoryPlans[category]' v-fit-content class='draft-input' rows='1' maxlength='200' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}${category}`' :disabled='saving || Boolean(deleting)' /></td>
                  <td v-for='column in trendColumns' :key='column.key' :style='cellStyle("trend:" + column.key, entry.input)'><div class='trend-edit-cell'><div class='trend-edit-images' tabindex='0' role='group' aria-label='附件图片，可横向滚动查看'><button v-for='image in trendContent(entry.input.trendDemands[column.key]).images' :key='image.url' class='trend-image-button' type='button' :aria-label='`放大查看图片：${image.name}`' :title='`放大查看：${image.name}`' @click='openImage(image, $event)'><img :src='image.url' :alt='image.name' loading='lazy' /></button></div><textarea :value='trendContent(entry.input.trendDemands[column.key]).text' @input='updateTrendText(entry.input, column.key, $event)' v-fit-content class='draft-input' rows='1' maxlength='1000' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}${column.label}`' :disabled='saving || Boolean(deleting)' /><button v-if='bulkEditing && entry.plan' class='plan-icon trend-attach-button' type='button' :aria-label='`给${column.label}添加图片附件`' title='添加图片附件' :disabled='loading || saving || Boolean(deleting) || attachmentUploading === entry.plan.id' @click='requestAttachment(entry.plan, column.key)'><ImagePlus :size='14' /></button></div></td>
                  <td :style='cellStyle("trendNotes", entry.input)'><textarea v-model='entry.input.trendNotes' v-fit-content class='draft-input' rows='1' maxlength='1000' :aria-label='`${entry.isDraft ? "新规划" : "记录" + entry.plan?.id}趋势备注`' :disabled='saving || Boolean(deleting)' /></td>
                </template>
                <template v-else-if='entry.plan'>
                  <th :style='cellStyle("warmupDate", entry.plan)' class='frozen warmup-column date-cell muted' scope='row'><div class='warmup-cell'><button class='plan-icon pin-button' type='button' :aria-label='entry.plan.pinned ? `取消置顶规划 ${entry.plan.id}` : `置顶规划 ${entry.plan.id}`' :title='entry.plan.pinned ? "取消置顶" : "置顶"' :disabled='Boolean(pinning) || loading || gridLocked' @click='togglePinned(entry.plan)'><PinOff v-if='entry.plan.pinned' :size='14' /><Pin v-else :size='14' /></button><span>{{ dateLabel(entry.plan.warmupDate) }}</span></div></th>
                  <td :style='cellStyle("launchDate", entry.plan)' class='date-cell launch-date'>{{ dateLabel(entry.plan.launchDate) }}</td>
                  <td :style='cellStyle("launchTotal", entry.plan)' class='number-cell'>{{ launchTotal(entry.plan) ?? '' }}</td>
                  <td :style='cellStyle("seasons", entry.plan)' class='season-cell'>{{ entry.plan.seasons.join(' / ') }}</td>
                  <td :style='cellStyle("marketingFocus", entry.plan)'><span class='cell-content'>{{ entry.plan.marketingFocus }}</span></td>
                  <td :style='cellStyle("notes", entry.plan)'><span class='cell-content'>{{ entry.plan.notes }}</span></td>
                  <td v-for='category in categoryColumns' :key='category' :style='cellStyle("category:" + category, entry.plan)'><span class='cell-content'>{{ entry.plan.categoryPlans[category] }}</span></td>
                  <td v-for='column in trendColumns' :key='column.key' :style='cellStyle("trend:" + column.key, entry.plan)'>
                    <div class='trend-cell'>
                      <button v-for='image in trendContent(entry.plan.trendDemands[column.key]).images' :key='image.url' class='trend-image-button' type='button' :aria-label='`放大查看图片：${image.name}`' :title='`放大查看：${image.name}`' @click='openImage(image, $event)'><img :src='image.url' :alt='image.name' loading='lazy' /></button>
                      <span v-if='trendContent(entry.plan.trendDemands[column.key]).text' class='cell-content'>{{ trendContent(entry.plan.trendDemands[column.key]).text }}</span>
                    </div>
                  </td>
                  <td :style='cellStyle("trendNotes", entry.plan)'><span class='cell-content'>{{ entry.plan.trendNotes }}</span></td>
                </template>
                <td v-if='bulkEditing || creatingInline' class='row-actions' :style='cellStyle("", entry.input ?? entry.plan)'>
                  <div v-if='entry.isDraft' class='draft-actions draft-row-actions'><button class='plan-button primary' type='submit' :disabled='saving || Boolean(deleting)'><Save :size='13' aria-hidden='true' />{{ saving ? '保存中…' : '保存' }}</button><button class='plan-button' type='button' :disabled='saving || Boolean(deleting)' @click='cancelCreate'>取消</button></div>
                  <div v-if='entry.plan' class='row-action-buttons'><AppFillPicker :label='`记录${entry.plan.id}整行`' :value='entry.input?.rowFill ?? null' :colors='result?.fillPalette ?? []' :disabled='saving || Boolean(deleting)' @change='setRowFill(entry.plan!.id, $event)' />
                  <button v-if='entry.plan' class='plan-delete' type='button' :disabled='loading || saving || Boolean(deleting)' :data-plan-delete='entry.plan.id' :aria-label='`删除规划记录 ${entry.plan.id}`' :aria-busy='deleting === entry.plan.id' @click='requestDelete(entry.plan)'><RefreshCw v-if='deleting === entry.plan.id' :size='13' class='spinning' aria-hidden='true' /><Trash2 v-else :size='13' aria-hidden='true' />{{ deleting === entry.plan.id ? '删除中' : '删除' }}</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if='!loading && !loadError && !rows.length && !creatingInline' class='plan-empty'>
            <Columns3 :size='28' :stroke-width='1.25' aria-hidden='true' />
            <h2>{{ filtered ? '没有符合条件的规划' : '开始第一份上新规划' }}</h2>
            <p>{{ filtered ? '调整年份、季节或搜索条件后重试。' : '确定上新时间，安排品类，再记录营销重点。' }}</p>
            <button class='plan-button' type='button' @click='filtered ? resetFilters() : startCreate()'><Plus v-if='!filtered' :size='14' aria-hidden='true' />{{ filtered ? '清除筛选' : '新增规划' }}</button>
          </div>
        </div>
      </form>

    </div>
    <div v-else class='plan-empty review-empty' role='status' aria-live='polite'>
      <Columns3 :size='28' :stroke-width='1.25' aria-hidden='true' />
      <h2>上新复盘</h2>
      <p>暂无复盘数据</p>
    </div>
    <div v-if='columnsDialog' class='columns-backdrop' role='presentation' @click.self='columnsDialog = false'>
      <section class='columns-dialog' role='dialog' aria-modal='true' aria-labelledby='columns-title'>
        <header><h2 id='columns-title'>管理品类列</h2><button class='plan-icon' type='button' aria-label='关闭' :disabled='columnsSaving' @click='columnsDialog = false'><X :size='16' /></button></header>
        <p v-if='columnsError' class='plan-error' role='alert'>{{ columnsError }}</p>
        <div class='columns-list'>
          <div v-for='(item, index) in categoryDraft' :key='item.original ?? `new-${index}`' class='columns-item'>
            <input v-model='item.name' class='draft-input' maxlength='40' :aria-label='`第${index + 1}列名称`' :disabled='columnsSaving' />
            <label class='total-toggle' :title='item.includeInTotal ? "计入上新总量" : "不计入上新总量"'><input v-model='item.includeInTotal' type='checkbox' :aria-label='`${item.name || `第${index + 1}列`}计入上新总量`' :disabled='columnsSaving' /><span>合计</span></label>
            <button class='plan-icon' type='button' aria-label='上移' title='上移' :disabled='columnsSaving || index === 0' @click='moveCategoryColumn(index, -1)'><ArrowUp :size='14' /></button>
            <button class='plan-icon' type='button' aria-label='下移' title='下移' :disabled='columnsSaving || index === categoryDraft.length - 1' @click='moveCategoryColumn(index, 1)'><ArrowDown :size='14' /></button>
            <button class='plan-icon' type='button' aria-label='删除此列' title='删除此列' :disabled='columnsSaving || categoryDraft.length <= 1' @click='removeCategoryColumn(index)'><Trash2 :size='14' /></button>
          </div>
        </div>
        <footer><button class='plan-button' type='button' :disabled='columnsSaving || categoryDraft.length >= 60' @click='addCategoryColumn'><Plus :size='14' />增加列</button><span class='dialog-spacer'></span><button class='plan-button' type='button' :disabled='columnsSaving' @click='columnsDialog = false'>取消</button><button class='plan-button primary' type='button' :disabled='columnsSaving' @click='saveColumns'><Save :size='14' />{{ columnsSaving ? '保存中…' : '保存' }}</button></footer>
      </section>
    </div>
  </section>
  <Teleport to='body'>
    <Transition name='plan-toast'>
      <div v-if='notice' class='plan-toast' role='status' aria-live='polite' aria-atomic='true'><Check :size='16' aria-hidden='true' /><span>{{ notice }}</span></div>
    </Transition>
  </Teleport>
  <Teleport to='body'>
    <div v-if='lightboxImage' class='image-lightbox' role='presentation' @click.self='closeImage'>
      <section class='image-lightbox-dialog' role='dialog' aria-modal='true' :aria-label='`图片预览：${lightboxImage.name}`' tabindex='-1' @keydown.esc.stop.prevent='closeImage'>
        <button ref='imageLightboxClose' class='plan-icon image-lightbox-close' type='button' aria-label='关闭图片预览' title='关闭' @click='closeImage'><X :size='18' /></button>
        <img :src='lightboxImage.url' :alt='lightboxImage.name' />
      </section>
    </div>
  </Teleport>
  <AppConfirmDialog :open='Boolean(pendingDelete)' title='删除规划' :description='deleteDescription' :busy='Boolean(deleting)' :error='deleteError' @cancel='cancelDelete' @confirm='removePlan' @closed='afterDeleteDialogClosed' />
</template>

<style scoped>
.planning-page { display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; min-height: 0; color: #141519; background: #fcfcfd; border: 1px solid var(--divider-subtle); border-radius: 18px; overflow: hidden; }
.planning-filters { display: flex; flex: 0 0 auto; align-items: center; flex-wrap: wrap; gap: 8px; padding: 12px 20px; border-bottom: 1px solid var(--divider-subtle); }
.planning-tabs { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 2px; padding: 3px; border-radius: 18px; background: #f0f0f2; }
.planning-tabs button { min-height: 30px; padding: 0 12px; border: 0; border-radius: 16px; color: #6f7078; background: transparent; font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }
.planning-tabs button.active { color: #fff; background: #2f9e4b; }
.planning-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.planning-count { color: #6f7078; font-size: 12px; white-space: nowrap; }
.plan-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 32px; padding: 0 14px; border: 1px solid var(--divider); border-radius: 18px; background: #fcfcfd; color: #3b3c42; font-size: 12px; white-space: nowrap; cursor: pointer; }
.plan-button.primary { color: white; background: #22702f; border-color: #22702f; }
.plan-icon { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 12px; background: transparent; color: #6f7078; cursor: pointer; }
.plan-icon:hover, .plan-button:not(.primary):hover { background: #f0f0f2; color: #22702f; }
button:disabled { opacity: .45; cursor: default; }
button:focus-visible, .plan-table-scroll:focus-visible { outline: 2px solid #2f9e4b; outline-offset: 2px; }
.text-button { padding: 4px; background: transparent; border: 0; color: #6f7078; font-size: 12px; cursor: pointer; }
.planning-workspace { display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; min-height: 0; }
.planning-grid { display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; min-height: 0; margin: 0; }
.plan-table-scroll { flex: 1 1 0; min-width: 0; min-height: 0; overflow: scroll; overscroll-behavior: contain; scrollbar-gutter: stable; scrollbar-width: auto; scrollbar-color: #a4a6ae #f0f0f2; }
.plan-table-scroll::-webkit-scrollbar { width: 12px; height: 12px; }
.plan-table-scroll::-webkit-scrollbar-track, .plan-table-scroll::-webkit-scrollbar-corner { background: #f0f0f2; }
.plan-table-scroll::-webkit-scrollbar-thumb { border: 3px solid #f0f0f2; border-radius: 12px; background: #a4a6ae; }
.plan-table-scroll::-webkit-scrollbar-thumb:hover { background: #6f7078; }
.plan-table { min-width: 100%; border-collapse: separate; border-spacing: 0; text-align: left; font-size: 12px; table-layout: fixed; }
.plan-table th, .plan-table td { padding: 8px 10px; border-right: 1px solid var(--divider-subtle); border-bottom: 1px solid var(--divider-subtle); vertical-align: top; text-align: left; font-weight: 400; }
.plan-table tbody tr { height: 52px; }
.plan-table tbody tr:not(.editable-row) > td,
.plan-table tbody tr:not(.editable-row) > th { vertical-align: middle; }
.plan-table tbody tr.editable-row { height: 64px; }
.plan-table tbody tr.editable-row > td,
.plan-table tbody tr.editable-row > th { padding-block: 14px; vertical-align: middle; }
.plan-table tbody tr.editable-row > td { padding-block: 14px; vertical-align: middle; }
.plan-table thead th { position: sticky; top: 0; z-index: 3; background: #f7f7f9; color: #6f7078; font-size: 11.5px; font-weight: 500; white-space: nowrap; height: 36px; vertical-align: middle; }
.plan-table .frozen { position: sticky; left: 0; z-index: 2; background: #fcfcfd; border-right-color: #dedee2; }
.warmup-cell { display: flex; align-items: center; gap: 6px; }
.pin-button { width: 24px; height: 24px; flex: 0 0 24px; color: #a4a6ae; }
.pin-button[aria-label^='取消置顶'] { color: #c25a2f; }
.plan-table thead .frozen { z-index: 5; background: #f7f7f9; }
.plan-table .row-actions { position: sticky; right: 0; z-index: 2; background: #fcfcfd; border-left: 1px solid var(--divider-subtle); border-right: 0; white-space: nowrap; }
.plan-table thead .row-actions { z-index: 5; background: #f7f7f9; }
.column-heading, .row-action-buttons { display: flex; align-items: center; gap: 4px; }
.column-heading { justify-content: space-between; }
.column-heading > span { min-width: 0; }
.plan-table [style*='--cell-fill'] .draft-input,
.plan-table [style*='--cell-fill'] :deep(.app-date-range__trigger),
.plan-table [style*='--cell-fill'] :deep(.app-multi-select__trigger) { background: transparent; }
.plan-delete { display: inline-flex; align-items: center; gap: 4px; min-height: 20px; padding: 0 2px; border: 0; background: transparent; color: #6f7078; font: inherit; font-size: 11.5px; cursor: pointer; }
.plan-delete:hover:not(:disabled) { color: var(--error); }
.plan-table .draft-row .row-actions { background: #fbede6; }
.plan-table td, .plan-table tbody th { color: #3b3c42; line-height: 1.6; }
.plan-table tr:hover > * { background: #f7f7f9; }
.plan-table .draft-row > *, .plan-table .draft-row:hover > * { background: #fbede6; }
.draft-name-fields { display: grid; gap: 8px; min-width: 0; }
.draft-input { display: block; box-sizing: border-box; width: 100%; min-width: 0; padding: 4px 6px; border: 1px solid var(--divider); border-radius: 8px; outline: none; color: #141519; background: #fcfcfd; font: inherit; font-size: 12px; line-height: 20px; }
input.draft-input { height: 32px; }
textarea.draft-input { min-height: 30px; overflow: hidden; resize: none; }
.draft-input:focus { border-color: #2f9e4b; box-shadow: 0 0 0 2px #2f9e4b14; }
.draft-input::placeholder { color: #a4a6ae; }
.draft-input:disabled { opacity: .6; }
.draft-actions { display: flex; gap: 4px; }
.draft-row-actions { justify-content: flex-end; min-width: 0; }
.draft-actions .plan-button { padding-inline: 8px; gap: 4px; font-size: 11.5px; }
.editable-row :deep(.app-date-range), .editable-row :deep(.app-date-range__trigger), .editable-row :deep(.app-multi-select), .editable-row :deep(.app-multi-select__trigger) { width: 100%; min-width: 0; }
.editable-row :deep(.app-date-range__trigger), .editable-row :deep(.app-multi-select__trigger) { min-height: 32px; height: auto; padding-inline: 6px; gap: 4px; font-size: 11.5px; }
.editable-row :deep(.app-multi-select__label) { font-size: 13px; line-height: 13px; white-space: normal; }
.cell-content { display: block; overflow-wrap: anywhere; white-space: pre-wrap; }
.trend-cell { display: flex; align-items: center; flex-wrap: nowrap; gap: 4px; height: 36px; overflow: hidden; }
.trend-edit-cell { display: flex; align-items: center; gap: 4px; height: 36px; overflow: visible; }
.trend-edit-images { display: flex; flex: 0 0 auto; align-items: center; gap: 4px; min-width: 0; overflow: visible; }
.trend-edit-images .trend-image-button { flex: 0 0 32px; }
.trend-edit-cell .draft-input { flex: 1 1 auto; min-width: 24px; }
.trend-cell .cell-content { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.trend-image-button { display: block; flex: 0 0 32px; width: 32px; height: 32px; overflow: hidden; padding: 0; border: 1px solid var(--divider-subtle); border-radius: 6px; background: #f7f7f9; cursor: zoom-in; }
.trend-image-button img { display: block; width: 100%; height: 100%; object-fit: cover; }
.trend-attach-button { width: 28px; height: 28px; flex: 0 0 28px; border: 1px solid var(--divider-subtle); border-radius: 6px; background: #fcfcfd; }
.plan-table td.launch-date { color: #141519; font-weight: 550; }
.date-cell { white-space: nowrap; font-variant-numeric: tabular-nums; }
.number-cell { font-variant-numeric: tabular-nums; }
.season-cell { font-size: 11.5px; }
.muted { color: #6f7078 !important; }
.is-loading { opacity: .5; }
.plan-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 312px; padding: 40px 20px; color: #a4a6ae; text-align: center; }
.plan-empty h2 { margin: 16px 0 8px; color: #3b3c42; font-size: 16.5px; font-weight: 550; }
.plan-empty p { margin: 0 0 24px; color: #6f7078; font-size: 12px; line-height: 1.6; }
.plan-toast { position: fixed; top: 24px; left: 50%; z-index: 140; display: flex; align-items: center; gap: 8px; box-sizing: border-box; max-width: calc(100vw - 32px); padding: 10px 16px; border: 1px solid var(--divider); border-radius: 12px; color: #3b3c42; background: #fcfcfd; box-shadow: 0 8px 24px #1415191f; font-size: 13.5px; line-height: 1.6; transform: translateX(-50%); pointer-events: none; }
.plan-toast > svg { flex: 0 0 auto; color: #22702f; }
.plan-toast > span { min-width: 0; overflow-wrap: anywhere; }
.plan-toast-enter-active { transition: opacity 240ms ease-out, transform 240ms ease-out; will-change: opacity, transform; }
.plan-toast-leave-active { transition: opacity 180ms ease-out, transform 180ms ease-out; will-change: opacity, transform; }
.plan-toast-enter-from { opacity: 0; transform: translate(-50%, -10px) scale(.98); }
.plan-toast-leave-to { opacity: 0; transform: translate(-50%, -4px) scale(.99); }
.columns-backdrop { position: fixed; inset: 0; z-index: 150; display: grid; place-items: center; padding: 20px; background: #14151966; }
.columns-dialog { display: flex; flex-direction: column; width: min(520px, 100%); max-height: min(80vh, 680px); overflow: hidden; border: 1px solid var(--divider); border-radius: 18px; background: #fcfcfd; box-shadow: 0 16px 48px #14151933; }
.columns-dialog > header, .columns-dialog > footer { display: flex; align-items: center; gap: 8px; padding: 12px 16px; }
.columns-dialog > header { justify-content: space-between; border-bottom: 1px solid var(--divider-subtle); }
.columns-dialog h2 { margin: 0; font-size: 16.5px; font-weight: 550; }
.columns-dialog > footer { border-top: 1px solid var(--divider-subtle); }
.dialog-spacer { flex: 1; }
.columns-list { display: flex; flex-direction: column; gap: 6px; padding: 12px 16px; overflow: auto; }
.columns-item { display: grid; grid-template-columns: minmax(0, 1fr) 58px 30px 30px 30px; align-items: center; gap: 4px; }
.columns-item .plan-icon { width: 30px; height: 30px; }
.total-toggle { display: inline-flex; align-items: center; justify-content: center; gap: 4px; color: #6f7078; font-size: 11.5px; white-space: nowrap; }
.total-toggle input { width: 14px; height: 14px; margin: 0; accent-color: #2f9e4b; }
.columns-dialog .plan-error { padding: 8px 16px 0; }
.image-lightbox { position: fixed; inset: 0; z-index: 180; display: grid; place-items: center; padding: 24px; background: #141519cc; }
.image-lightbox-dialog { position: relative; display: grid; place-items: center; max-width: 100%; max-height: 100%; outline: none; }
.image-lightbox-dialog > img { display: block; max-width: min(92vw, 1200px); max-height: 88vh; object-fit: contain; border-radius: 8px; background: #fcfcfd; }
.image-lightbox-close { position: absolute; top: 8px; right: 8px; z-index: 1; color: #141519; background: #fcfcfd; }
.plan-error { flex: 0 0 auto; margin: 0; padding: 12px 20px; font-size: 12px; line-height: 1.6; }
.plan-error { color: var(--error); }
.plan-error .plan-button { margin-left: 12px; }
.plan-skeleton td { height: 72px; }
.plan-skeleton span { display: block; height: 12px; max-width: 120px; border-radius: 4px; background: #f0f0f2; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.spinning { animation: plan-spin 1s linear infinite; }
@keyframes plan-spin { to { transform: rotate(360deg); } }
@media (max-width: 680px) {
  .planning-filters { padding: 12px 16px; }
  .planning-actions { width: 100%; flex-wrap: wrap; justify-content: flex-end; }
  .planning-count { flex: 1 0 calc(100% - 40px); }
  .planning-tabs { max-width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .plan-toast-enter-active, .plan-toast-leave-active { transition: none; }
  .plan-toast-enter-from, .plan-toast-leave-to { opacity: 1; transform: translateX(-50%); }
}
</style>
