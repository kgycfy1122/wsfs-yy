<script setup lang='ts'>
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { KeyRound, Pencil, Plus, RefreshCw, Save, Search, X } from '@lucide/vue'
import AppSelect from '../components/AppSelect.vue'
import UserAvatar from '../components/UserAvatar.vue'
import { currentUser } from '../auth/session'
import { ApiError } from '../api/client'
import { createUser, fetchUsers, roleName, roleOptions, saveUser, type ManagedUser } from '../api/users'

const users = ref<ManagedUser[]>([])
const loading = ref(true), saving = ref(false)
const loadError = ref(''), saveError = ref(''), notice = ref('')
const search = ref(''), role = ref(''), status = ref('')
const editing = ref<ManagedUser | null>(null)
const creating = ref(false), username = ref('')
const editorOpen = computed(() => creating.value || editing.value !== null)
const editor = ref<HTMLElement | null>(null)
const minimumPasswordLength = ref(6)
const passwordOpen = ref(false), password = ref(''), passwordConfirmation = ref('')
const form = reactive({ displayName: '', position: '', department: '', phone: '', email: '', role: 'operator', isActive: true })
const isSuper = computed(() => currentUser.value?.role === 'super_admin')
const isOwn = computed(() => editing.value?.id === currentUser.value?.id)
const canChangePassword = computed(() => creating.value || isSuper.value || isOwn.value || editing.value?.role === 'operator')
const canChangeStatus = computed(() => creating.value || (!isOwn.value && (isSuper.value || editing.value?.role === 'operator')))
const roleFilterOptions = [{ value: '', label: '全部角色' }, ...roleOptions]
const statusOptions = [{ value: '', label: '全部状态' }, { value: 'active', label: '正常' }, { value: 'inactive', label: '已停用' }]
const filteredUsers = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return users.value.filter((user) => (!role.value || user.role === role.value)
    && (!status.value || user.isActive === (status.value === 'active'))
    && (!query || [user.username, user.displayName, user.position, user.department, user.phone, user.email].some((value) => value?.toLocaleLowerCase().includes(query))))
})

async function load() {
  if (saving.value) return
  loading.value = true; loadError.value = ''
  try {
    const result = await fetchUsers()
    users.value = result.users; minimumPasswordLength.value = result.passwordMinLength
  } catch (error) { loadError.value = error instanceof ApiError ? error.message : '读取用户失败，请重试。' }
  finally { loading.value = false }
}

async function edit(user: ManagedUser) {
  if (saving.value) return
  creating.value = false
  editing.value = user
  Object.assign(form, { displayName: user.displayName ?? '', position: user.position ?? '', department: user.department ?? '',
    phone: user.phone ?? '', email: user.email ?? '', role: user.role, isActive: user.isActive })
  saveError.value = ''; notice.value = ''; passwordOpen.value = false; password.value = ''; passwordConfirmation.value = ''
  await nextTick()
  editor.value?.scrollIntoView({ block: 'start', behavior: 'instant' })
  editor.value?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
}

async function startCreate() {
  if (saving.value) return
  editing.value = null; creating.value = true; username.value = ''
  Object.assign(form, { displayName: '', position: '', department: '', phone: '', email: '', role: 'operator', isActive: true })
  saveError.value = ''; notice.value = ''; passwordOpen.value = true; password.value = ''; passwordConfirmation.value = ''
  await nextTick()
  editor.value?.scrollIntoView({ block: 'start', behavior: 'instant' })
  editor.value?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
}

function closeEditor() {
  if (saving.value) return
  editing.value = null; creating.value = false; password.value = ''; passwordConfirmation.value = ''; saveError.value = ''
}

async function save() {
  if (!editorOpen.value || saving.value) return
  saveError.value = ''
  if (passwordOpen.value && (!password.value || password.value !== passwordConfirmation.value)) {
    saveError.value = password.value ? '两次输入的密码不一致。' : '请输入新密码。'; return
  }
  saving.value = true; notice.value = ''
  const target = editing.value, isCreating = creating.value
  const payload: Record<string, string | boolean> = { displayName: form.displayName, position: form.position,
    department: form.department, phone: form.phone, email: form.email }
  if (isSuper.value && (isCreating || !isOwn.value)) payload.role = form.role
  if (canChangeStatus.value) payload.isActive = form.isActive
  if (passwordOpen.value) payload.password = password.value
  if (isCreating) payload.username = username.value
  try {
    const { user } = isCreating ? await createUser(payload) : await saveUser(target!.id, payload)
    users.value = isCreating ? [user, ...users.value] : users.value.map((entry) => entry.id === user.id ? user : entry)
    if (user.id === currentUser.value?.id) currentUser.value = user
    notice.value = isCreating ? `${user.username}已创建。` : `${user.displayName || user.username}的资料已保存${passwordOpen.value ? '，密码已修改' : ''}。`
    editing.value = null; creating.value = false; password.value = ''; passwordConfirmation.value = ''
  } catch (error) { saveError.value = error instanceof ApiError ? error.message : '保存失败，请重试。' }
  finally { saving.value = false }
}

