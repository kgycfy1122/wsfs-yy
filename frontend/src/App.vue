<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import brandMark from './assets/brand-mark.svg'
import UserAccountMenu from './components/UserAccountMenu.vue'
import { currentUser } from './auth/session'
import { ApiError, apiRequest } from './api/client'

type SearchConversation = {
  question: string
  answer: string
  agentName: string
  source: string
  answeredAt: string
}

const route = useRoute()
const router = useRouter()
const isAuthLayout = computed(() => route.meta.layout === 'auth')
const searchQuery = ref('')
const searchFocused = ref(false)
const searchPinnedOpen = ref(false)
const searchWrap = ref<HTMLElement | null>(null)
const aiAnswer = ref('')
const aiAgentName = ref('')
const aiSource = ref('')
const aiAnsweredAt = ref('')
const answeredQuestion = ref('')
const aiError = ref('')
const isAskingAI = ref(false)
const recentModulePaths = ref<string[]>([])
const recentConversations = ref<SearchConversation[]>([])
const recentQuestions = computed(() => recentConversations.value.map(({ question }) => question))
const formattedAiAnsweredAt = computed(() => {
  const date = new Date(aiAnsweredAt.value)
  if (!aiAnsweredAt.value || Number.isNaN(date.getTime())) return '时间未知'
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
})
const sidebarVisible = ref(true)
const primaryNavigation = ref<HTMLElement | null>(null)
const activeIndicatorReady = ref(false)
let navResizeObserver: ResizeObserver | null = null
let indicatorFrame = 0
let assistantRequestId = 0

const canManageUsers = computed(() => currentUser.value?.role === 'admin' || currentUser.value?.role === 'super_admin')
const navigationGroups = computed(() => [
  { label: '工作台', items: [{ label: '运营中心', path: '/' }] },
  {
    label: '经营管理',
    items: [
      { label: '业务模块', path: '/business' },
      { label: '数据管理', path: '/data' },
    ],
  },
  { label: '系统', items: [{ label: '系统设置', path: '/settings' }, ...(canManageUsers.value ? [{ label: '用户管理', path: '/users' }] : [])] },
])

const searchableItems = computed(() => [
  ...navigationGroups.value.flatMap((group) =>
    group.items.map((item) => ({ ...item, group: group.label })),
  ),
  { label: '淘宝运营看板', path: '/taobao', group: '运营中心场景' },
  { label: '库存监控', path: '/inventory', group: '运营中心场景' },
  { label: '企业规划', path: '/enterprise-planning', group: '运营中心场景' },
  { label: '下单看板', path: '/inventory/orders', group: '库存监控场景' },
])

const currentGroup = computed(
  () =>
    (typeof route.meta.group === 'string' ? route.meta.group : undefined) ??
    navigationGroups.value.find((group) => group.items.some((item) => item.path === route.path))?.label ??
    '',
)
const currentPageTitle = computed(() =>
  typeof route.meta.title === 'string' ? route.meta.title : '运营中心',
)
const pageDateLabel = (() => {
  const now = new Date()
  const date = `${now.getFullYear()}年${String(now.getMonth() + 1).padStart(2, '0')}月${String(now.getDate()).padStart(2, '0')}日`
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(now)
  return `${date} · ${weekday}`
})()
const accountUsername = computed(() => currentUser.value?.username ?? '用户')
const accountInitials = computed(() => currentUser.value?.username.slice(0, 2).toUpperCase() ?? 'U')
const accountRole = computed(() => {
  if (currentUser.value?.role === 'super_admin') return '超级管理员'
  if (currentUser.value?.role === 'admin') return '管理员'
  return '运营人员'
})
const searchResults = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  if (!query) return []
  return searchableItems.value.filter((item) =>
    `${item.label}${item.group}`.toLowerCase().includes(query),
  )
})
const quickAccessItems = computed(() => {
  const recentItems = recentModulePaths.value
    .map((path) => searchableItems.value.find((item) => item.path === path))
    .filter((item): item is (typeof searchableItems.value)[number] => Boolean(item))
  return recentItems.length > 0 ? recentItems : searchableItems.value
})
const quickAccessHeading = computed(() =>
  recentModulePaths.value.length > 0 ? '近期访问' : '直达',
)

