import { createRouter, createWebHistory } from 'vue-router'
import AuthView from '../views/AuthView.vue'
import OverviewView from '../views/OverviewView.vue'
import ProfileView from '../views/ProfileView.vue'
import PlaceholderView from '../views/PlaceholderView.vue'
import { loadCurrentUser } from '../auth/session'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: AuthView,
      meta: { title: '登录', layout: 'auth' },
    },
    {
      path: '/',
      name: 'overview',
      component: OverviewView,
      meta: { title: '运营中心' },
    },
    {
      path: '/enterprise-planning',
      name: 'enterprise-planning',
      component: () => import('../views/EnterprisePlanningView.vue'),
      meta: { title: '企业规划', group: '运营中心场景' },
    },
    {
      path: '/inventory',
      name: 'inventory',
      component: () => import('../views/InventoryView.vue'),
      meta: { title: '库存监控', group: '运营中心场景' },
    },
    {
      path: '/inventory/orders',
      name: 'inventory-orders',
      component: () => import('../views/InventoryOrdersView.vue'),
      meta: { title: '下单看板', group: '库存监控场景' },
    },
    {
      path: '/profile',
      name: 'profile',
      component: ProfileView,
      meta: { title: '个人详情', group: '个人中心' },
    },
    {
      path: '/taobao',
      name: 'taobao-dashboard',
      component: () => import('../views/TaobaoDashboardView.vue'),
      meta: { title: '淘宝运营看板', group: '运营中心场景' },
    },
    {
      path: '/taobao/products/:recordId',
      name: 'taobao-product-detail',
      component: () => import('../views/TaobaoProductDetailView.vue'),
      meta: { title: '商品详情', group: '淘宝运营看板' },
    },
    {
      path: '/business',
      name: 'business',
      component: PlaceholderView,
      props: {
        title: '业务模块',
        description: '业务范围、角色与流程待确认。',
      },
      meta: { title: '业务模块' },
    },
    {
      path: '/data',
      name: 'data',
      component: PlaceholderView,
      props: {
        title: '数据管理',
        description: '数据模型与指标口径待确认。',
      },
      meta: { title: '数据管理' },
    },
    {
      path: '/users',
      name: 'users',
      component: () => import('../views/UsersView.vue'),
      meta: { title: '用户管理', group: '系统', requiresAdmin: true },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('../views/SettingsView.vue'),
      meta: { title: '系统设置' },
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

function safeRedirect(value: unknown): string {
  if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) {
    return value
  }
  return '/'
}

router.beforeEach(async (to) => {
  if (to.name === 'login') {
    try {
      const user = await loadCurrentUser()
      if (user) return safeRedirect(to.query.redirect)
    } catch {
      return true
    }
    return true
  }

  try {
    const user = await loadCurrentUser()
    if (user) {
      if (to.meta.requiresAdmin && user.role !== 'admin' && user.role !== 'super_admin') return { name: 'overview' }
      return true
    }
    return { name: 'login', query: { redirect: to.fullPath } }
  } catch {
    return { name: 'login', query: { redirect: to.fullPath, auth: 'unavailable' } }
  }
})

export default router
