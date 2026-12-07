/**
 * Router Provider
 *
 * Vue Router configuration for application-level routing
 * Migrated from src/router/index.ts
 *
 * **Validates: Requirements 3.2 - Application Providers**
 * **Updated**: 2026-03-15 - Migrated from Pages to Features layer
 */

import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { useAuthStore } from '@/features/auth/model/store'
import { isDingTalkContainer, tryDingTalkAutoLogin } from '@/features/auth/lib/dingtalk'
import { tokenManager } from '@/shared/lib/utils/tokenManager'
import { logger } from '@/shared/lib/utils/logger'
import { hasAdminConsoleAccess } from '@/shared/lib/permissions/adminConsoleAccess'
import { resolveEffectiveLoginRole } from '@/shared/lib/permissions/strategicOrgAccess'
import { startProgress, doneProgress } from './router-progress'
import { resolveProtectedRouteRedirect } from './lib/routeAccess'
import './router-progress.css'

// 2026-11-24（返修·身份两层模型）：默认落地按**导航/路由层身份**判定——
// 战略发展部组织账号（orgType=admin / orgId=35，角色码可能只是 ROLE_REPORTER）
// 落战略部首页，与 v1.5.3 一致；其余账号按登录角色码落工作台。
const resolveAuthenticatedHome = (authStore: ReturnType<typeof useAuthStore>) => {
  return resolveEffectiveLoginRole(authStore.user, authStore.userRole) === 'strategic_dept'
    ? '/strategic-tasks'
    : '/dashboard'
}

// 确保从 localStorage 恢复认证状态
const ensureAuthRestored = async () => {
  const authStore = useAuthStore()
  await authStore.initializeAuth()

  if (authStore.token && !tokenManager.hasValidToken()) {
    authStore.logout({ redirect: false })
    return
  }

  // 如果有 token 但没有 user 或 user 没有 userId，尝试从 localStorage 恢复
  if (authStore.token && (!authStore.user || !authStore.user.userId)) {
    const savedUser = localStorage.getItem('currentUser')
    if (savedUser) {
      try {
        authStore.user = JSON.parse(savedUser)
      } catch (e) {
        // Failed to restore user from localStorage
        authStore.logout({ redirect: false })
      }
    }
  }
}