function searchHistoryStorageKey() {
  const userId = currentUser.value?.id
  return userId ? `operations:search-recents:${userId}` : null
}

function loadSearchHistory() {
  assistantRequestId += 1
  recentModulePaths.value = []
  recentConversations.value = []
  aiAnswer.value = ''
  aiAgentName.value = ''
  aiSource.value = ''
  aiAnsweredAt.value = ''
  answeredQuestion.value = ''
  aiError.value = ''
  isAskingAI.value = false
  const key = searchHistoryStorageKey()
  if (!key || typeof window === 'undefined') return

  try {
    const stored = JSON.parse(window.localStorage.getItem(key) ?? '{}') as {
      modules?: unknown
      questions?: unknown
      conversations?: unknown
    }
    const validPaths = Array.isArray(stored.modules)
      ? stored.modules.filter(
          (path): path is string =>
            typeof path === 'string' && searchableItems.value.some((item) => item.path === path),
        )
      : []
    recentModulePaths.value = [...new Set(validPaths)].slice(0, 5)

    const seenQuestions = new Set<string>()
    const savedConversations = Array.isArray(stored.conversations) ? stored.conversations : []
    recentConversations.value = savedConversations.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const conversation = item as Partial<SearchConversation>
      const question = typeof conversation.question === 'string' ? conversation.question.trim() : ''
      const answer = typeof conversation.answer === 'string' ? conversation.answer : ''
      const agentName = typeof conversation.agentName === 'string' ? conversation.agentName : ''
      const source = typeof conversation.source === 'string' && conversation.source.trim()
        ? conversation.source.trim()
        : 'AI分析'
      const answeredAt = typeof conversation.answeredAt === 'string' ? conversation.answeredAt : ''
      const normalized = question.toLocaleLowerCase()
      if (!question || question.length > 2000 || !answer || seenQuestions.has(normalized)) return []
      seenQuestions.add(normalized)
      return [{ question, answer, agentName, source, answeredAt }]
    }).slice(0, 3)
  } catch {
    recentModulePaths.value = []
    recentConversations.value = []
  }
}

function saveSearchHistory() {
  const key = searchHistoryStorageKey()
  if (!key || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      key,
      JSON.stringify({
        modules: recentModulePaths.value,
        questions: recentQuestions.value,
        conversations: recentConversations.value,
      }),
    )
  } catch {
    // Search history is optional when browser storage is unavailable.
  }
}

function recordModule(path: string) {
  if (!searchableItems.value.some((item) => item.path === path)) return
  recentModulePaths.value = [path, ...recentModulePaths.value.filter((item) => item !== path)].slice(0, 5)
  saveSearchHistory()
}

function recordConversation(
  question: string,
  answer: string,
  agentName: string,
  source: string,
  answeredAt: string,
) {
  const normalized = question.trim()
  if (!normalized || !answer.trim()) return
  recentConversations.value = [
    { question: normalized, answer, agentName, source, answeredAt },
    ...recentConversations.value.filter(
      (item) => item.question.toLocaleLowerCase() !== normalized.toLocaleLowerCase(),
    ),
  ].slice(0, 3)
  saveSearchHistory()
}

watch(() => currentUser.value?.id, loadSearchHistory, { immediate: true })

watch(searchQuery, (query) => {
  if (!query.trim()) return

  assistantRequestId += 1
  const savedConversation = recentConversations.value.find(
    (item) => item.question.toLocaleLowerCase() === query.trim().toLocaleLowerCase(),
  )
  if (savedConversation?.answer) {
    aiAnswer.value = savedConversation.answer
    aiAgentName.value = savedConversation.agentName
    aiSource.value = savedConversation.source
    aiAnsweredAt.value = savedConversation.answeredAt
    answeredQuestion.value = savedConversation.question
    aiError.value = ''
    isAskingAI.value = false
    return
  }

  if (
    aiAnswer.value &&
    query.trim().toLocaleLowerCase() === answeredQuestion.value.toLocaleLowerCase()
  ) {
    return
  }

  aiAnswer.value = ''
  aiAgentName.value = ''
  aiSource.value = ''
  aiAnsweredAt.value = ''
  answeredQuestion.value = ''
  aiError.value = ''
  isAskingAI.value = false
})