function dateLabel(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

onMounted(load)
</script>

<template>
  <section class='users-view' aria-label='用户管理'>
    <div class='users-toolbar'>
      <div class='users-search'>
        <Search :size='15' aria-hidden='true' />
        <input v-model='search' type='search' aria-label='查找用户' placeholder='搜索用户、职位或部门' />
      </div>
      <AppSelect v-model='role' :options='roleFilterOptions' aria-label='筛选角色' />
      <AppSelect v-model='status' :options='statusOptions' aria-label='筛选状态' />
      <span class='users-count'>{{ filteredUsers.length }} 位用户</span>
      <button class='users-icon' type='button' title='刷新用户' aria-label='刷新用户' :disabled='loading || saving' @click='load'>
        <RefreshCw :size='16' :class='{ spinning: loading }' />
      </button>
      <button class='users-button primary' type='button' :disabled='loading || saving || !!loadError' @click='startCreate'><Plus :size='15' />创建用户</button>
    </div>
    <p v-if='notice' class='users-notice' role='status'>{{ notice }}</p>
    <div v-if='loadError' class='users-error' role='alert'>{{ loadError }}<button class='users-button' type='button' @click='load'>重试</button></div>

    <div class='users-layout' :class='{ "is-editing": editorOpen }'>
      <div class='users-table-wrap' :aria-busy='loading'>
        <table class='users-table'>
          <thead><tr><th scope='col'>用户</th><th scope='col'>职位 / 部门</th><th scope='col'>联系方式</th><th scope='col'>角色</th><th scope='col'>状态</th><th scope='col'><span class='users-sr-only'>操作</span></th></tr></thead>
          <tbody v-if='loading && !users.length' aria-label='正在读取用户'>
            <tr v-for='index in 4' :key='index' class='users-skeleton'><td v-for='column in 6' :key='column'><span></span></td></tr>
          </tbody>
          <tbody v-else>
            <tr v-for='user in filteredUsers' :key='user.id' :class='{ "is-selected": editing?.id === user.id }'>
              <td class='users-identity'>
                <UserAvatar :initials='(user.displayName || user.username).slice(0, 2).toUpperCase()' />
                <div><strong>{{ user.displayName || user.username }}</strong><span>{{ user.username }}<small v-if='currentUser?.id === user.id'>本人</small></span></div>
              </td>
              <td data-label='职位 / 部门'><strong>{{ user.position || '-' }}</strong><span>{{ user.department || '-' }}</span></td>
              <td class='users-contact' data-label='联系方式'><strong>{{ user.phone || '-' }}</strong><span>{{ user.email || '-' }}</span></td>
              <td data-label='角色'>{{ roleName(user.role) }}</td>
              <td data-label='状态'><span class='users-status' :class='{ inactive: !user.isActive }'><i aria-hidden='true'></i>{{ user.isActive ? '正常' : '已停用' }}</span></td>
              <td class='users-row-action'><button class='users-icon' type='button' :title='`编辑${user.username}`' :aria-label='`编辑${user.username}`' :disabled='saving' @click='edit(user)'><Pencil :size='15' /></button></td>
            </tr>
            <tr v-if='!filteredUsers.length && !loadError'><td colspan='6' class='users-empty'>{{ search || role || status ? '没有匹配用户，请调整搜索或筛选。' : '暂无用户。' }}</td></tr>
          </tbody>
        </table>
      </div>

      <form v-if='editorOpen' ref='editor' class='user-editor' :aria-label='creating ? "创建用户资料" : "编辑用户资料"' @submit.prevent='save'>
        <header class='user-editor-heading'><div><h2>{{ creating ? '创建用户' : '编辑用户' }}</h2><p v-if='editing'>{{ editing.username }}</p></div><button class='users-icon' type='button' aria-label='关闭编辑' title='关闭编辑' :disabled='saving' @click='closeEditor'><X :size='18' /></button></header>
        <fieldset :disabled='saving' class='user-editor-fields'>
          <label v-if='creating'>账号<input v-model='username' type='text' minlength='3' maxlength='32' pattern='[a-zA-Z0-9][a-zA-Z0-9._\-]{2,31}' autocomplete='off' autocapitalize='none' spellcheck='false' required /></label>
          <label>姓名<input v-model='form.displayName' type='text' maxlength='80' autocomplete='off' /></label>
          <label>职位<input v-model='form.position' type='text' maxlength='80' autocomplete='off' /></label>
          <label>部门<input v-model='form.department' type='text' maxlength='80' autocomplete='off' /></label>
          <label>手机号<input v-model='form.phone' type='tel' maxlength='32' autocomplete='off' /></label>
          <label>邮箱<input v-model='form.email' type='email' maxlength='254' autocomplete='off' /></label>
          <div class='user-editor-field'><span id='user-role-label'>账号角色</span><AppSelect v-model='form.role' :options='roleOptions' :disabled='!isSuper || isOwn || saving' aria-labelledby='user-role-label' size='medium' /></div>
          <label v-if='canChangeStatus' class='user-active-choice'><input v-model='form.isActive' type='checkbox' />账号启用</label>
          <div v-if='canChangePassword' class='user-password'>
            <button v-if='!creating' class='users-button' type='button' :aria-expanded='passwordOpen' @click='passwordOpen = !passwordOpen; password = ""; passwordConfirmation = ""'><KeyRound :size='15' />修改密码</button>
            <template v-if='passwordOpen'>
              <label>{{ creating ? '初始密码' : '新密码' }}<input v-model='password' type='password' :minlength='minimumPasswordLength' maxlength='128' autocomplete='new-password' required /></label>
              <label>{{ creating ? '确认初始密码' : '确认新密码' }}<input v-model='passwordConfirmation' type='password' :minlength='minimumPasswordLength' maxlength='128' autocomplete='new-password' required /></label>
            </template>
          </div>
        </fieldset>
        <dl v-if='editing' class='user-timestamps'><div><dt>创建时间</dt><dd>{{ dateLabel(editing.createdAt) }}</dd></div><div><dt>更新时间</dt><dd>{{ dateLabel(editing.updatedAt) }}</dd></div></dl>
        <p v-if='saveError' class='users-error' role='alert'>{{ saveError }}</p>
        <div class='user-editor-actions'><button class='users-button' type='button' :disabled='saving' @click='closeEditor'>取消</button><button class='users-button primary' type='submit' :disabled='saving'><Save :size='15' />{{ saving ? '保存中...' : creating ? '创建' : '保存' }}</button></div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.users-view { min-width: 0; color: var(--on-surface); background: var(--surface); border-radius: 18px; overflow: clip; }
.users-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 16px 20px; border-bottom: 1px solid var(--divider-subtle); }
.users-search { display: flex; align-items: center; gap: 8px; flex: 1 1 220px; min-width: 0; max-width: 340px; height: 34px; padding: 0 12px; border: 1px solid var(--divider); border-radius: 18px; color: var(--on-surface-muted); }
.users-search input { width: 100%; min-width: 0; border: 0; outline: none; background: transparent; color: var(--on-surface); font: inherit; font-size: 12px; }
.users-search:focus-within { border-color: var(--primary); }
.users-count { margin-left: auto; color: var(--on-surface-muted); font-size: 12px; white-space: nowrap; }
.users-icon { display: inline-flex; width: 34px; height: 34px; flex: 0 0 34px; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 8px; color: var(--on-surface-muted); background: transparent; cursor: pointer; }
.users-icon:hover { color: var(--primary); background: var(--secondary-soft); }
.users-icon:focus-visible, .users-button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
button:disabled { opacity: .5; cursor: default; }
.users-layout { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.users-layout.is-editing { grid-template-columns: minmax(0, 1fr) 340px; }
.users-table-wrap { min-width: 0; overflow-x: auto; }
.users-table { width: 100%; border-collapse: collapse; table-layout: fixed; text-align: left; font-size: 12px; }
.users-table th { height: 44px; color: var(--on-surface-muted); font-size: 11.5px; font-weight: 500; }
.users-table th, .users-table td { padding: 12px 16px; border-bottom: 1px solid var(--divider-subtle); overflow-wrap: anywhere; vertical-align: middle; }
.users-table th:first-child { width: 24%; }
.users-table th:nth-child(2) { width: 20%; }
.users-table th:nth-child(3) { width: 25%; }
.users-table th:nth-child(4) { width: 15%; }
.users-table th:nth-child(5) { width: 11%; }
.users-table th:last-child { width: 52px; }
.users-table td { height: 76px; }
.users-table tr:last-child td { border-bottom: 0; }
.users-table tr.is-selected { background: var(--secondary-soft); }
.users-table td strong, .users-table td > span:not(.users-status):not(.user-avatar) { display: block; }
.users-table td strong { font-weight: 550; }
.users-table td > span:not(.users-status):not(.user-avatar), .users-identity > div > span { margin-top: 5px; color: var(--on-surface-muted); font-size: 11.5px; }
.users-identity > div { min-width: 0; }
.users-identity { position: relative; padding-left: 64px !important; }
.users-identity :deep(.user-avatar) { display: grid; place-items: center; position: absolute; top: 50%; left: 16px; width: 36px; height: 36px; margin: 0; transform: translateY(-50%); font-size: 11px; line-height: 1; letter-spacing: 0; }
.users-identity small { display: inline-block; margin-left: 6px; font-size: 10px; color: var(--on-surface-subtle); }
.users-status { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; white-space: nowrap; }
.users-status i { width: 6px; height: 6px; border-radius: 50%; background: var(--primary); }
.users-status.inactive { color: var(--on-surface-muted); }
.users-status.inactive i { background: var(--on-surface-subtle); }
.users-row-action { text-align: right; }
.users-row-action .users-icon { width: 32px; height: 32px; }
.users-empty { text-align: center; color: var(--on-surface-muted); padding: 40px 20px !important; }
.users-notice, .users-error { margin: 0; padding: 12px 20px; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.users-notice { color: var(--primary); border-bottom: 1px solid var(--divider-subtle); }
.users-error { color: var(--error); }
.users-error .users-button { margin-left: 12px; }
.users-skeleton span { display: block; height: 14px; max-width: 120px; border-radius: 4px; background: var(--surface-alt); }
.user-editor { min-width: 0; padding: 20px; border-left: 1px solid var(--divider); background: #f7f7f9; }
.user-editor-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.user-editor h2 { margin: 0; font-size: 16.5px; font-weight: 600; }
.user-editor-heading p { margin: 5px 0 0; color: var(--on-surface-muted); font-size: 12px; overflow-wrap: anywhere; }
.user-editor-fields { display: grid; min-width: 0; gap: 16px; margin: 20px 0 0; padding: 0; border: 0; }
.user-editor-fields > label:not(.user-active-choice), .user-editor-field, .user-password > label { display: grid; gap: 8px; min-width: 0; font-size: 12px; font-weight: 550; }
.user-editor-fields input:not([type='checkbox']) { width: 100%; min-width: 0; height: 34px; padding: 0 12px; border: 1px solid var(--divider); border-radius: 8px; outline: none; background: var(--surface); color: var(--on-surface); font: inherit; font-size: 12px; }
.user-editor-fields input:focus { border-color: var(--primary); }
.user-active-choice { display: flex; gap: 8px; align-items: center; font-size: 12px; }
.user-active-choice input { width: 16px; height: 16px; accent-color: var(--primary); }
.user-password { display: grid; gap: 16px; border-top: 1px solid var(--divider); padding-top: 16px; }
.user-password > button { justify-self: start; }
.users-button { display: inline-flex; height: 32px; align-items: center; justify-content: center; gap: 8px; padding: 0 14px; border: 1px solid var(--divider); border-radius: 16px; background: var(--surface); color: var(--on-surface); font-size: 12px; cursor: pointer; }
.users-button.primary { background: var(--primary); color: white; border-color: var(--primary); }
.user-editor-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--divider); }
.user-editor > .users-error { padding: 0 0 16px; }
.user-timestamps { display: grid; gap: 8px; margin: 20px 0; color: var(--on-surface-muted); font-size: 11.5px; }
.user-timestamps > div { display: flex; justify-content: space-between; gap: 8px; }
.user-timestamps dd { margin: 0; text-align: right; }
.users-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.spinning { animation: users-spin 1s linear infinite; }
@keyframes users-spin { to { transform: rotate(360deg); } }
@media (max-width: 1280px) {
  .users-layout.is-editing { grid-template-columns: minmax(0, 1fr); }
  .user-editor { grid-row: 1; border-left: 0; border-bottom: 1px solid var(--divider); }
  .user-editor-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .user-password { grid-column: 1 / -1; }
}
@media (max-width: 680px) {
  .users-toolbar { padding: 16px; }
  .users-search { flex-basis: calc(100% - 44px); max-width: none; order: -2; }
  .users-toolbar > .users-icon { order: -1; }
  .users-count { font-size: 11.5px; }
  .users-table thead { display: none; }
  .users-table, .users-table tbody { display: block; }
  .users-table tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px 12px; padding: 16px; border-bottom: 1px solid var(--divider); }
  .users-table td { height: auto; padding: 0; border: 0; }
  .users-table .users-identity { grid-column: 1; padding-left: 48px !important; min-height: 40px; }
  .users-identity :deep(.user-avatar) { left: 0; }
  .users-row-action { grid-row: 1; grid-column: 2; justify-self: end; }
  .users-table td[data-label]::before { display: block; content: attr(data-label); margin-bottom: 6px; color: var(--on-surface-muted); font-size: 11.5px; }
  .users-table .users-empty { grid-column: 1 / -1; }
  .user-editor { padding: 16px; }
  .user-editor-fields { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) { .spinning { animation: none; } }
</style>