const routes: RouteRecordRaw[] = [
  {
    // 钉钉工作台 applink 的 path 不能带查询参数（会 404），
    // 因此 sourceId 编在路径段里，由本重定向转为消息中心查询参数
    path: '/mt/:sourceId',
    name: 'DingTalkTodoPathRedirect',
    redirect: to => ({
      path: '/messages',
      query: { sourceId: String(to.params.sourceId || '') }
    })
  },
  {
    path: '/login',
    name: 'Login',
    component: () => import('@/features/auth/ui/LoginView.vue'),
    meta: { requiresAuth: false, title: '登录 - 战略指标管理系统' }
  },
  {
    path: '/forgot-password',
    name: 'ForgotPassword',
    component: () => import('@/features/auth/ui/ForgotPassword.vue'),
    meta: { requiresAuth: false, title: '找回密码 - 战略指标管理系统' }
  },
  {
    // SISM 批次3a：强制改密页（独立于主布局，不挂守卫放行逻辑）。
    // 登录响应 forcePasswordChange=true 时由登录页携带一次性 changePasswordToken 跳入；
    // requiresAuth=false，无正常 token 的用户访问业务路由仍按未登录处理（守卫现状不变）。
    path: '/force-change-password',
    name: 'ForceChangePassword',
    component: () => import('@/features/auth/ui/ForceChangePassword.vue'),
    meta: { requiresAuth: false, title: '修改登录密码 - 战略指标管理系统' }
  },
  {
    path: '/403',
    name: 'Forbidden',
    component: () => import('@/shared/ui/error/ForbiddenView.vue'),
    meta: { requiresAuth: false, title: '禁止访问 - 战略指标管理系统' }
  },
  {
    path: '/',
    component: () => import('@/app/layouts/AppLayout.vue'),
    meta: { requiresAuth: true },
    children: [
      {
        path: '',
        redirect: '/dashboard'
      },
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: () => import('@/features/dashboard/ui/DashboardView.vue'),
        meta: { title: '仪表盘 - 战略指标管理系统' }
      },
      {
        path: 'strategic-tasks',
        name: 'StrategicTasks',
        component: () => import('@/features/task/ui/StrategicTaskView.vue'),
        // 2026-11-05：职能部门对战略任务页只读（页内按登录角色禁用写操作），
        // 但必须能进得来——否则「只读」无意义。学院角色仍不可见。
        meta: {
          roles: ['strategic_dept', 'functional_dept'],
          title: '战略任务 - 战略指标管理系统'
        }
      },
      {
        path: 'indicators',
        name: 'Indicators',
        component: () => import('@/features/indicator/ui/IndicatorListView.vue'),
        meta: { title: '指标列表 - 战略指标管理系统' }
      },
      {
        path: 'distribution',
        name: 'Distribution',
        component: () => import('@/features/indicator/ui/IndicatorDistributeView.vue'),
        // 2026-11-24（切换器视角跟随修复）：路由权限完全按 roles + 视角角色判定 ——
        // - 战略部直登（无视角）：effectiveRole=strategic_dept 不在 roles 里，输 URL 弹回首页；
        // - 战略部视角=职能部门：放行（与职能部门直登一致，审批深链可用）；
        // - 职能部门直登：正常进入（审批处理与撤回入口仍在本页）。
        // 旧口径（2026-11-05 issue #96 · 1.2/N1 的 deniedLoginRoles 登录角色黑名单）
        // 已随导航并集逻辑一并移除，见 routeAccess.ts 注释。
        meta: {
          roles: ['functional_dept'],
          title: '指标下发 - 战略指标管理系统'
        }
      },
      {
        path: 'messages',
        name: 'Messages',
        component: () => import('@/features/messages/ui/MessageCenterView.vue'),
        meta: { title: '消息中心 - 战略指标管理系统' }
      },
      {
        path: 'profile',
        name: 'Profile',
        component: () => import('@/features/profile/ui/ProfileView.vue'),
        meta: { title: '个人资料 - 战略指标管理系统' }
      },
      {
        path: 'admin/console',
        name: 'AdminConsole',
        component: () => import('@/features/admin/ui/AdminConsoleView.vue'),
        meta: {
          roles: ['strategic_dept'],
          title: '管理控制台 - 战略指标管理系统'
        }
      },

      // ============================================================
      // 新数据结构路由 (Plan -> Task -> Indicator -> IndicatorFill)
      // ============================================================

      /**
       * 历史废弃入口兼容：计划管理页已下线，统一收敛到战略任务管理。
       * 早期版本遗留的独立"计划管理"页面（含未实现的提交按钮）不再对外提供。
       */
      {
        path: 'plans',
        redirect: '/strategic-tasks'
      },
      {
        path: 'plans/:id',
        redirect: '/strategic-tasks'
      },
      {
        path: 'plans/:id/edit',
        redirect: '/strategic-tasks'
      },
      {
        path: 'plans/create',
        redirect: '/strategic-tasks'
      },

      /**
       * 历史错误入口兼容
       * 指标编辑应统一在 /strategic-tasks 内完成
       */
      {
        path: 'indicators/:indicatorId/progress',
        redirect: '/strategic-tasks'
      },
      {
        path: 'fills/indicator/:indicatorId',
        redirect: '/strategic-tasks'
      },

      /**
       * 冗余审批页面入口已下线。
       * 历史链接统一回收到主工作台，避免进入已废弃页面。
       */
      {
        path: 'audit/plan/:fillId',
        redirect: '/strategic-tasks'
      },
      {
        path: 'audit/pending',
        redirect: '/strategic-tasks'
      }
    ]
  },

  {
    path: '/:pathMatch(.*)*',
    name: '404',
    component: () => import('@/shared/ui/error/NotFoundView.vue'),
    meta: { title: '页面未找到 - 战略指标管理系统' }
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

// Navigation guards

router.beforeEach(async (to, _from, next) => {
  // 钉钉工作台 applink 拼装会产生双斜杠路径（首页根地址尾斜杠 + path 头斜杠），
  // 例：//mt/xxx —— 路由匹配会失败落到 404，这里统一剥掉多余的斜杠
  if (to.path.startsWith('//')) {
    next({ path: to.path.replace(/^\/+/, '/'), query: to.query, hash: to.hash, replace: true })
    return
  }

  // 开始进度进度条（如果是页面导航）
  if (_from.name !== undefined) {
    startProgress()
  }

  // 设置页面标题
  if (to.meta['title']) {
    document.title = to.meta['title'] as string
  } else {
    document.title = '战略指标管理系统'
  }

  // 确保认证状态已从 localStorage 恢复
  await ensureAuthRestored()

  // 钉钉容器内且当前未登录：先尝试静默免登（结果会话内缓存）。
  // 成功则直接放行原目标路由（待办深链直达审批页）；失败则落到登录页并展示原因。
  if (!useAuthStore().isAuthenticated && isDingTalkContainer()) {
    await tryDingTalkAutoLogin()
  }

  const authStore = useAuthStore()
  const currentOrgId = Number(authStore.user?.orgId ?? NaN)
  const canAccessAdminConsole = hasAdminConsoleAccess(authStore.user)
  logger.debug('[Router] auth restored', {
    path: to.path,
    authenticated: authStore.isAuthenticated,
    role: authStore.userRole,
    effectiveRole: authStore.effectiveRole,
    orgId: currentOrgId,
    orgType: authStore.user?.orgType,
    canAccessAdminConsole
  })

  const protectedRouteRedirect = resolveProtectedRouteRedirect({
    requiresAuth: Boolean(to.meta['requiresAuth']),
    isAuthenticated: authStore.isAuthenticated,
    hasAdminConsoleAccess: canAccessAdminConsole,
    // 2026-11-24（返修·身份两层模型）：守卫消费**导航/路由层身份**——
    // 战略部组织账号（含只挂 ROLE_REPORTER、载荷缺 orgType 者）经
    // resolveEffectiveLoginRole（唯一实现，见 strategicOrgAccess.ts）归一为
    // strategic_dept 享受超角色放行；API 数据层身份仍取 user 真实解析结果。
    userRole: resolveEffectiveLoginRole(authStore.user, authStore.userRole),
    effectiveRole: authStore.effectiveRole,
    allowedRoles: Array.isArray(to.meta['roles']) ? (to.meta['roles'] as string[]) : undefined,
    path: to.path
  })

  if (protectedRouteRedirect) {
    if (protectedRouteRedirect === '/login' && authStore.isAuthenticated) {
      logger.warn('[Router] authenticated session missing valid role, clearing auth state', {
        path: to.path,
        role: authStore.userRole,
        effectiveRole: authStore.effectiveRole
      })
      authStore.logout({ redirect: false })
    }
    next(protectedRouteRedirect)
    return
  }

  // Redirect authenticated users away from login page
  if (to.path === '/login' && authStore.isAuthenticated) {
    if (!authStore.userRole) {
      authStore.logout({ redirect: false })
      next('/login')
      return
    }
    next(resolveAuthenticatedHome(authStore))
    return
  }

  next()
})

// 路由切换完成后结束进度条
router.afterEach(() => {
  doneProgress()
})

// 路由切换失败时也要结束进度条
router.onError(() => {
  doneProgress()
})

export default router