function clearSearch() {
  assistantRequestId += 1
  searchQuery.value = ''
  searchFocused.value = false
  searchPinnedOpen.value = false
  aiAnswer.value = ''
  aiAgentName.value = ''
  aiSource.value = ''
  aiAnsweredAt.value = ''
  answeredQuestion.value = ''
  aiError.value = ''
  isAskingAI.value = false
}

async function clearSearchInput() {
  searchQuery.value = ''
  searchFocused.value = true
  searchPinnedOpen.value = false
  await nextTick()
  searchWrap.value?.querySelector<HTMLInputElement>('.search-input')?.focus()
}

function closeSearchPanel() {
  searchQuery.value = ''
  searchFocused.value = false
  searchPinnedOpen.value = false
}

function selectModule(path: string) {
  recordModule(path)
  clearSearch()
}

function handleSearchFocusOut(event: FocusEvent) {
  const container = event.currentTarget
  const nextTarget = event.relatedTarget
  if (container instanceof HTMLElement && nextTarget instanceof Node && container.contains(nextTarget)) {
    return
  }
  if (isAskingAI.value) {
    searchPinnedOpen.value = true
    return
  }
  closeSearchPanel()
}

function toggleSidebar() {
  sidebarVisible.value = !sidebarVisible.value
}

function updateActiveIndicator() {
  cancelAnimationFrame(indicatorFrame)
  indicatorFrame = requestAnimationFrame(() => {
    const navigation = primaryNavigation.value
    const activeLink = navigation?.querySelector<HTMLElement>('.nav-link-active')
    if (!navigation) return
    if (!activeLink) {
      activeIndicatorReady.value = false
      return
    }

    const navigationRect = navigation.getBoundingClientRect()
    const linkRect = activeLink.getBoundingClientRect()
    navigation.style.setProperty('--active-indicator-x', `${linkRect.left - navigationRect.left + navigation.scrollLeft}px`)
    navigation.style.setProperty('--active-indicator-y', `${linkRect.top - navigationRect.top + navigation.scrollTop}px`)
    navigation.style.setProperty('--active-indicator-width', `${linkRect.width}px`)
    navigation.style.setProperty('--active-indicator-height', `${linkRect.height}px`)

    if (!activeIndicatorReady.value) {
      requestAnimationFrame(() => {
        activeIndicatorReady.value = true
      })
    }
  })
}

function openFirstSearchResult() {
  const firstResult = searchResults.value[0]
  if (!firstResult) return
  recordModule(firstResult.path)
  void router.push(firstResult.path)
  clearSearch()
}

function handleSearchEnter(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey) {
    void askAssistant()
    return
  }
  if (searchResults.value.length > 0) {
    openFirstSearchResult()
    return
  }
  void askAssistant()
}

async function askRecentQuestion(question: string) {
  const savedConversation = recentConversations.value.find(
    (item) => item.question.toLocaleLowerCase() === question.trim().toLocaleLowerCase(),
  )
  searchQuery.value = question
  searchFocused.value = true
  searchPinnedOpen.value = true
  if (savedConversation?.answer) {
    assistantRequestId += 1
    aiAnswer.value = savedConversation.answer
    aiAgentName.value = savedConversation.agentName
    aiSource.value = savedConversation.source
    aiAnsweredAt.value = savedConversation.answeredAt
    answeredQuestion.value = savedConversation.question
    aiError.value = ''
    isAskingAI.value = false
    return
  }
  await nextTick()
  void askAssistant(question)
}

