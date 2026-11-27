<script setup lang='ts'>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { CSSProperties } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { logoutCurrentUser } from '../auth/session'
import UserAvatar from './UserAvatar.vue'

const props = defineProps<{
  initials: string
  username: string
  role: string
}>()

const isOpen = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLDivElement | null>(null)
const panelStyle = ref<CSSProperties>({ visibility: 'hidden' })
const panelId = 'sidebar-account-card'
const router = useRouter()
const logoutPending = ref(false)
const logoutError = ref('')

function positionPanel() {
  const anchor = trigger.value
  const popover = panel.value
  if (!anchor || !popover) return

  const anchorRect = anchor.getBoundingClientRect()
  const panelRect = popover.getBoundingClientRect()
  const gutter = 12
  const gap = 8
  const wideLayout = window.innerWidth > 680
  let left = wideLayout ? anchorRect.right + gap : anchorRect.right - panelRect.width
  if (wideLayout && left + panelRect.width > window.innerWidth - gutter) {
    left = anchorRect.left - panelRect.width - gap
  }
  left = Math.min(Math.max(left, gutter), window.innerWidth - panelRect.width - gutter)

  let top = wideLayout
    ? anchorRect.bottom - panelRect.height
    : anchorRect.top - panelRect.height - gap
  if (!wideLayout && top < gutter) top = anchorRect.bottom + gap
  top = Math.min(
    Math.max(top, gutter),
    Math.max(gutter, window.innerHeight - panelRect.height - gutter),
  )

  panelStyle.value = {
    left: `${left}px`,
    top: `${top}px`,
    visibility: 'visible',
  }
}

async function toggleMenu() {
  if (isOpen.value) {
    isOpen.value = false
    return
  }

  panelStyle.value = { visibility: 'hidden' }
  isOpen.value = true
  await nextTick()
  positionPanel()
}

function closeMenu(restoreFocus = false) {
  isOpen.value = false
  if (restoreFocus) void nextTick(() => trigger.value?.focus())
}

async function handleLogout() {
  if (logoutPending.value) return
  logoutPending.value = true
  logoutError.value = ''
  try {
    await logoutCurrentUser()
    closeMenu()
    await router.replace({ name: 'login' })
  } catch {
    logoutError.value = '退出失败，请重试。'
  } finally {
    logoutPending.value = false
  }
}

function handleOutsidePointer(event: PointerEvent) {
  const target = event.target
  if (!(target instanceof Node)) return
  if (trigger.value?.contains(target) || panel.value?.contains(target)) return
  closeMenu()
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !isOpen.value) return
  event.preventDefault()
  closeMenu(true)
}

function updatePosition() {
  if (isOpen.value) positionPanel()
}

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointer)
  document.addEventListener('keydown', handleKeydown)
  window.addEventListener('resize', updatePosition)
  window.addEventListener('scroll', updatePosition, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleOutsidePointer)
  document.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('resize', updatePosition)
  window.removeEventListener('scroll', updatePosition, true)
})
</script>

