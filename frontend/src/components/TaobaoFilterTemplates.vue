<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Check, Save, Trash2 } from '@lucide/vue'
import AppFilterDropdown from './AppFilterDropdown.vue'
import { currentUser } from '../auth/session'
import { getFilterTemplates, saveFilterTemplate, removeFilterTemplate, type FilterTemplate } from '../api/filter-templates'
import { readTaobaoGalleryState, type TaobaoGalleryState } from '../utils/taobao-gallery'

const props = defineProps<{ state: TaobaoGalleryState }>()
const emit = defineEmits<{ apply: [state: TaobaoGalleryState] }>()
const templates = ref<FilterTemplate[]>([])
const name = ref('')
const nameInput = ref<HTMLInputElement | null>(null)
const error = ref('')
const storageReady = ref(false)
const loading = ref(false), saving = ref(false)
let requestVersion = 0, disposed = false
const activeId = ref('')
const snapshot = computed(() => copyState(props.state))
const selected = computed(() => {
  const matches = templates.value.filter(item => JSON.stringify(item.state) === JSON.stringify(snapshot.value))
  return matches.find(item => item.id === activeId.value) ?? matches[0]
})

function copyState(state: unknown) {
  return readTaobaoGalleryState({ gallery: JSON.stringify(state) })
}
function storageKey() {
  return currentUser.value?.id ? `operations:taobao-filter-templates:${currentUser.value.id}` : null
}
function receiveTemplates(items: FilterTemplate[]) {
  templates.value = items.map(item => ({ ...item, state: copyState(item.state) }))
}
async function loadTemplates() {
  if (loading.value || saving.value) return
  storageReady.value = false
  const key = storageKey()
  if (!key) { error.value = '请登录后使用筛选模板。'; return }
  const owner = currentUser.value!.id, version = ++requestVersion
  const current = () => !disposed && currentUser.value?.id === owner && requestVersion === version
  loading.value = true
  error.value = ''
  try {
    const remote = await getFilterTemplates()
    if (!current()) return
    receiveTemplates(remote.templates)
    let raw: string | null = null
    try { raw = localStorage.getItem(key) } catch { /* Server templates work without browser storage. */ }
    const data: unknown = raw ? JSON.parse(raw) : { version: 1, templates: [] }
    if (!data || typeof data !== 'object' || !('version' in data) || data.version !== 1 || !('templates' in data) || !Array.isArray(data.templates)) throw new Error('Invalid template storage')
    const ids = new Set<string>()
    const loaded: FilterTemplate[] = []
    for (const item of data.templates) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id || ids.has(item.id)
        || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 40
        || !item.state || typeof item.state !== 'object' || Array.isArray(item.state)) throw new Error('Invalid filter template')
      ids.add(item.id)
      loaded.push({ id: item.id, name: item.name.trim(), state: copyState(item.state) })
    }
    for (const item of loaded) {
      if (!current()) return
      const result = await saveFilterTemplate(item, true)
      if (!current()) return
      receiveTemplates(result.templates)
    }
    if (raw && current()) {
      // Remove the old copy only after every template has been acknowledged by the server.
      if (localStorage.getItem(key) !== raw) throw new Error('本地旧模板发生变化，请重试同步。')
      localStorage.removeItem(key)
    }
    if (!current()) return
    storageReady.value = true
    error.value = ''
  } catch (reason) {
    if (current()) error.value = `模板读取或旧数据同步失败，请重试。${reason instanceof Error ? reason.message : ''}`
  } finally { if (current()) loading.value = false }
}
async function saveTemplate() {
  if (!storageReady.value || loading.value || saving.value) return
  const label = name.value.trim()
  if (!label) { error.value = '请输入模板名称。'; return }
  if (templates.value.some(item => item.name === label)) { error.value = '该名称已存在，请换一个名称。'; return }
  const item = { id: crypto.randomUUID(), name: label, state: copyState(snapshot.value) }
  const owner = currentUser.value?.id
  nameInput.value?.focus()
  saving.value = true; error.value = ''
  try {
    const result = await saveFilterTemplate(item)
    if (disposed || currentUser.value?.id !== owner) return
    receiveTemplates(result.templates); activeId.value = item.id; name.value = ''
  } catch (reason) {
    if (!disposed && currentUser.value?.id === owner) error.value = reason instanceof Error ? reason.message : '模板保存失败，请重试。'
  } finally { if (!disposed && currentUser.value?.id === owner) saving.value = false }
}
function applyTemplate(item: FilterTemplate, close: (restoreFocus?: boolean) => void) {
  activeId.value = item.id
  emit('apply', copyState(item.state))
  close(true)
}
async function deleteTemplate(id: string) {
  if (!storageReady.value || loading.value || saving.value) return
  const owner = currentUser.value?.id
  nameInput.value?.focus()
  saving.value = true; error.value = ''
  try {
    const result = await removeFilterTemplate(id)
    if (disposed || currentUser.value?.id !== owner) return
    receiveTemplates(result.templates)
    if (activeId.value === id) activeId.value = ''
  } catch (reason) {
    if (!disposed && currentUser.value?.id === owner) error.value = reason instanceof Error ? reason.message : '模板删除失败，请重试。'
  } finally { if (!disposed && currentUser.value?.id === owner) saving.value = false }
}
function openTemplates() {
  void loadTemplates()
  if (!name.value) {
    let index = 1
    while (templates.value.some(item => item.name === `模板 ${index}`)) index += 1
    name.value = `模板 ${index}`
  }
}
async function retryTemplates() {
  nameInput.value?.focus()
  await loadTemplates()
  await nextTick()
  nameInput.value?.focus()
}
watch(() => currentUser.value?.id, () => {
  requestVersion += 1
  loading.value = false; saving.value = false; storageReady.value = false
  templates.value = []; activeId.value = ''; name.value = ''; error.value = ''
  void loadTemplates()
}, { immediate: true })
onBeforeUnmount(() => { disposed = true; requestVersion += 1 })
</script>