async function askAssistant(questionText = searchQuery.value) {
  const question = questionText.trim()
  if (!question || isAskingAI.value) return

  searchFocused.value = true
  searchPinnedOpen.value = true
  const requestId = ++assistantRequestId
  isAskingAI.value = true
  aiAnswer.value = ''
  aiAgentName.value = ''
  aiSource.value = ''
  aiAnsweredAt.value = ''
  answeredQuestion.value = ''
  aiError.value = ''
  try {
    const result = await apiRequest<{
      answer: string
      agentName: string
      source: string
      answeredAt: string
    }>('assistant/query', {
      method: 'POST',
      body: JSON.stringify({ question }),
    })
    if (requestId !== assistantRequestId) return
    aiAnswer.value = result.answer
    aiAgentName.value = result.agentName
    aiSource.value = result.source
    aiAnsweredAt.value = result.answeredAt
    answeredQuestion.value = question
    recordConversation(question, result.answer, result.agentName, result.source, result.answeredAt)
  } catch (error) {
    if (requestId !== assistantRequestId) return
    aiError.value = error instanceof ApiError ? error.message : 'AI 查询失败，请稍后重试。'
  } finally {
    if (requestId === assistantRequestId) {
      isAskingAI.value = false
      requestAnimationFrame(() => {
        if (searchWrap.value && !searchWrap.value.contains(document.activeElement)) {
          closeSearchPanel()
        }
      })
    }
  }
}

watch(() => route.path, updateActiveIndicator, { flush: 'post' })

onMounted(() => {
  const navigation = primaryNavigation.value
  updateActiveIndicator()
  if (!navigation) return

  if (typeof ResizeObserver !== 'undefined') {
    navResizeObserver = new ResizeObserver(updateActiveIndicator)
    navResizeObserver.observe(navigation)
  }
  navigation.addEventListener('scroll', updateActiveIndicator)
  window.addEventListener('resize', updateActiveIndicator)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(indicatorFrame)
  navResizeObserver?.disconnect()
  primaryNavigation.value?.removeEventListener('scroll', updateActiveIndicator)
  window.removeEventListener('resize', updateActiveIndicator)
})
</script>

