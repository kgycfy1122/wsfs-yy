<script setup lang='ts'>
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { RefreshCw, Trash2 } from '@lucide/vue'

const props = withDefaults(defineProps<{
  open: boolean
  title: string
  description: string
  confirmLabel?: string
  busy?: boolean
  error?: string
}>(), { confirmLabel: '确认删除', busy: false, error: '' })
const emit = defineEmits<{ confirm: []; cancel: []; closed: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const cancelButton = ref<HTMLButtonElement | null>(null)
const phase = ref<'closed' | 'entering' | 'visible' | 'closing'>('closed')
const content = ref({ title: props.title, description: props.description, error: props.error })
let motionFrame = 0, closeTimer: ReturnType<typeof setTimeout> | undefined
const titleId = `confirm-title-${useId()}`
const descriptionId = `confirm-description-${useId()}`

function cancel() { if (props.open && !props.busy) emit('cancel') }
function confirm() { if (props.open && !props.busy) emit('confirm') }
function clearMotion() { cancelAnimationFrame(motionFrame); clearTimeout(closeTimer) }
function finishClose() {
  if (props.open || !dialog.value?.open) return
  clearMotion()
  dialog.value.close()
  phase.value = 'closed'
  emit('closed')
}
function finishTransition(event: TransitionEvent) {
  if (event.target === dialog.value && event.propertyName === 'opacity' && phase.value === 'closing') finishClose()
}
function trapFocus(event: KeyboardEvent) {
  if (event.key !== 'Tab' || !dialog.value) return
  const buttons = [...dialog.value.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  const first = buttons[0], last = buttons.at(-1)
  if (!first || !last) { event.preventDefault(); return }
  if (event.shiftKey && (document.activeElement === first || !dialog.value.contains(document.activeElement))) {
    event.preventDefault(); last.focus()
  } else if (!event.shiftKey && (document.activeElement === last || !dialog.value.contains(document.activeElement))) {
    event.preventDefault(); first.focus()
  }
}
function dismissBackdrop(event: MouseEvent) {
  if (event.target !== dialog.value || !dialog.value) return
  const bounds = dialog.value.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) cancel()
}
watch([() => props.open, () => props.title, () => props.description, () => props.error], () => {
  if (props.open) content.value = { title: props.title, description: props.description, error: props.error }
}, { immediate: true })
watch(() => props.open, async open => {
  clearMotion()
  await nextTick()
  if (!dialog.value || props.open !== open) return
  if (open) {
    if (!dialog.value.open) {
      phase.value = 'entering'
      await nextTick()
      if (!props.open || !dialog.value) return
      dialog.value.showModal()
      motionFrame = requestAnimationFrame(() => {
        motionFrame = requestAnimationFrame(() => { if (props.open) phase.value = 'visible' })
      })
    } else phase.value = 'visible'
    cancelButton.value?.focus({ preventScroll: true })
  } else if (dialog.value.open) {
    phase.value = 'closing'
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finishClose()
    else closeTimer = setTimeout(finishClose, 240)
  }
}, { immediate: true, flush: 'post' })
onBeforeUnmount(() => { clearMotion(); dialog.value?.close() })
</script>

<template>
  <Teleport to='body'>
    <dialog ref='dialog' class='app-confirm-dialog' :class='{ "is-visible": phase === "visible", "is-closing": phase === "closing" }' role='alertdialog' aria-modal='true' :aria-labelledby='titleId' :aria-describedby='descriptionId' :aria-busy='props.busy' @cancel.prevent='cancel' @click='dismissBackdrop' @keydown='trapFocus' @transitionend='finishTransition'>
      <header class='confirm-heading'>
        <span class='confirm-icon'><Trash2 :size='19' aria-hidden='true' /></span>
        <h2 :id='titleId'>{{ content.title }}</h2>
      </header>
      <p :id='descriptionId' class='confirm-description'>{{ content.description }}</p>
      <p v-if='content.error' class='confirm-error' role='alert'>{{ content.error }}</p>
      <footer class='confirm-actions'>
        <button ref='cancelButton' type='button' class='confirm-button' :disabled='props.busy' autofocus @click='cancel'>取消</button>
        <button type='button' class='confirm-button confirm-delete' :disabled='props.busy' @click='confirm'><RefreshCw v-if='props.busy' :size='14' class='confirm-spinning' aria-hidden='true' />{{ props.busy ? '删除中…' : props.confirmLabel }}</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.app-confirm-dialog { position: fixed; inset: 0; box-sizing: border-box; width: min(400px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); margin: auto; padding: 20px; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--divider, #dedee2); border-radius: 18px; color: #141519; background: #fcfcfd; box-shadow: 0 16px 48px #14151924; }
.app-confirm-dialog { opacity: 0; transform: translateY(10px) scale(.98); transition: opacity 240ms ease-out, transform 240ms ease-out; }
.app-confirm-dialog::backdrop { background: #141519; opacity: 0; transition: opacity 240ms ease-out; }
.app-confirm-dialog.is-visible { opacity: 1; transform: translateY(0) scale(1); }
.app-confirm-dialog.is-visible::backdrop { opacity: .32; }
.app-confirm-dialog.is-closing { opacity: 0; transform: translateY(4px) scale(.99); transition-duration: 180ms; pointer-events: none; }
.app-confirm-dialog.is-closing::backdrop { opacity: 0; transition-duration: 180ms; }
.confirm-heading { display: flex; align-items: center; gap: 12px; }
.confirm-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 36px; height: 36px; border: 1px solid var(--divider, #dedee2); border-radius: 12px; color: #6f7078; background: #f7f7f9; }
.confirm-heading h2 { margin: 0; font-size: 19px; line-height: 1.4; font-weight: 600; }
.confirm-description { margin: 12px 0 24px; color: #6f7078; font-size: 13.5px; line-height: 1.7; overflow-wrap: anywhere; }
.confirm-error { margin: -12px 0 16px; color: var(--error); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
.confirm-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 32px; padding: 0 14px; border: 1px solid var(--divider, #dedee2); border-radius: 18px; color: #3b3c42; background: #fcfcfd; font: inherit; font-size: 12px; cursor: pointer; }
.confirm-button:hover:not(:disabled) { background: #f0f0f2; }
.confirm-delete { border-color: var(--error); color: #fff; background: var(--error); }
.confirm-delete:hover:not(:disabled) { filter: brightness(.92); background: var(--error); }
.confirm-button:disabled { opacity: .55; cursor: default; }
.confirm-button:focus-visible { outline: 2px solid #2f9e4b; outline-offset: 2px; }
.confirm-spinning { animation: confirm-spin 1s linear infinite; }
@keyframes confirm-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .confirm-spinning { animation: none; }
  .app-confirm-dialog, .app-confirm-dialog::backdrop { transition: none; }
  .app-confirm-dialog { transform: none; }
  .app-confirm-dialog[open] { opacity: 1; }
  .app-confirm-dialog[open]::backdrop { opacity: .32; }
}
</style>
