<script setup lang='ts'>
import { computed, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import brandMark from '../assets/brand-mark.svg'
import { ApiError } from '../api/client'
import { loginWithPassword, registerWithPassword } from '../auth/session'

const route = useRoute()
const router = useRouter()
const isRegister = ref(false)
const account = ref('')
const password = ref('')
const confirmPassword = ref('')
const showPassword = ref(false)
const showConfirmPassword = ref(false)
const isSubmitting = ref(false)
const notice = ref('')
const isError = ref(false)
const passwordMinLength = Number(import.meta.env.VITE_AUTH_PASSWORD_MIN_LENGTH || 6)

const passwordAutocomplete = computed(() =>
  isRegister.value ? 'new-password' : 'current-password',
)

if (route.query.auth === 'unavailable') {
  isError.value = true
  notice.value = '无法连接认证服务，请确认后端服务已启动。'
}

function setMode(register: boolean) {
  isRegister.value = register
  password.value = ''
  confirmPassword.value = ''
  showPassword.value = false
  showConfirmPassword.value = false
  notice.value = ''
  isError.value = false
}

function clearNotice() {
  notice.value = ''
  isError.value = false
}

function getSafeRedirect(): string {
  const redirect = route.query.redirect
  return typeof redirect === 'string' && redirect.startsWith('/') && !redirect.startsWith('//')
    ? redirect
    : '/'
}

async function submitCredentials() {
  clearNotice()
  if (isRegister.value && password.value !== confirmPassword.value) {
    isError.value = true
    notice.value = '两次输入的密码不一致。'
    return
  }

  isSubmitting.value = true
  try {
    if (isRegister.value) {
      await registerWithPassword(account.value.trim(), password.value)
    } else {
      await loginWithPassword(account.value.trim(), password.value)
    }
    await router.replace(getSafeRedirect())
  } catch (error) {
    isError.value = true
    notice.value = error instanceof ApiError
      ? error.message
      : '无法连接认证服务，请稍后重试。'
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <main class='auth-page'>
    <header class='auth-header'>
      <RouterLink to='/' class='auth-brand' aria-label='返回威思服饰运营中心'>
        <img :src='brandMark' alt='' />
        <span class='auth-brand-copy'>
          <strong>威思服饰</strong>
          <span>AI经营系统</span>
        </span>
      </RouterLink>
    </header>

    <section class='auth-stage' aria-labelledby='auth-title'>
      <div class='auth-card'>
        <div class='auth-heading'>
          <h1 id='auth-title'>{{ isRegister ? '创建账户' : '登录' }}</h1>
        </div>

        <div class='auth-mode' aria-label='账户操作'>
          <button
            type='button'
            :aria-pressed='!isRegister'
            :class='{ "auth-mode-active": !isRegister }'
            @click='setMode(false)'
          >
            登录
          </button>
          <button
            type='button'
            :aria-pressed='isRegister'
            :class='{ "auth-mode-active": isRegister }'
            @click='setMode(true)'
          >
            注册
          </button>
        </div>

        <form class='auth-form' @submit.prevent='submitCredentials'>
          <label for='auth-account'>账号</label>
          <input
            id='auth-account'
            v-model='account'
            name='username'
            type='text'
            autocomplete='username'
            autocapitalize='none'
            spellcheck='false'
            placeholder='请输入账号'
            minlength='3'
            maxlength='32'
            required
            @input='clearNotice'
          />

          <label for='auth-password'>密码</label>
          <div class='password-field'>
            <input
              id='auth-password'
              v-model='password'
              name='password'
              :type='showPassword ? "text" : "password"'
              :autocomplete='passwordAutocomplete'
              :placeholder='isRegister ? `至少 ${passwordMinLength} 位` : "请输入密码"'
              :minlength='isRegister ? passwordMinLength : undefined'
              maxlength='128'
              required
              @input='clearNotice'
            />
            <button
              type='button'
              :aria-label='showPassword ? "隐藏密码" : "显示密码"'
              @click='showPassword = !showPassword'
            >
              <svg
                class='password-visibility-icon'
                viewBox='0 0 24 24'
                aria-hidden='true'
                focusable='false'
                fill='none'
                stroke='currentColor'
                stroke-width='2'
                stroke-linecap='round'
                stroke-linejoin='round'
              >
                <g v-if='!showPassword'>
                  <path d='m2.42012 12.7132c-.13618-.2157-.20428-.3235-.2424-.4898-.02863-.1249-.02863-.3219 0-.4468.03812-.1663.10622-.2741.2424-.4898 1.12541-1.78196 4.47528-6.2868 9.58028-6.2868s8.4549 4.50484 9.5803 6.2868c.1362.2157.2043.3235.2424.4898.0286.1249.0286.3219 0 .4468-.0381.1663-.1062.2741-.2424.4898-1.1254 1.782-4.4753 6.2868-9.5803 6.2868s-8.45487-4.5048-9.58028-6.2868z' />
                  <path d='m12.0004 15c1.6569 0 3-1.3431 3-3s-1.3431-3-3-3-3 1.3431-3 3 1.3431 3 3 3z' />
                </g>
                <path
                  v-else
                  d='m10.7429 5.09232c.4065-.06009.8257-.09232 1.2575-.09232 5.105 0 8.4549 4.50484 9.5803 6.2868.1362.2157.2043.3235.2424.4899.0287.1249.0286.322 0 .4469-.0382.1663-.1067.2749-.2439.492-.2999.4745-.757 1.1415-1.3627 1.8649m-13.49218-7.86546c-2.16207 1.46666-3.62987 3.50436-4.30321 4.57026-.13683.2166-.20524.3249-.24337.4912-.02864.1249-.02865.3219-.00003.4469.03812.1663.10622.2741.24242.4898 1.12541 1.782 4.47528 6.2868 9.58027 6.2868 2.0584 0 3.8315-.7324 5.2884-1.7234m-14.28838-14.2766 17.99998 18m-11.1213-11.12132c-.5429.54292-.87868 1.29292-.87868 2.12132 0 1.6569 1.34318 3 2.99998 3 .8284 0 1.5784-.3358 2.1213-.8787'
                />
              </svg>
            </button>
          </div>

          <template v-if='isRegister'>
            <label for='auth-confirm-password'>确认密码</label>
            <div class='password-field'>
              <input
                id='auth-confirm-password'
                v-model='confirmPassword'
                name='confirm-password'
                :type='showConfirmPassword ? "text" : "password"'
                autocomplete='new-password'
                placeholder='请再次输入密码'
                :minlength='passwordMinLength'
                maxlength='128'
                required
                @input='clearNotice'
              />
              <button
                type='button'
                :aria-label='showConfirmPassword ? "隐藏确认密码" : "显示确认密码"'
                @click='showConfirmPassword = !showConfirmPassword'
              >
                <svg
                  class='password-visibility-icon'
                  viewBox='0 0 24 24'
                  aria-hidden='true'
                  focusable='false'
                  fill='none'
                  stroke='currentColor'
                  stroke-width='2'
                  stroke-linecap='round'
                  stroke-linejoin='round'
                >
                  <g v-if='!showConfirmPassword'>
                    <path d='m2.42012 12.7132c-.13618-.2157-.20428-.3235-.2424-.4898-.02863-.1249-.02863-.3219 0-.4468.03812-.1663.10622-.2741.2424-.4898 1.12541-1.78196 4.47528-6.2868 9.58028-6.2868s8.4549 4.50484 9.5803 6.2868c.1362.2157.2043.3235.2424.4898.0286.1249.0286.3219 0 .4468-.0381.1663-.1062.2741-.2424.4898-1.1254 1.782-4.4753 6.2868-9.5803 6.2868s-8.45487-4.5048-9.58028-6.2868z' />
                    <path d='m12.0004 15c1.6569 0 3-1.3431 3-3s-1.3431-3-3-3-3 1.3431-3 3 1.3431 3 3 3z' />
                  </g>
                  <path
                    v-else
                    d='m10.7429 5.09232c.4065-.06009.8257-.09232 1.2575-.09232 5.105 0 8.4549 4.50484 9.5803 6.2868.1362.2157.2043.3235.2424.4899.0287.1249.0286.322 0 .4469-.0382.1663-.1067.2749-.2439.492-.2999.4745-.757 1.1415-1.3627 1.8649m-13.49218-7.86546c-2.16207 1.46666-3.62987 3.50436-4.30321 4.57026-.13683.2166-.20524.3249-.24337.4912-.02864.1249-.02865.3219-.00003.4469.03812.1663.10622.2741.24242.4898 1.12541 1.782 4.47528 6.2868 9.58027 6.2868 2.0584 0 3.8315-.7324 5.2884-1.7234m-14.28838-14.2766 17.99998 18m-11.1213-11.12132c-.5429.54292-.87868 1.29292-.87868 2.12132 0 1.6569 1.34318 3 2.99998 3 .8284 0 1.5784-.3358 2.1213-.8787'
                  />
                </svg>
              </button>
            </div>
          </template>

          <button class='auth-submit' type='submit' :disabled='isSubmitting'>
            {{ isSubmitting ? '正在提交…' : isRegister ? '注册' : '登录' }}
          </button>
        </form>

        <p v-if='notice' class='auth-notice' :class='{ "auth-notice-error": isError }' role='status' aria-live='polite'>
          {{ notice }}
        </p>

        <div class='auth-divider' aria-hidden='true'>
          <span>或使用飞书登录</span>
        </div>

        <button class='feishu-button' type='button' disabled title='后续接入'>
          使用飞书登录
        </button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.auth-page {
  display: grid;
  min-height: 100vh;
  grid-template-rows: 72px minmax(0, 1fr);
  background: var(--background);
}

.auth-header {
  display: flex;
  align-items: center;
  padding: 0 36px;
  background: var(--surface);
  border-bottom: 1px solid var(--divider);
}

.auth-brand {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

.auth-brand img {
  display: block;
  width: 40px;
  height: 40px;
  object-fit: contain;
}

.auth-brand-copy {
  display: grid;
  gap: 3px;
}

.auth-brand-copy strong {
  font-size: 14px;
  font-weight: 650;
}

.auth-brand-copy > span {
  color: var(--on-surface-muted);
  font-size: 11px;
}

.auth-stage {
  display: grid;
  place-items: center;
  padding: 40px 20px 64px;
}

.auth-card {
  width: min(100%, 420px);
  padding: 32px;
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 22px;
  box-shadow: 0 16px 36px rgb(20 21 25 / 8%);
}

.auth-heading {
  margin-bottom: 24px;
}

.auth-heading h1 {
  margin: 0;
  color: var(--on-surface);
  font-size: 24px;
  font-weight: 650;
  line-height: 1.3;
}

.auth-mode {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: 20px;
  padding: 4px;
  background: var(--surface-alt);
  border-radius: 999px;
}

.auth-mode button {
  min-height: 38px;
  color: var(--on-surface-muted);
  background: transparent;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  font-size: 13px;
  transition: color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
}

.auth-mode button.auth-mode-active {
  color: var(--on-surface);
  background: var(--surface);
  box-shadow: 0 1px 3px rgb(28 35 31 / 12%);
  font-weight: 600;
}

.feishu-button,
.auth-submit {
  width: 100%;
  min-height: 46px;
  border-radius: 999px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  transition: background-color 140ms ease, border-color 140ms ease, transform 140ms ease;
}

.feishu-button {
  color: var(--on-surface);
  background: var(--surface);
  border: 1px solid var(--divider);
}

.feishu-button:hover {
  background: var(--surface-alt);
  border-color: #c5cec8;
}

.feishu-button:disabled {
  color: var(--on-surface-muted);
  background: var(--surface-alt);
  border-color: var(--divider-subtle);
  cursor: not-allowed;
}

.feishu-button:disabled:hover {
  background: var(--surface-alt);
  border-color: var(--divider-subtle);
  transform: none;
}

.auth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 20px 0;
  color: var(--on-surface-subtle);
  font-size: 11px;
  white-space: nowrap;
}

.auth-divider::before,
.auth-divider::after {
  height: 1px;
  flex: 1;
  background: var(--divider-subtle);
  content: '';
}

.auth-form {
  display: grid;
  gap: 9px;
}

.auth-form label {
  margin-top: 4px;
  color: var(--on-surface);
  font-size: 12px;
  font-weight: 600;
}

.auth-form input {
  width: 100%;
  min-width: 0;
  height: 46px;
  padding: 0 14px;
  color: var(--on-surface);
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 10px;
  font: inherit;
  font-size: 13px;
  outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.auth-form input::placeholder {
  color: var(--on-surface-subtle);
}

.auth-form input:focus {
  border-color: var(--secondary);
  box-shadow: 0 0 0 3px rgb(34 112 47 / 14%);
}

.password-field {
  display: flex;
  min-width: 0;
  align-items: center;
  border: 1px solid var(--divider);
  border-radius: 10px;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.password-field:has(input:autofill),
.password-field:has(input:-webkit-autofill) {
  background-color: #e8f0fe;
}

.password-field:focus-within {
  border-color: var(--secondary);
  box-shadow: 0 0 0 3px rgb(34 112 47 / 14%);
}

.password-field input {
  border: 0;
  box-shadow: none;
}

.password-field input:focus {
  box-shadow: none;
}

.password-field button {
  display: grid;
  width: 36px;
  height: 36px;
  flex: 0 0 auto;
  place-items: center;
  margin-right: 4px;
  padding: 0;
  color: var(--on-surface-muted);
  background: transparent;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}

.password-visibility-icon {
  display: block;
  width: 20px;
  height: 20px;
}

.password-field button:hover {
  color: var(--on-surface);
  background: var(--surface-alt);
}

.auth-submit {
  margin-top: 12px;
  color: var(--on-secondary);
  background: var(--secondary);
  border: 1px solid var(--secondary);
}

.auth-submit:hover {
  background: var(--secondary-variant);
  border-color: var(--secondary-variant);
}

.auth-submit:disabled {
  opacity: 0.72;
  cursor: progress;
}

.auth-submit:active,
.feishu-button:active {
  transform: translateY(1px);
}

.auth-notice {
  margin: 14px 0 0;
  padding: 10px 12px;
  color: var(--on-surface-muted);
  background: var(--surface-alt);
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
}

.auth-notice-error {
  color: var(--on-error-soft);
  background: var(--error-soft);
}

@media (max-width: 560px) {
  .auth-page {
    grid-template-rows: 64px minmax(0, 1fr);
  }

  .auth-header {
    padding: 0 18px;
  }

  .auth-stage {
    align-items: start;
    padding: 28px 16px 40px;
  }

  .auth-card {
    padding: 24px 20px;
    border-radius: 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .auth-mode button,
  .feishu-button,
  .auth-submit,
  .auth-form input,
  .password-field {
    transition: none;
  }
}
</style>