<template>
  <RouterView v-if='isAuthLayout' />
  <div v-else class='app-shell' :class='{ "sidebar-is-hidden": !sidebarVisible, "planning-layout": route.name === "enterprise-planning" }'>
    <header class='site-header'>
      <div class='site-header-start'>
        <button
          class='sidebar-toggle'
          type='button'
          :aria-label='sidebarVisible ? "收起侧边栏" : "展开侧边栏"'
          :aria-expanded='sidebarVisible'
          aria-controls='primary-navigation'
          @click='toggleSidebar'
        >
          <span class='sidebar-toggle-glyph' aria-hidden='true'><i></i><i></i><i></i></span>
        </button>
        <div class='page-identity'>
          <p class='page-context-date'>{{ pageDateLabel }}</p>
          <h1 class='page-title'>{{ currentPageTitle }}</h1>
        </div>
      </div>

      <div
        ref='searchWrap'
        class='search-wrap'
        @focusin='searchFocused = true'
        @focusout='handleSearchFocusOut'
      >
        <span class='search-icon' aria-hidden='true'></span>
        <input
          v-model='searchQuery'
          type='search'
          class='search-input'
          aria-label='搜索模块或询问 AI'
          placeholder='搜索模块，或提问经营问题'
          maxlength='2000'
          @keydown.enter.prevent='handleSearchEnter'
          @keydown.esc='closeSearchPanel'
        />
        <button
          v-if='searchQuery'
          class='search-clear-button'
          type='button'
          aria-label='清空搜索'
          @mousedown.prevent
          @click='clearSearchInput'
        ><span aria-hidden='true'>×</span></button>
        <div v-if='searchFocused || searchPinnedOpen' class='search-results' aria-label='快速访问与搜索结果'>
          <template v-if='!searchQuery.trim()'>
            <section class='search-module-section' aria-label='近期访问模块'>
              <p class='search-section-label'>{{ quickAccessHeading }}</p>
              <RouterLink
                v-for='item in quickAccessItems'
                :key='item.path'
                :to='item.path'
                class='search-result search-command-item'
                @click='selectModule(item.path)'
              >
                <span>{{ item.label }}</span>
                <small>{{ item.group }}</small>
              </RouterLink>
            </section>

            <section class='search-recent-section' aria-label='近期提问'>
              <p class='search-section-label'>常用问法</p>
              <button
                v-for='question in recentQuestions'
                :key='question'
                class='search-recent-question'
                type='button'
                :disabled='isAskingAI'
                @mousedown.prevent
                @click='askRecentQuestion(question)'
              >
                <span>{{ question }}</span>
              </button>
              <p v-if='recentQuestions.length === 0' class='search-empty'>暂无提问</p>
            </section>
          </template>

          <template v-else>
            <section class='search-module-section' aria-label='模块结果'>
              <p class='search-section-label'>模块</p>
              <RouterLink
                v-for='item in searchResults'
                :key='item.path'
                :to='item.path'
                class='search-result'
                @click='selectModule(item.path)'
              >
                <span>{{ item.label }}</span>
                <small>{{ item.group }}</small>
              </RouterLink>
              <p v-if='searchResults.length === 0' class='search-empty'>没有匹配的模块</p>
            </section>

            <section class='search-ai-section' aria-label='AI 查询与分析'>
              <button
                class='search-ai-trigger'
                type='button'
                :disabled='isAskingAI'
                @mousedown.prevent
                @click='askAssistant()'
              >
                <span class='search-ai-badge' aria-hidden='true'>AI</span>
                <span>{{ isAskingAI ? '分析中…' : '用 AI 分析' }}</span>
                <span class='search-ai-question'>{{ searchQuery.trim() }}</span>
                <span aria-hidden='true'>›</span>
              </button>
              <p class='search-ai-data-status'>经营数据源尚未接入，可分析你在问题中提供的数据。</p>
              <p v-if='isAskingAI' class='search-ai-loading' role='status'>正在调用默认智能体…</p>
              <p v-if='aiError' class='search-ai-error' role='alert'>{{ aiError }}</p>
              <div v-if='aiAnswer' class='search-ai-answer' role='status'>
                <p>{{ aiAnswer }}</p>
                <small>{{ aiAgentName || '默认智能体' }} - {{ aiSource || 'AI分析' }} - {{ formattedAiAnsweredAt }}</small>
              </div>
            </section>
          </template>
        </div>
      </div>
    </header>

    <div class='content-layout'>
      <aside class='sidebar' :inert='!sidebarVisible'>
        <div class='brand'>
          <img class='brand-mark' :src='brandMark' alt='威思服饰标志' />
          <span class='brand-copy'>
            <strong>威思服饰</strong>
            <small>AI经营系统</small>
          </span>
        </div>

        <nav
          id='primary-navigation'
          ref='primaryNavigation'
          class='primary-nav'
          :class='{ "nav-indicator-ready": activeIndicatorReady }'
          aria-label='主导航'
        >
          <section v-for='group in navigationGroups' :key='group.label' class='nav-group'>
            <p class='nav-group-title'>{{ group.label }}</p>
            <div class='nav-list'>
              <RouterLink
                v-for='item in group.items'
                :key='item.path'
                :to='item.path'
                class='nav-link'
                exact-active-class='nav-link-active'
                @click='selectModule(item.path)'
              >
                <span>{{ item.label }}</span>
              </RouterLink>
            </div>
          </section>
        </nav>

        <UserAccountMenu
          :initials='accountInitials'
          :username='accountUsername'
          :role='accountRole'
        />
      </aside>

      <main class='main-content' :class='{ "main-content--scrollbar-hidden": route.name === "taobao-product-detail", "main-content--planning": route.name === "enterprise-planning" }'>
        <nav class='breadcrumbs page-breadcrumbs' aria-label='当前位置'>
          <span class='breadcrumb-group'>{{ currentGroup }}</span>
          <span class='breadcrumb-separator' aria-hidden='true'>›</span>
          <span class='breadcrumb-current' aria-current='page'>{{ currentPageTitle }}</span>
        </nav>
        <RouterView />
      </main>
    </div>
  </div>
</template>