<template>
  <div class='sidebar-user'>
    <button
      ref='trigger'
      class='account-trigger'
      type='button'
      :aria-expanded='isOpen'
      :aria-controls='panelId'
      @click='toggleMenu'
    >
      <UserAvatar :initials='props.initials' />
      <span class='sidebar-user-copy'>
        <strong>{{ props.username }}</strong>
        <span>{{ props.role }}</span>
      </span>
      <span class='account-chevron' aria-hidden='true'></span>
    </button>

    <Teleport to='body'>
      <div
        v-if='isOpen'
        :id='panelId'
        ref='panel'
        class='account-popover'
        :style='panelStyle'
      >
        <nav class='account-popover-actions' aria-label='账户操作'>
          <RouterLink to='/profile' class='account-popover-link' @click='closeMenu'>
            <svg viewBox='0 0 24 24' aria-hidden='true' fill='none'>
              <path d='m20 21c0-1.3956 0-2.0933-.1722-2.6611-.3878-1.2784-1.3883-2.2789-2.6667-2.6667-.5678-.1722-1.2655-.1722-2.6611-.1722h-5c-1.39556 0-2.09335 0-2.66114.1722-1.27841.3878-2.27882 1.3883-2.66662 2.6667-.17224.5678-.17224 1.2655-.17224 2.6611m12.5-13.5c0 2.48528-2.0147 4.5-4.5 4.5-2.48528 0-4.5-2.01472-4.5-4.5s2.01472-4.5 4.5-4.5c2.4853 0 4.5 2.01472 4.5 4.5z' stroke='currentColor' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.7' />
            </svg>
            <span>个人详情</span>
          </RouterLink>
          <RouterLink to='/settings' class='account-popover-link' @click='closeMenu'>
            <svg viewBox='0 0 24 24' aria-hidden='true' fill='none'>
              <g stroke='currentColor' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.7'>
                <path d='m12 15c1.6569 0 3-1.3431 3-3s-1.3431-3-3-3-3 1.3431-3 3 1.3431 3 3 3z' />
                <path d='m18.7273 14.7273c-.121.2742-.1571.5783-.1037.8732.0535.2949.1941.5671.4037.7813l.0545.0546c.1691.1688.3032.3693.3947.5901.0915.2207.1386.4573.1386.6962 0 .239-.0471.4756-.1386.6963s-.2256.4212-.3947.5901c-.1688.169-.3694.3031-.5901.3946s-.4573.1386-.6962.1386c-.239 0-.4756-.0471-.6963-.1386s-.4212-.2256-.5901-.3946l-.0546-.0546c-.2142-.2095-.4863-.3501-.7812-.4036s-.5991-.0174-.8733.1036c-.2689.1153-.4982.3066-.6597.5505s-.2482.5297-.2494.8223v.1545c0 .4822-.1915.9447-.5325 1.2857-.341.3409-.8035.5325-1.2857.5325s-.9446-.1916-1.2856-.5325c-.341-.341-.5326-.8035-.5326-1.2857v-.0818c-.007-.3009-.1044-.5927-.27949-.8375-.1751-.2449-.4198-.4313-.70228-.5352-.2742-.121-.57836-.1571-.87326-.1037-.29491.0535-.56703.1941-.78129.4037l-.05454.0545c-.16886.1691-.36939.3032-.59011.3947-.22073.0915-.45732.1386-.69626.1386-.23893 0-.47553-.0471-.69625-.1386-.22073-.0915-.42125-.2256-.59011-.3947-.16905-.1688-.30316-.3694-.39465-.5901-.0915-.2207-.1386-.4573-.1386-.6962 0-.239.0471-.4756.1386-.6963.09149-.2207.2256-.4212.39465-.5901l.05454-.0546c.20958-.2142.35017-.4863.40365-.7812.05347-.2949.01737-.5991-.10365-.8733-.11523-.2689-.30658-.4982-.55048-.6597s-.52971-.2482-.82224-.2494h-.15455c-.48221 0-.94467-.1915-1.28565-.5325-.34097-.341-.53253-.8035-.53253-1.2857s.19156-.9446.53253-1.2856c.34098-.341.80344-.5326 1.28565-.5326h.08182c.3009-.007.59273-.1044.83754-.27949.24482-.1751.43129-.4198.53519-.70228.12101-.2742.15711-.57836.10364-.87326-.05347-.29491-.19406-.56703-.40364-.78129l-.05455-.05454c-.16905-.16886-.30315-.36939-.39465-.59011-.0915-.22073-.1386-.45732-.1386-.69626 0-.23893.0471-.47553.1386-.69625.0915-.22073.2256-.42125.39465-.59011.16886-.16905.36939-.30316.59011-.39465.22072-.0915.45732-.1386.69626-.1386.23893 0 .47553.0471.69625.1386.22072.09149.42125.2256.59011.39465l.05454.05454c.21426.20958.48638.35017.78129.40365.2949.05347.59906.01737.87326-.10365h.07273c.26888-.11523.4982-.30658.65972-.55048.16155-.2439.24825-.52971.24935-.82224v-.15455c0-.48221.1916-.94467.5326-1.28565.3409-.34097.8034-.53253 1.2856-.53253s.9447.19156 1.2856.53253c.341.34098.5326.80344.5326 1.28565v.08182c.0011.29253.0878.57834.2494.82224.1615.2439.3908.43525.6597.55049.2742.12101.5783.15711.8732.10364s.5671-.19406.7813-.40364l.0546-.05455c.1688-.16905.3693-.30315.5901-.39465.2207-.0915.4573-.1386.6962-.1386.239 0 .4756.0471.6963.1386s.4212.2256.5901.39465c.169.16886.3031.36939.3946.59011s.1386.45732.1386.69626c0 .23893-.0471.47553-.1386.69625s-.2256.42125-.3946.59011l-.0546.05454c-.2095.21426-.3501.48638-.4036.78129-.0535.2949-.0174.59906.1036.87326v.07273c.1153.26888.3066.4982.5505.65972.2439.16155.5297.24825.8223.24935h.1545c.4822 0 .9447.1916 1.2857.5326.3409.3409.5325.8034.5325 1.2856s-.1916.9447-.5325 1.2856c-.341.341-.8035.5326-1.2857.5326h-.0818c-.2925.0011-.5783.0878-.8222.2494-.2439.1615-.4353.3908-.5505.6597z' />
              </g>
            </svg>
            <span>系统设置</span>
          </RouterLink>
        </nav>
        <div class='account-popover-divider account-popover-divider-bottom' aria-hidden='true'></div>
        <div class='account-section-label'>当前账号</div>
        <div class='account-current-row'>
          <UserAvatar :initials='props.initials' />
          <div class='account-popover-copy'>
            <strong>{{ props.username }}</strong>
            <span>{{ props.role }}</span>
          </div>
          <span class='account-current-indicator' aria-label='当前账号'></span>
        </div>
        <div class='account-popover-divider account-popover-divider-bottom' aria-hidden='true'></div>
        <button
          class='account-popover-link account-logout-link'
          type='button'
          :disabled='logoutPending'
          @click='handleLogout'
        >
          <svg viewBox='0 0 24 24' aria-hidden='true' fill='none'>
            <path d='M16 17L21 12M21 12L16 7M21 12H9M12 17C12 17.93 12 18.395 11.8978 18.7765C11.6204 19.8117 10.8117 20.6204 9.77646 20.8978C9.39496 21 8.92997 21 8 21H7.5C6.10218 21 5.40326 21 4.85195 20.7716C4.11687 20.4672 3.53284 19.8831 3.22836 19.1481C3 18.5967 3 17.8978 3 16.5V7.5C3 6.10217 3 5.40326 3.22836 4.85195C3.53284 4.11687 4.11687 3.53284 4.85195 3.22836C5.40326 3 6.10218 3 7.5 3H8C8.92997 3 9.39496 3 9.77646 3.10222C10.8117 3.37962 11.6204 4.18827 11.8978 5.22354C12 5.60504 12 6.07003 12 7' stroke='currentColor' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round' />
          </svg>
          <span>{{ logoutPending ? '正在退出…' : '退出登录' }}</span>
        </button>
        <p v-if='logoutError' class='account-logout-error' role='alert'>{{ logoutError }}</p>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.account-trigger {
  display: grid;
  width: 100%;
  min-width: 0;
  grid-template-columns: 40px minmax(0, 1fr) 14px;
  align-items: center;
  gap: 12px;
  padding: 8px;
  color: var(--on-surface);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 12px;
  text-align: left;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.account-trigger:hover,
.account-trigger[aria-expanded='true'] {
  background: var(--surface);
  border-color: var(--divider);
}

.sidebar-user-copy {
  display: grid;
  min-width: 0;
  gap: 4px;
  white-space: nowrap;
}

.sidebar-user-copy strong,
.account-popover-copy strong {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
}

.sidebar-user-copy > span,
.account-popover-copy > span {
  color: var(--on-surface-muted);
  font-size: 11px;
}

.account-chevron {
  width: 7px;
  height: 7px;
  justify-self: center;
  border-right: 1.5px solid var(--on-surface-muted);
  border-bottom: 1.5px solid var(--on-surface-muted);
  transform: translateY(-2px) rotate(45deg);
  transition: transform 140ms ease;
}

.account-trigger[aria-expanded='true'] .account-chevron {
  transform: translateY(2px) rotate(225deg);
}

.account-popover {
  position: fixed;
  z-index: 30;
  width: min(240px, calc(100vw - 24px));
  padding: 6px;
  color: var(--on-surface);
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 12px;
  box-shadow: 0 12px 32px rgb(28 33 30 / 16%), 0 2px 6px rgb(28 33 30 / 8%);
  animation: account-popover-in 120ms cubic-bezier(0.2, 0, 0, 1) both;
}

.account-popover-actions {
  display: grid;
  gap: 2px;
}

.account-popover-copy {
  display: grid;
  min-width: 0;
  gap: 4px;
}

.account-popover-divider {
  height: 1px;
  margin: 2px 0 6px;
  background: var(--divider-subtle);
}

.account-popover-divider-bottom {
  margin: 6px 0 2px;
}

.account-section-label {
  padding: 4px 8px 6px;
  color: var(--on-surface-muted);
  font-size: 10px;
  font-weight: 500;
}

.account-current-row {
  display: flex;
  min-width: 0;
  min-height: 48px;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  background: var(--surface-alt);
  border-radius: 8px;
}

.account-current-row :deep(.user-avatar) {
  width: 32px;
  height: 32px;
  flex-basis: 32px;
  border-radius: 50%;
  box-shadow: none;
  font-size: 10px;
}

.account-current-indicator {
  width: 9px;
  height: 9px;
  flex: 0 0 9px;
  margin-left: auto;
  background: var(--secondary);
  border: 2px solid var(--surface);
  border-radius: 50%;
}

.account-popover-link {
  display: flex;
  min-height: 40px;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: 13px;
  transition: background-color 120ms ease;
}

.account-popover-link svg {
  width: 16px;
  height: 16px;
  flex: 0 0 16px;
  color: var(--on-surface-muted);
}

.account-popover-link:hover,
.account-popover-link.router-link-active {
  background: var(--surface-alt);
}

.account-logout-link {
  width: 100%;
  color: var(--on-surface-muted);
  background: transparent;
  border: 0;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.account-logout-link:hover {
  color: var(--on-surface);
}

.account-logout-link:hover svg {
  color: var(--on-surface);
}

.account-logout-link:disabled {
  cursor: progress;
}

.account-logout-error {
  margin: 4px 8px 6px;
  color: var(--error);
  font-size: 11px;
}

@keyframes account-popover-in {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.98);
  }

  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .account-trigger,
  .account-chevron,
  .account-popover-link {
    transition: none;
  }

  .account-popover {
    animation: none;
  }
}
</style>
