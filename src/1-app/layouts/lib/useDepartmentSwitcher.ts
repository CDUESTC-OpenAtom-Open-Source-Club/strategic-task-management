import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/features/auth/model/store'
import { useOrgStore } from '@/features/organization/model/store'
import { resolveEffectiveLoginRole } from '@/shared/lib/permissions/strategicOrgAccess'
import { logger } from '@/shared/lib/utils/logger'
import type { UserRole } from '@/shared/types'

export interface DepartmentOption {
  value: string
  label: string
  role: UserRole
}

/**
 * 切换器视角部门的 localStorage 键（2026-12-14 跨路由保持修复）。
 *
 * 此前 viewingDept 只是 AppLayout 挂载期的内存 ref（初值 ''），整壳重挂
 * （刷新 / 直链直达 / 切身份遮罩）后选择即丢——切换器弹回战略发展部，
 * /distribution 的学院列表回全量（2026-12-10 归口收口修复因视角丢失而失效）。
 * 现按 userId+role 隔离持久化，整壳重挂后恢复。scope 规则与
 * useStrategicTaskView 的 strategic-task-management:selected-department:<scope>
 * 一致；退出登录不做显式清理，靠 userId 隔离（与既有键同口径）。
 */
const VIEWING_DEPT_STORAGE_PREFIX = 'strategic-task-management:viewing-department'

const buildViewingDeptStorageKey = (
  scopeParts: Array<string | number | null | undefined>
): string => {
  const scope =
    scopeParts
      .map(part => String(part ?? '').trim())
      .filter(Boolean)
      .join(':') || 'anonymous'
  return `${VIEWING_DEPT_STORAGE_PREFIX}:${scope}`
}

export function useDepartmentSwitcher() {
  const _router = useRouter()
  const authStore = useAuthStore()
  const orgStore = useOrgStore()

  const viewingDept = ref<string>('')
  const strategicDeptName = computed(() => orgStore.getStrategicDeptName())

  // 战略部登录（组织维度归一口径，与切换器可见性同源）：只有这类账号的
  // 切换器选择才有跨路由保持的意义，持久化读写仅对它们生效
  const isStrategicLogin = computed(
    () => resolveEffectiveLoginRole(authStore.user, authStore.userRole) === 'strategic_dept'
  )

  const viewingDeptStorageKey = computed(() =>
    buildViewingDeptStorageKey([
      authStore.user?.userId ?? authStore.user?.id,
      authStore.userRole,
      authStore.user?.orgId
    ])
  )

  const readPersistedViewingDept = (): string => {
    if (!isStrategicLogin.value || typeof window === 'undefined') {
      return ''
    }

    try {
      return String(window.localStorage.getItem(viewingDeptStorageKey.value) || '').trim()
    } catch (error) {
      logger.warn('[DepartmentSwitcher] 读取持久化视角部门失败:', error)
      return ''
    }
  }

  const persistViewingDept = (dept: string): void => {
    if (!isStrategicLogin.value || typeof window === 'undefined') {
      return
    }

    try {
      if (dept) {
        window.localStorage.setItem(viewingDeptStorageKey.value, dept)
      } else {
        window.localStorage.removeItem(viewingDeptStorageKey.value)
      }
    } catch (error) {
      logger.warn('[DepartmentSwitcher] 持久化视角部门失败:', error)
    }
  }

  const clearPersistedViewingDept = (): void => {
    if (typeof window === 'undefined') {
      return
    }

    try {
      window.localStorage.removeItem(viewingDeptStorageKey.value)
    } catch (error) {
      logger.warn('[DepartmentSwitcher] 清理持久化视角部门失败:', error)
    }
  }

  const deptOptions = computed<DepartmentOption[]>(() => {
    const options: DepartmentOption[] = []

    if (orgStore.strategicDept) {
      options.push({
        value: orgStore.strategicDept.name,
        label: orgStore.strategicDept.name,
        role: 'strategic_dept'
      })
    }

    orgStore.functionalDepartments.forEach(dept => {
      options.push({
        value: dept.name,
        label: dept.name,
        role: 'functional_dept'
      })
    })

    orgStore.colleges.forEach(college => {
      options.push({
        value: college.name,
        label: college.name,
        role: 'secondary_college'
      })
    })

    return options
  })

  const viewingRole = computed<UserRole>(() => {
    // 2026-11-24（返修·身份两层模型）：「登录身份是否战略部」按导航层归一口径
    // （resolveEffectiveLoginRole）判定——战略部组织账号（如只挂 ROLE_REPORTER 的
    // zlb_admin）同样获得切换器视角跟随；角色码原样保留给 API 数据层，不经此归一。
    if (resolveEffectiveLoginRole(authStore.user, authStore.userRole) !== 'strategic_dept') {
      return authStore.userRole || 'secondary_college'
    }

    const dept = deptOptions.value.find(item => item.value === viewingDept.value)
    return dept?.role || 'strategic_dept'
  })

  const viewingDeptName = computed(() => {
    const dept = deptOptions.value.find(item => item.value === viewingDept.value)
    return dept?.label || strategicDeptName.value
  })

  // 注意：本 watch 必须先于下方的初始化 watch 注册——immediate 初始化在
  // orgStore 已就绪时同步赋值 viewingDept，若 change watch 晚于该赋值注册，
  // 恢复路径的 setViewingAs / 持久化回写将永远不触发。
  watch(viewingDept, newDept => {
    if (!newDept) {
      return
    }

    if (newDept === strategicDeptName.value) {
      // 战略部总览是默认视角，不落键（与 selected-department 持久化「空值即删键」
      // 口径一致）：重挂后无键 → 走默认初始化，两边殊途同归
      clearPersistedViewingDept()
      authStore.resetViewingAs()
      return
    }

    // 选择变化（含重挂后的恢复回放）统一回写，读侧无需额外维护
    persistViewingDept(newDept)

    const dept = deptOptions.value.find(item => item.value === newDept)
    if (dept) {
      authStore.setViewingAs(dept.role, newDept)
    }
  })

  watch(
    [() => authStore.user, () => orgStore.loaded],
    ([user, loaded]) => {
      if (!user || !loaded || viewingDept.value) {
        return
      }

      // 2026-12-14 跨路由保持：整壳重挂（刷新 / 直链 / 切身份遮罩）后先恢复
      // 上次的视角部门。仅当持久化值仍存在于当前部门选项时才恢复（部门改名 /
      // 删除后的僵尸值直接回退默认并清键）；恢复走 viewingDept 赋值，由上方
      // change watch 同步 setViewingAs——AppLayout 的切换导航 watch 对
      // 「空 → 恢复值」不触发（oldDept 为空），不会把直链页面顶走。
      if (isStrategicLogin.value) {
        const persisted = readPersistedViewingDept()
        if (persisted && deptOptions.value.some(item => item.value === persisted)) {
          viewingDept.value = persisted
          return
        }
        if (persisted) {
          clearPersistedViewingDept()
        }
      }

      viewingDept.value =
        authStore.userRole === 'strategic_dept'
          ? strategicDeptName.value
          : user.department || strategicDeptName.value
    },
    { immediate: true }
  )

  return {
    viewingDept,
    viewingRole,
    viewingDeptName,
    deptOptions,
    strategicDeptName
  }
}