<template>
  <AppFilterDropdown class='template-dropdown' :label='selected?.name ?? "筛选模板"' aria-label='筛选模板'
    panel-label='筛选模板' :width='320' align='start' @open='openTemplates'>
    <template #trigger><span class='template-trigger-label' :title='selected?.name'>{{ selected?.name ?? '筛选模板' }}</span></template>
    <template #default='{ close }'>
      <div class='template-content'>
        <form class='template-save' aria-label='保存当前筛选为模板' @submit.prevent='saveTemplate'>
          <input ref='nameInput' v-model='name' type='text' maxlength='40' aria-label='模板名称' placeholder='模板名称' autocomplete='off' :readonly='saving' />
          <button type='submit' :disabled='!storageReady || loading || saving'><Save :size='14' aria-hidden='true' />{{ saving ? '正在保存' : '保存当前筛选' }}</button>
        </form>
        <p v-if='error' class='template-error' role='alert'>{{ error }}<button v-if='!storageReady' type='button' @click='retryTemplates'>重试</button></p>
        <p v-if='loading' class='template-empty' role='status'>正在同步筛选模板…</p>
        <ul v-if='templates.length' class='template-list' aria-label='已保存的筛选模板'>
          <li v-for='item in templates' :key='item.id'>
            <button class='template-apply' type='button' :disabled='loading || saving' :aria-pressed='selected?.id === item.id' :title='item.name' @click='applyTemplate(item, close)'>
              <span>{{ item.name }}</span><Check v-if='selected?.id === item.id' :size='14' aria-hidden='true' />
            </button>
            <button class='template-delete' type='button' :aria-label='`删除模板 ${item.name}`' :title='`删除模板 ${item.name}`' :disabled='!storageReady || loading || saving' @click='deleteTemplate(item.id)'><Trash2 :size='14' aria-hidden='true' /></button>
          </li>
        </ul>
        <p v-else-if='storageReady' class='template-empty'>暂无筛选模板</p>
      </div>
    </template>
  </AppFilterDropdown>
</template>

<style scoped>
.template-dropdown { flex: 0 0 auto; min-width: 0; max-width: 150px; min-height: 28px; padding-inline: 9px; font-size: 10px; }
.template-trigger-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.template-content { display: grid; gap: 8px; }
.template-save { display: flex; align-items: center; gap: 8px; }
.template-save input { width: 0; min-width: 0; flex: 1; height: 32px; padding: 0 8px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 6px; font: inherit; font-size: 12px; }
.template-save button { display: inline-flex; min-height: 32px; align-items: center; justify-content: center; gap: 6px; padding: 0 8px; color: var(--on-primary); background: var(--primary); border: 0; border-radius: 6px; font: inherit; font-size: 11.5px; white-space: nowrap; }
.template-save button:disabled { opacity: .5; cursor: not-allowed; }
.template-list { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
.template-list li { display: flex; min-width: 0; align-items: center; gap: 4px; }
.template-apply { display: flex; min-width: 0; min-height: 32px; flex: 1; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; color: var(--on-surface); background: transparent; border: 0; border-radius: 6px; font: inherit; font-size: 12px; text-align: left; }
.template-apply span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.template-apply svg { flex-shrink: 0; }
.template-apply:hover { background: var(--surface-alt); }
.template-apply[aria-pressed='true'] { color: var(--primary); background: var(--secondary-soft); }
.template-delete { display: inline-flex; width: 32px; height: 32px; flex: 0 0 32px; align-items: center; justify-content: center; padding: 0; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 6px; }
.template-delete:hover:not(:disabled) { color: var(--error); background: var(--surface-alt); }
.template-empty, .template-error { margin: 0; padding: 8px; font-size: 12px; line-height: 1.6; }
.template-empty { color: var(--on-surface-muted); text-align: center; }
.template-error { color: var(--error); overflow-wrap: anywhere; }
.template-error button { margin-left: 8px; padding: 0; color: inherit; background: transparent; border: 0; text-decoration: underline; }
.template-content :focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
</style>
