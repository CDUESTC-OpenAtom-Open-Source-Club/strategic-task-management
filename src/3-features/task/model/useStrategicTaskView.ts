import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Plus,
  View,
  Download,
  Delete,
  ArrowDown,
  Promotion,
  RefreshLeft,
  Check,
  Close,
  Upload,
  Edit,
  Refresh,
  Loading,
  Timer
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox, ElLoading } from 'element-plus'
import type { ElTable } from 'element-plus'
// eslint-disable-next-line no-restricted-syntax -- Backend-aligned types
import type { StrategicTask as _StrategicTask, StrategicIndicator } from '@/shared/types'
import { IndicatorStatus } from '@/shared/types/entities'
import { useStrategicStore, toStrategicIndicator } from '@/features/task/model/strategic'
import type { ApiResponse } from '@/features/indicator/api/types'
import { useAuthStore } from '@/features/auth/model/store'
import { useTimeContextStore } from '@/shared/lib/timeContext'
import { useOrgStore } from '@/features/organization/model/store'
import { usePermission } from '@/5-shared/lib/permissions'
import {
  canOperateStrategicTaskPage,
  isDispatchOwnerVisible,
  resolveRowOwnerDept as resolveRowOwnerDeptPure,
  STRATEGIC_DEPT_ROLE
} from '@/5-shared/lib/permissions/strategyDispatchAccess'
import {
  isSuperadminReadOnlyViewer,
  SUPERADMIN_READONLY_TIP
} from '@/5-shared/lib/permissions/strategicOrgAccess'
import AppAvatar from '@/shared/ui/avatar/AppAvatar.vue'
import { logger } from '@/shared/lib/utils/logger'
import { resolveIndicatorYear } from '@/shared/lib/utils/indicatorYear'
import { formatPendingApprovalLabel } from '@/shared/lib/utils/workflowStepLabel'
import { buildQueryKey, fetchWithCache, invalidateQueries } from '@/shared/lib/utils/cache'
import strategicApi, { approvalApi as taskApprovalApi } from '@/features/task/api/strategicApi'
import {
  getWorkflowDefinitionPreviewByCode,
  startWorkflow,
  getWorkflowInstanceDetail,
  getWorkflowInstanceDetailByBusiness,
  approveTask,
  rejectTask
} from '@/features/workflow/api'
import {
  getStatusText as _getStatusText,
  getStatusType as _getStatusType,
  getStatusIcon as _getStatusIcon
} from '@/shared/lib/utils/indicatorStatus'
import {
  getPlanStatusDisplay,
  isImportPlanViewConverged,
  normalizePlanStatus
} from '@/features/task/lib'
import {
  canCurrentUserHandleMutationEntry,
  normalizeWorkflowStepMatchKey
} from '@/features/task/lib/mutationApprovalHandleable'
import {
  buildCollegeDeptEligibleByDept,
  buildCollegeDeptPlanWinnerByDept,
  buildCollegeDeptReportStatusByDept,
  buildCollegeParentAnchorIndicators,
  COLLEGE_DEPT_NOT_DISPATCHED_BADGE,
  isDistributedCoreIndicator,
  resolveCollegeDeptCurrent,
  resolveCollegeDeptPhaseBadge,
  type CollegeDeptPhaseBadge,
  type CollegeDeptPlanReportLike,
  type CollegeDeptPlanStatusPlanLike
} from '@/features/task/lib/collegeDispatchEligibility'
import {
  hasCollegeLineMutationApprovalInFlight,
  hasCollegeMutationApprovalInFlight,
  isCollegeTabBasicWeightRow,
  isReportApprovalStatusInFlight,
  mergeReturnedMutationChains,
  resolveCollegeReportApprovalStatusMeta,
  resolveCollegeReturnedChainOwnerOrgId,
  resolveMutationGateWeightTotal,
  resolveViewScopedMutationPendingApprovals,
  sumCollegeTabBasicWeight,
  type CollegeMutationApprovalEntryLike,
  type CollegeTabWeightRowLike
} from '@/features/task/lib/collegeTabDistribute'
import {
  resolveCollegeReportPlanScope,
  type CollegeReportScopeIndicatorLike,
  type CollegeReportScopePlanLike
} from '@/features/task/lib/collegeReportScope'
import { isCollegeDeptWhitelisted } from '@/features/task/lib/collegeDeptWhitelist'
import { buildDepartmentNameIdMap } from '@/features/task/lib/departmentNameIdMap'
import { ApprovalProgressDrawer } from '@/features/approval'
import { notifyApprovalStateRefresh } from '@/features/approval/lib'
import { useApprovalRouteAutopen } from '@/features/approval/lib'
import { useApprovalStore } from '@/features/approval/model/store'
import { indicatorApi } from '@/features/indicator/api'
import { invalidateMutationHistory } from '@/features/indicator/model/mutationHistory'
import { usePlanStore } from '@/features/plan/model/store'
import { indicatorFillApi, planApi } from '@/features/plan/api/planApi'
import {
  useIndicatorFills,
  invalidateIndicatorFills,
  notifyIndicatorFillsRefresh
} from '@/features/indicator/model/useIndicatorFills'
import { getUsersByOrgId } from '@/features/user/api/query'
import { sleep } from '@/5-shared/api/retry'
import {
  GLOBAL_DATA_REFRESH_REQUEST_EVENT,
  // 2026-10-31 线上 P0 回归：2604/4726 行调用了 requestGlobalDataRefresh 但 import 列表
  // 从 9947a57（10-10）起就漏引了它——vite build 不做类型检查、type-check 脚本又是空转
  // （根 tsconfig 为 solution-style，--noEmit 无输入文件直接退出 0），导致 ReferenceError
  // 「requestGlobalDataRefresh is not defined」逃过静态检查直接上线。
  requestGlobalDataRefresh,
  shouldRefreshForDomains,
  type GlobalDataRefreshDetail
} from '@/5-shared/lib/dataFreshness'
import {
  canCurrentUserHandleIndicatorWorkflow,
  getIndicatorWorkflowStatusLabel,
  getIndicatorWorkflowTagType,
  resolveLatestIndicatorWorkflowSnapshot,
  type IndicatorWorkflowSnapshot
} from '@/features/plan/lib/indicatorWorkflow'
import type {
  WorkflowDefinitionPreviewResponse,
  WorkflowHistoryItem,
  WorkflowInstanceDetailResponse,
  WorkflowStepPreviewResponse,
  WorkflowTaskResponse
} from '@/features/workflow/api/types'

export interface StrategicTaskViewProps {
  selectedRole: string
}

export function useStrategicTaskView(props: StrategicTaskViewProps) {
  // 使用共享 Store
  const strategicStore = useStrategicStore()
  const authStore = useAuthStore()
  const timeContext = useTimeContextStore()
  const orgStore = useOrgStore()
  const planStore = usePlanStore()
  const approvalStore = useApprovalStore()
  const route = useRoute()
  const router = useRouter()
  const currentUserId = computed(() => Number(authStore.user?.userId ?? 0))
  const currentUserPermissionCodes = computed(() => {
    const permissions = (authStore.user as { permissions?: unknown[] } | null)?.permissions
    if (!Array.isArray(permissions)) {
      return []
    }
    return permissions
      .map(permission => (typeof permission === 'string' ? permission.trim() : ''))
      .filter(Boolean)
  })
  const currentUserRoleCodes = computed(() => {
    const roles = (authStore.user as { roles?: unknown[] } | null)?.roles
    if (!Array.isArray(roles)) {
      return []
    }
    return roles.map(role => (typeof role === 'string' ? role.trim() : '')).filter(Boolean)
  })

  const isCurrentUserReporter = computed(() => {
    const roles = Array.isArray(authStore.user?.roles)
      ? authStore.user.roles
          .map(role => (typeof role === 'string' ? role.trim().toUpperCase() : ''))
          .filter(Boolean)
      : []

    return roles.includes('ROLE_REPORTER')
  })

  // 使用统一的权限管理工具
  const permissionUtil = usePermission()

  const currentUserOrgId = computed(() => {
    const rawOrgId = Number((authStore.user as { orgId?: string | number } | null)?.orgId ?? NaN)
    return Number.isFinite(rawOrgId) && rawOrgId > 0 ? rawOrgId : null
  })

  // 只读模式（历史年份为只读）
  const isReadOnly = computed(() => timeContext.isReadOnly)

  /**
   * 2026-11-05（战略部直发学院指标）：真实登录角色 vs 视角角色。
   *
   * - 登录角色（authStore.userRole）：恒为账号真实角色 → 判断「能不能操作」只用它。
   * - 视角角色（props.selectedRole / viewingRole）：战略部切部门视角时会变 →
   *   只用于判断「数据属于哪个部门」。
   *
   * 改造后：职能部门对战略任务页**只读**（新增行/双击编辑/发起异动/发起下发/撤回全禁用）；
   * 战略部保持原有全部能力。
   */
  const isStrategicDeptLogin = computed(() => authStore.userRole === STRATEGIC_DEPT_ROLE)

  /** 本页是否允许写操作（仅战略部） */
  const canWriteStrategicTask = computed(() => canOperateStrategicTaskPage(authStore.userRole))

  /**
   * 编辑权只属于填报人（2026-10-21 用户定案）。
   *
   * 口径：从草稿计划到已下发计划，能改数据的始终只有填报人——草稿阶段是他填报，
   * 已下发之后是他发起异动；负责人和校领导只做审批，不编辑任何字段。
   * 因此这里不再按「是不是战略发展部」判断，而是要求具备 ROLE_REPORTER。
   *
   * 兼容：若账号没有下发 roles（旧会话/演示数据），退回原来的「战略部即可编辑」，
   * 避免因数据缺失把正常填报人锁死在只读态。
   */
  const isReporter = computed(() => {
    if (currentUserRoleCodes.value.length === 0) {
      return authStore.userRole === 'strategic_dept' || props.selectedRole === 'strategic_dept'
    }
    return isCurrentUserReporter.value
  })

  /**
   * 超级管理员组织「只读查看者」（2026-12-09 用户定案）。
   *
   * 超级管理员组织（orgType=admin 且 orgId !== 35）的账号只做只读查看：
   * 新增行/导入/下发/发起审批/删除/编辑保存等写入口统一置灰并给出 tooltip，
   * 避免点击后才被后端 @PreAuthorize 以 403 拒绝。orgId=35（战略发展部）不受影响；
   * 导出/下载/查看审批/详情等读操作保持可点。
   */
  const superadminReadOnly = computed(() =>
    isSuperadminReadOnlyViewer(authStore.user?.orgType, authStore.user?.orgId)
  )
  /** 写按钮置灰提示（非超管只读时为空串，便于直接绑 :title） */
  const superadminReadOnlyTip = computed(() =>
    superadminReadOnly.value ? SUPERADMIN_READONLY_TIP : ''
  )

  /**
   * 超管只读兜底守卫：按钮已置灰，此处拦截单测/脚本直调 handler 的写路径，
   * 统一弹提示后静默返回，避免打到后端吃 403。
   */
  const blockSuperadminWrite = (): boolean => {
    if (!superadminReadOnly.value) {
      return false
    }
    ElMessage.warning(SUPERADMIN_READONLY_TIP)
    return true
  }

  const canEdit = computed(() => {
    if (isReadOnly.value) {
      return false
    }
    // 2026-11-05：职能部门登录时本页只读——新增行/双击编辑/发起异动全部禁用。
    // 判定用**真实登录角色**（authStore.userRole），不能用视角角色，
    // 否则战略部切到职能部门视角会被误锁成只读。
    if (!canWriteStrategicTask.value) {
      return false
    }
    return isReporter.value
  })

  // 首屏加载态：接口未返回前展示骨架，避免先渲染"暂无数据"造成误判
  const taskTypeMapLoading = ref(false)
  const currentPlanScopeLoading = ref(false)
  const pageTransitionLoading = ref(false)
  const isDepartmentSwitching = ref(false)
  let departmentSwitchingTimer: ReturnType<typeof setTimeout> | null = null
  let globalDataRefreshPromise: Promise<void> | null = null
  let lastLightRefreshAt = 0
  let lightRefreshBackoffUntil = 0
  const LIGHT_REFRESH_MIN_INTERVAL_MS = 45 * 1000
  const LIGHT_REFRESH_BACKOFF_MS = 90 * 1000

  const isInitialDataLoading = computed(() => {
    return isBootstrappingPage.value || pageTransitionLoading.value
  })

  // 当前选中任务索引
  const currentTaskIndex = ref(0)
  const isAddingOrEditing = ref(false)
  const addRowFormRef = ref<HTMLElement | null>(null)

  // 视图模式：table（表格视图）或 card（卡片视图）
  const viewMode = ref<'table' | 'card'>('table')

  // 卡片视图当前指标索引
  const currentIndicatorIndex = ref(0)
  const isBootstrappingPage = ref(true)

  // 职能部门列表（从 orgStore 动态获取）
  const functionalDepartments = computed(() => orgStore.getAllFunctionalDepartmentNames())
  const selectedDepartmentStorageKey = computed(() => {
    const userId = String(authStore.user?.userId ?? authStore.user?.id ?? '').trim()
    const role = String(props.selectedRole || authStore.userRole || '').trim()
    const orgId = String(authStore.user?.orgId ?? '').trim()
    const scope = [userId, role, orgId].filter(Boolean).join(':') || 'anonymous'
    return `strategic-task-management:selected-department:${scope}`
  })

  // 选中的部门 - 默认选中第一个
  const selectedDepartment = ref('')

  const getRouteQueryText = (value: unknown): string => {
    const candidate = Array.isArray(value) ? value[0] : value
    return String(candidate ?? '').trim()
  }

  function normalizeDepartmentName(value?: string | null): string {
    if (!value) {
      return ''
    }

    const trimmed = String(value).trim()
    if (!trimmed) {
      return ''
    }

    return (
      departmentAliasNameMap.value.get(trimmed) || departmentIdNameMap.value.get(trimmed) || trimmed
    )
  }

  const readPersistedSelectedDepartment = (): string => {
    if (typeof window === 'undefined') {
      return ''
    }

    try {
      return normalizeDepartmentName(
        window.localStorage.getItem(selectedDepartmentStorageKey.value)
      )
    } catch (error) {
      logger.warn('[StrategicTaskView] 读取持久化部门选择失败:', error)
      return ''
    }
  }

  const persistSelectedDepartment = (dept: string): void => {
    if (typeof window === 'undefined') {
      return
    }

    try {
      if (dept) {
        window.localStorage.setItem(selectedDepartmentStorageKey.value, dept)
      } else {
        window.localStorage.removeItem(selectedDepartmentStorageKey.value)
      }
    } catch (error) {
      logger.warn('[StrategicTaskView] 持久化部门选择失败:', error)
    }
  }

  const departmentIdNameMap = computed(() => {
    const map = new Map<string, string>()
    orgStore.departments.forEach(dept => {
      map.set(String(dept.id), dept.name)
    })
    return map
  })

  const departmentAliasNameMap = computed(() => {
    const map = new Map<string, string>()
    orgStore.departments.forEach(dept => {
      const canonical = String(dept.name || '').trim()
      const id = String(dept.id || '').trim()
      if (!canonical) {
        return
      }

      map.set(canonical, canonical)
      if (id) {
        map.set(id, canonical)
      }

      canonical
        .split('|')
        .map(part => part.trim())
        .filter(Boolean)
        .forEach(part => {
          map.set(part, canonical)
        })
    })
    return map
  })

  /**
   * 部门名 → orgId 映射。
   *
   * <p>2026-12-10 缺陷修复：此前只以原始名 dept.name 作 key，而 resolveDepartmentIdByName
   * 用 normalizeDepartmentName 的结果去查。org 41 在组织库中的名字是
   * 「党委学工部 | 学生工作处」（带空格、带「|」），normalize 后规范名与原始名不一致
   * → key 查不中 → 返回 null → 学院页签白名单 orgId+名称双校验失败 → 该部门被过滤，
   * 下拉只剩 6 个。现改为原始名与按「|」拆出的每个别名都指向同一个 orgId
   * （lib buildDepartmentNameIdMap，与单测共用）。别名在此直接拆分，不调用
   * normalizeDepartmentName，避免与 departmentAliasNameMap 形成循环依赖。</p>
   */
  const departmentNameIdMap = computed(() => buildDepartmentNameIdMap(orgStore.departments))

  const resolveDepartmentIdByName = (departmentName?: string | null): number | null => {
    const normalized = normalizeDepartmentName(departmentName)
    if (!normalized) {
      return null
    }
    return departmentNameIdMap.value.get(normalized) ?? null
  }

  /**
   * 战略发展部组织 ID（org 35）：改造后学院指标统一由战略发展部下发，
   * 学院 tab 的 owner 口径在战略部视角下取它（职能部门视角仍取当前选中部门）。
   */
  const strategicDeptOrgId = computed(() => {
    const byName = resolveDepartmentIdByName(orgStore.getStrategicDeptName())
    if (byName) {
      return byName
    }
    return 35
  })

  /** 战略发展部名称（owner 口径比对用） */
  const strategicDeptName = computed(() => orgStore.getStrategicDeptName())

  /**
   * 解析一行指标的「归属部门」（页面按所选部门下钻时用）。
   *
   * 2026-11-05（codex P2-5）：改造后学院子指标由战略发展部下发，其 ownerDept = 战略发展部，
   * 但它在业务上归属于「其父级核心指标所下发的那个职能部门」。若直接按 ownerDept 下钻，
   * 战略部在学院 tab 会把两个职能部门的历史行混在一起，页面「按所选部门下钻」失效，
   * 且行可能在错误上下文被操作。
   *
   * 口径：
   * - 存量行（owner = 职能部门）→ 归属部门 = ownerDept（保持原语义）
   * - 战略部自有行（owner = 战略发展部）→ 归属部门 = 父级核心指标的目标部门
   *   （父级核心指标 owner=战略部、target=职能部门，其 responsibleDept 即该职能部门）
   * - 职能部门登录 → ownerDept 原样返回（行为零变化）
   */
  const resolveRowOwnerDept = (item: {
    id?: number | string
    ownerDept?: string
    parentIndicatorId?: number | string
  }): string => {
    const ownerDept = normalizeDepartmentName(item.ownerDept || '')
    const parentId = Number(item.parentIndicatorId ?? NaN)
    let parentTarget = ''
    if (Number.isFinite(parentId) && parentId > 0) {
      const parent = normalizedIndicators.value.find(
        candidate => Number(candidate.id ?? NaN) === parentId
      ) as
        | { responsibleDept?: string; targetDepartment?: string; targetOrgName?: string }
        | undefined
      parentTarget = normalizeDepartmentName(
        String(parent?.responsibleDept ?? parent?.targetDepartment ?? parent?.targetOrgName ?? '')
      )
    }
    return resolveRowOwnerDeptPure({
      loginRole: authStore.userRole,
      strategicDeptName: strategicDeptName.value,
      rowOwnerDept: ownerDept,
      parentTargetDept: parentTarget
    })
  }

  const ensureInitialSelectedDepartment = (departments: string[]): void => {
    if (departments.length === 0 || selectedDepartment.value) {
      return
    }

    const persistedDepartment = readPersistedSelectedDepartment()
    const matchedPersistedDepartment = departments.find(
      dept => normalizeDepartmentName(dept) === persistedDepartment
    )

    if (matchedPersistedDepartment) {
      selectedDepartment.value = matchedPersistedDepartment
      persistSelectedDepartment(matchedPersistedDepartment)
      return
    }

    // 2026-12-10（用户反馈）：超级管理员（admin 组织且非战略部本体）是全校只读视角，
    // 默认选中部门应为「战略发展部」（全校口径）而不是部门列表第一个（党委办公室），
    // 否则首屏落在某个无关部门上，需要手动切换才能看到全局。
    if (isSuperadminReadOnlyViewer(authStore.user?.orgType, authStore.user?.orgId)) {
      const strategicName = strategicDeptName.value
      const matchedStrategic = strategicName
        ? departments.find(dept => normalizeDepartmentName(dept) === strategicName)
        : undefined
      selectedDepartment.value = matchedStrategic ?? strategicName ?? departments[0] ?? ''
    } else {
      selectedDepartment.value = departments[0] ?? ''
    }
    if (selectedDepartment.value) {
      persistSelectedDepartment(selectedDepartment.value)
    }
  }

  // 初始化选中部门 - 默认选中第一个职能部门
  watch(
    functionalDepartments,
    newDeps => {
      ensureInitialSelectedDepartment(newDeps)
    },
    { immediate: true }
  )

  const resolvePlanYear = (plan: Record<string, unknown>): number | null => {
    const explicitYear = plan?.cycle?.year ?? plan?.year
    if (explicitYear != null && explicitYear !== '') {
      return Number(explicitYear)
    }

    // 2026-12-08 需求7：通用兜底替代原硬编码（4/90→2026、7→2025），
    // cycles/list 映射优先，接口未覆盖时再走历史硬编码 / 4 位年份形态。
    return timeContext.resolveCycleYearWithFallback(plan?.cycleId)
  }

  const findCurrentPlanByDepartment = () => {
    if (!selectedDepartment.value) {
      return null
    }

    const selectedDepartmentId = resolveDepartmentIdByName(selectedDepartment.value)
    const normalizedDepartmentName = normalizeDepartmentName(selectedDepartment.value)

    const sameDepartment = (planAny: Record<string, unknown>) => {
      const planTargetOrgId = Number(planAny.targetOrgId ?? planAny.org_id ?? planAny.orgId ?? NaN)
      const orgName = normalizeDepartmentName(
        String(planAny.targetOrgName || planAny.orgName || '')
      )
      return (
        (selectedDepartmentId != null &&
          Number.isFinite(planTargetOrgId) &&
          planTargetOrgId === selectedDepartmentId) ||
        orgName === normalizedDepartmentName
      )
    }

    const plans = planStore.plans.filter(p => {
      const planAny = p as Record<string, unknown>
      const planYear = resolvePlanYear(planAny)
      return sameDepartment(planAny) && planYear === timeContext.currentYear
    })

    const strictMatch =
      plans.find(p => {
        const planAny = p as Record<string, unknown>
        const candidateCreatedByOrgId = Number(
          planAny.createdByOrgId ?? planAny.created_by_org_id ?? NaN
        )
        const candidatePlanLevel = String(planAny.planLevel || planAny.plan_level || '')
          .trim()
          .toUpperCase()

        return candidateCreatedByOrgId === 35 && candidatePlanLevel === 'STRAT_TO_FUNC'
      }) || null

    // 2026-10-29 修复：同一部门存在多份计划时（如教务处 4044 已下发、5044/6044/7044
    // 草稿），strictMatch 可能命中草稿副本——而「就地编辑走异动草稿」的判定
    // （hasDistributedIndicators）完全依赖当前计划状态，选中草稿副本会导致
    // 已下发计划的指标被误判为可直写、异动草稿不成立。
    // 因此在同部门候选中优先取「已下发/审批中」的那份，再退回其他。
    const distributedStatus = (plan: Record<string, unknown>): boolean => {
      const status = normalizePlanStatus(
        (plan.status ?? plan.planStatus ?? plan.plan_status) as string | undefined
      )
      return status === 'DISTRIBUTED' || status === 'PENDING'
    }
    const inFlow = plans.find(p => distributedStatus(p as Record<string, unknown>))

    return inFlow || strictMatch || plans[0] || null
  }

  const findCurrentPlanByOrgId = (orgId?: number | null) => {
    if (!orgId || !Number.isFinite(orgId)) {
      return null
    }

    return (
      planStore.plans.find(p => {
        const planAny = p as Record<string, unknown>
        const planYear = resolvePlanYear(planAny)
        const planCreatedByOrgId = Number(
          planAny.createdByOrgId ?? planAny.created_by_org_id ?? NaN
        )

        return (
          planYear === timeContext.currentYear &&
          Number.isFinite(planCreatedByOrgId) &&
          planCreatedByOrgId === orgId
        )
      }) || null
    )
  }

  // 后端任务类型映射：taskId -> taskType（BASIC/DEVELOPMENT/...）
  const backendTaskTypeMap = ref<Record<string, string>>({})
  // 2026-11-09（页签分流）：taskId -> planId。
  // 为什么需要它：指标本身不带计划字段，指标归属哪个计划由 task.plan_id 决定
  // （后端指标查询即以 t.plan_id 关联 plan）。学院口径要求「该学院该计划下」的行集，
  // 只能顺着 指标 → taskId → task.plan_id 找到它所属的计划。
  const backendTaskPlanMap = ref<Record<string, number>>({})
  const currentPlanTaskTypeMap = ref<Record<string, string>>({})
  const currentPlanTaskIdSet = ref<Set<string>>(new Set())

  const currentPlanTaskIdSetSignature = computed(() =>
    Array.from(currentPlanTaskIdSet.value).sort().join(',')
  )

  const normalizeTaskId = (value: unknown): string => {
    const normalized = String(value ?? '').trim()
    return normalized
  }

  const indicatorByIdMap = computed(() => {
    const map = new Map<string, StrategicIndicator>()
    strategicStore.indicators.forEach(item => {
      map.set(String(item.id), item)
    })
    return map
  })

  const getIndicatorTaskId = (indicator: StrategicIndicator): string => {
    const raw = indicator as StrategicIndicator & {
      taskId?: string | number
      task_id?: string | number
      planId?: string | number
      strategicTaskId?: string | number
      parentIndicatorId?: string | number
    }

    const directTaskId = normalizeTaskId(raw.taskId ?? raw.task_id ?? raw.strategicTaskId)
    if (directTaskId) {
      return directTaskId
    }

    const visited = new Set<string>()
    let currentParentId = normalizeTaskId(raw.parentIndicatorId)

    // 子指标 task_id 为空时，沿父指标链回溯 task_id
    while (currentParentId && !visited.has(currentParentId)) {
      visited.add(currentParentId)
      const parent = indicatorByIdMap.value.get(currentParentId)
      if (!parent) {
        break
      }
      const parentRaw = parent as StrategicIndicator & {
        taskId?: string | number
        task_id?: string | number
        planId?: string | number
        strategicTaskId?: string | number
        parentIndicatorId?: string | number
      }
      const parentTaskId = normalizeTaskId(
        parentRaw.taskId ?? parentRaw.task_id ?? parentRaw.strategicTaskId
      )
      if (parentTaskId) {
        return parentTaskId
      }
      currentParentId = normalizeTaskId(parentRaw.parentIndicatorId)
    }

    return ''
  }

  const isBasicTaskType = (taskType?: string): boolean => {
    const normalized = String(taskType || '')
      .trim()
      .toUpperCase()
    return normalized === 'BASIC'
  }

  const isDevelopmentTaskType = (taskType?: string): boolean => {
    const normalized = String(taskType || '')
      .trim()
      .toUpperCase()
    return normalized === 'DEVELOPMENT'
  }

  const getIndicatorMappedTaskType = (indicator: StrategicIndicator): string => {
    // 2026-11-18（学院页签权重合计口径修复）：优先读行级后端富化 taskType。
    // /indicators 列表逐行携带指标自身任务的 task_type（服务端直查 sys_task，无
    // /tasks 列表的 org 权限过滤），与下方两个任务映射读的是同一个库字段——
    // 职能部门/战略部登录时映射本就命中（值相同，零变化）；学院填报人登录时
    // /tasks/by-cycle、/tasks/by-plan 被 filterTasksByPermission 过滤（学院链任务
    // createdByOrg=战略部 ≠ 填报人 org），映射对学院行恒空，旧逻辑落到 type2 兜底
    // （后端库表已移除 type2，前端缺省『基础性』），发展性行被误判为基础性。
    const rowTaskType = String(
      (indicator as StrategicIndicator & { taskType?: string }).taskType || ''
    ).trim()
    if (rowTaskType) {
      return rowTaskType
    }
    const indicatorTaskId = getIndicatorTaskId(indicator)
    if (!indicatorTaskId) {
      return ''
    }
    return (
      currentPlanTaskTypeMap.value[indicatorTaskId] ||
      backendTaskTypeMap.value[indicatorTaskId] ||
      ''
    )
  }

  const getTaskCategoryLabel = (taskType?: string): '基础性' | '发展性' => {
    if (isBasicTaskType(taskType)) {
      return '基础性'
    }
    return '发展性'
  }

  const getIndicatorCategoryLabel = (indicator: StrategicIndicator): '基础性' | '发展性' => {
    return getTaskCategoryLabel(getIndicatorMappedTaskType(indicator))
  }

  const isBasicIndicatorForCurrentRules = (indicator: StrategicIndicator): boolean => {
    const mappedTaskType = getIndicatorMappedTaskType(indicator)
    if (mappedTaskType) {
      return isBasicTaskType(mappedTaskType)
    }

    // 兜底：任务类型映射尚未返回时，回退到当前展示标签，避免页面临时显示 0 / 100。
    return String(indicator.type2 || '').trim() === '基础性'
  }

  const buildTaskTypeMap = (tasks: Array<Record<string, unknown>>): Record<string, string> => {
    const map: Record<string, string> = {}
    tasks.forEach(task => {
      const taskId = normalizeTaskId(
        (task as { taskId?: string | number; id?: string | number }).taskId
      )
      const fallbackTaskId = normalizeTaskId((task as { id?: string | number }).id)
      const taskType = String((task as { taskType?: string }).taskType || '').trim()
      const key = taskId || fallbackTaskId
      if (key && taskType) {
        map[key] = taskType
      }
    })
    return map
  }

  const buildTaskIdSet = (tasks: Array<Record<string, unknown>>): string[] => {
    return tasks
      .map(
        task =>
          normalizeTaskId((task as { taskId?: string | number; id?: string | number }).taskId) ||
          normalizeTaskId((task as { id?: string | number }).id)
      )
      .filter(Boolean)
  }

  /**
   * 2026-11-09（页签分流）：taskId -> planId 映射。
   *
   * <p>后端 TaskResponse 直接带 planId（任务表的 plan_id 外键），前端据此把「指标」和
   * 「计划」关联起来：学院口径要按「该学院该计划」圈定行集，而指标行上没有计划字段。</p>
   */
  const buildTaskPlanMap = (tasks: Array<Record<string, unknown>>): Record<string, number> => {
    const map: Record<string, number> = {}
    tasks.forEach(task => {
      const taskId = normalizeTaskId(
        (task as { taskId?: string | number; id?: string | number }).taskId
      )
      const fallbackTaskId = normalizeTaskId((task as { id?: string | number }).id)
      const planId = Number((task as { planId?: number | string | null }).planId)
      const key = taskId || fallbackTaskId
      if (key && Number.isFinite(planId) && planId > 0) {
        map[key] = planId
      }
    })
    return map
  }

  const loadBackendTaskTypeMap = async (options: { force?: boolean } = {}) => {
    taskTypeMapLoading.value = true
    try {
      const byYearResponse = await strategicApi.getTasksByYear(timeContext.currentYear, {
        force: options.force
      })
      if (
        byYearResponse?.success &&
        Array.isArray(byYearResponse.data) &&
        byYearResponse.data.length > 0
      ) {
        const taskRows = byYearResponse.data as Array<Record<string, unknown>>
        backendTaskTypeMap.value = buildTaskTypeMap(taskRows)
        // 2026-11-09（页签分流）：同一次任务列表同时建立「task → 计划」映射，
        // 学院口径要靠它判断一行指标是否属于该学院的当前计划。不额外发请求。
        backendTaskPlanMap.value = buildTaskPlanMap(taskRows)
        return
      }

      // 兼容回退：部分环境按年查询任务为空（周期口径不一致），改用全量任务建立映射
      const allTasksResponse = await strategicApi.getAllTasks({ force: options.force })
      if (allTasksResponse?.success && Array.isArray(allTasksResponse.data)) {
        const taskRows = allTasksResponse.data as Array<Record<string, unknown>>
        backendTaskTypeMap.value = buildTaskTypeMap(taskRows)
        backendTaskPlanMap.value = buildTaskPlanMap(taskRows)
        return
      }

      backendTaskTypeMap.value = {}
      backendTaskPlanMap.value = {}
    } catch (error) {
      backendTaskTypeMap.value = {}
      backendTaskPlanMap.value = {}
      logger.error('[StrategicTaskView] 加载后端任务类型失败:', error)
    } finally {
      taskTypeMapLoading.value = false
    }
  }

  const loadCurrentPlanTaskScope = async (options: { force?: boolean } = {}) => {
    const dept = selectedDepartment.value
    if (!dept) {
      currentPlanScopeLoading.value = false
      return
    }

    currentPlanScopeLoading.value = true
    const currentPlan = findCurrentPlanByDepartment()
    const planId = currentPlan?.id

    if (!planId) {
      currentPlanTaskTypeMap.value = {}
      currentPlanTaskIdSet.value = new Set()
      currentPlanScopeLoading.value = false
      return
    }

    try {
      const scope = await fetchWithCache({
        key: buildQueryKey('task', 'scope', {
          department: dept,
          planId: String(planId),
          year: timeContext.currentYear
        }),
        policy: {
          ttlMs: 2 * 60 * 1000,
          scope: 'memory',
          dedupeWindowMs: 1000,
          tags: ['task.scope', `task.scope.${planId}`, 'plan.detail']
        },
        force: options.force === true,
        fetcher: async () => {
          const response = await strategicApi.getTasksByPlanId(planId)
          if (!response?.success || !Array.isArray(response.data)) {
            return {
              taskTypeMap: {} as Record<string, string>,
              taskIdSet: [] as string[]
            }
          }
          const planTaskMap = buildTaskTypeMap(response.data as Array<Record<string, unknown>>)
          const planTaskIds = buildTaskIdSet(response.data as Array<Record<string, unknown>>)
          return {
            taskTypeMap: planTaskMap,
            // 计划范围判断只依赖 task 主键，不应被 taskType 缺失误伤。
            taskIdSet: planTaskIds
          }
        }
      })

      currentPlanTaskTypeMap.value = scope.taskTypeMap
      currentPlanTaskIdSet.value = new Set(scope.taskIdSet)
    } catch (error) {
      currentPlanTaskTypeMap.value = {}
      currentPlanTaskIdSet.value = new Set()
      logger.error('[StrategicTaskView] 加载当前计划任务范围失败:', error)
    } finally {
      currentPlanScopeLoading.value = false
    }
  }

  const isIndicatorInCurrentPlanScope = (indicator: StrategicIndicator): boolean => {
    const indicatorTaskId = getIndicatorTaskId(indicator)
    if (!indicatorTaskId) {
      return false
    }
    if (currentPlanTaskIdSet.value.size === 0) {
      // 存在当前计划但任务列表为空时，按严格口径不计入当前计划范围。
      const hasCurrentPlan = Boolean(findCurrentPlanByDepartment()?.id)
      return !hasCurrentPlan
    }
    return currentPlanTaskIdSet.value.has(indicatorTaskId)
  }

  const matchFunctionalDepartmentName = (candidate?: string | null): string => {
    const normalized = normalizeDepartmentName(candidate)
    if (!normalized) {
      return ''
    }

    return (
      functionalDepartments.value.find(dept => normalizeDepartmentName(dept) === normalized) || ''
    )
  }

  const resolveRouteApprovalDepartment = async (): Promise<string> => {
    if (!orgStore.loaded || orgStore.departments.length === 0) {
      await orgStore.loadDepartments()
    }

    const queryDepartment = matchFunctionalDepartmentName(
      getRouteQueryText(route.query.approvalDepartment)
    )
    if (queryDepartment) {
      return queryDepartment
    }

    const approvalEntityType = getRouteQueryText(route.query.approvalEntityType).toUpperCase()
    const approvalEntityId = getRouteQueryText(route.query.approvalEntityId)
    if (approvalEntityType !== 'PLAN' || !approvalEntityId) {
      return ''
    }

    const cachedPlan =
      planStore.plans.find(
        plan => String((plan as Record<string, unknown>).id) === approvalEntityId
      ) || null
    const plan =
      cachedPlan ||
      (await planStore.loadPlanDetails(approvalEntityId, {
        force: true,
        background: true
      }))

    const planRecord = (plan || {}) as Record<string, unknown>
    const directDepartment = matchFunctionalDepartmentName(
      String(planRecord.targetOrgName || planRecord.orgName || '')
    )
    if (directDepartment) {
      return directDepartment
    }

    const planOrgId = Number(
      planRecord.targetOrgId ??
        planRecord.target_org_id ??
        planRecord.orgId ??
        planRecord.org_id ??
        NaN
    )
    if (!Number.isFinite(planOrgId) || planOrgId <= 0) {
      return ''
    }

    return matchFunctionalDepartmentName(departmentIdNameMap.value.get(String(planOrgId)) || '')
  }

  async function syncSelectedDepartmentFromRoute(): Promise<void> {
    const routeApprovalDepartment = await resolveRouteApprovalDepartment()
    if (!routeApprovalDepartment) {
      return
    }

    if (selectedDepartment.value !== routeApprovalDepartment) {
      selectedDepartment.value = routeApprovalDepartment
      persistSelectedDepartment(routeApprovalDepartment)
    }

    if (getRouteQueryText(route.query.approvalDepartment)) {
      const nextQuery = { ...route.query }
      delete nextQuery.approvalDepartment
      await router.replace({ query: nextQuery })
    }
  }

  watch(
    () => [
      route.query.approvalDepartment,
      route.query.approvalEntityType,
      route.query.approvalEntityId,
      functionalDepartments.value.length
    ],
    () => {
      if (
        getRouteQueryText(route.query.approvalDepartment) ||
        (getRouteQueryText(route.query.approvalEntityType).toUpperCase() === 'PLAN' &&
          getRouteQueryText(route.query.approvalEntityId))
      ) {
        void syncSelectedDepartmentFromRoute()
      }
    },
    { immediate: true }
  )

  const normalizedIndicators = computed(() =>
    strategicStore.indicators.map(i => ({
      ...i,
      ownerDept: normalizeDepartmentName(i.ownerDept),
      responsibleDept: normalizeDepartmentName(i.responsibleDept)
    }))
  )

  watch(
    () => timeContext.currentYear,
    () => {
      invalidateQueries(['task.scope'])
    }
  )

  // 计算当前选中部门的基础性任务指标权重总和（用于下发验证）
  // 基础性判定以「后端真实 task_type=BASIC」为准
  // 2026-10-29 用户定案：恢复基础性口径——PR#92 的「计划内全部=100」改造不采纳
  const departmentTotalWeight = computed(() => {
    if (!selectedDepartment.value) {
      return 0
    }

    const deptIndicators = indicators.value.filter(i => isBasicIndicatorForCurrentRules(i))

    // 计算权重之和
    return deptIndicators.reduce((sum, i) => sum + Number(i.weight || 0), 0)
  })

  const ensurePlanCanDistribute = (): boolean => {
    if (departmentTotalWeight.value !== 100) {
      ElMessage.warning(`基础性任务指标权重合计必须为100%，当前为${departmentTotalWeight.value}`)
      return false
    }
    return true
  }

  // 整体状态：直接使用 Plan 的状态，不再根据指标状态混合计算
  // 兼容后端大写状态和 Plan 模块的小写状态
  const overallStatus = computed(() => {
    // 2026-10-31 P-02-①（学院页签计划状态纠偏）：学院页签头部展示的是
    // 「当前职能部门 → 选中学院」的 FUNC_TO_COLLEGE 子计划状态
    // （resolveSelectedCollegeReportScope 同源解析），不再误读职能部门自身
    // STRAT_TO_FUNC 计划——自身计划回退草稿时头部曾误显「草稿」。
    // 子计划解析失败（未匹配）保守显示「未下发」。职能页签口径原样保留。
    if (isCollegePlanContextActive.value) {
      const collegeStatus = effectivePlanStatus.value
      if (!collegeStatus) {
        return { label: '未下发', type: 'info' }
      }
      return getPlanStatusDisplay(collegeStatus) || { label: String(collegeStatus), type: 'info' }
    }

    const planStatus = currentPlanStatus.value
    if (!planStatus) {
      return { label: '暂无指标', type: 'info' }
    }

    return getPlanStatusDisplay(planStatus) || { label: String(planStatus), type: 'info' }
  })

  // 获取当前选中部门对应的 Plan（包含审批实例信息）
  const currentPlan = computed(() => {
    return findCurrentPlanByDepartment()
  })

  const currentDepartmentOrgId = computed(() => resolveDepartmentIdByName(selectedDepartment.value))

  const currentPlanReportSummary = ref<{
    id: number
    workflowInstanceId?: number | null
    currentTaskId?: number | null
    workflowStatus?: string | null
    currentStepName?: string | null
    currentApproverName?: string | null
    canWithdraw?: boolean
    status?: string | null
  } | null>(null)
  // 2026-11-11（阻断 D-02 上报互斥跨口径串台）：学院子计划的上报审批摘要**专用存储**。
  // 共享的 currentPlanReportSummary 会被职能部门口径的刷新链（refreshCurrentDepartmentView /
  // 心跳轻刷新 / 审批刷新，均不带 collegeScope）覆盖成 FUNC_DEPT 计划的摘要——
  // 纪委办 FUNC_DEPT 上报在审时，计算机学院（自身上报已 APPROVED、无任何在审）的
  // 异动入口曾被误锁。学院摘要只由 collegeScope 查询写入（selectCollege / 切学院页签触发，
  // 计划 705489 等各自独立），互斥判定按页签上下文取用，两个口径互不串台。
  const collegeScopePlanReportSummary = ref<{
    id: number
    workflowInstanceId?: number | null
    currentTaskId?: number | null
    workflowStatus?: string | null
    currentStepName?: string | null
    currentApproverName?: string | null
    canWithdraw?: boolean
    status?: string | null
  } | null>(null)
  const latestPlanReportSummary = ref<{ id: number } | null>(null)

  // 2026-10-28 迭代计划 M2：审批看板显示当前填报周期——上级看下级数据时能判断数据归属周期。
  // 2026-10-30 用户定案：文案统一为「当前填报周期：YYYY年M月」，由共享组件 ReportCycleTag
  // 负责格式化，这里只存原始 YYYYMM；站内任务 / 指标下发 / 指标填报三页共用同一组件与文案。
  // 数据源 = 计划详情 dispatchMonth（后端按计划审批实例完成时刻所在月计算，1667bac），
  // 与指标填报页起算月同源，避免前端自算 1/12 月边界算错（计划文档「风险与注意 2」）。
  const reportMonth = ref('')
  const reportMonthCache = new Map<string, string>()
  // 2026-11-13（学院口径）：reportMonth 的 watch 已移至 effectivePlanContext 之后
  // （下方「当前填报周期数据源分流」处）——getter 需读取 isCollegePlanContextActive /
  // selectedCollegeDispatchPlanId（均声明在其后），且 immediate: true 会在注册时立即求值，
  // 前置在此会 TDZ。reportMonth / reportMonthCache 仅是 ref/Map，留在原位无影响。

  const approvalWorkflowReportSummary = computed(() => {
    const currentWorkflowInstanceId = Number(
      currentPlanReportSummary.value?.workflowInstanceId ?? NaN
    )
    const currentStatus = String(
      currentPlanReportSummary.value?.workflowStatus || currentPlanReportSummary.value?.status || ''
    )
      .trim()
      .toUpperCase()

    if (
      currentPlanReportSummary.value?.id &&
      Number.isFinite(currentWorkflowInstanceId) &&
      currentWorkflowInstanceId > 0 &&
      currentStatus !== 'DRAFT'
    ) {
      return currentPlanReportSummary.value
    }

    // 当前轮次摘要即使还没拿到完整 workflow 绑定，也应该优先用于页面态展示，
    // 避免旧的 latest 记录把刚提交/刚撤回的当前状态覆盖掉。
    if (currentPlanReportSummary.value) {
      return currentPlanReportSummary.value
    }

    return latestPlanReportSummary.value
  })

  function hasWorkflowBinding(
    summary:
      | {
          id?: number | null
          workflowInstanceId?: number | null
          currentTaskId?: number | null
          workflowStatus?: string | null
          status?: string | null
          currentStepName?: string | null
        }
      | null
      | undefined
  ): boolean {
    if (!summary?.id) {
      return false
    }

    const workflowInstanceId = Number(summary.workflowInstanceId ?? NaN)
    if (Number.isFinite(workflowInstanceId) && workflowInstanceId > 0) {
      return true
    }

    const currentTaskId = Number(summary.currentTaskId ?? NaN)
    if (Number.isFinite(currentTaskId) && currentTaskId > 0) {
      return true
    }

    const workflowStatus = String(summary.workflowStatus || summary.status || '')
      .trim()
      .toUpperCase()
    if (workflowStatus && workflowStatus !== 'DRAFT') {
      return true
    }

    return Boolean(String(summary.currentStepName || '').trim())
  }

  const hasApprovalWorkflowReportBinding = computed(() =>
    hasWorkflowBinding(
      approvalWorkflowReportSummary.value as
        | {
            id?: number | null
            workflowInstanceId?: number | null
            currentTaskId?: number | null
            workflowStatus?: string | null
            status?: string | null
            currentStepName?: string | null
          }
        | null
        | undefined
    )
  )

  const shouldPreferCurrentReportWorkflow = computed(() => {
    const reportWorkflowStatus = String(
      approvalWorkflowReportSummary.value?.workflowStatus ||
        approvalWorkflowReportSummary.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()

    // 2026-10-31 定稿（审批状态接上报链）：上报摘要报出 SUBMITTED 即视为上报链权威——
    // 即使 workflow 绑定信息（实例 ID/待办任务）还没取全，也不让计划级下发链状态顶掉它；
    // WITHDRAWN 同理（「上报已撤回」只有上报链自己知道，下发链只会报已完成）。
    if (reportWorkflowStatus === 'SUBMITTED' || reportWorkflowStatus === 'WITHDRAWN') {
      return true
    }

    return (
      hasApprovalWorkflowReportBinding.value &&
      (['PENDING', 'IN_REVIEW'].includes(reportWorkflowStatus) ||
        Boolean(approvalWorkflowReportSummary.value?.currentTaskId) ||
        Boolean(String(approvalWorkflowReportSummary.value?.currentStepName || '').trim()))
    )
  })

  // 获取当前选中部门对应的 Plan 状态
  const currentPlanStatus = computed(() => {
    return normalizePlanStatus(currentPlan.value?.status)
  })

  const currentApprovalWorkflowStatus = computed(() => {
    if (shouldPreferCurrentReportWorkflow.value) {
      return String(
        approvalWorkflowReportSummary.value?.workflowStatus ||
          approvalWorkflowReportSummary.value?.status ||
          preloadedPlanWorkflowDetail.value?.status ||
          currentPlan.value?.workflowStatus ||
          currentPlan.value?.status ||
          ''
      )
        .trim()
        .toUpperCase()
    }

    return String(
      preloadedPlanWorkflowDetail.value?.status ||
        currentPlan.value?.workflowStatus ||
        currentPlan.value?.status ||
        approvalWorkflowReportSummary.value?.workflowStatus ||
        approvalWorkflowReportSummary.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()
  })

  // 2026-10-24 用户定案：计划审批中（下发审批待负责人/校领导处理）内容冻结——
  // 「新增行」与行内「+」对填报人锁死；审批通过走异动链、驳回/撤回后自动放开。
  const isCurrentPlanUnderApproval = computed(() =>
    ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(currentApprovalWorkflowStatus.value)
  )

  const currentApprovalStepName = computed(() => {
    if (shouldPreferCurrentReportWorkflow.value) {
      return String(
        approvalWorkflowReportSummary.value?.currentStepName ||
          preloadedPlanWorkflowDetail.value?.currentStepName ||
          (currentPlan.value as { currentStepName?: string } | null)?.currentStepName ||
          ''
      ).trim()
    }

    return String(
      preloadedPlanWorkflowDetail.value?.currentStepName ||
        (currentPlan.value as { currentStepName?: string } | null)?.currentStepName ||
        approvalWorkflowReportSummary.value?.currentStepName ||
        ''
    ).trim()
  })

  const currentApprovalApproverName = computed(() => {
    if (shouldPreferCurrentReportWorkflow.value) {
      return String(
        (approvalWorkflowReportSummary.value as { currentApproverName?: string | null } | null)
          ?.currentApproverName ||
          preloadedPlanWorkflowDetail.value?.currentApproverName ||
          ((currentPlan.value as { currentApproverName?: string } | null)?.currentApproverName ??
            '') ||
          ''
      ).trim()
    }

    return String(
      preloadedPlanWorkflowDetail.value?.currentApproverName ||
        ((currentPlan.value as { currentApproverName?: string } | null)?.currentApproverName ??
          '') ||
        (approvalWorkflowReportSummary.value as { currentApproverName?: string | null } | null)
          ?.currentApproverName ||
        ''
    ).trim()
  })

  const currentApprovalFlowName = computed(() => {
    return String(
      preloadedPlanWorkflowDetail.value?.flowName ||
        preloadedPlanWorkflowDetail.value?.definitionName ||
        approvalWorkflowPreview.value?.workflowName ||
        ''
    ).trim()
  })

  const currentApprovalStepPreview = computed(() => {
    const stepName = normalizeWorkflowStepName(currentApprovalStepName.value)
    if (!stepName || !approvalWorkflowPreview.value?.steps?.length) {
      return null
    }

    return (
      approvalWorkflowPreview.value.steps.find(
        step => normalizeWorkflowStepName(step.stepName) === stepName
      ) || null
    )
  })

  const preloadedPlanWorkflowDetail = ref<WorkflowInstanceDetailResponse | null>(null)
  const approvalStatusPopoverLoading = ref(false)
  const currentApprovalRuntimeCandidateNames = ref<string[]>([])
  const approvalCandidateCache = new Map<string, string[]>()
  const canLookupWorkflowUsers = computed(() => authStore.userRole === 'strategic_dept')

  const normalizeOrgRoleUserDisplayName = (user: {
    realName?: unknown
    name?: unknown
    username?: unknown
  }): string => {
    return String(user.realName || user.name || user.username || '').trim()
  }

  async function loadCurrentApprovalRuntimeCandidateNames(): Promise<void> {
    const orgId = resolveExpectedApproverOrgIdForCurrentPlan()
    const roleCodes = resolveExpectedApproverRoleCodesForCurrentPlan()
    if (!canLookupWorkflowUsers.value || !orgId || roleCodes.length === 0) {
      currentApprovalRuntimeCandidateNames.value = []
      return
    }

    const cacheKey = `${orgId}::${roleCodes.slice().sort().join(',')}`
    const cached = approvalCandidateCache.get(cacheKey)
    if (cached) {
      currentApprovalRuntimeCandidateNames.value = cached
      return
    }

    try {
      const users = await getUsersByOrgId(orgId)
      const names = users
        .filter(user => user.isActive !== false)
        .filter(user => {
          const userRoles = Array.isArray(user.roles) ? user.roles.filter(Boolean) : []
          return roleCodes.some(roleCode => userRoles.includes(roleCode))
        })
        .map(user => normalizeOrgRoleUserDisplayName(user))
        .filter(Boolean)

      const uniqueNames = [...new Set(names)]
      approvalCandidateCache.set(cacheKey, uniqueNames)
      currentApprovalRuntimeCandidateNames.value = uniqueNames
    } catch (error) {
      currentApprovalRuntimeCandidateNames.value = []
      logger.warn('[StrategicTaskView] 加载页面级审批候选人失败:', {
        orgId,
        roleCodes,
        error
      })
    }
  }

  const currentApprovalCandidateNames = computed(() => {
    if (currentApprovalRuntimeCandidateNames.value.length > 0) {
      return currentApprovalRuntimeCandidateNames.value
    }

    const candidates = currentApprovalStepPreview.value?.candidateApprovers
    if (!Array.isArray(candidates) || candidates.length === 0) {
      return []
    }

    return candidates
      .map(candidate => normalizePreviewCandidateDisplayName(candidate))
      .filter(Boolean)
  })

  watch(
    () => [
      currentApprovalStepName.value,
      resolveExpectedApproverOrgIdForCurrentPlan(),
      resolveExpectedApproverRoleCodesForCurrentPlan().join('|')
    ],
    () => {
      void loadCurrentApprovalRuntimeCandidateNames()
    },
    { immediate: true }
  )

  const approvalFlowStatusMeta = computed(() => {
    const workflowStatus = currentApprovalWorkflowStatus.value
    const stepName = currentApprovalStepName.value
    const approverName = currentApprovalApproverName.value
    const candidateNames = currentApprovalCandidateNames.value

    // PR#83 头部「审批状态」与学院页签「上报状态」列逐态对齐的旧口径已被
    // 2026-11-13（上报进度按归口部门收口）取代：学院页签「审批状况」签数据源由
    // 行级 fills 聚合（getIndicatorFillHistory 恒不带 functionalOrgId = 全院报告聚合，
    // 选了职能部门也显示全院口径）改为任务1收口后的 collegeScopePlanReportSummary
    // （学院×部门独立报告状态）。未填报/草稿/审批中/已上报/已回退映射既有文案
    // （resolveCollegeReportApprovalStatusMeta，零新文案）。行级 fills 聚合
    // （currentPlanFillApprovalSummary + refreshCurrentPlanFillApprovalSummary）保留：
    // 其 invalidate+notify 副作用驱动「上报状态」单元格同源刷新。

    // 2026-10-24 用户定案（学院隔离 + C 项口径）：学院页签标签名「审批状况」，
    // 状态聚合 = 该学院的「上报审批 + 异动审批」合并视角——两者互斥：
    // 异动在审时上报被锁（不会同时存在两条在途），异动在审优先显示；
    // 无在途时按所选部门的上报状态显示——绝不回落到计划级/其他实例的状态
    // （否则宣传部上下文会把自己上报给战略部的环节显示到马院语境里，互相掺杂）。
    if (collegeFillStatusScope.value) {
      // 异动审批在审（该部门上下文的异动实例）：优先级最高，互斥锁生效的可见信号
      const mutationPending = departmentMutationPendingApprovals.value
      if (mutationPending.length > 0) {
        const top = mutationPending[0]
        return {
          label: `异动审批中 · ${String(top.currentStepName || '').trim()}`.replace(/ ·\s*$/, ''),
          tagType: 'warning' as const,
          description: '该学院存在进行中的异动审批；异动期间上报提交被锁定。'
        }
      }

      return resolveCollegeReportApprovalStatusMeta({
        reportSummary: collegeScopePlanReportSummary.value
      })
    }

    // 2026-10-30（纯附加）：职能部门页签对齐学院页签的异动优先语义——
    // 当前部门上下文存在在途异动审批时优先显示「异动审批中 · 当前节点」，
    // 否则职能部门页签会继续显示计划级状态（如「已完成审批」），与悬浮卡片矛盾。
    // 学院页签分支（上方 collegeFillStatusScope）原样保留，此处仅在非学院页签生效。
    if (!collegeFillStatusScope.value && departmentMutationPendingApprovals.value.length > 0) {
      const top = departmentMutationPendingApprovals.value[0]
      return {
        label: `异动审批中 · ${String(top.currentStepName || '').trim()}`.replace(/ ·\s*$/, ''),
        tagType: 'warning' as const,
        description: '当前部门存在进行中的异动审批；异动期间下发/上报提交被锁定。'
      }
    }

    if (
      workflowStatus === 'APPROVED' ||
      workflowStatus === 'COMPLETED' ||
      workflowStatus === 'FINISHED'
    ) {
      return {
        label: '已完成审批',
        tagType: 'success' as const,
        description: '当前计划审批流程已完成。'
      }
    }

    // 2026-10-31 定稿（审批状态接上报链）：上报链撤回单列——
    // WITHDRAWN 在上报链语境是「上报已撤回，等重新上报」，不是计划链的「已回退」，
    // 也不应被下发链的「已完成审批」遮住（shouldPreferCurrentReportWorkflow 已放行 WITHDRAWN）。
    if (workflowStatus === 'WITHDRAWN' && shouldPreferCurrentReportWorkflow.value) {
      return {
        label: '上报已撤回（待重新上报）',
        tagType: 'warning' as const,
        description: '本轮上报已被撤回，等待重新上报。'
      }
    }

    if (
      workflowStatus === 'REJECTED' ||
      workflowStatus === 'RETURNED' ||
      workflowStatus === 'WITHDRAWN' ||
      workflowStatus === 'CANCELLED'
    ) {
      return {
        label: '已回退',
        tagType: 'danger' as const,
        description: stepName ? `当前流程已在“${stepName}”环节退回。` : '当前计划审批流程已回退。'
      }
    }

    if (
      stepName ||
      approverName ||
      workflowStatus === 'PENDING' ||
      workflowStatus === 'IN_REVIEW' ||
      workflowStatus === 'SUBMITTED'
    ) {
      // 2026-10-31 定稿：上报链在途 → 「上报审批中 · 节点名」（与「异动审批中 · 节点名」同构）；
      // 计划级下发链在途保持原「待X审批」口径
      const label =
        shouldPreferCurrentReportWorkflow.value &&
        ['SUBMITTED', 'IN_REVIEW', 'PENDING'].includes(workflowStatus)
          ? `上报审批中 · ${stepName}`.replace(/ ·\s*$/, '')
          : formatPendingApprovalLabel(stepName)

      return {
        label,
        tagType: 'warning' as const,
        description:
          candidateNames.length > 0
            ? `当前节点有 ${candidateNames.length} 位可审批人。`
            : stepName
              ? `当前节点：${stepName}`
              : '当前计划正在审批中。'
      }
    }

    if (hasApprovalWorkflowReportBinding.value) {
      return {
        label: '查看流程',
        tagType: 'info' as const,
        description: '当前计划已有审批记录，可进入审批中心查看。'
      }
    }

    return {
      label: '未发起流程',
      tagType: 'info' as const,
      description: '当前计划还未发起审批流程。'
    }
  })

  function resolveExpectedApproverRoleCodesForCurrentPlan(): string[] {
    const stepName = String(
      approvalWorkflowReportSummary.value?.currentStepName ||
        preloadedPlanWorkflowDetail.value?.currentStepName ||
        (currentPlan.value as { currentStepName?: string } | null)?.currentStepName ||
        ''
    ).trim()

    if (!stepName) {
      return []
    }

    if (
      stepName.includes('职能部门审批') ||
      stepName.includes('职能部门终审') ||
      stepName.includes('二级学院审批')
    ) {
      return ['ROLE_APPROVER']
    }

    if (stepName.includes('战略发展部')) {
      return ['ROLE_STRATEGY_DEPT_HEAD']
    }

    if (stepName.includes('分管校领导') || stepName.includes('学院院长')) {
      return ['ROLE_VICE_PRESIDENT']
    }

    return []
  }

  function resolveExpectedApproverOrgIdForCurrentPlan(): number | null {
    const plan = currentPlan.value as
      | ({
          currentStepName?: string
          createdByOrgId?: string | number
          targetOrgId?: string | number
        } & Record<string, unknown>)
      | null

    const stepName = String(
      approvalWorkflowReportSummary.value?.currentStepName ||
        preloadedPlanWorkflowDetail.value?.currentStepName ||
        plan?.currentStepName ||
        ''
    ).trim()
    if (!stepName) {
      return null
    }

    if (stepName.includes('战略发展部')) {
      const sourceOrgId = Number(
        preloadedPlanWorkflowDetail.value?.sourceOrgId ?? plan?.createdByOrgId ?? NaN
      )
      return Number.isFinite(sourceOrgId) && sourceOrgId > 0 ? sourceOrgId : null
    }

    if (
      stepName.includes('职能部门审批') ||
      stepName.includes('职能部门终审') ||
      stepName.includes('二级学院审批')
    ) {
      const targetOrgId = Number(
        preloadedPlanWorkflowDetail.value?.targetOrgId ?? plan?.targetOrgId ?? NaN
      )
      return Number.isFinite(targetOrgId) && targetOrgId > 0 ? targetOrgId : null
    }

    return null
  }

  const hydratingPlanDetail = ref(false)
  const departmentViewRequestId = ref(0)
  const departmentViewLoadingRequestId = ref(0)
  let currentPlanReportSummaryPromise: Promise<{
    currentReport: Awaited<ReturnType<typeof indicatorFillApi.getCurrentMonthPlanReport>>
    latestReport: Awaited<ReturnType<typeof indicatorFillApi.getLatestCurrentMonthPlanReport>>
  }> | null = null
  let currentPlanReportSummaryKey = ''

  async function syncCurrentPlanReportSummaries(
    options: { force?: boolean; collegeScope?: boolean } = {}
  ): Promise<void> {
    // 2026-10-19 修复：二级学院 tab 查看的是「职能部门→学院」的上报，报告挂在
    // FUNC_TO_COLLEGE 计划下（如 纪委办→计算机学院 403757），与左侧职能部门自身的
    // STRAT_TO_FUNC 计划不同。此前恒按部门 plan+org 查询，学院链路的自评/说明永远为空。
    const collegeScope = options.collegeScope === true ? resolveSelectedCollegeReportScope() : null
    const planId =
      options.collegeScope === true
        ? Number(collegeScope?.planId ?? NaN)
        : Number(currentPlan.value?.id ?? NaN)
    const reportOrgId =
      options.collegeScope === true
        ? Number(collegeScope?.orgId ?? NaN)
        : Number(currentDepartmentOrgId.value ?? NaN)
    if (
      !(Number.isFinite(planId) && planId > 0 && Number.isFinite(reportOrgId) && reportOrgId > 0)
    ) {
      currentPlanReportSummary.value = null
      latestPlanReportSummary.value = null
      // 2026-11-11（D-02）：collegeScope 查询目标解析失败（未选学院 / 子计划未匹配）
      // 同样要清空学院专用摘要，避免带着上一个学院的上报状态误判互斥锁。
      if (options.collegeScope === true) {
        collegeScopePlanReportSummary.value = null
      }
      return
    }

    // 2026-11-13（学院上报按归口部门分批提交）：collegeScope 查询追加 functionalOrgId
    // （学院页签右侧下拉所选归口部门，与 collegeDispatchDeptEffective 同源解析）——
    // 后端新契约 GET /reports/plan/{planId}?functionalOrgId=（传了=只看该部门报告），
    // 学院×部门=独立报告与审批链，摘要必须按部门收口；未选部门（两选未齐）传 null
    // = 聚合口径，保持既有行为。collegeDispatchDeptEffective 声明在本文件更后位置
    // （学院页签下拉区），computed 惰性求值 + 函数体运行期取值，无 TDZ。
    const collegeFunctionalOrgId =
      options.collegeScope === true
        ? resolveDepartmentIdByName(collegeDispatchDeptEffective.value)
        : null

    const cacheKey = collegeFunctionalOrgId
      ? `${planId}:${reportOrgId}:${timeContext.currentYear}:fno:${collegeFunctionalOrgId}`
      : `${planId}:${reportOrgId}:${timeContext.currentYear}`
    if (
      !options.force &&
      currentPlanReportSummaryPromise &&
      currentPlanReportSummaryKey === cacheKey
    ) {
      logger.debug('[StrategicTaskView] reuse plan report summaries request', { cacheKey })
      const summaries = await currentPlanReportSummaryPromise
      currentPlanReportSummary.value = summaries.currentReport
      latestPlanReportSummary.value = summaries.latestReport
      return
    }

    currentPlanReportSummaryKey = cacheKey
    logger.debug('[StrategicTaskView] load plan report summaries', {
      planId,
      reportOrgId,
      year: timeContext.currentYear,
      functionalOrgId: collegeFunctionalOrgId ?? null,
      force: options.force === true
    })
    currentPlanReportSummaryPromise = indicatorFillApi.getCurrentMonthPlanReportSummaries(
      planId,
      reportOrgId,
      undefined,
      collegeFunctionalOrgId ?? undefined
    )

    try {
      const summaries = await currentPlanReportSummaryPromise
      currentPlanReportSummary.value = summaries.currentReport
      latestPlanReportSummary.value = summaries.latestReport
      // 2026-11-11（D-02）：collegeScope 查询结果另存学院专用摘要。职能部门口径的
      // 后续刷新只覆盖共享摘要（自评进度列等 UI 回显仍走共享摘要 + 切页签重拉），
      // 学院互斥判定不再被 FUNC_DEPT 口径的在审状态串台。
      if (options.collegeScope === true) {
        collegeScopePlanReportSummary.value = summaries.currentReport
      }
    } finally {
      currentPlanReportSummaryPromise = null
    }
  }

  const hydrateCurrentPlanWorkflowState = async (options: { force?: boolean } = {}) => {
    const planId = Number(currentPlan.value?.id ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      return
    }

    const status = currentPlanStatus.value
    // 2026-10-10 跨窗口实时修复：状态守卫读的是本地（可能过期的）计划状态。
    // 他窗"重新发起审批"时本窗状态是 DRAFT/已回退，若守卫拦下 force 刷新，
    // 详情永远拉不回来。force 是明确的"有变更要收敛"信号，必须放行。
    if (!options.force && status !== 'PENDING' && status !== 'DISTRIBUTED') {
      return
    }

    const plan = currentPlan.value as
      | (typeof currentPlan.value & {
          canWithdraw?: boolean
          workflowInstanceId?: number
          currentTaskId?: number
        })
      | null

    const needHydration =
      options.force ||
      (status === 'PENDING' && typeof plan?.canWithdraw !== 'boolean') ||
      plan?.workflowInstanceId == null ||
      plan?.currentTaskId == null

    if (!needHydration || hydratingPlanDetail.value) {
      return
    }

    hydratingPlanDetail.value = true
    try {
      await planStore.loadPlanDetails(planId, { force: true, background: true })
    } catch (error) {
      logger.warn('[StrategicTaskView] 预加载 Plan 工作流详情失败:', { planId, error })
    } finally {
      hydratingPlanDetail.value = false
    }
  }

  const refreshCurrentDepartmentView = async (
    options: { showLoading?: boolean; force?: boolean; reloadIndicators?: boolean } = {}
  ) => {
    const requestId = departmentViewRequestId.value + 1
    departmentViewRequestId.value = requestId
    logger.debug('[StrategicTaskView] refresh department view', {
      requestId,
      department: selectedDepartment.value,
      planId: currentPlan.value?.id ?? null,
      year: timeContext.currentYear,
      force: options.force === true
    })

    if (options.showLoading) {
      pageTransitionLoading.value = true
      departmentViewLoadingRequestId.value = requestId
    }

    try {
      await planStore.loadPlans({ force: options.force, background: true })
      await hydrateCurrentPlanWorkflowState()
      if (options.reloadIndicators === true || strategicStore.indicators.length === 0) {
        await strategicStore.loadIndicatorsByYear(timeContext.currentYear, {
          force: options.force
        })
      }
      // 2026-10-22：刷新/重进页面后回填「待提交新增」标记（sessionStorage 持久化）
      hydratePendingCreatedIndicators()
      await loadCurrentPlanTaskScope({ force: options.force })
      await syncCurrentPlanReportSummaries({ force: options.force })
      // 2026-11-13（学院口径上报进度）：学院上下文的审批后刷新同步重拉「学院×部门」
      // 上报摘要（refreshTaskPageAfterIndicatorMutation 会先经 resetApprovalWorkflowStateCache
      // 清空 collegeScope 摘要），否则审批状况签与上报互斥锁停留在空态直到重新选择。
      // isCollegePlanContextActive 声明在本文件更后位置，运行期取值，无 TDZ。
      if (isCollegePlanContextActive.value) {
        await syncCurrentPlanReportSummaries({ force: options.force, collegeScope: true })
        // 2026-11-13（单一状态徽标）：上报动作/审批流转后同步重拉学院下拉的上报
        // 侧状态表（force 绕过 loadKey 去重），否则徽标停留在旧阶段直到切学院。
        // refreshCollegeDeptPhaseReportStatuses 声明在本文件后部（学院页签下拉区），
        // 本函数只被运行期调用，无 TDZ。
        void refreshCollegeDeptPhaseReportStatuses({ force: true })
      }
      if (
        // 2026-11-14（学院页签撤回相位缺陷）：学院上下文激活时也必须预载工作流详情
        // —— 学院分支按子计划（selectedCollegeDispatchPlanId）强查 canWithdraw，
        // 是 collegeSubPlanCanWithdraw（按钮置灰数据源）的供给链。此前门禁只认
        // 职能部门自身计划状态，战略部自身计划恒 DRAFT 时学院页签拿不到详情。
        isCollegePlanContextActive.value ||
        currentPlanStatus.value === 'PENDING' ||
        currentPlanStatus.value === 'DISTRIBUTED' ||
        hasApprovalWorkflowReportBinding.value
      ) {
        await preloadApprovalWorkflowDetail()
      }
    } finally {
      if (options.showLoading && departmentViewLoadingRequestId.value === requestId) {
        pageTransitionLoading.value = false
        departmentViewLoadingRequestId.value = 0
      }
    }
  }

  /**
   * 2026-11-25（P1 状态签自动刷新 · 收敛轮询兜底）：导入 commit 返回后的计划视图收敛。
   *
   * <p>缺陷链（本地真机 Playwright 实证，见测试证据 2026-11-25-P1状态签自动刷新）：
   * commit 返回时响应已带 workflow APPROVED、DB 已 DISTRIBUTED，但紧随的 GET /plans
   * 列表里**还没有**本次新建的 FUNC_TO_COLLEGE 线——后端列表可见性滞后约 4~5s
   * （commit 返回后 +13ms/+130ms 采样均为旧列表，~4.8s 后才出现新线）。committed
   * 回调的一次性 force 回源全部撞在这个窗口里拿到旧快照；此后 store 层
   * （plans.length>0 早退）与 fetchWithCache 15s 快照都拦住回源，页头「计划状态」签
   * （effectivePlanStatus ← planStore.plans）停在「未下发」，直到手动刷新页面。</p>
   *
   * <p>修法（后置轮询兜底，不 sleep 硬等）：本函数按 intervalMs 间隔重试「失效
   * plan.list + force 回源」，每轮用 lib 纯函数 isImportPlanViewConverged 判定——
   * 「全部导入」按逐组 SUCCESS 回执 planId 精确判定；单条导入无 planId，按页头
   * 「计划状态」签同源状态（学院页签=子计划，职能页签=自身计划）判定。一旦收敛
   * 立即停止（通常 1~2 轮），超时放弃并留 warn 日志（等心跳/手动兜底，不无限轮询）。
   * 计划列表更新后，页签/下拉/徽标的既有响应式链（collegeDeptPlanWinnerByDept 等）
   * 自动跟着收敛，无需额外刷新。</p>
   *
   * <p>调用方（committed 回调）fire-and-forget，不阻塞弹窗关闭。声明位置在
   * isCollegePlanContextActive / effectivePlanStatus（本文件后部）之前，函数体运行期
   * 取值，无 TDZ（同 refreshCurrentDepartmentView 引用后部函数的既有模式）。</p>
   */
  const waitPlanViewConvergedAfterImport = async (
    options: {
      autoDispatch?: boolean
      expectPlanIds?: number[]
      timeoutMs?: number
      intervalMs?: number
    } = {}
  ): Promise<boolean> => {
    const timeoutMs = options.timeoutMs ?? 20000
    // 间隔小于 fetchWithCache dedupeWindowMs(1000) 是安全的：每轮先失效 plan.list，
    // 上一轮请求落地后缓存已清空；仅当上一轮请求仍在途（>900ms 的异常慢网）才会
    // 去重复用同一个 promise——那也是同一次新鲜回源，语义等价。
    const intervalMs = options.intervalMs ?? 900
    const evaluateConvergence = (): boolean =>
      isImportPlanViewConverged({
        plans: planStore.plans as Array<{ id?: unknown; status?: unknown }>,
        expectedPlanIds: options.expectPlanIds,
        activePlanStatus: isCollegePlanContextActive.value
          ? effectivePlanStatus.value
          : currentPlanStatus.value,
        autoDispatch: options.autoDispatch === true
      })

    if (evaluateConvergence()) {
      return true
    }
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, intervalMs))
      invalidateQueries(['plan.list'])
      try {
        await planStore.loadPlans({ force: true, background: true })
      } catch (error) {
        logger.warn('[StrategicTaskView] 导入后收敛轮询回源计划列表失败:', { error })
      }
      if (evaluateConvergence()) {
        logger.info('[StrategicTaskView] 导入后计划视图已收敛（状态签随最新列表刷新）')
        return true
      }
    }
    logger.warn('[StrategicTaskView] 导入后计划视图收敛超时，放弃轮询（保留心跳/手动兜底）')
    return false
  }

  // 职能部门下发链（STRAT_TO_FUNC）提交码，保持不变
  const PLAN_APPROVAL_SUBMIT_WORKFLOW_CODE = 'PLAN_DISPATCH_STRATEGY'
  // 审批抽屉期望码白名单。2026-11-10 追加 PLAN_DISPATCH_COLLEGE：学院下发
  // （FUNC_TO_COLLEGE，created_by=战略发展部）改用专用审批流程，其在审实例
  // 以新码出现，不进白名单会被抽屉误滤（计划审批页签空白/审批不可达）。
  const PLAN_APPROVAL_HISTORY_WORKFLOW_CODES = [
    'PLAN_DISPATCH_STRATEGY',
    'PLAN_DISPATCH_COLLEGE',
    'PLAN_DISPATCH_FUNCDEPT',
    'PLAN_APPROVAL_FUNCDEPT',
    'PLAN_APPROVAL_COLLEGE',
    'PLAN_MUTATION_STRATEGY'
  ] as const

  const approvalSetupDialogVisible = ref(false)
  const approvalPreviewLoading = ref(false)
  const approvalSubmitting = ref(false)
  const approvalSubmitComment = ref('')
  const approvalWorkflowPreview = ref<WorkflowDefinitionPreviewResponse | null>(null)

  const hasApprovalPreview = computed(() => {
    return (approvalWorkflowPreview.value?.steps?.length || 0) > 0
  })

  const normalizePreviewCandidateDisplayName = (
    candidate: WorkflowDefinitionPreviewResponse['steps'][number]['candidateApprovers'][number]
  ) => {
    return candidate.realName || candidate.username || `用户${candidate.userId}`
  }

  const hasApprovalStepCandidates = (
    candidates?: WorkflowDefinitionPreviewResponse['steps'][number]['candidateApprovers']
  ) => {
    return Array.isArray(candidates) && candidates.length > 0
  }

  const normalizeWorkflowStepName = (value?: string | null) => {
    return String(value || '')
      .replace(/\s+/g, '')
      .trim()
  }

  const getCurrentCycleId = async (): Promise<number> => {
    const cycleResponse = await strategicApi.getCycleByYear(timeContext.currentYear)
    const cycleId =
      (cycleResponse.data as { cycleId?: number; id?: number } | null)?.cycleId ||
      (cycleResponse.data as { id?: number } | null)?.id

    if (!cycleResponse.success || !cycleId) {
      throw new Error(`未找到 ${timeContext.currentYear} 年对应的考核周期`)
    }

    return Number(cycleId)
  }

  const canCurrentUserSubmitCurrentPlan = computed(() => {
    const plan = currentPlan.value as
      | (typeof currentPlan.value & {
          createdByOrgId?: string | number
          createdByOrgName?: string
          targetOrgId?: string | number
          orgId?: string | number
          targetOrgName?: string
          orgName?: string
        })
      | null

    if (!plan || !currentUserOrgId.value || !isCurrentUserReporter.value) {
      return false
    }

    const planOrgId = Number(plan.createdByOrgId ?? NaN)
    if (Number.isFinite(planOrgId) && planOrgId > 0) {
      return currentUserOrgId.value === planOrgId
    }

    const planOrgName = normalizeDepartmentName(plan.createdByOrgName || '')
    const currentUserOrgName = normalizeDepartmentName(
      departmentIdNameMap.value.get(String(currentUserOrgId.value)) || ''
    )

    return Boolean(planOrgName) && planOrgName === currentUserOrgName
  })

  const getTaskTypeForPersistence = (taskCategory?: string): 'BASIC' | 'DEVELOPMENT' => {
    return String(taskCategory || '').trim() === '基础性' ? 'BASIC' : 'DEVELOPMENT'
  }

  const findExistingTaskIdByName = async (
    planId: number,
    taskName: string
  ): Promise<number | null> => {
    const existingTasksResponse = await strategicApi.getTasksByPlanId(planId)
    if (!existingTasksResponse.success || !Array.isArray(existingTasksResponse.data)) {
      return null
    }

    const matchedTask = existingTasksResponse.data.find(
      task => String(task.taskName || '').trim() === taskName
    )
    const matchedTaskId = Number(matchedTask?.taskId ?? matchedTask?.id ?? NaN)
    return Number.isFinite(matchedTaskId) ? matchedTaskId : null
  }

  const ensurePersistedTaskIdForIndicator = async (
    indicator: Pick<
      StrategicIndicator,
      'taskContent' | 'type2' | 'remark' | 'responsibleDept' | 'ownerDept'
    > & {
      taskId?: string | number | null
    }
  ): Promise<number> => {
    const trimmedTaskName = String(indicator.taskContent || '').trim()
    if (!trimmedTaskName) {
      throw new Error('请先填写战略任务')
    }

    const explicitTaskId = Number(indicator.taskId ?? NaN)
    if (Number.isFinite(explicitTaskId) && explicitTaskId > 0) {
      return explicitTaskId
    }

    const plan = currentPlan.value as Record<string, unknown> | null
    const planId = Number(plan?.id ?? plan?.taskId ?? NaN)
    if (!Number.isFinite(planId)) {
      throw new Error('未找到当前部门对应的计划，无法创建战略任务')
    }

    const existingTaskId = await findExistingTaskIdByName(planId, trimmedTaskName)
    if (existingTaskId) {
      return existingTaskId
    }

    const cycleId = await getCurrentCycleId()
    const targetOrgId =
      Number(plan?.targetOrgId ?? plan?.orgId ?? NaN) ||
      resolveDepartmentIdByName(indicator.responsibleDept || selectedDepartment.value) ||
      null
    const createdByOrgId =
      Number(plan?.createdByOrgId ?? NaN) ||
      resolveDepartmentIdByName(indicator.ownerDept || '战略发展部') ||
      null

    if (!targetOrgId || !createdByOrgId) {
      throw new Error('缺少任务归属部门信息，无法创建战略任务')
    }

    const createTaskResponse = await strategicApi.createBackendTask({
      taskName: trimmedTaskName,
      taskType: getTaskTypeForPersistence(indicator.type2),
      planId,
      cycleId,
      orgId: targetOrgId,
      createdByOrgId,
      sortOrder: 0,
      taskDesc: trimmedTaskName,
      remark: indicator.remark || null
    })

    const persistedTaskId = Number(
      createTaskResponse.data?.taskId ?? createTaskResponse.data?.id ?? NaN
    )
    if (!Number.isFinite(persistedTaskId)) {
      throw new Error('创建战略任务成功，但未返回任务ID')
    }

    return persistedTaskId
  }

  const registerTaskLocally = (taskId: string | number, taskType: 'BASIC' | 'DEVELOPMENT') => {
    const normalizedTaskId = String(taskId).trim()
    if (!normalizedTaskId) {
      return
    }

    backendTaskTypeMap.value = {
      ...backendTaskTypeMap.value,
      [normalizedTaskId]: taskType
    }

    currentPlanTaskTypeMap.value = {
      ...currentPlanTaskTypeMap.value,
      [normalizedTaskId]: taskType
    }

    const nextTaskIds = new Set(currentPlanTaskIdSet.value)
    nextTaskIds.add(normalizedTaskId)
    currentPlanTaskIdSet.value = nextTaskIds
  }

  const normalizeEditableText = (value: unknown): string => {
    const trimmed = String(value ?? '').trim()
    if (!trimmed) {
      return ''
    }

    const normalized = trimmed.toLowerCase()
    if (normalized === 'null' || normalized === 'undefined') {
      return ''
    }

    return trimmed
  }

  const persistTaskContentEdit = async (row: StrategicIndicator, taskName: string) => {
    const trimmedTaskName = normalizeEditableText(taskName)
    if (!trimmedTaskName) {
      throw new Error('战略任务名称不能为空')
    }

    const existingTaskId = getIndicatorTaskId(row)
    if (existingTaskId) {
      await strategicApi.updateTaskName(existingTaskId, trimmedTaskName)
      strategicStore.patchIndicatorsByTaskId(existingTaskId, {
        taskContent: trimmedTaskName
      })
      return
    }

    const taskType = getTaskTypeForPersistence(row.type2)
    const persistedTaskId = await ensurePersistedTaskIdForIndicator({
      taskContent: trimmedTaskName,
      type2: row.type2,
      remark: row.remark,
      responsibleDept: row.responsibleDept,
      ownerDept: row.ownerDept
    })

    await strategicStore.updateIndicator(row.id.toString(), {
      taskId: persistedTaskId
    })
    strategicStore.patchIndicator(row.id.toString(), {
      taskId: String(persistedTaskId),
      taskContent: trimmedTaskName
    })
    registerTaskLocally(persistedTaskId, taskType)
  }

  // 判断 Plan 是否已下发（已审批通过，不能撤回）
  const isPlanDistributed = computed(() => {
    const status = currentPlanStatus.value
    return status === 'DISTRIBUTED'
  })

  const normalizeWorkflowRuntimeValue = (value: unknown): string =>
    String(value || '')
      .trim()
      .toUpperCase()

  const isSubmitLikeWorkflowTask = (task: WorkflowTaskResponse | null | undefined): boolean => {
    const stepNo = Number(task?.stepNo ?? NaN)
    if (Number.isFinite(stepNo) && stepNo === 1) {
      return true
    }

    const stepType = normalizeWorkflowRuntimeValue(task?.stepType)
    if (stepType === 'SUBMIT' || stepType === 'START') {
      return true
    }

    const taskText = normalizeWorkflowRuntimeValue(
      [task?.taskKey, task?.taskName, task?.currentStepName].filter(Boolean).join(' ')
    )
    return (
      taskText.includes('SUBMIT') ||
      taskText.includes('START') ||
      taskText.includes('提交') ||
      taskText.includes('发起')
    )
  }

  const isSubmitLikeWorkflowHistoryItem = (
    item: WorkflowHistoryItem | null | undefined
  ): boolean => {
    const stepText = normalizeWorkflowRuntimeValue(
      [item?.taskName, item?.stepName].filter(Boolean).join(' ')
    )
    return (
      stepText.includes('SUBMIT') ||
      stepText.includes('START') ||
      stepText.includes('提交') ||
      stepText.includes('发起')
    )
  }

  const isCompletedWorkflowTask = (task: WorkflowTaskResponse): boolean => {
    const status = normalizeWorkflowRuntimeValue(task.status)
    return ['APPROVED', 'COMPLETED', 'PASSED'].includes(status) || Boolean(task.approvedAt)
  }

  const isWorkflowHistoryDecision = (item: WorkflowHistoryItem): boolean => {
    const action = normalizeWorkflowRuntimeValue(item.action)
    return action.includes('APPROVE') || action.includes('PASS') || action.includes('REJECT')
  }

  const resolvePreviousCompletedWorkflowTask = (
    pendingTask: WorkflowTaskResponse,
    tasks: WorkflowTaskResponse[]
  ): WorkflowTaskResponse | null => {
    const pendingStepNo = Number(pendingTask.stepNo ?? NaN)
    if (!Number.isFinite(pendingStepNo)) {
      return null
    }

    return (
      tasks
        .filter(task => {
          const taskStepNo = Number(task.stepNo ?? NaN)
          return (
            Number.isFinite(taskStepNo) &&
            taskStepNo < pendingStepNo &&
            isCompletedWorkflowTask(task)
          )
        })
        .sort((left, right) => {
          const leftStepNo = Number(left.stepNo ?? Number.MIN_SAFE_INTEGER)
          const rightStepNo = Number(right.stepNo ?? Number.MIN_SAFE_INTEGER)
          if (leftStepNo !== rightStepNo) {
            return rightStepNo - leftStepNo
          }
          return String(right.approvedAt || right.createdTime || '').localeCompare(
            String(left.approvedAt || left.createdTime || '')
          )
        })[0] || null
    )
  }

  const resolveLatestWorkflowHistoryDecision = (
    history: WorkflowHistoryItem[]
  ): WorkflowHistoryItem | null => {
    return history.filter(isWorkflowHistoryDecision).at(-1) || null
  }

  const isPlanPreviousNodeSubmitterWithdrawStage = computed(() => {
    const detail = preloadedPlanWorkflowDetail.value
    if (!detail) {
      return true
    }

    const tasks = Array.isArray(detail.tasks) ? detail.tasks : []
    const pendingTask = currentPendingPlanWorkflowTask.value
    if (tasks.length > 0 && !pendingTask) {
      return false
    }

    if (pendingTask && isSubmitLikeWorkflowTask(pendingTask)) {
      return false
    }

    if (pendingTask) {
      const previousTask = resolvePreviousCompletedWorkflowTask(pendingTask, tasks)
      if (previousTask) {
        return isSubmitLikeWorkflowTask(previousTask)
      }
    }

    const history = Array.isArray(detail.history) ? detail.history : []
    const latestHistoryDecision = resolveLatestWorkflowHistoryDecision(history)
    if (latestHistoryDecision) {
      return isSubmitLikeWorkflowHistoryItem(latestHistoryDecision)
    }

    return true
  })

  const hasPlanWorkflowNodeEvidence = computed(() => {
    const detail = preloadedPlanWorkflowDetail.value
    const hasTaskEvidence = Array.isArray(detail?.tasks) && detail.tasks.length > 0
    const hasHistoryEvidence = Array.isArray(detail?.history) && detail.history.length > 0
    return hasTaskEvidence || hasHistoryEvidence
  })

  // 判断 Plan 是否可以撤回
  // 业务口径：只允许“上一个已完成节点是填报/提交节点”时撤回。
  // 上一个节点一旦变成审批人节点，后续审批中即使后端 canWithdraw 仍为 true，前端也必须置灰。
  // 撤回权限只跟当前部门填报人走，不在前端额外放宽跨部门管理权限。
  const canWithdrawPlan = computed(() => {
    const status = currentPlanStatus.value
    const workflowStatus = currentApprovalWorkflowStatus.value
    const canWithdrawFlag =
      preloadedPlanWorkflowDetail.value?.canWithdraw ??
      (approvalWorkflowReportSummary.value as { canWithdraw?: boolean } | null)?.canWithdraw ??
      currentPlan.value?.canWithdraw

    if (status === 'DISTRIBUTED') {
      return false
    }

    const isPendingWorkflow =
      status === 'PENDING' || ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(workflowStatus)
    const isSubmitterWithdrawStage = isPlanPreviousNodeSubmitterWithdrawStage.value
    const isWorkflowNodeWithdrawable = hasPlanWorkflowNodeEvidence.value
      ? isSubmitterWithdrawStage
      : Boolean(canWithdrawFlag)

    return isPendingWorkflow && isCurrentUserReporter.value && isWorkflowNodeWithdrawable
  })

  // 判断当前页面指标是否已进入“不可编辑”的流程阶段
  // @requirement: Plan-centric status - 使用 Plan 状态判断指标是否在流程中
  // 统一使用 Plan 状态作为口径，一个 Plan 下的所有指标共享同一个状态
  const isIndicatorInFlowStage = (_indicator: StrategicIndicator): boolean => {
    // Plan 处于待审核或已下发状态时，指标都处于流程中
    return currentPlanStatus.value === 'DISTRIBUTED' || currentPlanStatus.value === 'PENDING'
  }

  // 判断是否可以编辑（未下发状态才能编辑）
  const canEditIndicators = computed(() => {
    if (isReadOnly.value) {
      return false
    }
    if (!canEdit.value) {
      return false
    }
    return !hasDistributedIndicators.value
  })

  // @requirement: Plan-centric status - 使用 Plan 状态判断是否可以删除指标
  // 只有 Plan 处于草稿状态时才能删除指标
  /**
   * 删除按钮可见性。
   * 草稿计划：直接删除（原有路径）。
   * 已下发计划：2026-10-21 用户定案——删除和修改、新增一样走异动审批，
   * 点击后进异动草稿，随「发起异动」整批提交，审批通过后才真正生效。
   */
  const canDeleteIndicator = (indicator: StrategicIndicator): boolean => {
    if (isReadOnly.value) {
      return false
    }
    if (!canEdit.value) {
      return false
    }

    // 必须是有真实ID的指标行（排除分组/汇总等无ID行）
    if (!indicator || indicator.id === null || indicator.id === undefined || indicator.id === '') {
      return false
    }

    // 已有异动在审批中的指标不能再发起删除异动
    if (hasDistributedIndicators.value) {
      return !indicatorMutationInFlight(indicator)
    }

    // Plan 必须处于草稿状态才能直接删除指标
    const isPlanDraft = currentPlanStatus.value === 'DRAFT' || !currentPlanStatus.value
    return isPlanDraft
  }

  /**
   * 2026-10-23 用户定案：二级学院看板也能删，但**只能删子指标**。
   *
   * 口径：核心指标是战略发展部下发给职能部门的，其删除权限归属
   * 「职能部门战略任务管理」那条链路；学院看板里出现的核心指标只是
   * 展示用的分组列，不提供删除入口。
   */
  const canDeleteCollegeIndicator = (indicator: StrategicIndicator): boolean => {
    const parentId = (indicator as { parentIndicatorId?: unknown })?.parentIndicatorId
    if (parentId === null || parentId === undefined || parentId === '') {
      return false
    }
    return canDeleteIndicator(indicator)
  }

  /** 该指标是否已有进行中的异动（后端 mutation_status = IN_MUTATION） */
  const indicatorMutationInFlight = (indicator: StrategicIndicator): boolean => {
    const raw = indicator as { mutationStatus?: unknown; mutation_status?: unknown }
    const status = raw.mutationStatus ?? raw.mutation_status
    return (
      String(status || '')
        .trim()
        .toUpperCase() === 'IN_MUTATION'
    )
  }

  const currentPendingPlanWorkflowTask = computed(() => {
    const detail = preloadedPlanWorkflowDetail.value
    if (!detail || !Array.isArray(detail.tasks) || detail.tasks.length === 0) {
      return null
    }

    const currentTaskId = String(detail.currentTaskId || '').trim()
    if (currentTaskId) {
      const matchedCurrentTask = detail.tasks.find(
        task => String(task.taskId || '') === currentTaskId
      )
      if (
        matchedCurrentTask &&
        String(matchedCurrentTask.status || '')
          .trim()
          .toUpperCase() === 'PENDING'
      ) {
        return matchedCurrentTask
      }
    }

    return (
      detail.tasks.find(
        task =>
          String(task.status || '')
            .trim()
            .toUpperCase() === 'PENDING'
      ) || null
    )
  })

  // 判定当前用户是否具备处理「计划当前待审节点」的权限。
  // 2026-10-27 缺陷修复（填报人点「发起审批」后瞬时闪成「处理审批」+ 红点）：
  // 提交成功后 applyLocalPlanWorkflowUiPatch 会把计划置为 PENDING 并清空
  // preloadedPlanWorkflowDetail，但当前步骤名尚未回填；
  // 旧实现经由 canCurrentUserHandleWorkflowApproval 的兜底（期望角色为空即放行）
  // 得出「我是审批人」，导致按钮/红点在详情回来前误判，约 40ms~数秒后才恢复。
  // 现在改为 fail-closed：解析不出当前节点的期望角色/期望组织就不做审批人推断。
  const hasCurrentPlanApprovalPermission = computed(() => {
    const workflowStatus = currentApprovalWorkflowStatus.value
    const isPendingApproval = ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(workflowStatus)
    if (!isPendingApproval) {
      return false
    }

    const expectedRoleCodes = resolveExpectedApproverRoleCodesForCurrentPlan()
    if (expectedRoleCodes.length === 0) {
      return false
    }

    const currentRoleCodes = currentUserRoleCodes.value
    if (!expectedRoleCodes.some(roleCode => currentRoleCodes.includes(roleCode))) {
      return false
    }

    const expectedApproverOrgId = resolveExpectedApproverOrgIdForCurrentPlan()
    if (!expectedApproverOrgId) {
      return false
    }

    return Number(currentUserOrgId.value) === Number(expectedApproverOrgId)
  })

  const canHandleCurrentPlanApproval = computed(() => {
    const workflowStatus = currentApprovalWorkflowStatus.value
    const isPendingApproval = ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(workflowStatus)
    if (!isPendingApproval) {
      return false
    }

    const explicitApproverId = Number(
      preloadedPlanWorkflowDetail.value?.currentApproverId ??
        approvalWorkflowReportSummary.value?.currentApproverId ??
        currentPlan.value?.currentApproverId ??
        0
    )
    const currentUserIdValue = Number(currentUserId.value ?? 0)
    if (
      Number.isFinite(explicitApproverId) &&
      explicitApproverId > 0 &&
      Number.isFinite(currentUserIdValue) &&
      currentUserIdValue > 0
    ) {
      if (explicitApproverId === currentUserIdValue) {
        return true
      }
    }

    const pendingTaskAssigneeId = Number(currentPendingPlanWorkflowTask.value?.assigneeId ?? 0)
    if (
      Number.isFinite(pendingTaskAssigneeId) &&
      pendingTaskAssigneeId > 0 &&
      Number.isFinite(currentUserIdValue) &&
      currentUserIdValue > 0
    ) {
      if (pendingTaskAssigneeId === currentUserIdValue) {
        return true
      }
    }

    // 兜底不再「无条件 true」：必须能解析出期望角色与期望组织并匹配，
    // 与抽屉侧 canCurrentUserHandlePlanApproval 的终局 false 保持一致。
    return hasCurrentPlanApprovalPermission.value
  })

  // @requirement: Plan-centric status - 使用 Plan 状态判断待审批数量
  // Plan 处于 PENDING 状态时，表示有待审批的内容
  const pendingApprovalCount = computed(() => {
    return canHandleCurrentPlanApproval.value ? 1 : 0
  })

  const planUiPhase = computed<'draft' | 'pending_withdrawable' | 'pending_locked' | 'distributed'>(
    () => {
      const status = currentPlanStatus.value
      const workflowStatus = currentApprovalWorkflowStatus.value

      if (status === 'DISTRIBUTED') {
        return 'distributed'
      }

      if (status === 'PENDING' || ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(workflowStatus)) {
        return canWithdrawPlan.value ? 'pending_withdrawable' : 'pending_locked'
      }

      if (workflowStatus === 'APPROVED') {
        return 'distributed'
      }

      return 'draft'
    }
  )

  const approvalEntryButtonText = computed(() => {
    if (canHandleCurrentPlanApproval.value) {
      return '处理审批'
    }
    return '查看审批'
  })

  // 2026-10-30（纯附加）异动审批可处理判定：allDepartmentMutationPendingApprovals
  // （主计划 + 链下学院子计划，链路全覆盖，按钮不按页签隔离）中只要存在在途异动实例，
  // 且当前节点轮到当前用户处理；currentUserOrgId 取不到时一律 false。不改任何既有计划级判定。
  // 2026-10-30 判定细化（用户真机反馈：填报人与负责人同属组织 35，组织级匹配让填报人
  // 按钮也误点亮）：按「当前用户在该节点可审批成员名单内」判定（userId 或姓名匹配），
  // 名单= 预览当前步骤候选审批人（loader 挂 currentStepCandidates，与抽屉「可审批成员」
  // 同源）+ 实例详情已定审批人；名单缺失时退回既有 approverOrgId 组织级匹配兜底。
  // 注：清单 ref 声明在本文件下方（与上方 approvalFlowStatusMeta 学院分支同款前向引用），
  // computed 惰性求值，首帧渲染时已初始化。
  const canHandleMutationApproval = computed(() => {
    const currentOrgId = currentUserOrgId.value
    if (!currentOrgId) {
      return false
    }
    return allDepartmentMutationPendingApprovals.value.some(entry =>
      canCurrentUserHandleMutationEntry(entry, {
        userId: currentUserId.value,
        userName: String(authStore.user?.realName || authStore.user?.userName || ''),
        orgId: currentOrgId
      })
    )
  })

  // 2026-10-30（纯附加）上报审批在途判定（按钮点亮信号第 3 条）：
  // 数据源选型：复用既有 approvalStore.loadPendingApprovals（GET /workflow/instances/
  // my-pending，本模型既有刷新链已在审批事件/心跳/窗口聚焦时维护，零新增后端接口）。
  // 「出现在我的待办」=「上报在途且当前节点轮到我审批」，天然覆盖学院上报
  // （PLAN_REPORT，学院→职能部门→战略发展部链）与职能部门上报到达本人节点的在途实例。
  // 仅统计 PLAN_REPORT：计划下发由 canHandleCurrentPlanApproval（第 1 条）、
  // 异动由 canHandleMutationApproval（第 2 条）各自覆盖，避免语义放大；
  // 与第 2 条对同一异动实例的潜在重叠只影响布尔并集，无重复展示/计数冲突。
  const canHandleCurrentReportApproval = computed(() =>
    approvalStore.pendingApprovals.some(
      approval =>
        String(approval.status || '').toUpperCase() === 'PENDING' &&
        String(approval.entityType || '').toUpperCase() === 'PLAN_REPORT'
    )
  )
  // 首屏兜底：既有刷新链不在初载时拉 my-pending，store 可能为空导致按钮信号缺失；
  // 这里只重复调用既有 action（同一接口、幂等回填），不新增后端调用、不改动既有刷新逻辑。
  void approvalStore.loadPendingApprovals()

  // 2026-10-30（纯附加）审批入口组合判定：计划级可处理（1）或 异动可处理（2）
  // 或 上报在途轮到本人（3）。仅供工具栏按钮文字与红点使用；既有
  // canHandleCurrentPlanApproval / pendingApprovalCount（下发守卫、提示条）语义不变。
  const approvalEntryCanHandle = computed(
    () =>
      canHandleCurrentPlanApproval.value ||
      canHandleMutationApproval.value ||
      canHandleCurrentReportApproval.value
  )

  // 2026-10-30（纯附加）按钮文字判定：approvalEntryCanHandle（计划可处理/异动可处理/
  // 上报在途轮到本人，三选一）→ 「处理审批」，否则 → 「查看审批」。
  // 原 approvalEntryButtonText 保留不删（避免扩大 diff），模板带红点入口切换到本 computed。
  const approvalEntryButtonTextWithMutation = computed(() =>
    approvalEntryCanHandle.value ? '处理审批' : '查看审批'
  )

  // 任务审批抽屉状态
  const taskApprovalVisible = ref(false)
  const retainedRouteApprovalEntityType = ref<'PLAN' | 'PLAN_REPORT' | undefined>(undefined)
  const retainedRouteApprovalEntityId = ref<string | undefined>(undefined)
  watch(taskApprovalVisible, visible => {
    if (visible) {
      return
    }

    retainedRouteApprovalEntityType.value = undefined
    retainedRouteApprovalEntityId.value = undefined
  })

  const { routeApprovalEntityType, routeApprovalEntityId } = useApprovalRouteAutopen({
    supportedEntityTypes: ['PLAN', 'PLAN_REPORT', 'INDICATOR', 'TASK'] as const,
    onAutoOpen: async () => {
      // 2026-10-23 用户定案（异动审批跳转缺陷修复）：异动深链（INDICATOR/TASK）
      // 不携带 PLAN 流程上下文——审批抽屉里的异动卡片由部门级
      // mutation-workflow-entities / mutation-pending-approvals 渲染，
      // 只需选中目标部门、刷新看板后打开抽屉；若把 INDICATOR 塞进
      // workflowEntityType，抽屉会拿指标 ID 去查 PLAN 流程导致详情为空。
      if (
        routeApprovalEntityType.value === 'INDICATOR' ||
        routeApprovalEntityType.value === 'TASK'
      ) {
        try {
          await syncSelectedDepartmentFromRoute()
          await nextTick()
          await refreshCurrentDepartmentView({ showLoading: true, force: true })
        } catch (error) {
          logger.warn('[StrategicTaskView] 异动深链刷新失败，降级使用当前页面数据:', error)
        } finally {
          await nextTick()
          taskApprovalVisible.value = true
        }
        return
      }
      retainedRouteApprovalEntityType.value = routeApprovalEntityType.value as
        | 'PLAN'
        | 'PLAN_REPORT'
        | undefined
      retainedRouteApprovalEntityId.value = routeApprovalEntityId.value
      try {
        await syncSelectedDepartmentFromRoute()
        await nextTick()
        await refreshCurrentDepartmentView({ showLoading: true, force: true })
        await preloadApprovalWorkflowDetail()
      } catch (error) {
        logger.warn('[StrategicTaskView] 自动打开审批前刷新失败，降级使用当前页面数据:', error)
      } finally {
        await nextTick()
        taskApprovalVisible.value = true
      }
    },
    onClearFailure: error => {
      logger.warn('[StrategicTaskView] 清理审批自动打开参数失败:', error)
    }
  })

  const effectiveRouteApprovalEntityType = computed<'PLAN' | 'PLAN_REPORT' | undefined>(() => {
    return routeApprovalEntityType.value || retainedRouteApprovalEntityType.value
  })

  const effectiveRouteApprovalEntityId = computed<string | undefined>(() => {
    return routeApprovalEntityId.value || retainedRouteApprovalEntityId.value
  })

  const primaryApprovalWorkflowEntityType = computed<'PLAN' | 'PLAN_REPORT'>(() => {
    if (effectiveRouteApprovalEntityType.value) {
      return effectiveRouteApprovalEntityType.value
    }

    if (shouldPreferCurrentReportWorkflow.value) {
      return 'PLAN_REPORT'
    }

    const planWorkflowStatus = String(
      preloadedPlanWorkflowDetail.value?.status ||
        currentPlan.value?.workflowStatus ||
        currentPlan.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()
    const hasPlanWorkflowBinding =
      Boolean(preloadedPlanWorkflowDetail.value?.instanceId) ||
      Boolean(currentPlan.value?.workflowInstanceId) ||
      Boolean(currentPlan.value?.currentTaskId) ||
      ['PENDING', 'IN_REVIEW', 'SUBMITTED', 'APPROVED', 'WITHDRAWN', 'REJECTED'].includes(
        planWorkflowStatus
      )

    return hasPlanWorkflowBinding
      ? 'PLAN'
      : hasApprovalWorkflowReportBinding.value
        ? 'PLAN_REPORT'
        : 'PLAN'
  })

  const primaryApprovalWorkflowEntityId = computed<number | string | undefined>(() => {
    if (primaryApprovalWorkflowEntityType.value === 'PLAN') {
      return effectiveRouteApprovalEntityId.value ?? currentPlan.value?.id
    }

    return (
      effectiveRouteApprovalEntityId.value ??
      (hasApprovalWorkflowReportBinding.value
        ? approvalWorkflowReportSummary.value?.id
        : undefined) ??
      currentPlan.value?.id
    )
  })

  const secondaryApprovalWorkflowEntityType = computed<'PLAN' | 'PLAN_REPORT' | undefined>(() => {
    // 战略任务页主流程固定优先展示 PLAN；若存在当前月 PLAN_REPORT，再作为补充历史展示。
    if (
      primaryApprovalWorkflowEntityType.value === 'PLAN' &&
      hasApprovalWorkflowReportBinding.value
    ) {
      return 'PLAN_REPORT'
    }

    if (primaryApprovalWorkflowEntityType.value === 'PLAN_REPORT' && currentPlan.value?.id) {
      return 'PLAN'
    }

    return undefined
  })

  const secondaryApprovalWorkflowEntityId = computed<number | string | undefined>(() => {
    if (secondaryApprovalWorkflowEntityType.value === 'PLAN_REPORT') {
      return approvalWorkflowReportSummary.value?.id ?? latestPlanReportSummary.value?.id
    }

    if (secondaryApprovalWorkflowEntityType.value === 'PLAN') {
      return currentPlan.value?.id
    }

    return undefined
  })

  const currentApprovalWorkflowCode = computed(() => {
    return String(preloadedPlanWorkflowDetail.value?.flowCode || '').trim()
  })

  // ==================== 下发/撤回按钮逻辑 ====================
  // 判断是否有已下发的指标
  const hasDistributedIndicators = computed(() => {
    // 2026-10-20 修复（复盘 P4b：已下发计划的导入按钮点击无反应）：
    // 原实现只看「当前选中计划」状态。同一部门存在多份计划时（如 4040 已下发、
    // 5040/6040 仍草稿），currentPlan 可能选中草稿计划，导致已下发部门仍能进导入流程，
    // 提交时才被后端拦住。改为：当前计划已下发，或该部门存在任一份已下发计划，都算已下发。
    const status = normalizePlanStatus(currentPlan.value?.status)
    if (status === 'DISTRIBUTED' || status === 'PENDING') {
      return true
    }

    const list = indicators.value
    if (list.length === 0) {
      return false
    }

    return list.some(isIndicatorInFlowStage)
  })

  // 判断是否处于"可以下发"状态（Plan 是草稿状态）
  const canDistribute = computed(() => {
    if (isReadOnly.value) {
      return false
    }
    if (!canEdit.value) {
      return false
    }

    // Plan 必须处于草稿状态才能下发
    const canSubmitPlan = currentPlanStatus.value === 'DRAFT' || !currentPlanStatus.value
    if (!canSubmitPlan) {
      return false
    }

    // 有指标且 Plan 处于草稿状态时可以下发
    return indicators.value.length > 0
  })

  // 下发/撤回按钮文本
  // 基于 Plan 状态：
  // - 草稿状态 → 下发
  // - 待审批/已下发状态 → 撤回
  const distributeButtonText = computed(() => {
    // 2026-10-31 P-05（多态撤回·相位解耦）：异动审批在途且当前用户为发起人（未过
    // 撤回窗口）时，无论计划相位如何都暴露「撤回异动」——学院子计划异动在审而自身
    // 计划回退草稿时，按钮此前误显「发起审批」、点击进计划审批弹窗，撤回分支不可达。
    // canWithdrawMutationInFlight 已含发起人（submitter_name 比对）与撤回窗口判定。
    if (canWithdrawMutationInFlight.value) {
      return '撤回异动'
    }
    if (planUiPhase.value === 'draft') {
      return '发起审批'
    }
    return '撤回'
  })

  // 下发/撤回按钮类型
  const distributeButtonType = computed(() => {
    // 2026-10-31 P-05：撤回异动分支优先于相位判定（与文案/点击分流同口径），
    // 草稿相位的 success 绿不再盖过异动在审的 warning 黄。
    if (canWithdrawMutationInFlight.value) {
      return 'warning'
    }
    if (planUiPhase.value === 'draft') {
      return 'success'
    }
    // 2026-10-30 用户反馈：异动在审且可撤（发起人、未过窗口）时按钮用警告黄，
    // 与 pending_withdrawable（上报审批撤回窗口）同一 warning 预设（#E6A23C），
    // 不再落「已下发」分支的 info 灰；既有 draft/pending 分支原样保留。
    return planUiPhase.value === 'pending_withdrawable' ? 'warning' : 'info'
  })

  // 下发/撤回按钮图标
  const distributeButtonIcon = computed(() => {
    // 2026-10-31 P-05：撤回异动分支优先于相位判定（撤回语义图标）
    if (canWithdrawMutationInFlight.value) {
      return RefreshLeft
    }
    if (planUiPhase.value === 'draft') {
      return Promotion
    }
    return RefreshLeft
  })

  const distributeButtonDisabledReason = computed(() => {
    if (isReadOnly.value) {
      return '历史快照为只读状态'
    }

    // 2026-11-05：职能部门登录时本页只读 → 发起下发/撤回/撤回异动一律禁用。
    // 判定用**真实登录角色**，不能用视角角色（战略部切视角后仍要可操作）。
    if (!canWriteStrategicTask.value) {
      return '当前角色仅可查看，不能发起下发或撤回'
    }

    // 2026-10-31 P-05：异动在审且当前用户为发起人（未过撤回窗口）时撤回恒可点，
    // 不再受计划相位影响（草稿相位「权重未等于百分之百」「非填报人」等理由不再
    // 拦撤回）——与按钮文案/图标/点击分流同口径。下方既有相位分支原样保留。
    if (canWithdrawMutationInFlight.value) {
      return ''
    }

    if (planUiPhase.value === 'draft' && !canCurrentUserSubmitCurrentPlan.value) {
      return '只有当前计划归属部门的填报人才可以发起审批'
    }

    if (planUiPhase.value === 'draft' && departmentTotalWeight.value !== 100) {
      return '权重未等于百分之百'
    }

    if (planUiPhase.value === 'pending_locked') {
      return isCurrentUserReporter.value
        ? '当前审批进度不支持撤回'
        : '当前登录身份不是填报人，不能撤回'
    }

    // 2026-10-30（多态撤回·异动分支）：异动审批在途且当前用户为发起人（未过撤回窗口）时，
    // 已下发阶段的「撤回」改指撤回异动，不再按「当前状态不可操作」置灰；
    // 非发起人 / 已过窗口仍维持原置灰口径。
    if (planUiPhase.value === 'distributed' && canWithdrawMutationInFlight.value) {
      return ''
    }

    if (planUiPhase.value === 'distributed') {
      return '当前状态不可操作'
    }

    return ''
  })

  // 下发/撤回按钮是否禁用
  // 基于 Plan 状态：
  // - 只读状态：禁用
  // - 草稿状态：启用（下发）
  // - 待审批状态：检查是否在第一个节点
  // - 已下发状态：禁用（不可撤回）
  const distributeButtonDisabled = computed(() => {
    return Boolean(distributeButtonDisabledReason.value)
  })

  const resetApprovalSetupDialog = () => {
    approvalWorkflowPreview.value = null
    approvalSubmitComment.value = ''
  }

  const openApprovalSetupDialog = async () => {
    const planId = Number(currentPlan.value?.id ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      ElMessage.warning('当前部门还没有可提交审批的计划')
      return
    }

    approvalPreviewLoading.value = true
    approvalSetupDialogVisible.value = true

    try {
      const response = await getWorkflowDefinitionPreviewByCode(PLAN_APPROVAL_SUBMIT_WORKFLOW_CODE)
      if (!response.success || !response.data) {
        throw new Error(response.message || '加载审批流程失败')
      }

      approvalWorkflowPreview.value = response.data
    } catch (error) {
      approvalSetupDialogVisible.value = false
      resetApprovalSetupDialog()
      logger.error('[StrategicTaskView] Failed to load workflow preview:', error)
      const message = error instanceof Error ? error.message : '加载审批流程失败'
      if (message.includes('Workflow definition not found')) {
        ElMessage.error('当前环境未配置审批流程定义，无法发起审批')
        return
      }
      if (message.includes('No available approver candidates')) {
        ElMessage.error('当前审批节点未匹配到可用审批人，无法发起审批')
        return
      }
      if (message.includes('missing role assignment')) {
        ElMessage.error('当前审批流程配置不完整，无法发起审批')
        return
      }
      ElMessage.error(message)
    } finally {
      approvalPreviewLoading.value = false
    }
  }

  const handleCloseApprovalSetupDialog = () => {
    approvalSetupDialogVisible.value = false
    resetApprovalSetupDialog()
  }

  const refreshApprovalCenterLiveView = async () => {
    await refreshApprovalWorkflowSummaries()
    await preloadApprovalWorkflowDetail()
  }

  const applyLocalPlanWorkflowUiPatch = (target: 'submitted' | 'withdrawn') => {
    const nextStatus = target === 'withdrawn' ? 'WITHDRAWN' : 'IN_REVIEW'
    const nextBusinessStatus = target === 'withdrawn' ? 'DRAFT' : 'SUBMITTED'
    const nextPlanStatus = target === 'withdrawn' ? 'DRAFT' : 'PENDING'
    const nextCanWithdraw = target === 'submitted'

    // 2026-10-10 计划状态即时修复：乐观补丁此前只盖了审批状态摘要，
    // 没更新"计划状态"标签的数据源（planStore 中 plan.status），且提交后
    // 20s UI 挂起会拦截一切能修正它的刷新——计划状态只能等心跳/手动刷新。
    // 这里同步更新计划状态，两个标签与按钮瞬时一致。
    const plan = currentPlan.value as { status?: unknown } | null
    if (plan) {
      plan.status = nextPlanStatus
    }

    currentPlanReportSummary.value = {
      ...(currentPlanReportSummary.value || {}),
      status: nextBusinessStatus,
      workflowStatus: nextStatus,
      canWithdraw: nextCanWithdraw
    }

    if (target === 'submitted') {
      preloadedPlanWorkflowDetail.value = null
      return
    }

    if (preloadedPlanWorkflowDetail.value) {
      preloadedPlanWorkflowDetail.value = {
        ...preloadedPlanWorkflowDetail.value,
        status: nextStatus,
        canWithdraw: nextCanWithdraw
      }
    }
  }

  const confirmPlanApprovalSubmission = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!ensurePlanCanDistribute()) {
      return
    }

    const planId = Number(currentPlan.value?.id ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      ElMessage.warning('当前计划不存在，无法发起审批')
      return
    }

    const preview = approvalWorkflowPreview.value
    if (!preview || !Array.isArray(preview.steps) || preview.steps.length === 0) {
      ElMessage.warning('审批流程尚未准备完成')
      return
    }

    approvalSubmitting.value = true
    planSubmitUiHoldUntil = Date.now() + PLAN_SUBMIT_UI_HOLD_MS
    try {
      await planStore.submitPlanForApproval(planId, {
        workflowCode: preview.workflowCode || PLAN_APPROVAL_SUBMIT_WORKFLOW_CODE,
        comment: approvalSubmitComment.value.trim() || undefined
      })
      applyLocalPlanWorkflowUiPatch('submitted')
      // 2026-09-27 用户反馈：提交成功立即关闭弹窗，重刷新链后台异步执行，
      // 不让用户对着确认框等全量刷新跑完。
      handleCloseApprovalSetupDialog()
      // 2026-10-26 用户反馈：底层 planStore.submitPlanForApproval 已弹「已提交审批」，
      // 这里不再重复弹第二条成功提示（此前页面会同时出现两条堆叠消息）。
      // 只刷新消息铃铛（message 域）；不做全量广播——提交瞬间回源只会拉回
      // 尚未回写的旧审批状态，把乐观补丁冲回「已回退」。
      requestGlobalDataRefresh({
        source: 'message-mutation',
        silent: true,
        domains: ['message']
      })
      void (async () => {
        await waitForPlanWorkflowReady()
        planSubmitUiHoldUntil = 0
        await refreshCurrentDepartmentView({ force: true })
        await refreshApprovalCenterLiveView()
        await preloadApprovalWorkflowDetail()
        await loadPendingPlanApprovalCount()
        notifyApprovalStateRefresh({ source: 'strategic-task-plan-submit' })
      })().catch(error => {
        logger.warn('[StrategicTaskView] post-submit background refresh failed', error)
      })
    } catch (error) {
      planSubmitUiHoldUntil = 0
      logger.error('[StrategicTaskView] Failed to submit plan approval:', error)
    } finally {
      approvalSubmitting.value = false
    }
  }

  // 下发/撤回按钮点击处理
  const handleDistributeOrWithdraw = () => {
    if (distributeButtonDisabled.value) {
      if (distributeButtonDisabledReason.value) {
        ElMessage.warning(distributeButtonDisabledReason.value)
      }
      return
    }

    // 2026-10-31 P-05（多态撤回·相位解耦）：异动审批在途且当前用户为发起人时，
    // 撤回先于计划相位判定分流——学院子计划异动在审而自身计划为草稿时，旧逻辑
    // 走 DRAFT 分支误开计划审批弹窗，撤回分支永不可达。已下发相位下与 2026-10-30
    // 的异动分支行为一致（彼时该分支本就先于 canWithdrawPlan 执行）。
    if (canWithdrawMutationInFlight.value) {
      void handleWithdrawMutationBatch()
      return
    }

    const status = currentPlanStatus.value

    if (status === 'DRAFT' || !status) {
      // 草稿状态：确认流程后发起整体计划审批
      void openApprovalSetupDialog()
    } else {
      // 待审批/已下发状态：撤回
      //（2026-10-30 多态撤回·异动分支已上提到相位判定之前，此处仅剩计划审批撤回；
      //  异动在审时可撤判定见上方 canWithdrawMutationInFlight 分流。）
      if (canWithdrawPlan.value) {
        handleWithdrawAll()
      }
    }
  }

  // 表格引用和选中的指标
  const tableRef = ref<InstanceType<typeof ElTable>>()
  const selectedIndicators = ref<StrategicIndicator[]>([])

  // 当前指标（卡片视图用）
  const currentIndicator = computed(() => {
    const list = indicators.value
    return list[currentIndicatorIndex.value] || null
  })

  const indicatorWorkflowCache = ref<Record<string, IndicatorWorkflowSnapshot | null>>({})
  const currentIndicatorWorkflowLoading = ref(false)

  const currentIndicatorWorkflow = computed(() => {
    const indicatorId = currentIndicator.value?.id
    if (indicatorId === undefined || indicatorId === null) {
      return null
    }
    return indicatorWorkflowCache.value[String(indicatorId)] ?? null
  })

  const canCurrentUserHandleCurrentIndicatorWorkflow = computed(() =>
    canCurrentUserHandleIndicatorWorkflow(
      currentIndicatorWorkflow.value,
      currentUserId.value,
      currentUserPermissionCodes.value
    )
  )

  const loadIndicatorWorkflowSnapshot = async (
    indicatorId: number | string,
    options: { force?: boolean } = {}
  ) => {
    const cacheKey = String(indicatorId)
    if (!options.force && cacheKey in indicatorWorkflowCache.value) {
      return indicatorWorkflowCache.value[cacheKey]
    }

    try {
      const response = await indicatorFillApi.getIndicatorFillHistory(indicatorId)
      const fills = Array.isArray(response.data) ? response.data : []
      const baseSnapshot = resolveLatestIndicatorWorkflowSnapshot(fills)
      let snapshot = baseSnapshot

      if (baseSnapshot?.workflowInstanceId) {
        try {
          const workflowResponse = await getWorkflowInstanceDetail(
            String(baseSnapshot.workflowInstanceId)
          )
          if (workflowResponse.success && workflowResponse.data) {
            snapshot = {
              ...baseSnapshot,
              workflowInstanceId:
                workflowResponse.data.instanceId || baseSnapshot.workflowInstanceId,
              currentTaskId: workflowResponse.data.currentTaskId || baseSnapshot.currentTaskId,
              workflowStatus: workflowResponse.data.status || baseSnapshot.workflowStatus,
              currentStepName:
                workflowResponse.data.currentStepName || baseSnapshot.currentStepName,
              currentApproverId:
                workflowResponse.data.currentApproverId ?? baseSnapshot.currentApproverId,
              currentApproverName:
                workflowResponse.data.currentApproverName || baseSnapshot.currentApproverName
            }
          }
        } catch (error) {
          logger.warn('[StrategicTaskView] 按实例刷新指标工作流快照失败:', {
            indicatorId,
            workflowInstanceId: baseSnapshot.workflowInstanceId,
            error
          })
        }
      } else if (baseSnapshot?.reportId) {
        try {
          const workflowResponse = await getWorkflowInstanceDetailByBusiness(
            'PLAN_REPORT',
            baseSnapshot.reportId
          )
          if (workflowResponse.success && workflowResponse.data) {
            snapshot = {
              ...baseSnapshot,
              workflowInstanceId:
                workflowResponse.data.instanceId || baseSnapshot.workflowInstanceId,
              currentTaskId: workflowResponse.data.currentTaskId || baseSnapshot.currentTaskId,
              workflowStatus: workflowResponse.data.status || baseSnapshot.workflowStatus,
              currentStepName:
                workflowResponse.data.currentStepName || baseSnapshot.currentStepName,
              currentApproverId:
                workflowResponse.data.currentApproverId ?? baseSnapshot.currentApproverId,
              currentApproverName:
                workflowResponse.data.currentApproverName || baseSnapshot.currentApproverName
            }
          }
        } catch (error) {
          logger.warn('[StrategicTaskView] 按业务实体刷新指标工作流快照失败:', {
            indicatorId,
            reportId: baseSnapshot.reportId,
            error
          })
        }
      }

      indicatorWorkflowCache.value = {
        ...indicatorWorkflowCache.value,
        [cacheKey]: snapshot
      }
      return snapshot
    } catch (error) {
      logger.warn('[StrategicTaskView] 加载指标工作流快照失败:', { indicatorId, error })
      indicatorWorkflowCache.value = {
        ...indicatorWorkflowCache.value,
        [cacheKey]: null
      }
      return null
    }
  }

  const refreshIndicatorWorkflowContext = async (indicatorId: number | string) => {
    const workflowSnapshot = await loadIndicatorWorkflowSnapshot(indicatorId, { force: true })
    if (workflowSnapshot?.workflowStatus) {
      const optimisticPlanStatus = ['APPROVED', 'COMPLETED'].includes(
        String(workflowSnapshot.workflowStatus).toUpperCase()
      )
        ? 'DISTRIBUTED'
        : ['REJECTED', 'RETURNED', 'WITHDRAWN', 'CANCELLED'].includes(
              String(workflowSnapshot.workflowStatus).toUpperCase()
            )
          ? 'DRAFT'
          : 'PENDING'

      if (currentPlan.value) {
        currentPlan.value = {
          ...currentPlan.value,
          status: optimisticPlanStatus,
          workflowStatus: workflowSnapshot.workflowStatus,
          currentTaskId: workflowSnapshot.currentTaskId ?? currentPlan.value.currentTaskId,
          currentStepName: workflowSnapshot.currentStepName ?? currentPlan.value.currentStepName,
          currentApproverId:
            workflowSnapshot.currentApproverId ?? currentPlan.value.currentApproverId,
          currentApproverName:
            workflowSnapshot.currentApproverName ?? currentPlan.value.currentApproverName,
          canWithdraw:
            optimisticPlanStatus === 'PENDING'
              ? false
              : optimisticPlanStatus === 'DRAFT'
                ? true
                : false
        }
      }
    }

    invalidateQueries([
      'indicator.list',
      'task.list',
      'plan.detail',
      'workflow.todo',
      'workflow.detail',
      'workflow.instances',
      'workflow.statistics',
      'dashboard.overview',
      buildQueryKey('task', 'list', { year: timeContext.currentYear })
    ])
    const planId = currentPlan.value?.id
    await strategicStore.loadIndicatorsByYear(timeContext.currentYear)
    if (planId !== undefined && planId !== null && planId !== '') {
      await planStore.loadPlanDetails(planId, { force: true, background: true })
    }
    await loadPendingPlanApprovalCount()
    await approvalStore.loadPendingApprovals()
  }

  const refreshTaskPageAfterIndicatorMutation = async () => {
    const planId = currentPlan.value?.id
    resetApprovalWorkflowStateCache()
    const invalidateTargets: Array<string | ReturnType<typeof buildQueryKey>> = [
      'indicator.list',
      'task.list',
      'task.scope',
      'plan.detail',
      'workflow.todo',
      'workflow.detail',
      'workflow.instances',
      'workflow.statistics',
      'dashboard.overview',
      buildQueryKey('task', 'list', { year: timeContext.currentYear })
    ]

    if (planId !== undefined && planId !== null && planId !== '') {
      invalidateTargets.push(
        buildQueryKey('task', 'scope', {
          department: selectedDepartment.value,
          planId: String(planId),
          year: timeContext.currentYear
        })
      )
    }

    invalidateQueries(invalidateTargets)

    // 2026-10-30：异动历史徽标按被改字段落位（权重异动挂权重列）。
    // 后端在「发起异动」时就写了快照，这里让徽标缓存失效，计数才能跟着变。
    invalidateMutationHistory()

    // 开始全量并发刷新各维度数据
    await Promise.all([
      strategicStore.loadIndicatorsByYear(timeContext.currentYear, { force: true }),
      loadBackendTaskTypeMap(),
      loadCurrentPlanTaskScope({ force: true }),
      loadPendingPlanApprovalCount(),
      refreshCurrentDepartmentView({ force: true })
    ])
  }

  const isLightGlobalRefreshSource = (source?: GlobalDataRefreshDetail['source']): boolean => {
    return (
      source === 'heartbeat' ||
      source === 'window-focus' ||
      source === 'visibility-return' ||
      // 2026-10-24 跨窗口数据同步：DATA_CHANGED 广播走轻刷新（整表数据静默收敛），
      // 单行精度补丁由 indicator-data-changed 事件单独处理
      source === 'data-change-push'
    )
  }

  const isApprovalDrivenRefreshSource = (source?: GlobalDataRefreshDetail['source']): boolean => {
    return source === 'approval-state-refresh' || source === 'approval-notification'
  }

  const refreshCurrentDepartmentViewLightweight = async (
    detail: GlobalDataRefreshDetail = {}
  ): Promise<void> => {
    const source = detail.source
    const now = Date.now()

    if (isLightGlobalRefreshSource(source)) {
      if (now < lightRefreshBackoffUntil) {
        logger.debug('[StrategicTaskView] skip light refresh during backoff', {
          source,
          waitMs: lightRefreshBackoffUntil - now
        })
        return
      }

      if (now - lastLightRefreshAt < LIGHT_REFRESH_MIN_INTERVAL_MS) {
        logger.debug('[StrategicTaskView] skip duplicated light refresh', {
          source,
          elapsedMs: now - lastLightRefreshAt
        })
        return
      }
    }

    try {
      await Promise.all([
        loadPendingPlanApprovalCount(),
        loadCurrentPlanTaskScope({ force: true }),
        syncCurrentPlanReportSummaries({ force: true })
      ])

      // 2026-11-13（学院口径上报进度）：学院上下文轻刷新补拉「学院×部门」上报摘要
      // （带 functionalOrgId），跨窗口审批流转后「审批状况」签与上报互斥锁实时收敛；
      // fire-and-forget，不串行化轻刷新主链。
      if (isCollegePlanContextActive.value) {
        void syncCurrentPlanReportSummaries({ force: true, collegeScope: true })
        // 2026-11-13（单一状态徽标）：轻刷新链同步收敛学院下拉的上报侧状态表
        // （跨窗口审批流转后徽标实时更新）。
        void refreshCollegeDeptPhaseReportStatuses({ force: true })
      }

      if (isApprovalDrivenRefreshSource(source)) {
        await Promise.allSettled([
          approvalStore.loadPendingApprovals(),
          hydrateCurrentPlanWorkflowState({ force: true })
        ])

        // PR#83 审批流转后重算指标级填报审批态聚合，保持头部「审批状态」与「上报状态」列同步
        void refreshCurrentPlanFillApprovalSummary()

        if (
          // 2026-11-14（学院页签撤回相位缺陷）：学院上下文激活时同样重载子计划
          // 工作流详情（学院分支强查 canWithdraw），审批流转推送后按钮相位随 step 推进切换
          isCollegePlanContextActive.value ||
          currentPlanStatus.value === 'PENDING' ||
          currentPlanStatus.value === 'DISTRIBUTED' ||
          hasApprovalWorkflowReportBinding.value
        ) {
          await preloadApprovalWorkflowDetail()
        }
      } else if (isLightGlobalRefreshSource(source)) {
        // 2026-10-10 跨窗口实时修复③：WS 推送断线时的心跳/聚焦兜底——
        // 强制刷新计划审批详情与待办任务，避免他窗状态流转后本窗状态/按钮卡死。
        // light 源在入口处已有 45s 节流，这里不会造成请求风暴。
        await Promise.allSettled([
          approvalStore.loadPendingApprovals(),
          hydrateCurrentPlanWorkflowState({ force: true })
        ])

        // PR#83 轻量刷新同样重算填报审批态聚合，避免陈旧的 hasSubmitted/hasRejected
        // 覆盖刚刷新出来的终态工作流
        void refreshCurrentPlanFillApprovalSummary()
        if (
          // 2026-11-14（学院页签撤回相位缺陷）：同上，学院上下文激活时重载子计划详情
          isCollegePlanContextActive.value ||
          currentPlanStatus.value === 'PENDING' ||
          currentPlanStatus.value === 'DISTRIBUTED'
        ) {
          await preloadApprovalWorkflowDetail()
        }
      }

      if (isLightGlobalRefreshSource(source)) {
        lastLightRefreshAt = Date.now()
      }
    } catch (error) {
      const errorCode =
        error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      const errorMessage =
        error instanceof Error
          ? error.message
          : error && typeof error === 'object' && 'message' in error
            ? String(error.message)
            : ''

      if (
        isLightGlobalRefreshSource(source) &&
        (errorCode === 'ECONNABORTED' || errorMessage.toLowerCase().includes('timeout'))
      ) {
        lightRefreshBackoffUntil = Date.now() + LIGHT_REFRESH_BACKOFF_MS
      }

      throw error
    }
  }

  const handleApproveCurrentIndicatorWorkflow = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    const indicator = currentIndicator.value
    const snapshot = currentIndicatorWorkflow.value
    if (!indicator || !snapshot?.currentTaskId) {
      ElMessage.warning('当前指标没有可审批的工作流任务')
      return
    }
    if (!canCurrentUserHandleCurrentIndicatorWorkflow.value) {
      ElMessage.warning('当前审批节点不是你，或当前账号缺少报告审批权限')
      return
    }

    try {
      const { value } = await ElMessageBox.prompt('请输入审批意见（可选）', '审批通过', {
        confirmButtonText: '确认通过',
        cancelButtonText: '取消',
        inputType: 'textarea'
      })
      const loading = ElLoading.service({ lock: true, text: '正在审批...' })
      try {
        await approveTask(String(snapshot.currentTaskId), {
          comment: value || '审批通过'
        })
        ElMessage.success('审批通过成功')
        await refreshIndicatorWorkflowContext(indicator.id)
      } finally {
        loading.close()
      }
    } catch {
      // user cancelled
    }
  }

  const handleRejectCurrentIndicatorWorkflow = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    const indicator = currentIndicator.value
    const snapshot = currentIndicatorWorkflow.value
    if (!indicator || !snapshot?.currentTaskId) {
      ElMessage.warning('当前指标没有可审批的工作流任务')
      return
    }
    if (!canCurrentUserHandleCurrentIndicatorWorkflow.value) {
      ElMessage.warning('当前审批节点不是你，或当前账号缺少报告审批权限')
      return
    }

    try {
      const { value } = await ElMessageBox.prompt('请输入驳回原因', '审批驳回', {
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputType: 'textarea',
        inputValidator: input => (String(input || '').trim() ? true : '请填写驳回原因')
      })
      const loading = ElLoading.service({ lock: true, text: '正在驳回...' })
      try {
        await rejectTask(String(snapshot.currentTaskId), {
          reason: String(value).trim()
        })
        ElMessage.success('审批驳回成功')
        await refreshIndicatorWorkflowContext(indicator.id)
      } finally {
        loading.close()
      }
    } catch {
      // user cancelled
    }
  }

  // 切换视图模式
  const _toggleViewMode = () => {
    viewMode.value = viewMode.value === 'table' ? 'card' : 'table'
    // 切换到卡片视图时，如果没有指标则重置索引
    if (viewMode.value === 'card' && indicators.value.length === 0) {
      currentIndicatorIndex.value = 0
    }
  }

  // 卡片视图导航
  const goToPrevIndicator = () => {
    if (currentIndicatorIndex.value > 0) {
      currentIndicatorIndex.value--
    }
  }

  const goToNextIndicator = () => {
    if (currentIndicatorIndex.value < indicators.value.length - 1) {
      currentIndicatorIndex.value++
    }
  }

  // 跳转到指定指标
  const _goToIndicator = (index: number) => {
    if (index >= 0 && index < indicators.value.length) {
      currentIndicatorIndex.value = index
    }
  }

  // 从 Store 获取任务列表
  const taskList = computed(() =>
    strategicStore.tasks.map(t => ({
      id: Number(t.id),
      title: t.title,
      desc: t.desc,
      createTime: t.createTime,
      cycle: t.cycle
    }))
  )

  // 当前选中的任务
  const _currentTask = computed(
    () =>
      taskList.value[currentTaskIndex.value] || {
        id: 0,
        title: '暂无任务',
        desc: '',
        createTime: '',
        cycle: ''
      }
  )

  // 2026-10-19 修复（上级/本级看不见自评进度与进度说明）：战略任务管理页此前没有把
  // 「当期报告明细」覆盖到行上——自评进度/进度说明列永远为空。与指标填报页的
  // applyReportDetailOverlay 同构：按 indicatorId 把报告明细覆盖到行。
  const reportDetailByIndicatorId = computed(() => {
    const map = new Map<string, Record<string, unknown>>()
    const details = (currentPlanReportSummary.value as { indicatorDetails?: unknown } | null)
      ?.indicatorDetails
    if (Array.isArray(details)) {
      details.forEach((detail: Record<string, unknown>) => {
        const indicatorId = detail?.indicatorId
        if (indicatorId !== undefined && indicatorId !== null) {
          map.set(String(indicatorId), detail)
        }
      })
    }
    return map
  })

  const applyReportDetailOverlayToRow = <T>(row: T): T => {
    const indicatorId = (row as { id?: unknown } | null)?.id
    const detail = reportDetailByIndicatorId.value.get(String(indicatorId))
    if (!detail) {
      return row
    }
    const remark = String(detail.description ?? detail.comment ?? '').trim()
    const attachments = detail.attachments
    const current = row as {
      selfRating?: string | null
      pendingRemark?: string | null
      pendingAttachmentDetails?: StrategicIndicator['pendingAttachmentDetails']
    }
    return {
      ...(row as object),
      selfRating: (detail.selfRating as string | null) || current.selfRating,
      pendingRemark: remark || current.pendingRemark || null,
      pendingAttachmentDetails: Array.isArray(attachments)
        ? (attachments as StrategicIndicator['pendingAttachmentDetails'])
        : current.pendingAttachmentDetails
    } as T
  }

  // 2026-10-19 修复（二级学院链路组织错配）：二级学院表展示的是「当前职能部门 → 选中学院」
  // 的上报，报告挂在 FUNC_TO_COLLEGE 计划（如 纪委办→计算机学院 403757）下，
  // 与左侧选中职能部门的 STRAT_TO_FUNC 计划不同。解析失败时返回 null（宁可空，不串数据）。
  // 2026-11-05（战略部直发学院指标）：FUNC_TO_COLLEGE 计划的创建方口径按登录角色分流——
  // 战略部登录 → 创建方是战略发展部（org 35）；职能部门登录 → 仍是当前选中职能部门（零变化）。
  // 仍然是**严格等值**匹配（不放开为「任意 createdByOrgId」），宁可空，不串数据。
  // 2026-11-13（状态签归口收口 · 用户实测缺陷）：战略部登录时，匹配条件此前只看
  // 「学院 + 创建方=战略部」，**完全不看归口部门**——同一学院下多个归口部门的计划创建方
  // 相同（恒为 35），于是计算机学院名下唯一符合的 FUNC_TO_COLLEGE 计划（705489，归口=
  // 纪委办 37）在右侧下拉选「教务处」时也被命中 → 右上角「计划状态」误显「已下发」，
  // 而表格/权重/审批状况读的是部门收口数据源（No Data / 0/100 / 未填报）→ 三签矛盾。
  // 新口径（战略部登录）：创建方 = 战略发展部 **且** 归口部门 = 学院页签右侧下拉所选部门
  // （归口优先 plan.functionalOrgId；归口字段为空的存量空壳计划不参与匹配，详见
  // lib/collegeReportScope.ts）。职能部门登录：创建方口径零变化，不启用归口收口。
  const resolveSelectedCollegeReportScope = (): { planId: number; orgId: number } | null => {
    const collegeOrgId = resolveDepartmentIdByName(selectedCollege.value)
    const funcOrgId = resolveDepartmentIdByName(selectedDepartment.value)
    if (!collegeOrgId || !funcOrgId) {
      return null
    }
    const creatorOrgId = isStrategicDeptLogin.value ? strategicDeptOrgId.value : funcOrgId
    // 学院页签右侧下拉所选归属部门（collegeDispatchDeptEffective 声明在本文件更后位置，
    // computed 惰性求值 + 函数体运行期取值，无 TDZ——同 line 1554 的既有取数口径）。
    const selectedDeptName = collegeDispatchDeptEffective.value
    const scope = resolveCollegeReportPlanScope(
      planStore.plans as CollegeReportScopePlanLike[],
      normalizedIndicators.value as CollegeReportScopeIndicatorLike[],
      {
        collegeOrgId,
        collegeName: normalizeDepartmentName(selectedCollege.value || ''),
        creatorOrgId,
        // 职能部门登录（零变化红线）：不按归口收口——职能部门的历史学院计划
        // created_by=本部门、归口字段普遍为空，按归口收口会把它们全部排除（回归）。
        scopeByFunctionalOrg: isStrategicDeptLogin.value,
        selectedDeptOrgId: isStrategicDeptLogin.value
          ? resolveDepartmentIdByName(selectedDeptName)
          : null,
        selectedDeptName,
        currentYear: timeContext.currentYear,
        resolvePlanYear: planAny => resolvePlanYear(planAny),
        normalize: normalizeDepartmentName
      }
    )
    return scope
  }

  /**
   * 2026-11-05（issue #96 · 1.3）：本学院的下发计划 id（战略部在学院页签「发起下发审批」用）。
   *
   * <p>口径与 resolveSelectedCollegeReportScope 一致：战略部登录 → 计划创建方是战略发展部；
   * 职能部门登录 → 计划创建方仍是当前选中职能部门（零变化）。
   * 找不到计划时返回 null —— 组件据此提示「当前学院还没有可提交审批的下发计划」。
   */
  const selectedCollegeDispatchPlanId = computed<number | null>(() => {
    const scope = resolveSelectedCollegeReportScope()
    return scope ? scope.planId : null
  })

  // 从 Store 获取指标列表（带里程碑），按年份和部门过滤，按任务类型和战略任务分组排序
  const indicators = computed(() => {
    // 过滤当前年份的指标
    let list = normalizedIndicators.value.filter(
      i => resolveIndicatorYear(i, timeContext.currentYear) === timeContext.currentYear
    )

    // 左侧部门未确定前不要回退成“显示全部部门”，避免切页返回时短暂展示全量任务。
    if (!selectedDepartment.value) {
      return []
    }

    // 根据选中的部门筛选指标
    list = list.filter(
      i =>
        i.ownerDept === '战略发展部' && // 由战略发展部创建的指标
        i.responsibleDept === selectedDepartment.value && // 下发给选中部门的指标
        i.isStrategic === true && // 只显示战略指标，不显示子指标
        isIndicatorInCurrentPlanScope(i) // 严格限定当前计划任务范围
    )

    const mappedList = list.map(i => ({
      ...applyReportDetailOverlayToRow(i),
      // type2 仅用于展示标签；业务判断统一走 task_type 映射。
      type2: getIndicatorCategoryLabel(i)
    }))

    // 先按任务类型（后端 task_type）排序，再按任务名称排序
    return mappedList.sort((a, b) => {
      const taskTypeA = getIndicatorMappedTaskType(a)
      const taskTypeB = getIndicatorMappedTaskType(b)
      if (taskTypeA !== taskTypeB) {
        // 发展性优先，其次基础性，最后其他类型
        const rank = (taskType: string) => {
          if (isDevelopmentTaskType(taskType)) {
            return 0
          }
          if (isBasicTaskType(taskType)) {
            return 1
          }
          return 2
        }
        return rank(taskTypeA) - rank(taskTypeB)
      }
      // 2026-10-27 用户定案：组内按下发顺序（sort_order + id）对齐——
      // 与指标填报页/学院视图保持同一顺序
      const orderA = Number(a.sortOrder ?? 0) || 0
      const orderB = Number(b.sortOrder ?? 0) || 0
      if (orderA !== orderB) {
        return orderA - orderB
      }
      return Number(a.id) - Number(b.id)
    })
  })

  watch(
    () => currentIndicator.value?.id,
    async indicatorId => {
      if (indicatorId === undefined || indicatorId === null) {
        return
      }
      currentIndicatorWorkflowLoading.value = true
      try {
        await loadIndicatorWorkflowSnapshot(indicatorId)
      } finally {
        currentIndicatorWorkflowLoading.value = false
      }
    },
    { immediate: true }
  )

  const taskSpanMetaMap = computed(() => {
    const map = new Map<number, { rowspan: number; colspan: number }>()
    const dataList = indicators.value

    let startIndex = 0
    while (startIndex < dataList.length) {
      const currentTask = dataList[startIndex].taskContent || '未关联任务'
      let endIndex = startIndex + 1

      while (
        endIndex < dataList.length &&
        (dataList[endIndex].taskContent || '未关联任务') === currentTask
      ) {
        endIndex++
      }

      map.set(startIndex, { rowspan: endIndex - startIndex, colspan: 1 })
      for (let index = startIndex + 1; index < endIndex; index++) {
        map.set(index, { rowspan: 0, colspan: 0 })
      }

      startIndex = endIndex
    }

    return map
  })

  const taskGroupRowsMap = computed(() => {
    const map = new Map<string, StrategicIndicator[]>()

    indicators.value.forEach(indicator => {
      const taskContent = indicator.taskContent || '未命名任务'
      const groupRows = map.get(taskContent)
      if (groupRows) {
        groupRows.push(indicator)
        return
      }
      map.set(taskContent, [indicator])
    })

    return map
  })

  // 计算单元格合并信息
  const getSpanMethod = ({
    row: _row,
    column: _column,
    rowIndex,
    columnIndex
  }: {
    row: Record<string, unknown>
    column: unknown
    rowIndex: number
    columnIndex: number
  }) => {
    // 战略任务列需要合并
    if (columnIndex === 0) {
      return taskSpanMetaMap.value.get(rowIndex) ?? { rowspan: 1, colspan: 1 }
    }
    return { rowspan: 1, colspan: 1 }
  }

  // 获取当前行所属的任务组
  const getTaskGroup = (row: StrategicIndicator) => {
    const taskContent = row.taskContent || '未命名任务'
    return { taskContent, rows: taskGroupRowsMap.value.get(taskContent) ?? [] }
  }

  // 获取任务级别状态（基于 Plan 的状态）
  // Plan-centric: 状态由 Plan 控制，不是指标自己的 canWithdraw 字段
  const getTaskStatus = (_row: StrategicIndicator) => {
    const planStatus = currentPlanStatus.value

    // 根据 Plan 状态返回对应的显示
    if (planStatus === 'DRAFT' || !planStatus) {
      return { label: '待下发', type: 'info', canWithdraw: true }
    }
    if (planStatus === 'DISTRIBUTED') {
      return { label: '已下发', type: 'success', canWithdraw: false }
    }
    if (planStatus === 'PENDING') {
      return { label: '审批中', type: 'warning', canWithdraw: false }
    }
    // 默认返回待下发
    return { label: '待下发', type: 'info', canWithdraw: true }
  }

  const getPersistedWithdrawableRows = (rows: StrategicIndicator[]): StrategicIndicator[] => {
    return rows.filter(row => {
      const normalizedId = String(row.id ?? '').trim()
      return Boolean(normalizedId) && /^\d+$/.test(normalizedId)
    })
  }

  // 撤回整个任务（撤回同一战略任务下的所有指标）
  const _handleWithdrawTask = async (row: StrategicIndicator) => {
    const group = getTaskGroup(row)
    const distributedRows = getPersistedWithdrawableRows(group.rows)

    if (distributedRows.length === 0) {
      ElMessage.warning('该任务下没有已下发的指标')
      return
    }

    ElMessageBox.confirm(
      `确认撤回任务 "${group.taskContent}" 下的 ${distributedRows.length} 个已下发指标？`,
      '撤回确认',
      {
        confirmButtonText: '确认撤回',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
      .then(async () => {
        // 显示加载状态
        const loading = ElMessage({
          message: '正在撤回指标...',
          type: 'info',
          duration: 0
        })

        try {
          // 等待所有指标撤回完成
          await Promise.all(
            distributedRows.map(r => strategicStore.withdrawIndicator(r.id.toString()))
          )

          await refreshTaskPageAfterIndicatorMutation()
          loading.close()
          ElMessage.success(`已成功撤回 ${distributedRows.length} 个指标`)
          updateEditTime()
        } catch (err) {
          loading.close()
          ElMessage.error('撤回失败，请稍后重试')
          logger.error('Withdraw task failed:', err)
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 格式化更新时间
  const _formatUpdateTime = (time: string | Date | undefined) => {
    if (!time) {
      return '-'
    }
    const date = new Date(time)
    return `${date.getMonth() + 1}/${date.getDate()}`
  }

  const formatDetailDate = (time: string | Date | undefined) => {
    if (!time) {
      return '-'
    }

    const date = new Date(time)
    if (Number.isNaN(date.getTime())) {
      return String(time).slice(0, 10) || '-'
    }

    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  // 获取进度数字的样式类
  const _getProgressClass = (progress: number) => {
    if (progress >= 80) {
      return 'progress-success'
    }
    if (progress >= 50) {
      return 'progress-warning'
    }
    return 'progress-danger'
  }

  // 按类别筛选指标（基于后端 task_type）
  const developmentIndicators = computed(() =>
    indicators.value.filter(i => isDevelopmentTaskType(getIndicatorMappedTaskType(i)))
  )
  const basicIndicators = computed(() =>
    indicators.value.filter(i => isBasicTaskType(getIndicatorMappedTaskType(i)))
  )

  const groupIndicatorsByTask = (list: StrategicIndicator[]) => {
    const groups: Array<{ taskContent: string; rows: StrategicIndicator[] }> = []
    const indexMap: Record<string, number> = {}

    list.forEach(item => {
      const key = item.taskContent || '未命名任务'
      if (indexMap[key] === undefined) {
        groups.push({ taskContent: key, rows: [item] })
        indexMap[key] = groups.length - 1
      } else {
        groups[indexMap[key]].rows.push(item)
      }
    })

    return groups
  }

  const _groupedDevelopmentIndicators = computed(() =>
    groupIndicatorsByTask(developmentIndicators.value)
  )
  const _groupedBasicIndicators = computed(() => groupIndicatorsByTask(basicIndicators.value))

  // 获取已有的任务名称列表（从当前部门的指标中提取）
  const existingTaskNames = computed(() => {
    // 从当前显示的指标中提取已使用的 taskContent（战略任务名称）
    const taskNames = indicators.value
      .filter(i => i.taskContent && i.taskContent !== '未命名任务')
      .map(i => i.taskContent)

    // 去重
    return [...new Set(taskNames)]
  })

  // 获取任务名称对应的任务类型映射
  const taskTypeMap = computed(() => {
    const map: Record<string, '发展性' | '基础性'> = {}
    indicators.value.forEach(i => {
      if (i.taskContent && i.taskContent !== '未命名任务') {
        const category = getTaskCategoryLabel(getIndicatorMappedTaskType(i))
        if (category === '发展性' || category === '基础性') {
          map[i.taskContent] = category
        }
      }
    })
    return map
  })

  const preservePrefilledTaskBindingOnce = ref(false)

  // 选择战略任务时自动更新任务类型
  const handleTaskSelect = (taskName: string) => {
    if (preservePrefilledTaskBindingOnce.value && String(newRow.value.taskId || '').trim()) {
      preservePrefilledTaskBindingOnce.value = false
      return
    }

    newRow.value.taskId = ''

    if (taskTypeMap.value[taskName]) {
      newRow.value.type2 = taskTypeMap.value[taskName]
    }

    void (async () => {
      const plan = currentPlan.value as Record<string, unknown> | null
      const planId = Number(plan?.id ?? plan?.taskId ?? NaN)
      if (!Number.isFinite(planId) || planId <= 0) {
        return
      }

      const existingTaskId = await findExistingTaskIdByName(planId, taskName)
      if (existingTaskId) {
        newRow.value.taskId = String(existingTaskId)
      }
    })()
  }

  // 战略任务选择器ref
  const taskSelectRef = ref<{
    $el?: { querySelector: (selector: string) => HTMLInputElement }
  } | null>(null)

  // 处理战略任务下拉框关闭 - 保存输入的值
  const handleTaskVisibleChange = (visible: boolean) => {
    if (!visible && taskSelectRef.value) {
      // 下拉框关闭时，如果有输入内容但未选择，则保存输入的值
      const inputEl = taskSelectRef.value.$el?.querySelector('input')
      const inputValue = inputEl?.value || ''
      if (inputValue.trim() && !newRow.value.taskContent) {
        newRow.value.taskContent = inputValue.trim()
        newRow.value.taskId = ''
      }
    }
  }

  // 2026-10-10：新增行战略任务改用 el-autocomplete——
  // 手输内容失焦即保留在 v-model（原 el-select allow-create 不按回车会回退丢字），
  // 失焦时若与已有任务精确匹配则自动绑定任务类型与任务 ID。
  const querySearchTask = (queryString: string, cb: (results: { value: string }[]) => void) => {
    const q = queryString.trim().toLowerCase()
    const results = existingTaskNames.value
      .filter(name => !q || name.toLowerCase().includes(q))
      .map(name => ({ value: name }))
    cb(results)
  }

  const onTaskOptionSelect = (item: { value: string }) => {
    newRow.value.taskContent = item.value
    handleTaskSelect(item.value)
  }

  const onTaskInputBlur = (event: FocusEvent) => {
    const text = String((event.target as HTMLInputElement)?.value || '').trim()
    if (text && existingTaskNames.value.includes(text)) {
      handleTaskSelect(text)
    }
  }

  // 新增行数据
  const newRow = ref({
    taskId: '',
    taskContent: '',
    name: '',
    type1: '定量' as '定性' | '定量',
    type2: '基础性' as '发展性' | '基础性',
    // 2026-11-13（用户拍板）：默认值 0 → 空——0 会被误读成「已填的合法权重」，
    // 留空强制用户显式输入；保存链「请填写大于 0 的权重」校验保持不变（空值
    // Number(undefined)=NaN 同样被拦）。
    weight: undefined as number | undefined,
    remark: '',
    /** 2026-10-23：二级学院 tab 新增子指标时，必须指定挂靠的核心指标 */
    parentIndicatorId: '' as string
  })

  /**
   * 2026-10-23 用户定案：二级学院 tab 的「新增行」= 给该学院建子指标。
   *
   * 复用「指标下发与管理」页新增子指标的同一套契约：
   *   ownerOrgId  = 当前选中的职能部门（创建方）
   *   targetOrgId = 当前选中的学院（接收方）
   *   parentIndicatorId = 所选核心指标
   * 与战略部直接建核心指标（parentIndicatorId 为空）严格区分。
   */
  const collegeAddMode = ref(false)

  /**
   * 学院锚点核心指标基座（2026-11-13 方案甲恢复）：与后端导入锚点同口径的
   * 「学院页签右侧下拉所选职能部门已接收的战略部已下发核心指标」，按 id 升序。
   *
   * <p>过滤细节全部收敛在 lib 纯函数 buildCollegeParentAnchorIndicators
   * （与单测共用同一份逻辑）：根指标 + status=DISTRIBUTED（草稿核心指标不能做父级）
   * + owner=战略发展部 + 目标部门=右侧下拉所选职能部门。</p>
   *
   * <p>2026-11-13 修正：键从左侧 selectedDepartment（职能部门页签口径）改为
   * collegeDispatchDeptEffective（学院页签右侧下拉，与「新增行 / 导入」的两步选择同源）；
   * 旧口径还漏掉 status 过滤——草稿核心指标会被当成可挂父级。</p>
   *
   * <p>collegeDispatchDeptEffective 声明在本文件更后位置（学院页签下拉区）——
   * computed 惰性求值，首次读取发生在 setup 返回之后，不会踩 TDZ
   * （见 AGENTS.md §13.1；下方消费方同理）。</p>
   */
  const collegeDispatchAnchorIndicators = computed<StrategicIndicator[]>(
    () =>
      buildCollegeParentAnchorIndicators(normalizedIndicators.value, {
        ownerDept: collegeDispatchDeptEffective.value,
        strategicDeptName: strategicDeptName.value,
        normalize: normalizeDepartmentName
      }) as StrategicIndicator[]
  )

  /**
   * 二级学院 tab「新增行」可挂靠的核心指标选项（方案甲 2026-11-13：父级必选）。
   *
   * <p>数据口径：核心指标 ownerDept=战略发展部、target=职能部门（已下发 DISTRIBUTED）；
   * 子指标挂到其下后 target=学院。</p>
   *
   * <p>2026-11-14（用户定案：同一父级可下发给多个学院）：父级候选**不按学院过滤**——
   * 同一归口部门的核心指标本来就同时下发给多个学院（生产形态：党委办公室 →
   * 工学院 + 计算机学院），同一个父级在多个学院的列表里重复出现是正确的。</p>
   */
  const collegeParentIndicatorOptions = computed(() =>
    collegeDispatchAnchorIndicators.value.map(item => {
      const typed = item as { type1?: string }
      return {
        id: String(item.id),
        name: String(item.name || ''),
        taskContent: String(item.taskContent || ''),
        /** 父级自身类型（定量/定性）：选中后带出并锁定子指标「指标类型」（锚点口径） */
        type1: String(typed.type1 || ''),
        /** 2026-11-13（对齐 main 原版）：父级所属任务类型标签（基础性/发展性），
         *  供「关联指标」下拉选项行右侧第二枚 tag 用——取法与
         *  {@link collegeImportParentIndicators} 的 type2 完全同款。 */
        type2: getIndicatorCategoryLabel(item)
      }
    })
  )

  /**
   * 2026-11-13（对齐 main 原版）：学院新增行「关联指标」下拉的**按任务分组**数据源，
   * 与「指标下发与审批」页 useIndicatorDistributeView 的 plansWithIndicators 同构：
   * 组头 = 任务完整长文案（el-option-group label）+ popper 样式补的灰色「任务」标记；
   * 组内选项 = 核心指标名 + 右侧 定量/定性、基础性/发展性 双 tag。
   *
   * <p>分组口径：taskContent 相同的锚点归一组（空文案兜底「未分类」，与 main 同款）；
   * 组间顺序 = collegeParentIndicatorOptions 的锚点 id 升序（Map 插入序）；组 type2
   * 取组内首个锚点的任务类型标签，兜底「发展性」（main `indicators[0]?.type2 ||
   * '发展性'` 同款）。</p>
   */
  const collegeParentIndicatorGroups = computed(() => {
    const taskMap = new Map<
      string,
      {
        taskContent: string
        type2: '基础性' | '发展性'
        indicators: (typeof collegeParentIndicatorOptions.value)[number][]
      }
    >()

    collegeParentIndicatorOptions.value.forEach(option => {
      const taskContent = option.taskContent || '未分类'
      let group = taskMap.get(taskContent)
      if (!group) {
        group = { taskContent, type2: option.type2 || '发展性', indicators: [] }
        taskMap.set(taskContent, group)
      }
      group.indicators.push(option)
    })

    return Array.from(taskMap.values())
  })

  /**
   * 2026-11-13（方案甲恢复）：学院页签「导入」模板的父级预填 seeds。
   *
   * <p>口径 = {@link collegeDispatchAnchorIndicators} 同一基座（右侧下拉所选部门已接收、
   * 战略部已下发的根核心指标，按 id 升序——后端锚点 ORDER BY i.id，乱序预填会触发
   * 导入的父级组顺序阻断），映射成 BusinessImportDialog 的 seed 形状：</p>
   * <ul>
   *   <li>type1 = 父级自身类型 → 模板「核心指标类型」列（锚点只读校验）；</li>
   *   <li>type2 = 父级所属任务类型标签（基础性/发展性，经任务类型映射）→
   *       模板「任务类型」列（锚点只读校验，与系统不一致阻断点名）。</li>
   * </ul>
   *
   * <p>取代 2026-11-08 单层改造时的空数组 COLLEGE_IMPORT_PARENT_INDICATORS——
   * 恢复与原「指标下发与审批」页一致的「父级行预填、子指标三列留空」体验。
   * 原 selectedCollegeDispatchParentIndicators（视图侧已无人消费）一并移除。</p>
   */
  const collegeImportParentIndicators = computed(() =>
    collegeDispatchAnchorIndicators.value.map(item => {
      const typed = item as { type1?: string }
      return {
        name: String(item.name || ''),
        taskContent: String(item.taskContent || ''),
        type1: String(typed.type1 || ''),
        type2: getIndicatorCategoryLabel(item)
      }
    })
  )

  /**
   * 2026-11-19（学院全部导入）：该学院**全部归口部门**的核心指标锚点全集（按归口分组）。
   *
   * <p>单条导入的模板只预填「当前所选归口」的锚点（{@link collegeImportParentIndicators}）；
   * 全部导入的模板必须预填**所有归口**的锚点——否则用户下载的模板里看不到其它归口的
   * 锚点行，文件里就没法同时写多个职能部门，拆批无从谈起。</p>
   *
   * <p>数据源复用既有锚点基座 {@link buildCollegeParentAnchorIndicators}：把「右侧下拉
   * 所选归口」换成「该学院全部可选归口」逐个跑一遍同一过滤口径（已下发根核心指标 +
   * owner=战略发展部 + 目标部门=该归口 + 按 id 升序）。</p>
   *
   * <p>归口清单取 {@link collegeDeptDropdownItems}（该学院可见的全部职能部门选项），
   * 顺序按组织机构顺序（与下拉一致），保证模板里的组顺序稳定可预期。</p>
   */
  const collegeAllDeptAnchorGroups = computed(() => {
    const groups: Array<{
      dept: string
      anchors: Array<{
        id: number | string | null
        name: string
        taskContent: string
        type1: string
        type2: string
      }>
    }> = []

    for (const item of collegeDeptDropdownItems.value) {
      const dept = String(item?.dept ?? '').trim()
      if (!dept) {
        continue
      }
      const anchors = buildCollegeParentAnchorIndicators(normalizedIndicators.value, {
        ownerDept: dept,
        strategicDeptName: strategicDeptName.value,
        normalize: normalizeDepartmentName
      }) as Array<StrategicIndicator & { taskContent?: string }>
      if (anchors.length === 0) {
        continue
      }
      groups.push({
        dept,
        anchors: anchors.map(anchor => {
          const typed = anchor as { type1?: string }
          return {
            id: anchor.id ?? null,
            name: String(anchor.name || ''),
            taskContent: String(anchor.taskContent || ''),
            type1: String(typed.type1 || ''),
            type2: getIndicatorCategoryLabel(anchor)
          }
        })
      })
    }
    return groups
  })

  /**
   * 2026-11-19（学院全部导入）：全部导入模板的父级预填 seeds（该学院全部归口锚点全集）。
   *
   * <p>形状与 {@link collegeImportParentIndicators} 一致，额外带 functionalDeptName
   * （模板「职能部门」列预填 = 拆批依据）。</p>
   */
  const collegeAllImportParentIndicators = computed(() =>
    collegeAllDeptAnchorGroups.value.flatMap(group =>
      group.anchors.map(anchor => ({
        name: anchor.name,
        taskContent: anchor.taskContent,
        type1: anchor.type1,
        type2: anchor.type2,
        functionalDeptName: group.dept
      }))
    )
  )

  /**
   * 2026-11-14（用户定案：新增行不落库）二级学院 tab 新增子指标：校验 →
   * **写入内存草稿**（不调 createIndicator、不落库、无后端请求）。
   *
   * <p>草稿行即刻通过 {@link collegeTableIndicators} 并入表格与权重合计；
   * 点「发起异动」时按完整创建字段整行提交后端（POST /indicators/mutations/batch
   * 的 create 条目新契约，键名见 {@link submitMutationDraft}）；刷新页面草稿即丢
   * （纯内存，无 sessionStorage 持久化——刷新即还原是产品语义）；行内删除 = 直接
   * 从内存移除（不调后端）。</p>
   */
  const saveCollegeChildIndicator = async (weight: number) => {
    if (!selectedCollege.value) {
      ElMessage.warning('请先在左侧选择学院')
      return
    }
    // 2026-11-13（方案甲恢复，用户拍板）：父级从「可选」改回「必填」——新增行与导入模板
    // 同一锚点口径（挂到已下发核心指标下），不再产生 parent=null 的单层孤儿数据。
    const parentIdRaw = String(newRow.value.parentIndicatorId || '').trim()
    if (!parentIdRaw) {
      ElMessage.warning('请选择关联的核心指标')
      return
    }
    const parentIndicatorId = Number(parentIdRaw)
    if (!Number.isFinite(parentIndicatorId) || parentIndicatorId <= 0) {
      ElMessage.warning('关联的核心指标无效')
      return
    }
    const ownerOrgId = isStrategicDeptLogin.value
      ? strategicDeptOrgId.value
      : resolveDepartmentIdByName(selectedDepartment.value)
    const targetOrgId = resolveDepartmentIdByName(selectedCollege.value)
    if (!ownerOrgId) {
      ElMessage.warning(
        isStrategicDeptLogin.value
          ? '无法解析战略发展部组织'
          : `无法解析当前职能部门：${selectedDepartment.value}`
      )
      return
    }
    if (!targetOrgId) {
      ElMessage.warning(`无法解析目标学院：${selectedCollege.value}`)
      return
    }
    const parentOption = collegeParentIndicatorOptions.value.find(o => o.id === parentIdRaw)
    // 任务 id / 类型锚点：子指标的战略任务与「指标类型」都从父级核心指标继承
    // （与导入锚点口径一致：父级名与类型须完全一致），不采纳表单手填的冲突值。
    const parentRow = strategicStore.indicators.find(
      item => String(item.id) === String(parentIndicatorId)
    )
    const resolvedTaskId = Number(getIndicatorTaskId(parentRow as StrategicIndicator))
    if (!Number.isFinite(resolvedTaskId) || resolvedTaskId <= 0) {
      ElMessage.warning('关联的核心指标缺少有效任务，无法新增子指标')
      return
    }
    const taskId: number = resolvedTaskId
    const childIndicatorType =
      parentRow && (parentRow.type1 === '定性' || parentRow.type1 === '定量')
        ? parentRow.type1
        : newRow.value.type1

    // 草稿行 id = 前端临时 id（draft- 前缀，仅前端识别用；提交时后端按新建处理、不需要 id）
    const draftTempId = `draft-${Date.now()}-${++pendingCreateDraftSeq}`
    const draftRow: PendingCreateDraft = {
      id: draftTempId,
      tempId: draftTempId,
      name: String(newRow.value.name || '').trim(),
      isQualitative: childIndicatorType === '定性',
      type1: childIndicatorType,
      type2: getIndicatorCategoryLabel(parentRow as StrategicIndicator),
      // 2026-11-18（权重合计口径修复）：草稿行继承父级行级 taskType——父级真实行带
      // 后端富化的任务类型，草稿行并入 collegeTableIndicators 后权重合计按同一
      // 行级口径判定（学院填报人视角任务映射恒空，无此字段会落到 type2 兜底）。
      taskType: String(
        (parentRow as (StrategicIndicator & { taskType?: string }) | undefined)?.taskType || ''
      ).trim(),
      progress: 0,
      createTime: new Date().toLocaleDateString('zh-CN'),
      weight,
      targetValue: 100,
      unit: '%',
      responsibleDept: normalizeDepartmentName(selectedCollege.value),
      responsiblePerson: authStore.userName || '未分配',
      status: 'DRAFT',
      isStrategic: false,
      year: timeContext.currentYear,
      statusAudit: [],
      sortOrder: 0,
      parentIndicatorId,
      ownerDept: normalizeDepartmentName(
        isStrategicDeptLogin.value ? strategicDeptName.value : selectedDepartment.value || ''
      ),
      targetOrgName: selectedCollege.value,
      targetDepartment: selectedCollege.value,
      taskId,
      taskContent: String(parentRow?.taskContent || parentOption?.taskContent || ''),
      remark: newRow.value.remark || '',
      ownerOrgId,
      targetOrgId,
      canWithdraw: false
    }
    pendingCreateDrafts.value = [...pendingCreateDrafts.value, draftRow]
    ElMessage.info(
      '子指标已暂存为草稿（尚未落库）；请确认学院指标权重合计为 100 后点顶部「发起异动」提交审批'
    )
    logger.info('[StrategicTaskView] 学院 tab 新增子指标（内存草稿，未落库）:', {
      tempId: draftTempId,
      parentIndicatorId,
      ownerOrgId,
      targetOrgId,
      taskContent: draftRow.taskContent
    })
    cancelAdd()
    updateEditTime()
  }

  // 任务下发相关状态
  const showAssignmentDialog = ref(false)
  const assignmentTarget = ref('')
  const assignmentMethod = ref<'self' | 'college'>('self')

  // 当前日期
  const _currentDate = '2025年12月5日'

  // 编辑状态管理（任务详情）
  const editingField = ref<string | null>(null)
  const editingValue = ref('')

  // 指标列表编辑状态
  const editingIndicatorId = ref<number | null>(null)
  const editingIndicatorField = ref<string | null>(null)
  // 2026-10-29 修复（未改值却误建异动草稿）：此处原先声明为
  // ref<Record<string, unknown> | null>，但实际始终存**单值**（字符串/数字/布尔）。
  // 类型与实际用法不符时，el-input 的 v-model 会按对象去读该 ref，
  // 导致输入框显示出与行数据不一致的值（例如权重 100 显示成 45），
  // 失焦保存时又按「有变化」判定 → 误建草稿、误现「发起异动」按钮。
  const editingIndicatorValue = ref<string | number | boolean | null>(null)
  // 2026-10-26 修复：进入编辑时记录原值快照——失焦比对用快照而不是 row[field]。
  // 此前用 row 字段当原值，在合并单元格表格下 row 引用错位会读到 undefined，
  // 被 applyMutationDraftChange 误判为「有变化」→ 没改内容也入异动草稿、按钮误现。
  const editingIndicatorOriginal = ref<unknown>(null)
  const isSavingIndicatorEdit = ref(false)
  const savingIndicatorId = ref<number | null>(null)
  const savingIndicatorField = ref<string | null>(null)

  // 任务详情双击编辑处理
  const _handleDoubleClick = (field: 'title' | 'desc' | 'cycle' | 'createTime', value: string) => {
    if (!canEdit.value) {
      return
    }
    editingField.value = field
    editingValue.value = value
  }

  // 任务详情保存编辑
  const _saveEdit = (field: 'title' | 'desc' | 'cycle' | 'createTime') => {
    // 如果值没有变化或者被清空（根据需求，这里假设如果不填则取消编辑或保留原值，这里逻辑是如果不填则取消）
    if (editingValue.value === undefined || editingValue.value === null) {
      cancelEdit()
      return
    }

    const task = taskList.value[currentTaskIndex.value]
    if (field === 'title') {
      task.title = editingValue.value
    } else if (field === 'desc') {
      task.desc = editingValue.value
    } else if (field === 'cycle') {
      task.cycle = editingValue.value
    } else if (field === 'createTime') {
      task.createTime = editingValue.value
    }

    cancelEdit()
  }

  // 任务详情取消编辑
  const cancelEdit = () => {
    editingField.value = null
    editingValue.value = ''
  }

  // ===== 2026-10-14 用户定案：P8 异动改为「表单式就地编辑 + 顶部一键发起」=====
  // 2026-10-21 用户定案（修正）：一次异动可同时调整多条指标——双击编辑只攒内存
  // 草稿（不落库、刷新即丢），中途不做任何拦截；顶部「发起异动」把全部指标的
  // 攒改与新增指标一起上报，走 PLAN_MUTATION_STRATEGY 审批。
  const mutationDrafts = ref<
    Array<{
      indicatorId: string | number
      changes: { indicator_desc?: string; weight_percent?: number; remark?: string }
      labels: string[]
      /** 已下发计划上的删除：与字段攒改互斥，删除优先 */
      deleteRequested?: boolean
      /** 删除草稿的显示名，用于取消时还原表格行 */
      indicatorName?: string
    }>
  >([])

  /**
   * 2026-10-21 用户定案：战略任务列与指标字段同一套异动口径——
   * 已下发后双击任务名同样只攒内存草稿（刷新即丢），随「发起异动」一起上报。
   * 任务改名以 sys_task 为主键（一次异动覆盖该任务下全部指标行）。
   */
  const taskNameDrafts = ref<Array<{ taskId: string | number; before: string; after: string }>>([])

  const mutationApiLoading = ref(false)

  /**
   * 2026-11-14（用户定案：新增行不落库）学院页签「新增行」的内存草稿行。
   *
   * <p>形状 = 完整 StrategicIndicator（能直接过 {@link collegeTableIndicators} 的
   * 过滤/排序/渲染）+ 提交/识别所需的扩展字段：</p>
   * <ul>
   *   <li>tempId = id = 'draft-时间戳-序号'（仅前端识别用；提交载荷不带 id）；</li>
   *   <li>taskId/parentIndicatorId/ownerOrgId/targetOrgId：发起异动时整行提交后端；</li>
   *   <li>ownerDept/targetOrgName/targetDepartment/responsibleDept：表格按归属部门
   *       与学院名收口（resolveRowOwnerDept / collegeTableIndicators 过滤）用。</li>
   * </ul>
   *
   * <p>生命周期：保存 → push 本集合（纯内存，无后端请求、无 sessionStorage——
   * 刷新即丢是产品语义）；双击编辑 → 原地更新草稿字段（不进 mutationDrafts，
   * 临时 id 进攒改提交会炸载荷）；行内删除/取消异动 → 直接从集合移除（不调后端）；
   * 发起异动 → 按 create 条目新契约整行提交，成功后清空集合。</p>
   */
  interface PendingCreateDraft extends StrategicIndicator {
    tempId: string
    taskId: number
    /**
     * 2026-11-18（权重合计口径修复）：继承父级行的**行级任务类型**（BASIC/DEVELOPMENT，
     * /indicators 列表后端富化）。草稿行没有自己的后端响应可富化，学院填报人视角任务
     * 映射又被权限过滤为空，不继承会把权重合计的行级判定落到 type2 兜底。
     */
    taskType?: string
    parentIndicatorId: number
    ownerOrgId: number
    targetOrgId: number
    ownerDept: string
    targetOrgName: string
    targetDepartment: string
    taskContent: string
    remark: string
    canWithdraw: boolean
  }

  const pendingCreateDrafts = ref<PendingCreateDraft[]>([])
  let pendingCreateDraftSeq = 0

  /**
   * 2026-10-20 用户定案：已下发计划新增的指标先落库但不立即发起异动，
   * 记在这里；点「发起异动」时与字段攒改一起统一上报、统一做权重合计校验。
   *
   * <p>2026-11-14（新增行不落库改造）口径收窄：本集合只剩**职能页签** DISTRIBUTED
   * 分支在用（saveNewRow 已下发计划新增——该链路的新增行仍先落库再随异动提交，
   * 旧格式 {id, create:true} 后端继续兼容）。学院页签新增行已改为纯内存草稿
   * （pendingCreateDrafts，不落库），不再进本集合。</p>
   */
  const pendingCreatedIndicatorIds = ref<Array<string | number>>([])

  /**
   * 2026-10-22 修复（刷新丢失「待提交新增」标记 → 孤儿指标）：
   * 新增指标是「先落库、审批通过才生效」的，而标记此前只存内存——刷新即丢，
   * 「发起异动」按钮随之消失，指标既提交不了、又计入权重合计把后续异动卡死。
   * 现在把标记随每次变更同步持久化到 sessionStorage，页面重载后按
   * 「指标仍存在且仍为草稿」回填；提交/取消/删除等链路照常清空。
   *
   * <p>2026-11-14（新增行不落库改造）：该机制只剩职能页签 DISTRIBUTED 分支依赖
   * （其新增行仍落库）；学院页签内存草稿行不落库、无孤儿问题，不走本持久化。</p>
   */
  const PENDING_CREATE_STORAGE_KEY = 'sism.mutation.pending-created-indicators'

  const persistPendingCreatedIndicators = () => {
    if (typeof window === 'undefined') {
      return
    }
    try {
      if (pendingCreatedIndicatorIds.value.length === 0) {
        window.sessionStorage.removeItem(PENDING_CREATE_STORAGE_KEY)
      } else {
        window.sessionStorage.setItem(
          PENDING_CREATE_STORAGE_KEY,
          JSON.stringify(pendingCreatedIndicatorIds.value)
        )
      }
    } catch (error) {
      logger.warn('[StrategicTaskView] 持久化待提交新增指标失败:', error)
    }
  }

  const hydratePendingCreatedIndicators = () => {
    if (typeof window === 'undefined' || pendingCreatedIndicatorIds.value.length > 0) {
      return
    }
    let stored: unknown = null
    try {
      const raw = window.sessionStorage.getItem(PENDING_CREATE_STORAGE_KEY)
      stored = raw ? JSON.parse(raw) : null
    } catch (error) {
      logger.warn('[StrategicTaskView] 读取待提交新增指标失败:', error)
      return
    }
    if (!Array.isArray(stored) || stored.length === 0) {
      return
    }
    const rows = strategicStore.indicators
    // 数据尚未加载成功时先原样保留，避免把标记误清
    const restored =
      rows.length === 0
        ? stored
        : stored.filter(id =>
            rows.some(row => String(row.id) === String(id) && row.status === 'DRAFT')
          )
    logger.info('[StrategicTaskView] 回填待提交新增指标:', { stored, restored })
    pendingCreatedIndicatorIds.value = restored
  }

  // flush: 'sync' 保证每次变更立即落盘，与提交/取消等后续动作零竞态
  watch(pendingCreatedIndicatorIds, persistPendingCreatedIndicators, {
    deep: true,
    flush: 'sync'
  })

  const hasMutationDraft = computed(() => {
    // 2026-10-26 修复：脏草稿壳（changes 空、labels 空、未请求删除）不再计入——
    // 此前 unchanged 失焦会先 push 空壳再清字段，时序上壳可能残留，
    // 导致「没修改任何内容也出现发起异动按钮」（用户实测反馈）。
    const hasRealMutationDraft = mutationDrafts.value.some(
      draft => draft.deleteRequested || Object.keys(draft.changes || {}).length > 0
    )
    return (
      hasRealMutationDraft ||
      taskNameDrafts.value.length > 0 ||
      pendingCreatedIndicatorIds.value.length > 0 ||
      // 2026-11-14（新增行不落库）：学院页签内存草稿行同样点亮「发起异动」
      pendingCreateDrafts.value.length > 0
    )
  })

  /** 2026-11-14（新增行不落库）：一行是否为学院页签的内存草稿新增行（draft-* 临时 id）。 */
  const isPendingCreateDraftRow = (row: unknown): boolean => {
    const rowId = (row as { id?: unknown } | null)?.id
    return (
      rowId !== null &&
      rowId !== undefined &&
      rowId !== '' &&
      pendingCreateDrafts.value.some(draft => String(draft.id) === String(rowId))
    )
  }

  /**
   * 2026-11-14（新增行不落库）：撤销/移除一条内存草稿行——直接从集合剔除，
   * **不调后端**（草稿没落库，无后端数据可删）。
   */
  const removePendingCreateDraftRow = (row: unknown): boolean => {
    const rowId = (row as { id?: unknown } | null)?.id
    const before = pendingCreateDrafts.value.length
    pendingCreateDrafts.value = pendingCreateDrafts.value.filter(
      draft => String(draft.id) !== String(rowId)
    )
    return pendingCreateDrafts.value.length < before
  }

  const MUTATION_FIELD_MAP: Record<
    string,
    { payloadKey: 'indicator_desc' | 'weight_percent' | 'remark'; label: string }
  > = {
    name: { payloadKey: 'indicator_desc', label: '指标内容' },
    weight: { payloadKey: 'weight_percent', label: '权重' },
    remark: { payloadKey: 'remark', label: '备注' }
  }

  /**
   * 已下发计划上的删除 → 进异动草稿（不立即删库）。
   *
   * 2026-10-21 用户定案：删除与修改、新增同属异动，审批通过后才生效。
   * 草稿期只在表格里把该行隐藏，用户点「取消异动」或刷新页面即还原。
   */
  const applyDeleteMutationDraft = (row: StrategicIndicator) => {
    const indicatorId = row?.id
    if (indicatorId === null || indicatorId === undefined || indicatorId === '') {
      ElMessage.warning('当前行不是可删除的指标数据')
      return
    }

    // 2026-11-14（新增行不落库）：内存草稿行（学院页签新增、尚未落库）——
    // 直接从内存移除即可，**不调后端**（后端没有这条数据可撤）。
    if (isPendingCreateDraftRow(row)) {
      removePendingCreateDraftRow(row)
      ElMessage.info('已撤销本次新增的草稿行')
      return
    }

    // 2026-10-22：本次异动里刚新增、尚未提交审批的指标，直接撤掉即可。
    // 若照常记成「删除异动」，同一 ID 会同时出现在 create 与 delete 两个条目里，
    // 后端先给它打异动标记、再报「该指标已有异动在审批中」，整批提交直接失败。
    const isPendingCreate = pendingCreatedIndicatorIds.value.some(
      id => String(id) === String(indicatorId)
    )
    if (isPendingCreate) {
      pendingCreatedIndicatorIds.value = pendingCreatedIndicatorIds.value.filter(
        id => String(id) !== String(indicatorId)
      )
      void strategicStore.deleteIndicator(String(indicatorId)).catch(error => {
        logger.warn('[StrategicTaskView] 撤销本次新增指标失败:', { indicatorId, error })
      })
      const createdIndex = strategicStore.indicators.findIndex(
        item => String(item.id) === String(indicatorId)
      )
      if (createdIndex !== -1) {
        strategicStore.indicators.splice(createdIndex, 1)
      }
      ElMessage.info('已撤销本次新增的指标')
      return
    }

    const existing = mutationDrafts.value.find(
      item => String(item.indicatorId) === String(indicatorId)
    )
    if (existing) {
      existing.deleteRequested = true
      existing.changes = {}
      existing.labels = ['删除']
    } else {
      mutationDrafts.value.push({
        indicatorId,
        changes: {},
        labels: ['删除'],
        deleteRequested: true,
        indicatorName: String(row.name || '')
      })
    }

    // 表格里先隐藏该行（刷新或取消异动即还原，因为后端尚未删除）
    const index = strategicStore.indicators.findIndex(
      item => String(item.id) === String(indicatorId)
    )
    if (index !== -1) {
      strategicStore.indicators.splice(index, 1)
    }
    ElMessage.info('已标记删除；点顶部「发起异动」提交审批后生效')
  }

  /**
   * 取该行字段的「权威原值」：合并单元格表格下 row 的字段可能缺失或错位，
   * 此时回退到全局指标库按主键匹配的指标行——保证「没改内容就不算异动」
   * 的判定有可靠原值可比（2026-10-29 修复未改值却误建草稿）。
   */
  const resolveAuthoritativeIndicatorValue = (row: StrategicIndicator, field: string): unknown => {
    const raw = row[field as keyof StrategicIndicator]
    const missing =
      raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
    if (!missing) {
      return raw
    }
    const authoritative = strategicStore.indicators.find(item => String(item.id) === String(row.id))
    if (!authoritative) {
      return raw
    }
    if (field === 'weight') {
      return authoritative.weight
    }
    if (field === 'name') {
      return authoritative.name
    }
    if (field === 'remark') {
      return authoritative.remark
    }
    if (field === 'taskContent') {
      return authoritative.taskContent
    }
    return raw
  }

  // 就地编辑保存 → 已下发时写入草稿而不是落库（2026-10-21 用户定案：可攒多条指标，无拦截）
  const applyMutationDraftChange = (
    row: StrategicIndicator,
    field: string,
    rawValue: unknown,
    originalValueOverride?: unknown
  ) => {
    const mapping = MUTATION_FIELD_MAP[field]
    if (!mapping) {
      return false
    }

    let nextValue: string | number
    if (mapping.payloadKey === 'weight_percent') {
      const num = Number(rawValue)
      if (!Number.isFinite(num) || num < 0 || num > 100) {
        ElMessage.warning('权重需为 0-100 之间的数字')
        return false
      }
      nextValue = num
    } else {
      const text = String(rawValue ?? '').trim()
      if (!text) {
        ElMessage.warning(`${mapping.label}不能为空`)
        return false
      }
      nextValue = text
    }

    // 2026-10-26 修复：原值取「进入编辑时的快照」，不取 row 现值——
    // 合并单元格表格下 row 引用可能错位（读到 undefined 被误判为有变化）。
    // 快照也为空时回退到全局指标库行（strategicStore.indicators 按主键匹配），
    // 保证「没改内容就不算异动」的判定永远有可靠的原值可比。
    // 2026-10-29 修复：原值优先用调用方在 cancel 之前取出的快照
    // （originalValueOverride）；未提供时才回退到当前 editingIndicatorOriginal。
    const originalSource =
      originalValueOverride !== undefined ? originalValueOverride : editingIndicatorOriginal.value
    let originalValue =
      mapping.payloadKey === 'weight_percent'
        ? Number(originalSource ?? 0)
        : String((originalSource as string | number | undefined) ?? '')
    if (
      (mapping.payloadKey === 'weight_percent' && !Number.isFinite(originalValue)) ||
      (mapping.payloadKey !== 'weight_percent' && originalValue === '')
    ) {
      const authoritative = strategicStore.indicators.find(
        item => String(item.id) === String(row.id)
      )
      if (authoritative) {
        if (mapping.payloadKey === 'weight_percent') {
          originalValue = Number(authoritative.weight ?? 0)
        } else if (field === 'name') {
          originalValue = String(authoritative.name ?? '')
        } else if (field === 'remark') {
          originalValue = String(authoritative.remark ?? '')
        }
      }
    }
    const unchanged =
      mapping.payloadKey === 'weight_percent'
        ? Number(originalValue) === nextValue
        : String(originalValue).trim() === String(nextValue)

    let draft = mutationDrafts.value.find(item => String(item.indicatorId) === String(row.id))
    if (unchanged) {
      // 2026-10-26 修复：无变化时不创建/保留空壳草稿
      if (draft) {
        delete draft.changes[mapping.payloadKey]
        draft.labels = draft.labels.filter(label => label !== mapping.label)
        if (draft.labels.length === 0 && !draft.deleteRequested) {
          mutationDrafts.value = mutationDrafts.value.filter(item => item !== draft)
        }
      }
      return true
    }
    if (!draft) {
      draft = { indicatorId: row.id, changes: {}, labels: [] }
      mutationDrafts.value.push(draft)
    }
    {
      draft.changes[mapping.payloadKey] = nextValue
      if (!draft.labels.includes(mapping.label)) {
        draft.labels.push(mapping.label)
      }
    }
    // 该指标的攒改全部改回原值时，把它从本次异动中移出
    if (draft.labels.length === 0) {
      mutationDrafts.value = mutationDrafts.value.filter(item => item !== draft)
    }

    // 同步内存显示（表格立即反映编辑结果，刷新后还原）
    const target = strategicStore.indicators.find(item => String(item.id) === String(row.id))
    if (target) {
      if (mapping.payloadKey === 'weight_percent') {
        ;(target as { weight?: number }).weight = Number(nextValue)
      } else if (mapping.payloadKey === 'indicator_desc') {
        ;(target as { name?: string }).name = String(nextValue)
      } else {
        ;(target as { remark?: string }).remark = String(nextValue)
      }
    }
    return true
  }

  /**
   * 战略任务改名 → 已下发时写入草稿（与指标字段攒改同构）。
   * 任务名以 sys_task 为单位，同一任务下的多行指标共享一次改名。
   */
  const applyTaskNameDraftChange = (row: StrategicIndicator, rawValue: unknown) => {
    const nextName = normalizeEditableText(rawValue)
    if (!nextName) {
      ElMessage.warning('战略任务名称不能为空')
      return false
    }

    const taskId = getIndicatorTaskId(row)
    // 任务异动以后端 sys_task 主键为锚点，非数字/占位值（如 "null"）无法走审批链
    const numericTaskId = Number(taskId)
    if (!taskId || !Number.isFinite(numericTaskId) || numericTaskId <= 0) {
      ElMessage.warning('该任务尚未落库，无法发起任务异动')
      return false
    }

    const currentName = normalizeEditableText(editingIndicatorOriginal.value ?? row.taskContent)
    const existing = taskNameDrafts.value.find(item => String(item.taskId) === String(taskId))
    const originalName = existing ? existing.before : currentName

    if (nextName === originalName) {
      taskNameDrafts.value = taskNameDrafts.value.filter(
        item => String(item.taskId) !== String(taskId)
      )
    } else if (existing) {
      existing.after = nextName
    } else {
      taskNameDrafts.value.push({ taskId, before: originalName, after: nextName })
    }

    // 同步内存显示（整列任务名一起变，刷新后还原）
    strategicStore.patchIndicatorsByTaskId(taskId, { taskContent: nextName })
    return true
  }

  /**
   * 取消异动 = 放弃尚未提交的本地草稿，等价于一次局部刷新。
   *
   * 2026-10-21 修复：此前只清两个内存集合，漏了 pendingCreatedIndicatorIds。
   * 已下发计划新增指标是「先落库、再等发起异动」的，落库那一刻数据已在库里，
   * 所以取消必须把它真的删掉，否则会出现两类事故：
   *   a) 按钮不消失（集合非空），下次点「发起异动」把用户以为已取消的指标一起提交；
   *   b) 残留的 DRAFT 指标继续计入权重合计，把整个部门的异动全部卡死（实测 110/100）。
   *
   * 2026-11-14（新增行不落库）：学院页签内存草稿行（pendingCreateDrafts）一并清空——
   * 草稿没落库，直接丢弃即可，不走下面的后端删除循环。
   */
  const cancelMutationDraft = async () => {
    const createdIds = [...pendingCreatedIndicatorIds.value]
    mutationDrafts.value = []
    taskNameDrafts.value = []
    pendingCreatedIndicatorIds.value = []
    pendingCreateDrafts.value = []

    const failedIds: string[] = []
    for (const id of createdIds) {
      try {
        await strategicStore.deleteIndicator(String(id))
      } catch (error) {
        failedIds.push(String(id))
        logger.warn('[StrategicTaskView] 取消异动时删除新增指标失败:', { id, error })
      }
    }

    if (failedIds.length > 0) {
      // 删不掉就不能假装取消成功：留在待提交列表里，让用户能看见并重试
      pendingCreatedIndicatorIds.value = failedIds
      ElMessage.error(`有 ${failedIds.length} 条新增指标未能撤销，请重试或手动删除`)
    } else {
      ElMessage.info('已取消本次异动编辑')
    }
    void refreshTaskPageAfterIndicatorMutation()
  }

  /**
   * 2026-10-30 用户定案（异动驳回后重报/取消闭环）：顶部「取消异动」按钮按状态分流。
   * 2026-10-31 用户定案修订（退回填报人节点两按钮常驻）：按钮与「发起异动」并排常驻
   * （仅发起人可见，isReturnedChainRequester 预判 + 后端二次校验）；取消 = 终结整批：
   *
   * a) 存在「退回待重报」异动链（被驳回或发起人撤回退回）：先二次确认（确认文案说明
   *    整链置为『已取消』、完整保留在审批中心『审批历史』、此后不可再重新发起），
   *    再调 POST /indicators/mutations/{instanceId}/cancel-returned 把该批次全部实例
   *    一次置为 CANCELLED（后端校验发起人），整链归入审批历史；成功后清本地草稿
   *    （复用 cancelMutationDraft 既有路径）并刷新异动/审批数据 + 通知审批状态刷新。
   *    确认框提供「仅清空草稿」出口（distinguishCancelAndClose），不终结链；
   *    关闭（Esc/右上角）视为不操作。
   * b) 无在途/退回链：维持既有「清草稿」行为不变（cancelMutationDraft）。
   * 失败提示中文化：后端「Cannot cancel: workflow is not returned for resubmission」
   * 等英文校验文案映射为中文指路（其余未知 message 原样透出）。
   * 互斥锁（isMutationApprovalInFlight 只认 IN_REVIEW）与审批中心异动卡口径不受影响。
   */
  const handleCancelMutation = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!hasReturnedMutationChain.value) {
      await cancelMutationDraft()
      return
    }
    try {
      await ElMessageBox.confirm(
        `有 ${returnedMutationChainCount.value} 批异动已退回待重报。取消异动将终结该批审批链：整链置为『已取消』并完整保留在审批中心『审批历史』（状态显示『已取消』），此后该批不可再重新发起；本地未提交的修改草稿会一并丢弃。确认取消？`,
        '取消异动',
        {
          confirmButtonText: '确认取消异动',
          cancelButtonText: '仅清空草稿',
          distinguishCancelAndClose: true,
          type: 'warning'
        }
      )
    } catch (action) {
      // 仅清空草稿：保留退回链，之后仍可按原内容重发或修改后再发
      if (action === 'cancel') {
        await cancelMutationDraft()
      }
      return
    }
    try {
      mutationApiLoading.value = true
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')
      // 逐批终结：每批传该批任一实例 ID，后端按 batch_id 整批取消并校验发起人
      for (const chain of groupReturnedMutationChains()) {
        const response = await mutationApi.cancelReturned(chain.instance_id)
        if (!response.success) {
          throw new Error(response.message || '取消异动失败')
        }
      }
      ElMessage.success('已取消异动；该批审批链已终结并归入审批历史')
      await cancelMutationDraft()
      // 重拉异动审批与退回链清单（取消后按钮回到纯清草稿语义）
      void loadDepartmentMutationWorkflowEntities()
      void refreshTaskPageAfterIndicatorMutation()
      // 2026-10-31（取消闭环收口）：取消异动改变了审批历史卡片集合，
      // 与撤回路径同口径通知审批中心相关视图即时刷新
      notifyApprovalStateRefresh({ source: 'strategic-task-mutation-cancel' })
    } catch (error) {
      const msg = (error as { message?: string })?.message
      // 2026-10-31（失败提示中文化）：链被重新提交/终结后整批取消会被后端拒绝，
      // 英文校验文案对填报人不友好，映射为可行动的中文指路；未知 message 原样透出
      const notReturnedForResubmission = msg && msg.includes('not returned for resubmission')
      ElMessage.error(
        notReturnedForResubmission
          ? '该批异动存在已重新提交或已终结的条目，无法整批取消，请刷新后重试'
          : msg || '取消异动失败'
      )
    } finally {
      mutationApiLoading.value = false
      // 与 submitMutationDraft 同款兜底：确认框残留时显式收起
      ElMessageBox.close()
    }
  }

  // 2026-10-31 用户定案（重发 = 原地续链，零新增行）：「发起异动」无本地草稿时点击
  // = 按上次提交的内容原样重新发起——逐批取退回链组内任一 instance_id 调
  // POST /indicators/mutations/{instanceId}/resubmit，后端原地续链（业务锁重建 +
  // 退回步骤原地复活），不生成新实例/新快照行、batch_id 不变；可选 items 改后重发
  // 的能力后端已就绪，前端草稿重发路径暂不接线（调用保持原样）。
  // 注意：此路径不做前端权重合计前置校验——内容未变不必重跑；后端侧仅改后重发
  // （带 items）才重跑闭合校验。任一批失败时已成功批次不回滚，错误提示注明哪批失败。
  const resubmitReturnedMutationBatches = async () => {
    const batches = groupReturnedMutationChains()
    if (batches.length === 0) {
      ElMessage.info('暂无待提交的异动改动')
      return
    }
    try {
      await ElMessageBox.confirm('确认按上次提交的内容重新发起该批异动审批？', '发起异动', {
        confirmButtonText: '确认发起',
        cancelButtonText: '取消',
        type: 'warning'
      })
    } catch {
      return
    }
    try {
      mutationApiLoading.value = true
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')
      const failures: string[] = []
      for (const batch of batches) {
        try {
          const response = await mutationApi.resubmit(batch.instance_id)
          if (!response.success) {
            failures.push(
              `${batch.indicator_desc || '该批'}（实例 ${batch.instance_id}）：${response.message || '重新发起失败'}`
            )
          }
        } catch (error) {
          failures.push(
            `${batch.indicator_desc || '该批'}（实例 ${batch.instance_id}）：${(error as Error)?.message || '重新发起失败'}`
          )
        }
      }
      if (failures.length > 0) {
        // 已成功的批次不回滚：明确指出哪批失败，便于用户对照审批中心核对
        ElMessage.error(`有 ${failures.length} 批重新发起未成功：${failures[0]}`)
      } else {
        ElMessage.success('异动已重新发起；审批期间其他模块不受影响')
      }
      // 成功与部分成功都要刷新：互斥锁（IN_REVIEW）/异动角标/退回链清单都依赖这份数据
      void refreshTaskPageAfterIndicatorMutation()
      void loadDepartmentMutationWorkflowEntities()
      // 2026-10-30（审批中心局部实时刷新）：重发也接审批状态刷新通知——
      // 审批中心抽屉开着时「已回退」卡换回在审卡、选择栏标签与步骤链节点
      // 必须即时切换（与撤回/取消同口径）。通知前 refreshTaskPage... 已同步
      // 失效 workflow.detail 缓存，抽屉强制回源拿到的是重发后的实例状态。
      notifyApprovalStateRefresh({ source: 'strategic-task-mutation-resubmit' })
    } finally {
      mutationApiLoading.value = false
      // 与既有提交路径同款兜底：确认框残留时显式收起
      ElMessageBox.close()
    }
  }

  // 顶部「发起异动」：指标攒改 + 新增指标 + 战略任务改名一起上报
  // （2026-10-21 用户定案：不做拦截、整批校验）
  // 2026-10-31 用户定案：退回填报人节点两按钮常驻，「发起异动」可不修改原样重发——
  // 无本地草稿时点击走原样重发（resubmitReturnedMutationBatches），
  // 有草稿时维持既有攒改提交路径不变（含权重合计前置校验、互斥锁校验）。
  const submitMutationDraft = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    const drafts = mutationDrafts.value
    const taskDrafts = taskNameDrafts.value
    const pendingCreates = pendingCreatedIndicatorIds.value
    const createDrafts = pendingCreateDrafts.value
    if (
      drafts.length === 0 &&
      taskDrafts.length === 0 &&
      pendingCreates.length === 0 &&
      createDrafts.length === 0
    ) {
      // 2026-10-31 用户定案：无草稿 = 原样重发退回的异动批次（按钮只在
      // 「有草稿或有退回链」时出现；两者皆无时兜底给出反馈）
      await resubmitReturnedMutationBatches()
      return
    }

    // 2026-10-24 用户定案（互斥锁①）：上报审批在途时不能发起异动——
    // 两者对同一学院链二选一，避免上报审批期间表内容被异动改动
    if (isReportApprovalInFlight.value) {
      ElMessage.warning('当前计划的上报正在审批中，暂不能发起异动；请等上报审批结束或撤回后再操作')
      return
    }

    // 2026-10-22 修复（指标 2051 卡死整批提交）：剔除「无实际变更」的草稿条目。
    // 一条 changes 为空、又没标记删除的脏草稿会让后端整批拒绝
    // （400 异动内容为空：指标 X 未提供有效变更字段），
    // 用户看到的就是「点了确认发起却什么都没发生」。
    const effectiveDrafts = drafts.filter(
      draft => draft.deleteRequested || Object.keys(draft.changes).length > 0
    )
    const skippedIds = drafts
      .filter(draft => !draft.deleteRequested && Object.keys(draft.changes).length === 0)
      .map(draft => draft.indicatorId)
    if (skippedIds.length > 0) {
      logger.warn('[StrategicTaskView] 发起异动跳过无实际变更的草稿:', skippedIds)
      ElMessage.info(`已跳过 ${skippedIds.length} 条无实际变更的指标（${skippedIds.join('、')}）`)
    }
    if (
      effectiveDrafts.length === 0 &&
      taskDrafts.length === 0 &&
      pendingCreates.length === 0 &&
      createDrafts.length === 0
    ) {
      ElMessage.warning('本次没有可提交的异动内容')
      return
    }

    // 2026-10-30 用户定案：发起异动与下发/审批同规则——基础性权重合计必须为 100。
    // 口径与后端闭合校验一致（BasicTaskWeightValidationService 按「本批异动生效后」
    // 的快照判定）：表格内存态已是「删减行剔除 + 权重攒改应用 + 待提交新增计入」
    // 之后的生效前快照，合计即本批生效后的合计；≠100 在点击时拦截并提示，
    // 不再等后端整批驳回。
    // 2026-11-11（阻断 D-01 权重口径错位）：门禁合计必须与**当前页签的指标集合**
    // 同源——学院页签（学院上下文激活）读 collegeBasicWeightTotal（学院子指标集合、
    // 与头部「基础性权重合计」同一数据源 collegeTableIndicators），不再误用职能部门
    // 口径的 departmentTotalWeight（学院页签显示 100、点发起却按职能部门集合算出
    // 90 被拦，后端按学院计划校验本是放行的）。职能页签口径原样保留（零回归）。
    const gateWeightTotal = resolveMutationGateWeightTotal({
      collegeScopeActive: isCollegePlanContextActive.value,
      collegeBasicWeightTotal: collegeBasicWeightTotal.value,
      departmentTotalWeight: departmentTotalWeight.value
    })
    if (Math.abs(gateWeightTotal - 100) > 1e-6) {
      ElMessage.warning(
        `基础性权重合计必须为100%（当前为${Number(gateWeightTotal.toFixed(2))}），请调整到100后再发起异动`
      )
      return
    }

    try {
      // 2026-10-21 用户定案：改动内容可能很多、弹窗里列不全，且发起人自己清楚改了什么，
      // 这里只做「是否发起」的确认，不罗列改动清单。
      await ElMessageBox.confirm(
        '确认发起本次异动审批？审批期间其他模块不受影响；驳回后可修改后重新发起。',
        '发起异动',
        { confirmButtonText: '确认发起', cancelButtonText: '取消', type: 'warning' }
      )
    } catch {
      return
    }
    try {
      mutationApiLoading.value = true
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')

      // 一起上报：新增指标、字段攒改、删除与任务改名整批一次提交，
      // 后端统一做权重合计校验，任一失败整批不生效。
      // 2026-11-14（新增行不落库）：内存草稿行（学院页签新增）按新契约整行提交——
      // create 条目带完整创建字段、不带 id（后端同事务落库 + 打异动标记 +
      // 批次闭合权重校验，任一失败整批 400 回滚）；键名与后端
      // IndicatorMutationService.hasCreateDraftFields 识别口径严格一致。
      const items = [
        ...createDrafts.map(draft => ({
          create: true,
          indicatorDesc: draft.name,
          weightPercent: draft.weight,
          indicatorType: draft.type1,
          parentIndicatorId: draft.parentIndicatorId,
          taskId: draft.taskId,
          remark: draft.remark,
          // 2026-11-14（P1 修复：新增行落错学院）：显式带上目标学院（UI 所选学院）。
          // 后端 resolveNewIndicatorTargetOrgId 优先采信显式目标：与父级现有子指标的
          // 目标学院不一致 → 整批 400 拒绝（明确拒绝 > 静默落进别的学院）。
          // 缺省时后端会按「父级下游 FUNC_TO_COLLEGE 计划」解析目标学院——
          // 那条计划可能指向另一个学院（如「教务处 → 工学院(56)」），
          // 权重恰好凑得上 100 时会把本学院的新行静默落进工学院。
          targetOrgId: draft.targetOrgId
        })),
        ...pendingCreates.map(id => ({ id, create: true as const })),
        ...effectiveDrafts.map(draft =>
          draft.deleteRequested
            ? { id: draft.indicatorId, delete: true }
            : { id: draft.indicatorId, ...draft.changes }
        ),
        ...taskDrafts.map(draft => ({
          id: draft.taskId,
          entity_type: 'TASK' as const,
          name: draft.after
        }))
      ]
      const response = await mutationApi.initiateBatch(items)
      if (!response.success) {
        throw new Error(response.message || '发起异动失败')
      }

      mutationDrafts.value = []
      taskNameDrafts.value = []
      pendingCreatedIndicatorIds.value = []
      // 2026-11-14（新增行不落库）：提交成功 = 草稿行已在后端落库并进入审批链，
      // 内存集合清空，表格行随刷新链从服务端数据重建
      pendingCreateDrafts.value = []
      ElMessage.success('异动已提交审批；审批期间其他模块不受影响')
      void refreshTaskPageAfterIndicatorMutation()
      // 2026-10-30 修复：提交成功立即重拉异动审批实例——「发起异动」按钮的互斥置灰
      // （isMutationApprovalInFlight）与异动角标的「在异动当中」状态都依赖这份数据，
      // 不重拉则按钮仍可点（二次提交会被后端整批拒绝）、角标也不显示在途状态。
      void loadDepartmentMutationWorkflowEntities()
      // 2026-10-30（审批中心局部实时刷新）：新发起同样接审批状态刷新通知——
      // 审批中心抽屉开着时在审异动卡/选择栏候选/步骤链即时出现并同步
      // （与撤回/取消/重发同口径；退回链重发走 resubmitReturnedMutationBatches）。
      notifyApprovalStateRefresh({ source: 'strategic-task-mutation-submit' })
    } catch (error) {
      const msg = (error as { message?: string })?.message
      ElMessage.error(msg || '发起异动失败')
    } finally {
      mutationApiLoading.value = false
      // 提交耗时超过 MessageBox 的自动关闭时机时，确认框会残留；
      // 这里显式收起，避免挡住后续操作（实测需再按 Esc 才能关）。
      ElMessageBox.close()
    }
  }

  // 指标双击编辑
  const handleIndicatorDblClick = (row: StrategicIndicator, field: string) => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!canEdit.value) {
      return
    }
    // 2026-10-31 P-02-②（学院页签保守锁）：学院页签子计划未解析到（未匹配）→
    // 既不进异动草稿分支、也不允许直写——直写会绕过审批改库，宁可不可编辑。
    if (collegeSubPlanUnresolved.value) {
      return
    }
    // 2026-10-14 用户定案：已下发指标双击进入就地编辑，改动攒入异动草稿，
    // 由顶部「发起异动」按钮统一提交；未下发指标维持原有直接落库编辑。
    // 2026-10-21 用户定案：战略任务列（taskContent）与指标字段同构——
    // 已下发后同样可双击改名，攒入草稿随「发起异动」一起上报，不再锁死。
    // 2026-10-31 P-02-②：判定改读「当前生效计划上下文」——学院页签按
    // FUNC_TO_COLLEGE 子计划状态，职能页签维持现行 hasDistributedIndicators。
    if (effectiveHasDistributedIndicators.value) {
      const isTaskNameField = field === 'taskContent'
      const mapping = MUTATION_FIELD_MAP[field]
      if (!mapping && !isTaskNameField) {
        return
      }
      if (savingIndicatorId.value === row.id) {
        return
      }
      editingIndicatorId.value = row.id
      editingIndicatorField.value = field
      editingIndicatorValue.value = row[field as keyof StrategicIndicator]
      // 2026-10-29 修复：合并单元格表格下 row 的字段可能缺失/错位，
      // 快照回退到全局指标库按主键匹配的权威值——否则「没改内容」也会被判成有变化
      editingIndicatorOriginal.value = resolveAuthoritativeIndicatorValue(row, field)
      return
    }
    if (savingIndicatorId.value === row.id) {
      return
    }
    editingIndicatorId.value = row.id
    editingIndicatorField.value = field
    editingIndicatorValue.value = row[field as keyof StrategicIndicator]
    editingIndicatorOriginal.value = row[field as keyof StrategicIndicator]
  }

  // 2026-10-30：删除 openMutationDialogForField（单条异动弹窗入口）。
  // 该函数从未被模板或任何模块调用（无调用点的死代码），其内部走的
  // mutationApi.initiate 单条端点已因「batch_id 为 null → 快照落库 JOIN 不上 →
  // 变更值静默丢失」被整体移除。异动现统一走顶部「发起异动」批量提交。

  const isSavingIndicatorCell = (row: StrategicIndicator, field: string) =>
    savingIndicatorId.value === row.id && savingIndicatorField.value === field

  // 保存指标编辑
  const saveIndicatorEdit = async (row: StrategicIndicator, field: string) => {
    if (blockSuperadminWrite()) {
      cancelIndicatorEdit()
      return
    }
    if (isSavingIndicatorEdit.value) {
      return
    }

    // 如果已经在取消过程中或值无效，直接退出
    if (editingIndicatorId.value === null) {
      return
    }

    if (editingIndicatorValue.value === null || editingIndicatorValue.value === undefined) {
      cancelIndicatorEdit()
      return
    }

    // 2026-10-31 P-02-②（学院页签保守锁）：子计划未解析到 → 不落任何写路径，
    // 与 handleIndicatorDblClick 同一口径（编辑器本就不该被打开，这里只兜底）。
    if (collegeSubPlanUnresolved.value) {
      cancelIndicatorEdit()
      return
    }

    // 前端字段名到后端字段名的映射
    const fieldMapping: Record<string, string> = {
      name: 'indicatorDesc',
      weight: 'weightPercent',
      progress: 'progress',
      remark: 'remark',
      sortOrder: 'sortOrder'
    }

    // 2026-11-14（新增行不落库）：内存草稿行的双击编辑 = **原地更新草稿**——
    // 不能进 mutationDrafts（草稿行是 draft-* 临时 id，进攒改提交会把无效 id
    // 发给后端炸整批），发起异动时 create 载荷直接取草稿行最新字段。
    if (isPendingCreateDraftRow(row) && MUTATION_FIELD_MAP[field]) {
      const value = editingIndicatorValue.value
      const originalValue = editingIndicatorOriginal.value
      cancelIndicatorEdit()
      const changed =
        field === 'weight'
          ? Number(value) !== Number(originalValue)
          : normalizeEditableText(String(value ?? '')) !==
            normalizeEditableText(String(originalValue ?? ''))
      if (!changed) {
        return
      }
      pendingCreateDrafts.value = pendingCreateDrafts.value.map(draft => {
        if (String(draft.id) !== String(row.id)) {
          return draft
        }
        if (field === 'weight') {
          return { ...draft, weight: Number(value) }
        }
        if (field === 'name') {
          return { ...draft, name: normalizeEditableText(String(value ?? '')) || draft.name }
        }
        return { ...draft, remark: String(value ?? '') }
      })
      ElMessage.info('新增行草稿已更新；点顶部「发起异动」后随批提交')
      updateEditTime()
      return
    }

    // 2026-10-14 用户定案：已下发指标的就地编辑只攒入异动草稿（内存态，不落库），
    // 由顶部「发起异动」按钮一次性提交走审批；刷新页面即丢弃未发起的改动。
    // 2026-10-21 用户定案：战略任务改名同构——有 taskId 时攒草稿，没有则维持原直写。
    // 2026-10-31 P-02-②：守卫改读「当前生效计划上下文」（学院页签按子计划状态）。
    if (effectiveHasDistributedIndicators.value && MUTATION_FIELD_MAP[field]) {
      const value = editingIndicatorValue.value
      // 2026-10-29 修复（未改值却误建异动草稿）：cancelIndicatorEdit() 会把
      // editingIndicatorOriginal 清空，而原值快照正是在 applyMutationDraftChange
      // 内部才读取的——清空后原值退化为 0，与实际权重（如 100）不等，
      // 被误判为「有变化」而建出草稿、误现「发起异动」按钮。
      // 这里在 cancel 之前先把原值取出，交给草稿判定使用。
      const originalValue = editingIndicatorOriginal.value
      cancelIndicatorEdit()
      applyMutationDraftChange(row, field, value, originalValue)
      return
    }

    // 2026-10-31 P-02-②：守卫改读「当前生效计划上下文」（学院页签按子计划状态）。
    if (effectiveHasDistributedIndicators.value && field === 'taskContent') {
      // 有真实 taskId 的任务走异动草稿；无 taskId 的临时任务仍按原路径直写
      if (getIndicatorTaskId(row)) {
        const value = editingIndicatorValue.value
        cancelIndicatorEdit()
        applyTaskNameDraftChange(row, value)
        return
      }
    }

    try {
      isSavingIndicatorEdit.value = true
      // savingIndicatorId 仅作防重入守卫（双击同格在途时忽略）；
      // savingIndicatorField 只在战略任务分支设置——其余字段走乐观更新，
      // 不渲染「保存中」（见下方 localPatch 注释）。
      savingIndicatorId.value = row.id
      // 使用 Store 更新指标
      const updates: Record<string, unknown> = {}
      const mappedField = fieldMapping[field] || field

      console.log(
        '[saveIndicatorEdit] row.id:',
        row.id,
        'field:',
        field,
        'mappedField:',
        mappedField,
        'value:',
        editingIndicatorValue.value
      )

      if (field === 'taskContent') {
        const normalizedTaskName = normalizeEditableText(editingIndicatorValue.value)
        if (!normalizedTaskName) {
          cancelIndicatorEdit()
          ElMessage.warning('战略任务名称不能为空')
          return
        }
        if (normalizedTaskName === normalizeEditableText(row.taskContent)) {
          cancelIndicatorEdit()
          return
        }
        savingIndicatorField.value = field
        cancelIndicatorEdit()
        await persistTaskContentEdit(row, normalizedTaskName)
        updateEditTime()
        return
      }

      if (field === 'weight' || field === 'progress') {
        // 权重和进度字段强制转换为数字
        updates[mappedField] = Number(editingIndicatorValue.value)
      } else if (field === 'type1' || field === 'type2') {
        updates[field] = editingIndicatorValue.value
        // 更新 isQualitative 状态如果修改的是 type1
        if (field === 'type1') {
          updates.isQualitative = editingIndicatorValue.value === '定性'
        }
      } else {
        updates[mappedField] = editingIndicatorValue.value
      }

      // 如果编辑的是核心指标名称，且当前没有指标类型，则设置默认类型为"定性"
      if (field === 'name' && !row.type1) {
        updates.type1 = '定性'
        updates.isQualitative = true
      }

      console.log('[saveIndicatorEdit] updates:', updates)

      // 2026-10-30 用户定案：草稿计划直写改为乐观更新——本地先行生效，
      // 接口后台落库，速度对齐战略任务改名（PUT /tasks/{id}/name 16ms vs
      // PUT /indicators/{id} 40-80ms，后者多事件落库与 WebSocket 广播，
      // 属后端固有开销）。「保存中」不再展示；失败回滚本地值并报错。
      // 注意取值必须在 cancelIndicatorEdit 之前——cancel 会清空编辑值。
      const localPatch: Record<string, unknown> = {}
      if (field === 'name') {
        localPatch.name = editingIndicatorValue.value
        if (updates.type1 !== undefined) {
          localPatch.type1 = updates.type1
          localPatch.isQualitative = updates.isQualitative
        }
      } else if (field === 'weight') {
        localPatch.weight = Number(editingIndicatorValue.value)
      } else {
        localPatch[field] = editingIndicatorValue.value
      }
      const revertSnapshot: Record<string, unknown> = {}
      for (const patchKey of Object.keys(localPatch)) {
        revertSnapshot[patchKey] = (row as Record<string, unknown>)[patchKey]
      }

      cancelIndicatorEdit()
      strategicStore.patchIndicator(row.id.toString(), localPatch as Partial<StrategicIndicator>)

      try {
        await strategicStore.updateIndicator(row.id.toString(), updates)
        updateEditTime()
      } catch (saveError) {
        strategicStore.patchIndicator(
          row.id.toString(),
          revertSnapshot as Partial<StrategicIndicator>
        )
        throw saveError
      }
    } catch (error) {
      console.error('[saveIndicatorEdit] Error details:', error)
      logger.error('[StrategicTaskView] Failed to save indicator:', error)
      const message =
        error instanceof Error && error.message ? error.message : '保存失败，请稍后重试'
      ElMessage.error(message)
    } finally {
      isSavingIndicatorEdit.value = false
      savingIndicatorId.value = null
      savingIndicatorField.value = null
    }
  }

  // 取消指标编辑
  const cancelIndicatorEdit = () => {
    editingIndicatorId.value = null
    editingIndicatorField.value = null
    editingIndicatorValue.value = null
    editingIndicatorOriginal.value = null
  }

  // 全局点击事件处理 - 点击编辑区域外退出编辑
  const handleGlobalClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement

    if (isAddingOrEditing.value) {
      const clickedInsideAddForm = !!addRowFormRef.value && addRowFormRef.value.contains(target)
      const clickedInsidePopup =
        !!target.closest('.el-popper') ||
        !!target.closest('.el-select-dropdown') ||
        !!target.closest('.el-picker__popper')

      if (!clickedInsideAddForm && !clickedInsidePopup) {
        cancelAdd()
        return
      }
    }

    // 如果没有正在编辑的字段，直接返回
    if (
      editingIndicatorId.value === null ||
      editingIndicatorField.value === null ||
      isSavingIndicatorEdit.value
    ) {
      return
    }

    // 检查点击是否在 el-select 或其下拉菜单内
    const isInSelect = target.closest('.el-select') || target.closest('.el-select-dropdown')
    // 检查点击是否在 el-input 内
    const isInInput = target.closest('.el-input') || target.closest('.el-textarea')

    const blurManagedFields = new Set(['taskContent', 'name', 'remark', 'weight', 'progress'])

    // 这些字段已经在组件自身的 blur 事件里保存，避免点击捕获阶段再触发一次。
    if (blurManagedFields.has(editingIndicatorField.value)) {
      return
    }

    // 仅对非 blur 驱动的编辑控件兜底
    if (!isInSelect && !isInInput) {
      const currentRow = indicators.value.find(
        item => String(item.id) === String(editingIndicatorId.value)
      )
      const currentField = editingIndicatorField.value

      if (currentRow && currentField) {
        void saveIndicatorEdit(currentRow, currentField)
        return
      }

      cancelIndicatorEdit()
    }
  }

  /**
   * 2026-11-17 用户反馈第 3.3 条：指标总表可滚动区域只占半屏（1620×900 下约 10 行），
   * 一屏看不完全部指标。这里按视口高度给表格算一个上限高度，让滚动区尽量铺满首屏；
   * 页面整体允许纵向滚动（.strategic-task-container 同步改为自适应高度）。
   * （承接 PR #122 @Nerdlet369 的表格高度部分）
   */
  const taskTableMaxHeight = ref(560)

  function syncTaskTableMaxHeight() {
    if (typeof window === 'undefined') return
    // 表格上方还有页头 + 页签导航 + 卡片标题/工具栏/页签/表头，实测约 420px；
    // 其余高度都给表格，让滚动区正好铺到首屏底部（表头 sticky，页面本身不滚动）
    taskTableMaxHeight.value = Math.max(360, Math.round(window.innerHeight - 420))
  }

  // 挂载和卸载全局点击监听
  onMounted(async () => {
    syncTaskTableMaxHeight()

    await Promise.all([
      (async () => {
        if (orgStore.departments.length === 0) {
          try {
            await orgStore.loadDepartments()
          } catch (error) {
            logger.error('[StrategicTaskView] 初始加载部门失败:', error)
          }
        }
      })(),
      (async () => {
        try {
          await planStore.loadPlans({ force: true, background: true })
        } catch (error) {
          logger.error('[StrategicTaskView] 初始加载 Plan 失败:', error)
        }
      })(),
      loadBackendTaskTypeMap({ force: true })
    ])

    ensureInitialSelectedDepartment(functionalDepartments.value)
    await refreshCurrentDepartmentView({ force: true })
    isBootstrappingPage.value = false

    document.addEventListener('click', handleGlobalClick, true)
    if (typeof window !== 'undefined') {
      window.addEventListener(
        GLOBAL_DATA_REFRESH_REQUEST_EVENT,
        handleGlobalDataRefreshRequest as EventListener
      )
      // 2026-10-24 跨窗口数据同步：别人改了哪条指标，本窗就局部刷哪条——
      // 单行拉取 + patch，权重合计 chip 是 computed 会自动重算
      window.addEventListener('indicator-data-changed', handleIndicatorDataChanged as EventListener)
      window.addEventListener('resize', syncTaskTableMaxHeight)
    }
  })

  onUnmounted(() => {
    document.removeEventListener('click', handleGlobalClick, true)
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', syncTaskTableMaxHeight)
      window.removeEventListener(
        GLOBAL_DATA_REFRESH_REQUEST_EVENT,
        handleGlobalDataRefreshRequest as EventListener
      )
      window.removeEventListener(
        'indicator-data-changed',
        handleIndicatorDataChanged as EventListener
      )
    }
    if (departmentSwitchingTimer) {
      clearTimeout(departmentSwitchingTimer)
      departmentSwitchingTimer = null
    }
  })

  // 2026-10-07 重新发起审批：提交成功后后端工作流回写是异步的，窗口期内全局刷新
  // 拉回的可能是旧的「已回退」状态，会冲掉乐观补丁，导致必须手动刷新才更新。
  // 提交后 20s 内挂起外部触发的视图刷新，由提交链路的等待+强刷负责收敛。
  // 2026-10-10 跨窗口实时修复④：挂起期内到达的审批推送不再直接丢弃——
  // 记录挂起并在到期后补一次定向刷新，否则他人恰在挂起窗口内审批时
  // 本窗会一直停在旧状态直到下一次心跳。
  let planSubmitUiHoldUntil = 0
  let planSubmitHoldFlushTimer: ReturnType<typeof setTimeout> | null = null
  const PLAN_SUBMIT_UI_HOLD_MS = 20 * 1000

  const scheduleHoldFlush = () => {
    if (planSubmitHoldFlushTimer) {
      return
    }
    const waitMs = Math.max(500, planSubmitUiHoldUntil - Date.now() + 500)
    planSubmitHoldFlushTimer = setTimeout(() => {
      planSubmitHoldFlushTimer = null
      if (Date.now() >= planSubmitUiHoldUntil) {
        void requestGlobalDataRefresh({
          source: 'approval-state-refresh',
          silent: true,
          domains: ['plan', 'workflow']
        })
      }
    }, waitMs)
  }

  // 2026-10-24 跨窗口数据同步（用户定案：修改哪个指标，那个指标就局部异步刷新）：
  // 收到后端 DATA_CHANGED 广播后，只对当前视图里存在的那一行做「单行拉取 + patch」，
  // 不整表重载；权重合计 chip 是 computed，随行数据自动重算。
  // 行外变更（当前部门看不到的指标）直接忽略；行已删（404）则交由轻刷新收敛。
  const handleIndicatorDataChanged = (event: Event) => {
    const detail = (event as CustomEvent<{ entityType?: string; entityId?: number }>).detail || {}
    if (String(detail.entityType || '').toUpperCase() !== 'INDICATOR' || !detail.entityId) {
      return
    }
    const indicatorId = Number(detail.entityId)
    if (!Number.isFinite(indicatorId)) {
      return
    }
    void (async () => {
      try {
        const exists = strategicStore.indicators.some(item => Number(item.id) === indicatorId)
        if (!exists) {
          return
        }
        // 直接走 apiClient 绕过查询缓存，确保拿到的是提交后的最新值
        const { apiClient } = await import('@/shared/api/client')
        const response = await apiClient.get<ApiResponse<Record<string, unknown>>>(
          `/indicators/${indicatorId}`
        )
        if (!response?.success || !response.data) {
          return
        }
        const incoming = toStrategicIndicator(response.data)
        const patch: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(incoming)) {
          if (value !== undefined && value !== null) {
            patch[key] = value
          }
        }
        strategicStore.patchIndicator(String(indicatorId), patch)
      } catch (error) {
        logger.warn('[StrategicTaskView] 局部刷新指标行失败（等待轻刷新收敛）:', {
          indicatorId,
          error
        })
      }
    })()
  }

  const handleGlobalDataRefreshRequest = (event: Event) => {
    if (isBootstrappingPage.value || globalDataRefreshPromise) {
      return
    }

    if (Date.now() < planSubmitUiHoldUntil) {
      scheduleHoldFlush()
      return
    }

    const detail = (event as CustomEvent<GlobalDataRefreshDetail>).detail
    // 2026-09-27 细粒度异步刷新：仅计划/审批/指标域变更才刷本视图
    if (!shouldRefreshForDomains(detail, ['plan', 'workflow', 'indicator'])) {
      return
    }
    globalDataRefreshPromise = (async () => {
      logger.info('[StrategicTaskView] handling global data refresh request', detail)
      if (
        isLightGlobalRefreshSource(detail?.source) ||
        isApprovalDrivenRefreshSource(detail?.source)
      ) {
        await refreshCurrentDepartmentViewLightweight(detail)
        return
      }

      await refreshTaskPageAfterIndicatorMutation()
    })()
      .catch(error => {
        logger.warn('[StrategicTaskView] global data refresh failed', {
          detail,
          error
        })
      })
      .finally(() => {
        globalDataRefreshPromise = null
      })
  }

  watch(
    () => timeContext.currentYear,
    async () => {
      if (isBootstrappingPage.value) {
        return
      }
      resetApprovalWorkflowStateCache()
      await loadBackendTaskTypeMap({ force: true })
      await refreshCurrentDepartmentView({ showLoading: true, force: true, reloadIndicators: true })
    }
  )

  watch([selectedDepartment, () => planStore.plans.length], async () => {
    if (isBootstrappingPage.value) {
      return
    }
    resetApprovalWorkflowStateCache()
    await refreshCurrentDepartmentView({
      showLoading: false,
      force: false,
      reloadIndicators: false
    })
  })

  watch(
    [() => currentPlan.value?.id, currentPlanStatus],
    async ([planId, status], [prevPlanId, prevStatus]) => {
      if (isBootstrappingPage.value) {
        return
      }

      if (planId === prevPlanId && status === prevStatus) {
        return
      }

      preloadedPlanWorkflowDetail.value = null
      await hydrateCurrentPlanWorkflowState()
    }
  )

  // 方法
  const resetNewRow = (
    overrides: Partial<{
      taskId: string
      taskContent: string
      type1: '定性' | '定量'
      type2: '发展性' | '基础性'
    }> = {}
  ) => {
    preservePrefilledTaskBindingOnce.value = false
    newRow.value = {
      taskId: overrides.taskId ?? '',
      taskContent: overrides.taskContent ?? '',
      name: '',
      type1: overrides.type1 ?? '定量',
      type2: overrides.type2 ?? '基础性',
      // 2026-11-13（用户拍板）：与 newRow 初始值同口径——权重默认空，不预置 0
      weight: undefined,
      remark: '',
      parentIndicatorId: ''
    }
  }

  const openNewRowDialog = (
    overrides: Partial<{
      taskId: string
      taskContent: string
      type1: '定性' | '定量'
      type2: '发展性' | '基础性'
    }> = {}
  ) => {
    resetNewRow(overrides)
    if (overrides.taskId !== undefined) {
      newRow.value.taskId = overrides.taskId
    }
    isAddingOrEditing.value = true
  }

  const addNewRow = () => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-10-24 用户定案：计划审批中内容冻结，不能新增行（后端 createIndicator 同口径守卫）
    if (isCurrentPlanUnderApproval.value) {
      ElMessage.warning('计划正在审批中，暂不能新增：请等审批结束或先撤回本次审批')
      return
    }
    // 2026-10-30 用户定案：异动审批在途同样锁新增（后端 isOrgLockedByMutation 同口径硬拦）。
    // isMutationApprovalInFlight 只认 IN_REVIEW——退回待重报（WITHDRAWN 活链）不锁，
    // 新增行会成为草稿/CREATE 条目随下次发起一起提交
    if (isMutationApprovalInFlight.value) {
      ElMessage.warning('异动审批进行中，暂不能新增：等审批结束或先撤回/取消本次异动')
      return
    }
    openNewRowDialog()
  }

  // 在指定类别中添加新指标
  const _addIndicatorToCategory = (category: '发展性' | '基础性') => {
    logger.info(`[StrategicTaskView] addIndicatorToCategory called with category: ${category}`)
    openNewRowDialog({ type2: category })
  }

  // 为指定任务新增指标（点击单元格右下角加号）
  const handleAddIndicatorToTask = (row: StrategicIndicator) => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-10-30 用户定案：异动审批在途时右下角「+」同样锁（与「新增行」同款守卫，防绕过按钮）
    if (isMutationApprovalInFlight.value) {
      ElMessage.warning('异动审批进行中，暂不能新增：等审批结束或先撤回/取消本次异动')
      return
    }
    preservePrefilledTaskBindingOnce.value = true
    openNewRowDialog({
      taskId: getIndicatorTaskId(row),
      taskContent: row.taskContent || '',
      type2: row.type2 === '基础性' ? '基础性' : '发展性'
    })
  }

  const cancelAdd = () => {
    isAddingOrEditing.value = false
    resetNewRow()
    updateEditTime()
  }

  const getCurrentActorUserId = () => {
    const userRecord = authStore.user as { id?: string | number; userId?: string | number } | null
    const candidateId = Number(userRecord?.userId ?? userRecord?.id ?? NaN)
    return Number.isFinite(candidateId) && candidateId > 0 ? candidateId : null
  }

  // 保存新行
  const saveNewRow = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-10-23 用户定案：二级学院 tab 的新增行 = 给该学院建子指标，
    // 必须挂到一个核心指标下（与「指标下发与管理」页的新增子指标同构）。
    // 走独立分支，复用同一个 createIndicator 契约（parentIndicatorId + ownerOrgId + targetOrgId）。
    // 注意：子指标的战略任务/任务类型从所选核心指标继承，因此不校验 newRow.taskContent。
    if (collegeAddMode.value) {
      const collegeWeight = Number(newRow.value.weight)
      if (!String(newRow.value.name || '').trim()) {
        ElMessage.warning('请填写子指标内容')
        return
      }
      if (!Number.isFinite(collegeWeight) || collegeWeight <= 0) {
        ElMessage.warning('请填写大于 0 的权重')
        return
      }
      await saveCollegeChildIndicator(collegeWeight)
      return
    }

    if (!String(newRow.value.taskContent || '').trim()) {
      ElMessage.warning('请填写战略任务')
      return
    }

    if (!String(newRow.value.name || '').trim()) {
      ElMessage.warning('请填写核心指标内容')
      return
    }

    const weight = Number(newRow.value.weight)
    if (!Number.isFinite(weight) || weight <= 0) {
      ElMessage.warning('请填写大于 0 的权重')
      return
    }

    // 显示加载状态
    const loading = ElLoading.service({
      lock: true,
      text: '正在保存指标...',
      background: 'rgba(0, 0, 0, 0.7)'
    })

    try {
      const persistedTaskId = await ensurePersistedTaskIdForIndicator({
        taskId: newRow.value.taskId || null,
        taskContent: newRow.value.taskContent,
        type2: newRow.value.type2,
        remark: newRow.value.remark,
        responsibleDept: selectedDepartment.value || '战略发展部',
        ownerDept: '战略发展部'
      })

      // 添加日志记录 taskContent
      logger.info(
        `[StrategicTaskView] Saving indicator with taskContent: "${newRow.value.taskContent}"`
      )

      // 调用 Store 添加指标（现在是异步的，会调用后端 API）
      const createdIndicatorResponse = await strategicStore.addIndicator({
        id: Date.now().toString(),
        taskId: persistedTaskId,
        taskContent: String(newRow.value.taskContent || '').trim(),
        name: String(newRow.value.name || '').trim(),
        isQualitative: newRow.value.type1 === '定性',
        type1: newRow.value.type1,
        type2: newRow.value.type2,
        progress: 0,
        createTime: new Date().toLocaleDateString('zh-CN'),
        weight,
        remark: newRow.value.remark || '无备注',
        canWithdraw: true,
        targetValue: 100,
        unit: '%',
        responsibleDept: selectedDepartment.value || '战略发展部', // 责任部门是选中的部门
        ownerDept: '战略发展部', // 创建者始终是战略发展部
        responsiblePerson: authStore.userName || '未分配',
        status: 'active',
        isStrategic: true,
        year: timeContext.currentYear,
        statusAudit: []
      })

      const createdIndicatorId = Number(
        createdIndicatorResponse?.data?.indicatorId ?? createdIndicatorResponse?.data?.id ?? NaN
      )

      // 2026-10-20 用户定案：已下发计划新增的指标必须走异动审批链，
      // 落库后立即为该新指标发起 PLAN_MUTATION_STRATEGY（审批通过才正式生效）。
      // 2026-10-20 用户定案：已下发计划新增指标时**不立即发起异动**、也不做权重校验。
      // 新增的指标先落库并计入「异动草稿」，用户可继续调整其他指标权重使合计回到 100，
      // 再点顶部「发起异动」时统一校验（校验不通过则整批不提交）。
      if (
        hasDistributedIndicators.value &&
        Number.isFinite(createdIndicatorId) &&
        createdIndicatorId > 0
      ) {
        pendingCreatedIndicatorIds.value = [...pendingCreatedIndicatorIds.value, createdIndicatorId]
        logger.info(
          '[StrategicTaskView] 已下发计划新增指标，已加入待发起异动列表:',
          createdIndicatorId
        )
        ElMessage.info('指标已新增；请确认基础性权重合计为 100 后点顶部「发起异动」提交审批')
      }

      // 统一走“变更后刷新”链路，避免新增后被旧缓存覆盖，导致主页仍显示上一版状态。
      logger.info('[StrategicTaskView] Refreshing task page after successful indicator creation...')
      await refreshTaskPageAfterIndicatorMutation()
      logger.info('[StrategicTaskView] Task page refreshed successfully after indicator creation')

      // 成功：关闭表单并更新 UI
      cancelAdd()
      updateEditTime()
    } catch (error) {
      // 错误已在 Store 中处理并显示消息
      logger.error('[StrategicTaskView] Failed to save indicator:', error)
    } finally {
      loading.close()
    }
  }

  // 删除指标
  const _deleteIndicator = (indicator: StrategicIndicator) => {
    // 2026-11-14（新增行不落库）：内存草稿行不得进直删（后端无此数据）——内存移除
    if (isPendingCreateDraftRow(indicator)) {
      removePendingCreateDraftRow(indicator)
      ElMessage.info('已撤销本次新增的草稿行')
      return
    }

    const indicatorId = indicator?.id
    if (indicatorId === null || indicatorId === undefined || indicatorId === '') {
      ElMessage.warning('当前行不是可删除的指标数据')
      return
    }

    ElMessageBox.confirm(`确定要删除指标 "${indicator.name}" 吗？删除后无法恢复。`, '删除确认', {
      confirmButtonText: '确定删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
      .then(async () => {
        const loading = ElLoading.service({
          lock: true,
          text: '正在删除指标并刷新数据...',
          background: 'rgba(0, 0, 0, 0.5)'
        })

        try {
          await strategicStore.deleteIndicator(indicatorId.toString())
          pendingCreatedIndicatorIds.value = pendingCreatedIndicatorIds.value.filter(
            id => String(id) !== String(indicatorId)
          )
          await refreshTaskPageAfterIndicatorMutation()
          ElMessage.success('指标已删除')
          updateEditTime()
        } catch (error) {
          logger.error('[StrategicTaskView] 删除指标失败:', error)
          ElMessage.error('删除失败，请稍后重试')
        } finally {
          loading.close()
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 最后编辑时间
  const lastEditTime = ref(new Date().toLocaleString())

  // 更新最后编辑时间的函数
  const updateEditTime = () => {
    lastEditTime.value = new Date().toLocaleString()
  }

  const selectDepartment = (dept: string) => {
    if (selectedDepartment.value === dept) {
      return
    }

    isDepartmentSwitching.value = true
    if (departmentSwitchingTimer) {
      clearTimeout(departmentSwitchingTimer)
    }
    departmentSwitchingTimer = setTimeout(() => {
      isDepartmentSwitching.value = false
      departmentSwitchingTimer = null
    }, 280)

    selectedDepartment.value = dept
    persistSelectedDepartment(dept)
  }

  // ===== 2026-10-11 二级学院表格化（用户定案）：左侧选学院 → 表格展示该学院收到的指标 → 双击异动 =====
  // ===== 2026-10-13 用户定案：二级学院 tab 按左侧已选职能部门下钻——学院列表与表格都只呈现
  // "当前职能部门 → 二级学院"这条下发链上的数据，不混入其他职能部门下发的指标 =====
  const collegeDepartments = computed(() => orgStore.getAllCollegeNames())
  const selectedCollege = ref('')

  // 当前职能部门（职能部门 tab 左侧选中项）下发给学院的全部目标学院
  // 2026-11-05：owner 口径按登录角色分流——战略部登录 → 「本下发方 + 存量兼容」
  // （战略发展部下发的 + 职能部门历史存量的学院都要能看到）；职能部门登录 → 口径不变。
  const collegeDepartmentsScoped = computed(() => {
    const allColleges = collegeDepartments.value
    // 2026-11-05（issue #96 · 1.1，首次下发死锁修复）：战略发展部是**下发方**，
    // 必须能选中「还没下发过的学院」才能发起第一次下发。
    // 而下面的口径是「按已有下发数据反推学院列表」——首次下发前一行数据都没有，
    // 列表恒为空 → 选不中学院 → 表格区退化成空提示 → 下发操作区根本不渲染，
    // 形成「没下发过就永远选不到学院、选不到学院就永远没法下发」的死锁。
    // 故战略部登录时列出全部学院；职能部门仍按原口径（只列本部门已下发的学院，零变化）。
    if (isStrategicDeptLogin.value) {
      return [...allColleges].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
    }
    const ownerDept = normalizeDepartmentName(selectedDepartment.value || '')
    if (!ownerDept) {
      return allColleges
    }
    const scoped = new Set<string>()
    for (const item of normalizedIndicators.value) {
      // 2026-11-05（codex P2-5）：可见性仍按「战略部可见全部」放宽，
      // 但**下钻作用域**按「行的归属部门」判定 —— 存量行归属其 owner 职能部门，
      // 战略部自有行归属其父级核心指标的目标部门。否则两个职能部门的历史行会混在一起，
      // 页面「按左侧所选部门下钻」失效。
      const rowOwnerDept = resolveRowOwnerDept(item)
      if (!rowOwnerDept) {
        continue
      }
      if (
        !isDispatchOwnerVisible({
          loginRole: authStore.userRole,
          ownerMatchesCurrentDept: rowOwnerDept === ownerDept
        })
      ) {
        continue
      }
      const candidate = item as {
        targetOrgName?: string
        targetDepartment?: string
        responsibleDept?: string
      }
      const target = normalizeDepartmentName(
        String(
          candidate.targetOrgName ?? candidate.targetDepartment ?? candidate.responsibleDept ?? ''
        )
      )
      const matched = allColleges.find(college => normalizeDepartmentName(college) === target)
      if (matched) {
        scoped.add(matched)
      }
    }
    return [...scoped].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
  })

  const selectCollege = (college: string) => {
    if (selectedCollege.value === college) {
      return
    }
    selectedCollege.value = college
    // 2026-10-19 修复：切换学院后重新拉取该学院的上报摘要（自评进度/进度说明回显依据）
    void syncCurrentPlanReportSummaries({ force: true, collegeScope: true })
    // 2026-11-13（单一状态徽标）：切学院后重拉该学院各部门的上报侧状态表
    // （学院×部门独立报告，徽标按部门收口）
    void refreshCollegeDeptPhaseReportStatuses({ force: true })
    // 2026-11-12（C3-D1 根因修复）：学院选择变化同样补拉学院口径退回待重报异动链——
    // 此前 returnedMutationChains 只由 selectedDepartment（职能部门侧边栏）驱动加载，
    // 学院页签全链零触发，驳回后的红横幅/重报双按钮在学院页签不可达
    void loadCollegeReturnedMutationChains()
  }

  // 切换职能部门时，原选中学院可能不在新部门的下发范围——自动清空选中
  watch(collegeDepartmentsScoped, scoped => {
    if (selectedCollege.value && !scoped.includes(selectedCollege.value)) {
      selectedCollege.value = ''
    }
  })

  // 该学院收到的指标：只取"当前职能部门 → 该学院"链路（ownerDept 过滤）
  // 二级学院 tab：指标 id→完整指标映射，用于子指标行显示所属核心指标（名称+定性定量配色）
  const indicatorById = computed(() => {
    const map = new Map<string | number, (typeof normalizedIndicators.value)[number]>()
    for (const item of normalizedIndicators.value) {
      map.set(item.id, item)
    }
    return map
  })

  /**
   * 2026-11-09（用户要求）：学院页签右侧的「职能部门」下拉筛选器。
   *
   * <p>用户口径：点进学院后**默认按职能部门顺序显示该学院全部指标**，
   * 再由这个下拉单独筛某个部门的下发任务情况。因此学院表格不再跟左侧所选部门过滤
   * （左侧只负责「看哪个学院」），改由本 ref 控制。
   */
  const collegeDispatchDeptFilter = ref('')

  /**
   * 2026-11-09（修复关键 bug）：各「归属部门」在本学院的真实上报状态。
   *
   * <p><b>为什么必须单独维护</b>：indicator 行上<b>没有</b>上报状态字段
   * （status 只有 DRAFT/PENDING/DISTRIBUTED，是下发态；self_rating 在
   * plan_report_indicator 表，不在 indicator 行上）。之前用
   * {@code item.selfRating} 判断「已上报」，值恒为 undefined →
   * 所有部门都被判成 normal，下拉里永远看不到绿色/橙色。这正是用户反馈
   * 「状态标记颜色不生效」的根因。
   *
   * <p>现在改用与表格「上报状态」列完全同源的 {@code useIndicatorFills}
   * （内部按 indicatorId 缓存、并发请求共享同一 Promise，不会放大请求量），
   * 取每个指标最新一次非草稿上报的 status 再按部门汇总。
   */
  const collegeDeptFillStates = ref<Record<string, { approved: number; submitted: number }>>({})

  const refreshCollegeDeptFillStates = async () => {
    const target = normalizeDepartmentName(selectedCollege.value || '')
    if (!target) {
      collegeDeptFillStates.value = {}
      return
    }
    const rows = normalizedIndicators.value.filter(item => {
      const candidate = item as {
        targetDepartment?: string
        targetOrgName?: string
        responsibleDept?: string
      }
      const deptName = normalizeDepartmentName(
        String(
          candidate.targetDepartment ?? candidate.targetOrgName ?? candidate.responsibleDept ?? ''
        )
      )
      return deptName === target || deptName.includes(target)
    })
    const next: Record<string, { approved: number; submitted: number }> = {}
    for (const row of rows) {
      const dept = resolveRowOwnerDept(row) || strategicDeptName.value || '未归属部门'
      const bucket = (next[dept] ??= { approved: 0, submitted: 0 })
      // 走与 ReportStatusCell 同一个缓存化请求，单指标只会真正发出一次
      const fills = await useIndicatorFills(row.id)
      const latest = fills[0]
      if (!latest) {
        continue
      }
      if (latest.status === 'approved') {
        bucket.approved += 1
      } else if (latest.status === 'submitted') {
        bucket.submitted += 1
      }
    }
    collegeDeptFillStates.value = next
  }

  // 切学院 / 指标列表刷新后重算各部门上报状态（审批流转后也会经指标刷新触发）
  watch(
    () =>
      [
        normalizeDepartmentName(selectedCollege.value || ''),
        normalizedIndicators.value.map(item => item.id).join(',')
      ].join('|'),
    () => {
      void refreshCollegeDeptFillStates()
    },
    { immediate: true }
  )

  /**
   * 下拉选项：把该学院收到的指标按「归属部门」分组，给出每个部门的下发情况。
   *
   * <p>状态口径（用户 2026-11-09 定）：
   * <ul>
   *   <li>有指标且有<b>审批中</b>（存在 submitted 的上报）→ 橙色（优先，因为更需要关注）；</li>
   *   <li>有指标且<b>已上报</b>（存在 approved 的上报）→ 绿色；</li>
   *   <li>其余（已下发、未上报）→ 正常显示，不做标记。</li>
   * </ul>
   *
   * <p>2026-11-10（用户拍板）新增<b>下发资格</b>口径：eligible = 该部门在该考核周期
   * 存在「已下发」（DISTRIBUTED，旧数据 ACTIVE 等价）状态的<b>核心指标</b>。
   * 只有 eligible 部门可被下拉选中；无资格部门显示灰色（不再 disabled），
   * 点击由 handleCollegeDeptFilterChange 拦截并提示。判定逻辑见
   * {@link isDistributedCoreIndicator}（纯函数，与单测共用）。</p>
   *
   * <p>2026-11-10 缺陷修复：本 computed 的遍历<b>先按学院过滤</b>
   * （target 必须匹配所选学院），而「已下发核心指标」行（owner=战略部、
   * target=职能部门）永远不匹配学院名、进不了 eligible 判定 —— 纪委办名下
   * 有 DISTRIBUTED 核心指标、但该学院名下无学院行时被误判无资格。故最终
   * eligible = 学院行聚合（{@link isDistributedCoreIndicator}）OR 全量资格聚合
   * （{@link collegeDeptEligibleByDept}，不按学院过滤）。学院行聚合保留作
   * normalize 部门名差异的兜底，两者任一为 true 即放行。</p>
   */

  /**
   * 全量资格聚合（2026-11-10 缺陷修复）：遍历 normalizedIndicators **全量、
   * 不按学院过滤**，对每条「已下发核心指标」（{@link isDistributedCoreIndicator}）
   * 以其目标部门为键标记 eligible —— 核心指标的 target 即其归属职能部门
   * （与 resolveRowOwnerDept 取父级核心指标部门名的字段链一致）。数据源实证：
   * store 走 getAllIndicators 按考核周期<b>全量</b>拉取（不分学院），核心指标行
   * 必在 normalizedIndicators 中；normalizeDepartmentName 内含别名/ID 映射兜底。
   * 聚合逻辑在 {@link buildCollegeDeptEligibleByDept}（纯函数，与单测共用）。
   */
  const collegeDeptEligibleByDept = computed(() =>
    buildCollegeDeptEligibleByDept(normalizedIndicators.value, item => {
      const candidate = item as {
        targetDepartment?: string
        targetOrgName?: string
        responsibleDept?: string
      }
      return normalizeDepartmentName(
        String(
          candidate.targetDepartment || candidate.targetOrgName || candidate.responsibleDept || ''
        )
      )
    })
  )

  const collegeDeptDispatchOptions = computed(() => {
    const target = normalizeDepartmentName(selectedCollege.value || '')
    if (!target) {
      return [] as Array<{
        dept: string
        count: number
        eligible: boolean
        dispatchStatus: 'none' | 'dispatching' | 'dispatched'
        reportStatus: 'none' | 'reporting' | 'reported'
      }>
    }
    const byDept = new Map<
      string,
      {
        count: number
        dispatching: boolean
        dispatched: boolean
        reporting: boolean
        reported: boolean
        eligible: boolean
      }
    >()
    for (const item of normalizedIndicators.value) {
      const candidate = item as {
        targetDepartment?: string
        targetOrgName?: string
        responsibleDept?: string
      }
      const deptName = normalizeDepartmentName(
        String(
          candidate.targetDepartment ?? candidate.targetOrgName ?? candidate.responsibleDept ?? ''
        )
      )
      if (!(deptName === target || deptName.includes(target))) {
        continue
      }
      const dept = resolveRowOwnerDept(item) || strategicDeptName.value || '未归属部门'
      const entry = byDept.get(dept) ?? {
        count: 0,
        dispatching: false,
        dispatched: false,
        reporting: false,
        reported: false,
        eligible: false
      }
      entry.count += 1
      // 下发状态：取指标自身的下发状态（PENDING=下发审批中 / DISTRIBUTED=已下发）。
      // 这是「战略部 → 该学院」这一侧的进度，与上报状态是两个维度。
      const indicatorStatus = String((item as { status?: unknown }).status ?? '').toUpperCase()
      if (indicatorStatus.includes('PENDING') || indicatorStatus.includes('REVIEW')) {
        entry.dispatching = true
      }
      if (indicatorStatus === 'DISTRIBUTED') {
        entry.dispatched = true
      }
      // 2026-11-10（用户拍板）：下发资格 = 存在「已下发」核心指标
      // （DISTRIBUTED，旧数据 ACTIVE 等价；子指标不算）。纯函数与单测共用同一口径。
      if (isDistributedCoreIndicator(item as { status?: unknown; parentIndicatorId?: unknown })) {
        entry.eligible = true
      }
      // 上报状态：取自真实的上报记录聚合（见 refreshCollegeDeptFillStates），
      // 不能用 indicator 上的 status/selfRating —— 那两个字段判断不出「已上报/上报中」。
      const fillState = collegeDeptFillStates.value[dept]
      if (fillState && fillState.submitted > 0) {
        entry.reporting = true
      }
      if (fillState && fillState.approved > 0) {
        entry.reported = true
      }
      byDept.set(dept, entry)
    }
    // 2026-11-09（用户要求）：选项顺序必须是**部门排序**（组织机构顺序），
    // 不能是指标遍历顺序 —— 用户按组织架构顺序找部门，而不是「第一条指标所属的部门」。
    // 2026-11-09（用户拍板：两步显式选择）：不再有「默认选中 options[0]」的兜底，
    // 排序只决定下拉列表的呈现顺序。
    const deptOrder = new Map(
      functionalDepartments.value.map((name, index) => [normalizeDepartmentName(name), index])
    )
    return Array.from(byDept.entries())
      .map(([dept, entry]) => ({
        dept,
        count: entry.count,
        // 2026-11-10（用户拍板）：存在「已下发」核心指标 = 有资格被下拉选中。
        // 2026-11-10 缺陷修复：学院行聚合 OR 全量资格聚合（collegeDeptEligibleByDept，
        // 覆盖「核心指标已下发但该学院名下无学院行」的部门，如纪委办）。
        eligible: entry.eligible || collegeDeptEligibleByDept.value.get(dept) === true,
        // 下发维度（战略部 → 该学院）：进行中 / 已完成
        dispatchStatus: entry.dispatching
          ? ('dispatching' as const)
          : entry.dispatched
            ? ('dispatched' as const)
            : ('none' as const),
        // 上报维度（该学院 → 审批）：进行中 / 已完成
        reportStatus: entry.reporting
          ? ('reporting' as const)
          : entry.reported
            ? ('reported' as const)
            : ('none' as const)
      }))
      .sort((left, right) => {
        const leftIndex = deptOrder.get(left.dept) ?? Number.MAX_SAFE_INTEGER
        const rightIndex = deptOrder.get(right.dept) ?? Number.MAX_SAFE_INTEGER
        if (leftIndex !== rightIndex) {
          return leftIndex - rightIndex
        }
        return left.dept.localeCompare(right.dept)
      })
  })

  /**
   * 「部门 × 所选学院」的获胜下发计划表（2026-11-13 状态徽标修正 → 单一徽标合并）。
   *
   * <p>判定基准改为「战略发展部 → 该学院 × 该部门的 FUNC_TO_COLLEGE 计划
   * （created_by=35、归口部门在 functional_org_id）的计划状态」——旧 basis
   * （学院行按 ownerDept 聚合取 indicator.status）在改造后取不到：
   * 学院子指标 owner 恒为战略发展部，部门名下零学院行 → 教务处
   * dispatchStatus='none' 而 eligible=true → 「未下发」不显示、其它 tag
   * 也不命中 → 下拉里「教务处」右侧空白（用户实测）。</p>
   *
   * <p>2026-11-13（用户拍板「只能显示一个状态」）：winner 版本额外带 planId ——
   * 计划已下发的部门需要按 plan 拉 GET /reports/plan/{planId} 全量报告分组取
   * 上报侧状态（见 refreshCollegeDeptPhaseReportStatuses）；纯逻辑在 lib
   * buildCollegeDeptPlanWinnerByDept（与单测共用）。</p>
   */
  const collegeDeptPlanWinnerByDept = computed(() =>
    buildCollegeDeptPlanWinnerByDept(
      planStore.plans as CollegeDeptPlanStatusPlanLike[],
      functionalDepartments.value,
      {
        collegeOrgId: resolveDepartmentIdByName(selectedCollege.value),
        collegeName: normalizeDepartmentName(selectedCollege.value || ''),
        currentYear: timeContext.currentYear,
        resolvePlanYear: planAny => resolvePlanYear(planAny),
        resolveDeptOrgId: deptName => resolveDepartmentIdByName(deptName),
        normalize: normalizeDepartmentName
      }
    )
  )

  /**
   * 「部门 × 所选学院」的上报侧最新状态表（2026-11-13 徽标合并）。
   *
   * <p>键 = 归一化部门名，值 = 该学院×部门最新一轮 PLAN_REPORT 的工作流状态
   * （PENDING / IN_REVIEW / SUBMITTED / APPROVED / REJECTED / RETURNED /
   * CANCELLED / WITHDRAWN / DRAFT，trim+大写归一）。由
   * refreshCollegeDeptPhaseReportStatuses 异步写入；同步消费方
   * （collegeDeptDropdownItems）在数据到达前按「无上报」处理 → 已下发部门先显示
   * 「已下发」，报告列表返回后按语义升级为 审批中/已上报/已回退。</p>
   */
  const collegeDeptReportStatusByDept = ref<Map<string, string>>(new Map())
  let collegeDeptReportStatusLoadKey = ''

  /**
   * 拉取「已下发」部门获胜计划的全量报告并按 functionalOrgId 分组写
   * collegeDeptReportStatusByDept（2026-11-13 徽标合并）。
   *
   * <p>请求策略（避免每部门单独发请求）：只对「计划已下发」的部门取获胜计划
   * planId，去重后逐计划调 indicatorFillApi.getPlanReportList（GET
   * /reports/plan/{planId} 聚合口径全量报告，planApi 侧 TTL 缓存 + 在途去重），
   * 前端按 report.functionalOrgId 分组归属部门（lib
   * buildCollegeDeptReportStatusByDept，与单测共用）。旧共享计划（一份计划装
   * 多部门报告）一次拉全覆盖多部门；V104 起每部门独立计划时每计划一次请求
   * （已是后端最小粒度）。分组纯逻辑消费 resolveCollegeDeptPhaseBadge 前置数据。</p>
   *
   * <p>去重键 = 学院归一名 + 已下发计划 id 集：获胜计划集没变就复用上次结果；
   * force（学院上下文摘要刷新/上报动作后）绕过键去重重拉。函数体运行期才读
   * selectedCollege（声明于本文件前部）与 collegeDeptPlanWinnerByDept（上方），
   * 无 TDZ。</p>
   */
  const refreshCollegeDeptPhaseReportStatuses = async (options: { force?: boolean } = {}) => {
    const winnerByDept = collegeDeptPlanWinnerByDept.value
    const distributedPlanIds = new Set<number>()
    for (const winner of winnerByDept.values()) {
      // 只有「已下发」部门的徽标消费上报侧状态（其余阶段停在计划侧语义）
      if (normalizePlanStatus(winner.status) !== 'DISTRIBUTED') {
        continue
      }
      if (winner.planId != null && Number.isFinite(winner.planId) && winner.planId > 0) {
        distributedPlanIds.add(winner.planId)
      }
    }
    const loadKey =
      normalizeDepartmentName(selectedCollege.value || '') +
      '|' +
      [...distributedPlanIds].sort((left, right) => left - right).join(',')
    if (!options.force && loadKey === collegeDeptReportStatusLoadKey) {
      return
    }
    collegeDeptReportStatusLoadKey = loadKey

    if (distributedPlanIds.size === 0) {
      collegeDeptReportStatusByDept.value = new Map()
      return
    }

    const reportsByPlanId = new Map<number, CollegeDeptPlanReportLike[]>()
    await Promise.all(
      [...distributedPlanIds].map(async planId => {
        try {
          const reports = await indicatorFillApi.getPlanReportList(planId)
          reportsByPlanId.set(planId, reports as CollegeDeptPlanReportLike[])
        } catch (error) {
          logger.warn('[StrategicTaskView] 学院下拉上报状态拉取失败:', { planId, error })
        }
      })
    )

    collegeDeptReportStatusByDept.value = buildCollegeDeptReportStatusByDept({
      winnerByDept,
      reportsByPlanId,
      resolveDeptOrgId: deptName => resolveDepartmentIdByName(deptName)
    })
  }

  // 触发链：获胜计划集 / 所选学院变化 → 重拉上报状态（fire-and-forget，函数内部按
  // loadKey 去重；报告轮次变化走下方 collegeScope 摘要刷新链的 force 触发）。
  // immediate：计划先于本 watch 就绪时（HMR / 页面复用）也要补拉。
  watch(
    () => {
      const parts: string[] = [normalizeDepartmentName(selectedCollege.value || '')]
      for (const [dept, winner] of collegeDeptPlanWinnerByDept.value) {
        parts.push(`${dept}=${winner.planId ?? 'x'}:${winner.status}`)
      }
      return parts.sort().join('|')
    },
    () => {
      void refreshCollegeDeptPhaseReportStatuses()
    },
    { immediate: true }
  )

  /**
   * 下拉菜单的完整选项：**全部职能部门**（用户要求「显示所有职能部门」），
   * 再叠加该部门对当前学院的下发情况。
   *
   * <p>2026-11-10（用户拍板）：没下发资格的部门也要出现（灰色样式，**可点击**，
   * 点击由 handleCollegeDeptFilterChange 拦截并提示「当前职能部门未有已下发的任务」），
   * 这样战略部一眼能看出「这个学院还有哪些部门没下发」。</p>
   *
   * <p>2026-11-13（用户拍板「只能显示一个状态」——下发 + 上报双 tag 合并为单一
   * 徽标）：每项 phaseBadge = resolveCollegeDeptPhaseBadge（计划状态 + 该学院×部门
   * 上报侧最新状态按阶段归一，lib 纯函数与单测共用）；无计划 → 既有词表兜底
   * COLLEGE_DEPT_NOT_DISPATCHED_BADGE（「未下发」warning）——徽标**恒非空**，
   * 模板渲染无条件单一 el-tag（label/type 全绑定，组件实例永不卸载）：此前
   * 「v-if 徽标 + v-else 兜底」分支写法在菜单隐藏期间换分支时 el-tag 内置过渡
   * 的 leave 动画收不到 transitionend，新旧双 tag 滞留 DOM（工学院×纪委办实测
   * 「已上报+未下发」并存）。上报侧状态来自 collegeDeptReportStatusByDept
   * （异步刷新链，见 refreshCollegeDeptPhaseReportStatuses）。用户口径：下发
   * 阶段显示下发侧状态（草稿/审批中/已下发）；已下发之后显示上报侧最新状态
   * （审批中/已回退/已上报，无上报=已下发），不允许空白。</p>
   *
   * <p>2026-12-08（需求3 用户拍板）：入口按 7 个职能部门白名单过滤
   * （lib COLLEGE_DEPT_DROPDOWN_WHITELIST / isCollegeDeptWhitelisted，orgId + 归一化
   * 名称双校验），其余职能部门不再出现。两个来源循环（职能部门清单、学院行兜底）
   * 都要过同一道白名单。</p>
   */
  const collegeDeptDropdownItems = computed(() => {
    const dispatchByDept = new Map(collegeDeptDispatchOptions.value.map(item => [item.dept, item]))
    const items: Array<{
      dept: string
      count: number
      eligible: boolean
      dispatchStatus: 'none' | 'dispatching' | 'dispatched'
      reportStatus: 'none' | 'reporting' | 'reported'
      phaseBadge: CollegeDeptPhaseBadge
    }> = []
    const seen = new Set<string>()
    for (const dept of functionalDepartments.value) {
      const name = normalizeDepartmentName(dept)
      if (!name || seen.has(name)) {
        continue
      }
      // 需求3 白名单：orgId + 名称双校验，非白名单部门不进下拉
      if (!isCollegeDeptWhitelisted(resolveDepartmentIdByName(name), name)) {
        continue
      }
      seen.add(name)
      const hit = dispatchByDept.get(name)
      items.push({
        dept: name,
        count: hit?.count ?? 0,
        // 2026-11-10 缺陷修复：部门零学院行（不在 dispatchByDept）但有已下发
        // 核心指标时，hit 为 undefined —— 不能兜底 false，需查全量资格聚合。
        eligible: hit?.eligible ?? collegeDeptEligibleByDept.value.get(name) === true,
        dispatchStatus: hit?.dispatchStatus ?? 'none',
        reportStatus: hit?.reportStatus ?? 'none',
        phaseBadge:
          resolveCollegeDeptPhaseBadge({
            planStatus: collegeDeptPlanWinnerByDept.value.get(name)?.status,
            reportStatus: collegeDeptReportStatusByDept.value.get(name)
          }) ?? COLLEGE_DEPT_NOT_DISPATCHED_BADGE
      })
    }
    // 归属部门可能不在「职能部门」清单里（例如战略部直发的存量行），补在后面，
    // 否则这些行在列表里能看到、却无法被单独筛出来。
    for (const [dept, hit] of dispatchByDept.entries()) {
      if (seen.has(dept)) {
        continue
      }
      // 需求3 白名单：兜底来源同样过滤，防止绕过职能部门清单混入
      const normalizedName = normalizeDepartmentName(dept)
      if (!isCollegeDeptWhitelisted(resolveDepartmentIdByName(normalizedName), normalizedName)) {
        continue
      }
      items.push({
        dept,
        count: hit.count,
        eligible: hit.eligible,
        dispatchStatus: hit.dispatchStatus,
        reportStatus: hit.reportStatus,
        phaseBadge:
          resolveCollegeDeptPhaseBadge({
            planStatus: collegeDeptPlanWinnerByDept.value.get(dept)?.status,
            reportStatus: collegeDeptReportStatusByDept.value.get(dept)
          }) ?? COLLEGE_DEPT_NOT_DISPATCHED_BADGE
      })
    }
    return items
  })

  /**
   * 实际生效的部门筛选值。
   *
   * <p>2026-11-09（用户拍板：两步显式选择，**无自动兜底**）：只返回用户的显式选择
   * —— 没选就是空串，不存在「自动选中第一个有指标部门」的兜底。上层据此联动：
   * collegeTableIndicators 返回空表，中央空态与工具栏按钮引导用户先选职能部门
   * （两选齐之前内容区与操作全部置灰）。此前的「computed 兜底部门排序第一个
   * 有下发指标的部门」口径作废。</p>
   */
  const collegeDispatchDeptEffective = computed(() =>
    normalizeDepartmentName(collegeDispatchDeptFilter.value || '')
  )

  /**
   * 2026-11-17（学院线粒度改造 · 规格书 4.9①）：学院页签右侧下拉所选**归口部门**
   * 的组织 ID。
   *
   * <p>学院子指标导入按「学院 × 归口部门」定位计划（线）——同一个学院在同一考核年度
   * 可以有多条归口部门各自的线。后端按 {@code functionalOrgId} 定位/新建该线并与
   * 文件父级反查做交叉校验，所以前端必须把页面上已选中的归口部门作为入参传下去。</p>
   *
   * <p>取数链路复用既有解析（与 collegeScope 上报查询的归口解析同款）：
   * {@code resolveDepartmentIdByName(collegeDispatchDeptEffective)} —— 归一化名 →
   * 组织 ID。未选部门（effective 为空串）或部门名解析不出组织 ID 时返回 null
   * （调用方据此拦下导入，不传 functionalOrgId）。</p>
   */
  const collegeDispatchDeptOrgId = computed<number | null>(() =>
    resolveDepartmentIdByName(collegeDispatchDeptEffective.value)
  )

  /**
   * 当前选中的下拉项（用于在箭头右侧显示「当前是哪个部门」的小字）。
   *
   * <p>2026-11-13 回显缺陷修复：旧实现只在 collegeDeptDispatchOptions 里找——
   * 该列表只聚合「target=所选学院」的学院行，部门有下发资格（已下发核心指标）
   * 但该学院名下还没有学院行时不在其中 → find 不命中 → 回显恒为占位
   * 「请选择职能部门」（用户实测：选「纪委办公室 | 监察处」后按钮不回显）。
   * 改走 lib 纯函数 resolveCollegeDeptCurrent：dispatchOptions → dropdownItems
   * （覆盖全部可选部门）→ filter 归一值兜底，双侧归一后比较。</p>
   */
  const collegeDeptCurrent = computed(() =>
    resolveCollegeDeptCurrent({
      effectiveDept: collegeDispatchDeptEffective.value,
      dispatchOptions: collegeDeptDispatchOptions.value,
      dropdownItems: collegeDeptDropdownItems.value,
      normalize: normalizeDepartmentName
    })
  )

  /**
   * 2026-11-09（用户要求）：**强制显示单个部门**，不再有「全部部门」这一态。
   *
   * <p>2026-11-09（用户拍板：两步显式选择）：effective 不再自动兜底，
   * 这里只在「切换学院」时把用户的手动选择清掉，避免带着上一个学院的部门去看新学院。
   * 未显式选部门时 effective 为空 → 表格空态并引导先选职能部门。
   */
  watch(
    () => normalizeDepartmentName(selectedCollege.value || ''),
    () => {
      collegeDispatchDeptFilter.value = ''
    }
  )

  /**
   * 2026-11-14（新增行不落库）：学院页签表格行排序（原 collegeTableIndicators 内联
   * 比较器抽出，供「库存行 + 内存草稿行」合并后的整表重排复用）。
   *
   * <p>2026-10-28 用户定案：跨页面同一顺序——核心指标按（sortOrder, id）排，
   * 同核心指标下的子指标按（sortOrder, id）排。末位 id 平局判定对 draft-* 临时 id
   * NaN 安全（草稿行排在同序位真实行之后，不破坏既有行序）。</p>
   */
  const compareCollegeTableRows = (a: StrategicIndicator, b: StrategicIndicator): number => {
    const pidA = String(a.parentIndicatorId ?? '')
    const pidB = String(b.parentIndicatorId ?? '')
    if (pidA !== pidB) {
      const soA = Number(indicatorById.value.get(pidA)?.sortOrder ?? 0) || 0
      const soB = Number(indicatorById.value.get(pidB)?.sortOrder ?? 0) || 0
      if (soA !== soB) {
        return soA - soB
      }
      return (Number(pidA) || 0) - (Number(pidB) || 0)
    }
    const orderA = Number(a.sortOrder ?? 0) || 0
    const orderB = Number(b.sortOrder ?? 0) || 0
    if (orderA !== orderB) {
      return orderA - orderB
    }
    const idA = Number(a.id)
    const idB = Number(b.id)
    return (
      (Number.isFinite(idA) ? idA : Number.MAX_SAFE_INTEGER) -
      (Number.isFinite(idB) ? idB : Number.MAX_SAFE_INTEGER)
    )
  }

  /**
   * 2026-11-14（新增行不落库）：学院页签的内存草稿新增行（待发起异动的本地行）。
   *
   * <p>按 collegeTableIndicators 同一过滤口径收口（右侧下拉所选部门 + 学院名），
   * 使草稿行与真实行在表格里同组显示、同序参与排序。</p>
   */
  const collegeCreateDraftRows = computed(() => {
    if (pendingCreateDrafts.value.length === 0 || !selectedCollege.value) {
      return []
    }
    const target = normalizeDepartmentName(selectedCollege.value)
    const ownerDept = collegeDispatchDeptEffective.value
    if (!ownerDept) {
      return []
    }
    return pendingCreateDrafts.value
      .filter(draft => {
        const rowOwnerDept = resolveRowOwnerDept(draft as unknown as StrategicIndicator)
        if (rowOwnerDept !== ownerDept) {
          return false
        }
        const deptName = normalizeDepartmentName(
          String(draft.targetDepartment ?? draft.targetOrgName ?? draft.responsibleDept ?? '')
        )
        return deptName === target || deptName.includes(target)
      })
      .map(draft => ({ ...draft }) as StrategicIndicator)
  })

  const collegeTableIndicators = computed(() => {
    if (!selectedCollege.value) {
      return []
    }
    const target = normalizeDepartmentName(selectedCollege.value)
    // 2026-11-09（用户要求）：过滤依据由「左侧所选部门」改为「右侧下拉所选部门」——
    // 2026-11-09（用户拍板：两步显式选择）：未显式选择部门时不再兜底第一个部门，
    // 直接返回空表，由中央空态引导用户先选职能部门。
    const ownerDept = collegeDispatchDeptEffective.value
    if (!ownerDept) {
      return []
    }
    const storeRows = normalizedIndicators.value
      .map(item => applyReportDetailOverlayToRow(item))
      .filter(item => {
        // 2026-11-05（codex P2-5）：可见性放宽、作用域按归属部门收紧（见 resolveRowOwnerDept）
        const rowOwnerDept = resolveRowOwnerDept(item)
        const ownerMatches = !ownerDept || rowOwnerDept === ownerDept
        // 2026-11-09（用户要求，修复筛选失效）：这里必须**显式**按所选部门收口。
        // 原因：下方的 isDispatchOwnerVisible 对战略部登录**恒返回 true**（可见性改造时放宽的），
        // 它不会因为 ownerMatches=false 而拦行 —— 结果就是下拉选了「教务处」，
        // 表格却仍然把所有部门下发的指标全列出来（用户实测反馈的就是这个现象）。
        if (!ownerMatches) {
          return false
        }
        if (
          !isDispatchOwnerVisible({
            loginRole: authStore.userRole,
            ownerMatchesCurrentDept: ownerMatches
          })
        ) {
          return false
        }
        const candidate = item as {
          responsibleDept?: string
          targetDepartment?: string
          targetOrgName?: string
        }
        const deptName = normalizeDepartmentName(
          String(
            candidate.targetDepartment ?? candidate.targetOrgName ?? candidate.responsibleDept ?? ''
          )
        )
        return deptName === target || deptName.includes(target)
      })
    // 2026-11-14（新增行不落库）：内存草稿行并入行集——表格立即显示该行、
    // 权重合计（collegeBasicWeightTotal 读本行集）实时计入
    return [...storeRows, ...collegeCreateDraftRows.value].sort(compareCollegeTableRows)
  })

  /**
   * 2026-11-19（用户拍板 · 学院页签「全部导出」改造）：某学院**跨全部归口线**的指标行集。
   *
   * <p>与 {@link collegeTableIndicators} 的差别：**不按右侧下拉所选归口过滤**——
   * 导出要的是「这个学院与它所有归口部门之间的全部指标」，用户点了「全部导出」
   * 就不该还被「先选职能部门」这道门槛卡住。</p>
   *
   * <p>过滤口径只保留两条硬约束（其余与表格同源）：
   * ① target = 该学院（跨线合并的前提）；② 可见性（isDispatchOwnerVisible，
   * 战略部登录恒可见、职能部门登录按归属部门收口）。</p>
   *
   * <p>行级归口部门名由 {@link resolveRowOwnerDept} 给出（战略部自有行 → 父级核心指标
   * 的目标部门 = 真正的归口），与页面「归属部门」列同源。</p>
   */
  const collegeAllLineIndicators = computed(() => {
    if (!selectedCollege.value) {
      return []
    }
    const target = normalizeDepartmentName(selectedCollege.value)
    const storeRows = normalizedIndicators.value
      .map(item => applyReportDetailOverlayToRow(item))
      .filter(item => {
        const ownerMatches = isDispatchOwnerVisible({
          loginRole: authStore.userRole,
          ownerMatchesCurrentDept: true
        })
        if (!ownerMatches) {
          return false
        }
        const candidate = item as {
          responsibleDept?: string
          targetDepartment?: string
          targetOrgName?: string
        }
        const deptName = normalizeDepartmentName(
          String(
            candidate.targetDepartment ?? candidate.targetOrgName ?? candidate.responsibleDept ?? ''
          )
        )
        return deptName === target || deptName.includes(target)
      })
    return [...storeRows, ...collegeCreateDraftRows.value].sort(compareCollegeTableRows)
  })

  /**
   * 2026-11-19（学院页签「全部导出」改造）：**所有学院**的导出分组（一学院一组）。
   *
   * <p>「全部导出」= 每个学院一张表——故数据源不能只取当前选中的学院，而要把
   * 全量指标行按「target = 哪个学院」分组，得到「学院 → 该学院全部归口线的指标行」。</p>
   *
   * <p>与 {@link collegeAllLineIndicators} 同口径（不按归口过滤），只是不收口到单学院。
   * 学院名取 target 字段（targetOrgName / targetDepartment / responsibleDept），
   * 与 {@link collegeDepartmentsScoped} 的学院识别口径一致。</p>
   *
   * <p>⚠️ **只收「真学院」**：核心指标的 target 是职能部门（如「教务处」），
   * 若不按学院清单过滤，导出会把每个职能部门也导成一张「学院表」（实测 26 个包内目录
   * 里混了 19 个职能部门）。这里用学院清单（orgStore.colleges，归一化名集合）收口。</p>
   */
  const collegeAllCollegesExportGroups = computed(() => {
    // 学院白名单（归一化名）——只有清单里的 target 才算「学院」
    const collegeNames = new Set(
      collegeDepartments.value.map(college => normalizeDepartmentName(college)).filter(Boolean)
    )
    const groups = new Map<string, StrategicIndicator[]>()
    const push = (college: string, row: StrategicIndicator) => {
      if (!college) {
        return
      }
      const bucket = groups.get(college)
      if (bucket) {
        bucket.push(row)
      } else {
        groups.set(college, [row])
      }
    }

    for (const item of normalizedIndicators.value) {
      if (
        !isDispatchOwnerVisible({ loginRole: authStore.userRole, ownerMatchesCurrentDept: true })
      ) {
        continue
      }
      const candidate = item as {
        responsibleDept?: string
        targetDepartment?: string
        targetOrgName?: string
      }
      const target = normalizeDepartmentName(
        String(
          candidate.targetOrgName ?? candidate.targetDepartment ?? candidate.responsibleDept ?? ''
        )
      )
      // 只收真学院（职能部门 target 的核心指标不进学院表）
      if (!target || !collegeNames.has(target)) {
        continue
      }
      push(target, item)
    }

    // 学院名归一后与组织机构清单对齐（还原展示名），顺序按学院清单（组织机构顺序）
    const displayNameByNormalized = new Map<string, string>()
    for (const college of collegeDepartments.value) {
      displayNameByNormalized.set(normalizeDepartmentName(college), college)
    }

    return [...groups.entries()]
      .map(([normalized, rows]) => ({
        college: displayNameByNormalized.get(normalized) ?? normalized,
        rows: rows.sort(compareCollegeTableRows)
      }))
      .sort((left, right) => left.college.localeCompare(right.college, 'zh-Hans-CN'))
  })

  /**
   * 2026-11-19（学院页签「全部导出」改造）：行级「归口部门」名解析器（导出列用）。
   *
   * <p>口径与页面表格的「归属部门」列完全一致（{@link resolveRowOwnerDept}）：
   * 战略部自有行（owner=战略发展部）→ 父级核心指标的目标部门 = 真正的归口部门。</p>
   */
  const resolveCollegeRowFunctionalDeptName = (row: StrategicIndicator): string => {
    const owner = resolveRowOwnerDept(row)
    if (owner) {
      return owner
    }
    const candidate = row as {
      responsibleDept?: string
      targetDepartment?: string
      targetOrgName?: string
    }
    return normalizeDepartmentName(
      String(
        candidate.targetDepartment ?? candidate.targetOrgName ?? candidate.responsibleDept ?? ''
      )
    )
  }

  /**
   * 2026-11-09（页签分流）：一行学院指标是否属于「该学院的当前计划」。
   *
   * <p>归属链：指标 → taskId → task.plan_id → 与学院当前计划 id 比对。指标行本身不带
   * 计划字段，后端也是以 t.plan_id 关联 plan 来判定指标归属，所以只能顺着 task 找。</p>
   *
   * <p>取不到归属信息时（学院计划解析不出来 / 任务映射尚未加载 / 指标没有 task）
   * 一律**不过滤**该行：宁可多显示几行，也不能让学院口径直接显示成 0 / 100——
   * 这与本文件既有的「宁可多显示，不可显示为空」口径一致。</p>
   */
  const isIndicatorInCollegePlanScope = (row: StrategicIndicator, scopePlanId: number): boolean => {
    if (!Number.isFinite(scopePlanId) || scopePlanId <= 0) {
      return true
    }
    const taskId = getIndicatorTaskId(row)
    if (!taskId) {
      return true
    }
    const rowPlanId = Number(backendTaskPlanMap.value[taskId] ?? Number.NaN)
    if (!Number.isFinite(rowPlanId) || rowPlanId <= 0) {
      return true
    }
    return rowPlanId === scopePlanId
  }

  /**
   * 2026-11-09（页签分流）：二级学院页签的「基础性权重合计」。
   *
   * <p>口径 = 所选学院在当前计划下全部基础性指标的权重合计（分母固定 100）。
   * 与职能部门口径（departmentTotalWeight：该部门下基础性任务权重合计）互不串台。</p>
   *
   * <p>为什么必须按计划圈行：战略部直发后，学院可能同时残留「职能部门历史下发」的行
   * （owner=职能部门）。不按计划过滤会把存量行一起算进来，合计永远大于 100，
   * 与需求口径「该学院该计划下全部基础性指标合计 100」不符。</p>
   */
  const collegeBasicWeightTotal = computed(() => {
    if (!selectedCollege.value) {
      return 0
    }
    // 2026-11-09（用户要求）：合计口径改为「**当前表格里显示的那些行**」的基础性权重之和。
    // 原实现额外叠加 isIndicatorInCollegePlanScope（只看当前计划），会出现
    // 「表格显示 1 条 100、合计却算另一个计划的 0」的割裂；学院页签现在由部门下拉决定行集，
    // 合计必须跟着同一个行集走，用户看到的数字才对得上。
    // 2026-11-18（权重合计口径修复）：行级基础性判定改走 lib 纯函数
    // isCollegeTabBasicWeightRow（行级 taskType → 任务映射 → type2 三级优先）——
    // 旧链 isBasicIndicatorForCurrentRules 对学院行判不出任务类别（任务列表被
    // 后端 org 权限过滤，映射恒空，type2 缺省『基础性』），发展性子指标被误计入，
    // 学院页签头部实测 200/100。与后端 sumCollegeBasicWeight（只算 BASIC 任务）对齐。
    return sumCollegeTabBasicWeight(
      collegeTableIndicators.value as CollegeTabWeightRowLike[],
      row =>
        isCollegeTabBasicWeightRow(row, mapped =>
          getIndicatorMappedTaskType(mapped as StrategicIndicator)
        )
    )
  })

  // PR#83 头部「审批状态」与二级学院页签「上报状态」列一致性：
  // 「上报状态」列只存在于学院页签表格（数据源即 collegeTableIndicators），且学院链路
  // 查看的是「职能部门→学院」的上报（collegeScope），因此聚合只在该页签激活时进行，
  // 数据源与 ReportStatusCell 严格同批行。口径与 ReportStatusCell 完全一致
  // （同取 fills[0]：approved→已上报 / submitted→审批中 / rejected→已回退）。
  // 2026-10-26 修复：异动待办 ref 从 UI 组件上提到 model 层单例——
  // 此前学院 chip 与互斥锁在 model 层引用 UI 组件的本地 ref（未定义），
  // 渲染期间抛 ReferenceError 导致整页白屏/表格清空。
  const departmentMutationPendingApprovals = ref<Array<Record<string, any>>>([])
  const collegeFillStatusScope = ref(false)

  // ==================== 2026-10-31 P-02/P-05：当前生效计划上下文 ====================
  // 背景：职能部门用户在「二级学院战略任务管理」页签看到的是「职能部门 → 选中学院」的
  // FUNC_TO_COLLEGE 子计划（resolveSelectedCollegeReportScope 已有权威解析），而
  // currentPlan 恒为职能部门自身 STRAT_TO_FUNC 计划（findCurrentPlanByDepartment 只按
  // selectedDepartment 过滤）。教务处自身计划回退 DRAFT 时：
  // ① 头部「计划状态」误显自身计划的「草稿」（P-02-①）；
  // ② 已下发学院的子指标双击误走直写分支（PUT /indicators/{id} 绕过异动审批，P-02-②），
  //    异动草稿攒不出来 → 「发起异动」按钮前提（hasMutationDraft）永不成立（P-02-③）；
  // ③ 学院子计划异动在审时，工具栏撤回入口被计划相位（planUiPhase 读自身计划）锁死（P-05，
  //    解耦改动见 distributeButton* 与 handleDistributeOrWithdraw）。
  // 本上下文只服务指定消费点（头部状态 / 双击编辑分流）；职能页签一律回落现行口径；
  // 学院页签解析失败（未匹配子计划）按保守值：不可编辑、不直写、状态显示「未下发」。
  // 注：computed 惰性求值 + 本文件既有前向引用模式（distributeButtonType 前向引用
  // canWithdrawMutationInFlight 同款），此处声明顺序不影响渲染期取值。
  const isCollegePlanContextActive = computed(
    () => collegeFillStatusScope.value && Boolean(selectedCollege.value)
  )

  // 2026-11-13（学院口径上报进度按部门收口）：学院页签右侧部门下拉变化 / 学院上下文
  // 刚激活（切页签且两选已齐）时，重拉 collegeScope 上报摘要（带 functionalOrgId 尾参，
  // 见 syncCurrentPlanReportSummaries）——此前只在 selectCollege 触发，摘要不随部门
  // 切换收口，「审批状况」签与上报互斥锁会停留在上一个部门的口径。部门被清空
  // （切换学院联动清除）时跳过：两选未齐该签本就隐藏、操作全置灰，切学院后
  // selectCollege 已带 force 重拉过聚合口径。watch 源在注册时立即求值一次，
  // 必须等 isCollegePlanContextActive 声明之后再注册（避免 TDZ，同 reportMonthPlanId 注）。
  watch(
    [collegeDispatchDeptEffective, isCollegePlanContextActive],
    ([dept, active], [prevDept, prevActive]) => {
      if (!active || !dept) {
        return
      }
      // 已激活且部门未变（其他响应式抖动）不重拉；页签刚激活（prevActive=false）必拉
      if (prevActive && dept === prevDept) {
        return
      }
      void syncCurrentPlanReportSummaries({ force: true, collegeScope: true })
      // 2026-11-13（单一状态徽标）：页签激活/部门切换同步收敛学院下拉的上报侧状态表
      void refreshCollegeDeptPhaseReportStatuses({ force: true })
    }
  )

  // 2026-11-14（学院页签撤回相位缺陷）：学院上下文激活 / 子计划 id 解析变化即预载
  // 子计划工作流详情（preloadApprovalWorkflowDetail 学院分支按 selectedCollegeDispatchPlanId
  // 强查 canWithdraw）—— collegeSubPlanCanWithdraw（按钮置灰数据源）的供给链。
  // 此前预载门禁只认职能部门自身计划状态（zlb_admin 自身计划恒 DRAFT 且无上报绑定 →
  // 恒不触发），学院页签永远拿不到 canWithdraw 真值，置灰判定空转。
  // 另在 refreshCurrentDepartmentView 与全局刷新链（审批驱动/轻量）的门禁处补了
  // isCollegePlanContextActive 分支：发起/撤回/审批动作后的刷新也会重载子计划详情。
  // preloadApprovalWorkflowDetail 声明在本文件后部，watch 回调运行期取值，无 TDZ
  // （同上方 watch 的 syncCurrentPlanReportSummaries 前向引用模式）。
  watch([isCollegePlanContextActive, selectedCollegeDispatchPlanId], ([active, planId]) => {
    const numericPlanId = Number(planId)
    if (!active || !Number.isFinite(numericPlanId) || numericPlanId <= 0) {
      return
    }
    void preloadApprovalWorkflowDetail()
  })

  const effectivePlanContext = computed<{
    source: 'college' | 'functional'
    plan: Record<string, unknown> | null
  }>(() => {
    if (!isCollegePlanContextActive.value) {
      return { source: 'functional', plan: (currentPlan.value as Record<string, unknown>) ?? null }
    }
    const scope = resolveSelectedCollegeReportScope()
    if (!scope) {
      return { source: 'college', plan: null }
    }
    const plan = planStore.plans.find(
      p => Number((p as Record<string, unknown>).id) === Number(scope.planId)
    )
    return { source: 'college', plan: (plan as Record<string, unknown>) ?? null }
  })

  /**
   * 2026-11-13（用户反馈：学院下发审批历史不可见）：审批中心抽屉的学院口径锚定。
   *
   * <p>此前抽屉 plan / workflowEntityId / departmentName / planName 全部锚定
   * currentPlan（职能部门自身计划），学院页签下 flow6（PLAN_DISPATCH_COLLEGE）
   * 实例挂在 FUNC_TO_COLLEGE 子计划上（如计算机学院 705489），锚定错位导致
   * 「计划审批/审批流程/审批历史」三个 tab 全空。学院页签两选齐时全部换锚子计划；
   * 职能页签口径原样保留（零回归红线）。</p>
   */
  const approvalDrawerPlan = computed<Record<string, unknown> | null>(() => {
    if (isCollegePlanContextActive.value) {
      return effectivePlanContext.value.plan
    }
    return (currentPlan.value as Record<string, unknown> | null) ?? null
  })

  const approvalDrawerDepartmentName = computed<string>(() => {
    return isCollegePlanContextActive.value
      ? String(selectedCollege.value || '')
      : String(selectedDepartment.value || '')
  })

  const approvalDrawerPlanName = computed<string>(() => {
    if (isCollegePlanContextActive.value) {
      const plan = effectivePlanContext.value.plan as { name?: unknown; taskName?: unknown } | null
      const fromPlan = String(plan?.taskName || plan?.name || '').trim()
      if (fromPlan) return fromPlan
      return selectedCollege.value
        ? `2026年度 计划（战略发展部 -> ${selectedCollege.value}）`
        : String(selectedDepartment.value || '')
    }
    return String(
      (currentPlan.value as { taskName?: unknown; name?: unknown } | null)?.taskName ||
        (currentPlan.value as { name?: unknown } | null)?.name ||
        selectedDepartment.value ||
        ''
    )
  })

  /**
   * 2026-11-17（学院线粒度改造 · 规格书 4.9③ / 用户拍板「保持两段，只在详情里带归口」）：
   * 审批中心抽屉「审批流程详情」的归口部门行数据源。
   *
   * <p>取数链路复用既有字段（零新增接口调用）：生效计划（学院页签 = FUNC_TO_COLLEGE
   * 子计划；职能页签 = 职能部门自身计划）的 {@code functionalOrgId} —— 后端
   * PlanResponse 自 V104 起已暴露该字段（planApi 映射为驼峰），再经
   * {@code departmentIdNameMap}（orgStore id→name 既有映射）反查部门名。</p>
   *
   * <p>找不到归口（legacy 计划 functional_org_id 为空 / 部门名解析不出）→ 返回空串，
   * 抽屉详情按 v-if 不渲染该行（规格书要求：找不到归口不显示该行，不放空值占位）。</p>
   */
  const approvalDrawerFunctionalOrgName = computed<string>(() => {
    const plan = effectivePlanContext.value.plan as { functionalOrgId?: unknown } | null
    const functionalOrgId = Number(plan?.functionalOrgId ?? NaN)
    if (!Number.isFinite(functionalOrgId) || functionalOrgId <= 0) {
      return ''
    }
    return departmentIdNameMap.value.get(String(functionalOrgId)) || ''
  })

  // 学院页签下 flow6 实例的 business entity = 子计划本身；职能页签沿用现行 primary 解析。
  const approvalDrawerWorkflowEntityType = computed<'PLAN' | 'PLAN_REPORT'>(() => {
    return isCollegePlanContextActive.value ? 'PLAN' : primaryApprovalWorkflowEntityType.value
  })

  const approvalDrawerWorkflowEntityId = computed<number | string | undefined>(() => {
    if (isCollegePlanContextActive.value) {
      return selectedCollegeDispatchPlanId.value ?? undefined
    }
    return primaryApprovalWorkflowEntityId.value
  })

  // 学院子计划场景没有「二级实体」（上报摘要是上报链口径，不属于下发抽屉）；职能页签原样。
  const approvalDrawerSecondaryWorkflowEntityType = computed<'PLAN' | 'PLAN_REPORT' | undefined>(
    () => {
      return isCollegePlanContextActive.value
        ? undefined
        : secondaryApprovalWorkflowEntityType.value
    }
  )

  const approvalDrawerSecondaryWorkflowEntityId = computed<number | string | undefined>(() => {
    return isCollegePlanContextActive.value ? undefined : secondaryApprovalWorkflowEntityId.value
  })

  // 2026-11-13（学院口径上报审批可见）：学院页签两选齐且 collegeScope 摘要已解析出
  // 报告 id 时，产出该「学院×部门」的 PLAN_REPORT 实体——经 relatedWorkflowEntities
  // 追加进审批中心抽屉的审批历史 targets（useApprovalProgressState historyTargets
  // related 循环），学院对部门的上报审批实例（flow4）与下发审批（flow6，主锚子计划）
  // 双历史同屏。职能页签 / 未选部门 / 摘要未命中报告 → null（不造空实体）。
  const collegeScopeReportWorkflowEntity = computed<{
    entityType: 'PLAN_REPORT'
    entityId: number
  } | null>(() => {
    if (!isCollegePlanContextActive.value) {
      return null
    }
    const reportId = Number(collegeScopePlanReportSummary.value?.id ?? NaN)
    if (!Number.isFinite(reportId) || reportId <= 0) {
      return null
    }
    return { entityType: 'PLAN_REPORT', entityId: reportId }
  })

  // 2026-11-13（学院口径）：学院页签读 FUNC_TO_COLLEGE 子计划的 dispatchMonth，
  // 职能页签读职能部门自身计划（口径不变）。此前恒读 currentPlan，学院页签下
  // 「当前填报周期」标签不渲染（子计划的 dispatchMonth 从未被拉取）。
  // watch 从 reportMonth 声明处（约 1013 行）移到此处：getter 立即执行一次
  // （immediate: true），必须等 isCollegePlanContextActive / selectedCollegeDispatchPlanId
  // 都已声明（本 computed 群之后才安全），避免 TDZ。
  const reportMonthPlanId = computed<number | null>(() => {
    if (isCollegePlanContextActive.value) {
      return selectedCollegeDispatchPlanId.value
    }
    const id = currentPlan.value?.id
    return Number.isFinite(Number(id)) && Number(id) > 0 ? Number(id) : null
  })
  watch(
    () => reportMonthPlanId.value,
    async planId => {
      if (!planId) {
        reportMonth.value = ''
        return
      }
      const key = String(planId)
      const cached = reportMonthCache.get(key)
      if (cached !== undefined) {
        reportMonth.value = cached
        return
      }
      try {
        const response = await planApi.getPlanDetails(planId)
        const raw = String(response.data?.dispatchMonth || '').trim()
        const month = /^\d{6}$/.test(raw) ? raw : ''
        reportMonthCache.set(key, month)
        reportMonth.value = month
      } catch (error) {
        logger.warn('[StrategicTaskView] 当前填报周期获取失败:', error)
      }
    },
    { immediate: true }
  )

  // 学院页签保守锁：子计划未解析到 → 双击既不进异动草稿、也不允许直写
  const collegeSubPlanUnresolved = computed(
    () => effectivePlanContext.value.source === 'college' && !effectivePlanContext.value.plan
  )

  // 生效计划状态：职能页签 = 现行 currentPlanStatus（口径不变）；学院页签 = 子计划状态
  const effectivePlanStatus = computed(() => {
    const context = effectivePlanContext.value
    if (context.source === 'functional') {
      return currentPlanStatus.value
    }
    return normalizePlanStatus(context.plan?.status)
  })

  // 双击编辑分流判定：职能页签 = 现行 hasDistributedIndicators（口径不变）；
  // 学院页签按子计划状态——DISTRIBUTED/PENDING 视为已下发（走异动草稿分支），
  // 其余（草稿/未知）不视为已下发。职能版兜底的 indicators.some(isIndicatorInFlowStage)
  // 仅职能页签保留；学院页签解析失败时已先被保守锁拦下，不会落到直写分支。
  const effectiveHasDistributedIndicators = computed(() => {
    const context = effectivePlanContext.value
    if (context.source === 'functional') {
      return hasDistributedIndicators.value
    }
    const status = effectivePlanStatus.value
    return status === 'DISTRIBUTED' || status === 'PENDING'
  })

  // 2026-10-30 用户定案（异动驳回后重报/取消闭环）：「退回待重报」异动链清单。
  // 数据源 GET /indicators/mutations/returned（按当前部门查，只含退回填报人的
  // 活链：WITHDRAWN、completed_at 为空、存在退回提交步骤——2026-10-30 定案修订：
  // 发起人撤回与驳回退回同构，撤回后的链也被该清单认领）。消费方：
  // ① 「发起异动」无草稿时按批原样重发（2026-10-31 定案：可不修改原样重发）；
  // ② 「取消异动」按钮可点性/分流（2026-10-31 定案：按钮常驻、仅发起人可见，
  //    isReturnedChainRequester 按 requester_id/submitter_name 预判；
  //    有退回链时点击=终结整链归审批历史）；
  // ③ 被驳回/撤回可感知提示（alert）；
  // ④ 2026-10-30 定案修订：isEntityMutationInFlight 角标数据基础（链活着角标就亮）。
  // 不参与互斥锁（isMutationApprovalInFlight 只认 IN_REVIEW）。
  const returnedMutationChains = ref<
    Array<{
      instance_id: number
      indicator_id: number
      entity_type?: 'INDICATOR' | 'TASK'
      batch_id?: string | null
      requester_id?: number | null
      /** 发起人姓名（audit_instance.requester），供取消异动按钮发起人预判兜底比对 */
      submitter_name?: string | null
      indicator_desc: string
      status: string
      created_at: string
      reject_comment?: string | null
    }>
  >([])

  // 2026-10-10：异动审批实例 → 审批中心「审批历史」卡片（P1 修复：异动链不缺失前端）
  // 2026-10-21：任务改名异动（entity_type=TASK）与指标异动并列，需按各自类型取历史
  // 2026-10-26：loader 从 UI 组件下沉到 model——handleApprovalRefresh（本文件）此前
  // 跨作用域引用 UI 本地函数，运行时审批后刷新链在这里 ReferenceError 断裂
  const departmentMutationWorkflowEntities = ref<
    Array<{ entityId: number; entityType?: 'INDICATOR' | 'TASK' }>
  >([])
  // 2026-10-30（纯附加）部门下发链上学院子计划的在途异动追回清单。
  // 后端 mutation-approvals 按「indicator.owner_org_id/target_org_id（或 task.org_id/
  // created_by_org_id）= orgId」过滤（IndicatorMutationService.listMutationApprovals），
  // 学院子计划异动实例 source=战略发展部、target=学院，用职能部门 orgId 查询时
  // 两个条件均不命中 → 抽屉漏卡。此清单由 loader 对下发链学院组织追回查询填充，
  // 仅并入 allDepartmentMutationPendingApprovals（审批抽屉异动卡 + 按钮判定）；
  // departmentMutationPendingApprovals 本体口径不变——isMutationApprovalInFlight
  // （发起异动互斥锁）/ isEntityMutationInFlight（异动角标）/ 状态标签分支均不受影响。
  const departmentChainMutationPendingApprovals = ref<Array<Record<string, any>>>([])

  /**
   * 2026-11-12（C3-D1 HIGH 修复）：学院页签口径的「退回待重报」异动链补拉。
   *
   * <p>缺陷（2026-11-12 C3-工学院异动全链 C3-D1）：returnedMutationChains 仅由
   * loadDepartmentMutationWorkflowEntities 按职能部门 orgId 加载，而战略部直发的
   * 学院子指标 owner=战略发展部（org 35）、target=学院 —— 职能口径查询
   * （owner/target=org 36 起）恒不命中，学院页签异动被驳回后红横幅
   * 「已退回待重报」与「发起异动/取消异动」双按钮全链不可达（后端 SQL 按
   * owner_org_id=orgId 可命中，数据在、前端不拉）。</p>
   *
   * <p>owner 口径按登录角色分流（与 resolveSelectedCollegeReportScope 创建方口径一致，
   * 纯函数实现与单测共用 —— collegeTabDistribute.resolveCollegeReturnedChainOrgId）：
   * 战略部登录取 strategicDeptOrgId（org 35，owner 侧命中）；职能部门登录取当前
   * 选中职能部门（存量学院行 owner=职能部门，与职能页签既有查询同口径，重复合并
   * 按 instance_id 去重、零增量）。学院页签的选择变化（selectCollege / 页签激活 /
   * 页签内部门过滤）与既有刷新链（selectedDepartment watch / 审批抽屉打开 /
   * 异动提交·重发·取消）都会触发本补拉，保证退回链清单随上下文实时到位。</p>
   */
  const loadCollegeReturnedMutationChains = async () => {
    const ownerOrgId = resolveCollegeReturnedChainOwnerOrgId({
      isStrategicDeptLogin: isStrategicDeptLogin.value,
      strategicDeptOrgId: strategicDeptOrgId.value,
      funcOrgId: resolveDepartmentIdByName(selectedDepartment.value)
    })
    if (!ownerOrgId) {
      return
    }
    try {
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')
      const response = await mutationApi.returnedChains(ownerOrgId)
      const items = Array.isArray(response.data) ? response.data : []
      returnedMutationChains.value = mergeReturnedMutationChains(
        returnedMutationChains.value,
        items
      )
    } catch (error) {
      // 失败不清空既有清单（职能口径已加载的链仍在），只记日志
      logger.warn('[StrategicTaskView] 学院口径加载退回待重报异动链失败:', error)
    }
  }

  const loadDepartmentMutationWorkflowEntities = async () => {
    try {
      const orgId = resolveDepartmentIdByName(selectedDepartment.value)
      if (!orgId) {
        departmentMutationWorkflowEntities.value = []
        departmentMutationPendingApprovals.value = []
        // 2026-10-30（纯附加）：链下学院追回清单随主清单一并清空
        departmentChainMutationPendingApprovals.value = []
        // 2026-10-30（取消闭环）：退回待重报链清单同步清空
        returnedMutationChains.value = []
        return
      }
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')
      const response = await mutationApi.approvals(orgId)
      const items = Array.isArray(response.data) ? response.data : []
      departmentMutationWorkflowEntities.value = items
        .map(item => ({
          entityId: Number(item.indicator_id),
          entityType:
            String(item.entity_type || 'INDICATOR').toUpperCase() === 'TASK'
              ? ('TASK' as const)
              : ('INDICATOR' as const)
        }))
        .filter(item => Number.isFinite(item.entityId) && item.entityId > 0)
      departmentMutationPendingApprovals.value = items
        .filter(item => String(item.status || '').toUpperCase() === 'IN_REVIEW')
        .map(item => ({
          instanceId: item.instance_id,
          entityId: Number(item.indicator_id),
          entityType:
            String(item.entity_type || 'INDICATOR').toUpperCase() === 'TASK'
              ? ('TASK' as const)
              : ('INDICATOR' as const),
          flowCode: item.flow_code || 'PLAN_MUTATION_STRATEGY',
          status: 'IN_REVIEW',
          title: item.indicator_desc,
          currentStepName: item.current_step_name,
          approverOrgId: item.approver_org_id,
          sourceOrgId: item.source_org_id,
          sourceOrgName: item.source_org_name,
          targetOrgId: item.target_org_id,
          targetOrgName: item.target_org_name,
          // 2026-10-21：批次号与字段变更明细，供看板聚合与详情弹窗逐字段展示
          batchId: item.batch_id || null,
          changedFields: item.changed_fields || null,
          // 提交人取后端真实发起人（audit_instance.requester 的姓名）
          submitterName: item.submitter_name,
          createdAt: item.created_at
        }))

      // 2026-10-30（取消闭环）：退回待重报链清单——与在途审批分开端点，
      // 后端只回被驳回退回填报人的活链；失败不阻断主清单加载
      try {
        const returnedResponse = await mutationApi.returnedChains(orgId)
        returnedMutationChains.value = Array.isArray(returnedResponse.data)
          ? returnedResponse.data
          : []
      } catch (returnedError) {
        logger.warn('[StrategicTaskView] 加载退回待重报异动链失败:', returnedError)
        returnedMutationChains.value = []
      }

      // 2026-11-12（C3-D1 根因修复）：学院页签口径的退回链补拉。职能口径查询按
      // owner/target=职能部门 orgId 命中，战略部直发的学院子指标（owner=35）的
      // 退回活链查不到 → 学院页签驳回后红横幅/重报双按钮不可达（数据在、前端不拉）。
      // 这里在每次主清单刷新后按学院 owner 口径补拉并按 instance_id 并入，
      // 让 selectedDepartment 切换/审批抽屉打开/异动提交/重发/取消等既有刷新链
      // 全部自动带上学院口径（函数内部 owner 口径见
      // resolveCollegeReturnedChainOwnerOrgId 注释）。
      await loadCollegeReturnedMutationChains()

      // 2026-10-21：异动本身也是一条审批流程，「审批流程」页签要能显示它走到哪一步。
      // 按实例取流程详情挂到对应条目上（与计划审批同一套 getWorkflowInstanceDetail 接口）。
      const { getWorkflowInstanceDetail } = await import('@/features/workflow/api/queries')
      departmentMutationPendingApprovals.value = await Promise.all(
        departmentMutationPendingApprovals.value.map(async entry => {
          try {
            const detail = await getWorkflowInstanceDetail(String(entry.instanceId))
            return detail?.success && detail.data
              ? { ...entry, workflowDetail: detail.data }
              : entry
          } catch (error) {
            logger.warn('[StrategicTaskView] 加载异动流程详情失败:', {
              instanceId: entry.instanceId,
              error
            })
            return entry
          }
        })
      )

      // 2026-10-30（纯附加）链路覆盖追查：学院子计划异动（source=战略发展部、target=学院）
      // 不命中上方按职能部门 orgId 的查询过滤（见 departmentChainMutationPendingApprovals
      // 注释），对选中部门下发链上的学院组织逐个追回查询，与主清单按 instance_id 去重合并。
      // 仅填充 departmentChainMutationPendingApprovals，不回写 departmentMutationPendingApprovals
      // （互斥锁等既有消费方口径不变）。
      const seenInstanceIds = new Set(
        departmentMutationPendingApprovals.value.map(entry => String(entry.instanceId ?? ''))
      )
      const chainCollegeOrgIds = [
        ...new Set(
          collegeDepartmentsScoped.value
            .map(collegeName => resolveDepartmentIdByName(collegeName))
            .filter(
              collegeOrgId =>
                collegeOrgId != null &&
                Number.isFinite(collegeOrgId) &&
                collegeOrgId > 0 &&
                collegeOrgId !== orgId
            )
        )
      ]
      const chainItems: Array<Record<string, any>> = []
      for (const chainOrgId of chainCollegeOrgIds) {
        try {
          const chainResponse = await mutationApi.approvals(chainOrgId)
          const chainRawItems = Array.isArray(chainResponse.data) ? chainResponse.data : []
          for (const item of chainRawItems) {
            if (String(item.status || '').toUpperCase() !== 'IN_REVIEW') {
              continue
            }
            const instanceKey = String(item.instance_id ?? '')
            if (!instanceKey || seenInstanceIds.has(instanceKey)) {
              continue
            }
            seenInstanceIds.add(instanceKey)
            chainItems.push({
              instanceId: item.instance_id,
              entityId: Number(item.indicator_id),
              entityType:
                String(item.entity_type || 'INDICATOR').toUpperCase() === 'TASK'
                  ? ('TASK' as const)
                  : ('INDICATOR' as const),
              flowCode: item.flow_code || 'PLAN_MUTATION_STRATEGY',
              status: 'IN_REVIEW',
              title: item.indicator_desc,
              currentStepName: item.current_step_name,
              approverOrgId: item.approver_org_id,
              sourceOrgId: item.source_org_id,
              sourceOrgName: item.source_org_name,
              targetOrgId: item.target_org_id,
              targetOrgName: item.target_org_name,
              batchId: item.batch_id || null,
              changedFields: item.changed_fields || null,
              submitterName: item.submitter_name,
              createdAt: item.created_at
            })
          }
        } catch (chainError) {
          logger.warn('[StrategicTaskView] 追查部门链下学院异动审批失败:', {
            chainOrgId,
            error: chainError
          })
        }
      }
      departmentChainMutationPendingApprovals.value = await Promise.all(
        chainItems.map(async entry => {
          try {
            const detail = await getWorkflowInstanceDetail(String(entry.instanceId))
            return detail?.success && detail.data
              ? { ...entry, workflowDetail: detail.data }
              : entry
          } catch (error) {
            logger.warn('[StrategicTaskView] 加载链下学院异动流程详情失败:', {
              instanceId: entry.instanceId,
              error
            })
            return entry
          }
        })
      )

      // 2026-10-30（纯附加）「处理审批」按钮名单化判定数据源：按在途条目 flowCode 拉取
      // 流程定义预览，把当前在途步骤的候选审批人（step.candidateApprovers）挂到条目
      // currentStepCandidates 上。名单与审批抽屉「可审批成员」同源（后端候选人解析与
      // 派单、鉴权共用同一范围组织入口），步骤匹配口径与抽屉一致（stepNo 优先、归一化
      // 步骤名兜底）。预览接口走 fetchWithCache 短缓存，同 flowCode 只打一次；失败只令
      // 该 flowCode 无名单，判定侧退回组织兜底，不阻断主清单。
      const previewStepsByFlowCode = new Map<string, WorkflowStepPreviewResponse[]>()
      const mutationFlowCodes = [
        ...new Set(
          [
            ...departmentMutationPendingApprovals.value,
            ...departmentChainMutationPendingApprovals.value
          ]
            .map(entry => String(entry.flowCode || '').trim())
            .filter(Boolean)
        )
      ]
      await Promise.all(
        mutationFlowCodes.map(async flowCode => {
          try {
            const response = await getWorkflowDefinitionPreviewByCode(flowCode)
            if (response?.success && Array.isArray(response.data?.steps)) {
              previewStepsByFlowCode.set(flowCode, response.data.steps)
            }
          } catch (previewError) {
            logger.warn('[StrategicTaskView] 加载异动流程定义预览失败:', {
              flowCode,
              error: previewError
            })
          }
        })
      )
      const attachMutationStepCandidates = (entry: Record<string, any>): Record<string, any> => {
        const previewSteps = previewStepsByFlowCode.get(String(entry.flowCode || '').trim())
        if (!previewSteps || previewSteps.length === 0) {
          return entry
        }
        const detailTasks = Array.isArray(entry.workflowDetail?.tasks)
          ? entry.workflowDetail.tasks
          : []
        const pendingTask =
          detailTasks.find(
            task =>
              String(task.status || '')
                .trim()
                .toUpperCase() === 'PENDING'
          ) || null
        const pendingStepNo = Number(pendingTask?.stepNo ?? NaN)
        const pendingStepKey = normalizeWorkflowStepMatchKey(
          entry.currentStepName || pendingTask?.currentStepName || pendingTask?.taskName
        )
        const matchedStep =
          previewSteps.find(
            step => Number.isFinite(pendingStepNo) && Number(step.stepOrder) === pendingStepNo
          ) ||
          previewSteps.find(
            step =>
              pendingStepKey && normalizeWorkflowStepMatchKey(step.stepName) === pendingStepKey
          ) ||
          null
        if (!matchedStep || !Array.isArray(matchedStep.candidateApprovers)) {
          return entry
        }
        return { ...entry, currentStepCandidates: matchedStep.candidateApprovers }
      }
      departmentMutationPendingApprovals.value = departmentMutationPendingApprovals.value.map(
        attachMutationStepCandidates
      )
      departmentChainMutationPendingApprovals.value =
        departmentChainMutationPendingApprovals.value.map(attachMutationStepCandidates)
    } catch (error) {
      logger.warn('[StrategicTaskView] 加载异动审批实例失败:', error)
    }
  }

  // 2026-10-30（纯附加）合并视图：主计划口径清单 + 链下学院追回清单
  // （去重已在 loader 内按 instance_id 完成，这里仅拼接）。
  // 消费方：审批抽屉异动卡（StrategicTaskView 传参）与按钮判定 canHandleMutationApproval；
  // isMutationApprovalInFlight（互斥锁）等既有消费方仍只读 departmentMutationPendingApprovals。
  const allDepartmentMutationPendingApprovals = computed(() => [
    ...departmentMutationPendingApprovals.value,
    ...departmentChainMutationPendingApprovals.value
  ])

  // 2026-10-30 用户定案：异动历史角标要打「在异动当中」状态——按实体匹配在途异动
  // 实例（TASK=任务改名 / INDICATOR=指标字段改）。数据由 loadDepartmentMutationWorkflowEntities
  // 在打开审批中心与发起异动成功后刷新。
  // 2026-10-30 定案修订（异动撤回=退回填报人活链）：数据基础扩展为
  // 「在审实例 + 退回存活链」——发起人撤回/驳回退回后链未终结（WITHDRAWN 且
  // completed_at 为空），returnedMutationChains 命中即角标继续亮「在异动当中」。
  // 注意：互斥锁 isMutationApprovalInFlight 保持只看 IN_REVIEW 不变（退回后必须
  // 能再次发起），退回链绝不计入锁。
  const isEntityMutationInFlight = (
    entityType: 'INDICATOR' | 'TASK',
    entityId?: number | string | null
  ): boolean => {
    const id = Number(entityId)
    if (!Number.isFinite(id) || id <= 0) {
      return false
    }
    if (
      departmentMutationPendingApprovals.value.some(
        item => item.entityType === entityType && Number(item.entityId) === id
      ) ||
      // 2026-11-14（低危 D2）：学院子指标异动实例（source=战略发展部、target=学院）
      // 只落在链下学院追回清单——主清单按职能部门 orgId 查询不命中，角标在审态不亮。
      // 并入链下清单（与 isCollegeMutationApprovalInFlight /
      // canWithdrawMutationInFlight 的合并口径同款），主清单口径不变。
      departmentChainMutationPendingApprovals.value.some(
        item => item.entityType === entityType && Number(item.entityId) === id
      )
    ) {
      return true
    }
    return returnedMutationChains.value.some(
      chain =>
        String(chain.entity_type || 'INDICATOR').toUpperCase() === entityType &&
        Number(chain.indicator_id) === id
    )
  }

  // 2026-10-31 用户定案（退回态文案对齐上报审批退回实现）：异动链退回态判定——
  // 只认 returnedMutationChains（驳回/发起人撤回退回待重报活链），且不与在审实例
  // 重叠（命中 departmentMutationPendingApprovals 说明仍在审批中，不算退回）。
  // 结构仿 isEntityMutationInFlight；角标亮色仍由 isEntityMutationInFlight 负责
  // （链活着角标就亮，含退回态），本判定只供浮层/status 文案分态（已回退 vs 在异动当中）。
  const isEntityMutationReturned = (
    entityType: 'INDICATOR' | 'TASK',
    entityId?: number | string | null
  ): boolean => {
    const id = Number(entityId)
    if (!Number.isFinite(id) || id <= 0) {
      return false
    }
    const hasInReviewInstance = departmentMutationPendingApprovals.value.some(
      item => item.entityType === entityType && Number(item.entityId) === id
    )
    if (hasInReviewInstance) {
      return false
    }
    return returnedMutationChains.value.some(
      chain =>
        String(chain.entity_type || 'INDICATOR').toUpperCase() === entityType &&
        Number(chain.indicator_id) === id
    )
  }

  // 2026-10-24 用户定案（异动/上报互斥）：同一学院链上「上报审批在途」与「异动审批在途」
  // 二选一——上报在审时异动发起入口锁定；异动在审时上报提交被锁（另一方向同理）。
  // 信号源：当前部门上下文的上报审批摘要（workflowStatus 处于在途态即视为上报在审）。
  // 2026-11-11（阻断 D-02 跨口径串台）：学院页签必须读**学院子计划自身**的上报审批摘要
  // （collegeScope 专用存储，随 selectCollege 按学院各自拉取）——共享摘要会被职能部门
  // 口径的刷新链覆盖，纪委办 FUNC_DEPT 上报在审曾把计算机学院（自身上报已通过）的
  // 异动入口误锁。职能部门页签仍读共享摘要，反向（学院在审误锁职能部门指标）同源消除：
  // 职能页签激活时 isCollegePlanContextActive 为 false，永不读学院摘要。
  const isReportApprovalInFlight = computed(() => {
    const summary = isCollegePlanContextActive.value
      ? collegeScopePlanReportSummary.value
      : currentPlanReportSummary.value
    return isReportApprovalStatusInFlight(summary?.workflowStatus || summary?.status)
  })

  const isMutationApprovalInFlight = computed(
    () => departmentMutationPendingApprovals.value.length > 0
  )

  // 2026-11-12（C3 观察项 O-3 → 低⑩修复）：学院页签「新增行」在审互斥。
  // 职能页签口径 = isMutationApprovalInFlight（本部门在审异动清单非空）；学院子指标
  // 异动实例 source=战略发展部/职能部门、target=学院，按职能部门 orgId 的主清单查不到
  // （C3：异动提交后学院页签「新增行」仍可点）。对齐职能页签同款判定：主清单 +
  // 链下学院追回清单合并后，按 targetOrgId = 所选学院组织 id 收口 —— 只锁当前学院的
  // 在审异动，不把其他学院的串进来。仅消费于学院页签的「新增行」禁用条件，
  // 职能页签与发起异动互斥锁（isMutationApprovalInFlight 既有口径）不受影响。
  // 纯函数实现与单测共用（collegeTabDistribute.hasCollegeMutationApprovalInFlight）。
  const isCollegeMutationApprovalInFlight = computed(() =>
    hasCollegeMutationApprovalInFlight(
      [
        ...departmentMutationPendingApprovals.value,
        ...departmentChainMutationPendingApprovals.value
      ],
      resolveDepartmentIdByName(selectedCollege.value)
    )
  )

  /**
   * 计划 id → 归口部门组织 id（plan.functional_org_id，2026-11-17 e2e 缺陷①修复）。
   *
   * <p>线级互斥判定需要「在审异动所在线的归口」：条目 entityId（异动指标 id）→
   * 指标行 → taskId → backendTaskPlanMap（task.plan_id）→ 本映射取归口。
   * 归口字段读取沿用 collegeScopePlanFunctionalOrgId 的防坑口径——
   * Number(null) === 0 会把「归口为空」误判成「归口=0」，null/undefined/空串
   * 一律按无值（存 null），正数才入表。</p>
   */
  const planFunctionalOrgIdById = computed(() => {
    const map = new Map<number, number | null>()
    for (const plan of planStore.plans as Array<Record<string, unknown>>) {
      const planId = Number(plan?.id)
      if (!Number.isFinite(planId) || planId <= 0) {
        continue
      }
      const raw = plan.functionalOrgId ?? plan.functional_org_id
      if (raw === null || raw === undefined || raw === '') {
        map.set(planId, null)
        continue
      }
      const functionalOrgId = Number(raw)
      map.set(
        planId,
        Number.isFinite(functionalOrgId) && functionalOrgId > 0 ? functionalOrgId : null
      )
    }
    return map
  })

  /**
   * 在审异动条目 → 其异动指标所属线的归口组织 id（判不出返回 null）。
   *
   * <p>解析链与 isIndicatorInCollegePlanScope 同源：entityId（后端 indicator.id，
   * 与表格行 id 同一 id 空间——isEntityMutationInFlight('INDICATOR', row.id) 同款）→
   * indicatorById 指标行 → getIndicatorTaskId（子指标沿父链回溯 task_id）→
   * backendTaskPlanMap（task.plan_id）→ planFunctionalOrgIdById（plan 归口）。
   * TASK 型条目（entityId=任务 id）在指标映射里查不到 → null（按冲突保守处理，
   * 与既有学院级锁对 TASK 条目的拦截行为一致）。任何一环缺失都返回 null，
   * 由 lib hasCollegeLineMutationApprovalInFlight 按 fail-safe 收口。</p>
   */
  const resolveMutationEntryLineFunctionalOrgId = (
    entry: CollegeMutationApprovalEntryLike
  ): number | null => {
    const indicatorId = Number(entry?.entityId)
    if (!Number.isFinite(indicatorId) || indicatorId <= 0) {
      return null
    }
    // indicatorById 的键是指标行 id 原始形态（strategic indicator id 为字符串），
    // 必须按字符串取，数字键会 miss（同 compareCollegeTableRows 的 String() 口径）
    const row = indicatorById.value.get(String(indicatorId))
    if (!row) {
      return null
    }
    const taskId = getIndicatorTaskId(row as StrategicIndicator)
    if (!taskId) {
      return null
    }
    const planId = Number(backendTaskPlanMap.value[taskId] ?? Number.NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      return null
    }
    return planFunctionalOrgIdById.value.get(planId) ?? null
  }

  // 2026-11-17（e2e 缺陷①修复：学院线级互斥，对齐后端 CollegeDispatchGuardService
  // 2026-11-17 线级收窄）：学院页签「本线」在审异动判定——在审异动所在线的归口
  // （其 plan.functional_org_id）等于当前选中归口（collegeDispatchDeptOrgId）才算
  // 冲突；同学院别归口（别线）的异动不再锁本线「导入 / 新增行」。消费方仅学院
  // 页签两处（StrategicTaskView 的 collegeTabImportDisabledReason 与「新增行」按钮），
  // 职能页签互斥锁（isMutationApprovalInFlight）与本判定（isCollegeMutationApprovalInFlight
  // 学院级口径，保留供回退）均不变。归口未选/解析失败时保守回退学院级口径
  // （宁可多锁）——且该场景下导入/新增行本就被「请先选择职能部门」前置守卫拦下。
  // 注意 collegeDispatchDeptOrgId 声明在本文件更后位置（学院页签下拉区）——computed
  // 惰性求值，getter 运行期取值，无 TDZ（同 line 1554/3364 既有取数口径）。
  const isCollegeLineMutationApprovalInFlight = computed(() =>
    hasCollegeLineMutationApprovalInFlight({
      entries: [
        ...departmentMutationPendingApprovals.value,
        ...departmentChainMutationPendingApprovals.value
      ],
      collegeOrgId: resolveDepartmentIdByName(selectedCollege.value),
      functionalOrgId: collegeDispatchDeptOrgId.value,
      resolveEntryFunctionalOrgId: resolveMutationEntryLineFunctionalOrgId
    })
  )

  // 2026-10-30（多态撤回·异动分支）：工具栏「撤回」在异动在审时是否按「撤回异动」处理。
  // 口径与审批中心异动卡撤回（原 useApprovalProgressWorkflow.canCurrentUserWithdrawMutation）同源：
  // 仅发起人（submitter_name 与当前登录人姓名比对）且未过撤回窗口（当前节点不含
  // 终审/分管校领导）才可撤；后端 cancelInstance 仍会二次校验 requester 与窗口。
  // 一次异动提交的一批实例同一发起人，故在途清单按 every 判定。
  //
  // 2026-11-14（P1 配套缺口修复：学院子指标异动的撤回入口）：学院新增行发起的异动
  // （source=战略发展部、target=学院）只落在链下学院追回清单
  // （departmentChainMutationPendingApprovals，主清单按职能部门 orgId 查不到）——
  // 旧口径只读主清单 → 「撤回异动」按钮对这类批次恒置灰（title「当前状态不可操作」），
  // 发起人没有任何 UI 入口可撤回。改为主清单 + 追回清单**合并判定**（与
  // isCollegeMutationApprovalInFlight 的合并口径同款），两份清单条目形状一致
  // （都带 submitterName / currentStepName）。职能页签既有批次（主清单）判定不变。
  //
  // 2026-11-15（撤回异动按钮全局显示回归修复，线上实测）：上式两份清单**无条件合并**
  // 有视角漏洞——链下追回清单聚合的是下发链上全部学院的在审批次（loader 逐学院查询，
  // 与当前视角无关），发起人对任一学院的在审批次都会把标志在所有部门/学院视角点亮，
  // 「撤回异动」按钮全局显示（无任何异动的部门也显示）。改为按当前视角收口：
  // 职能页签只读主清单（a7f4173 之前口径，后端已按选中部门查询）；学院页签两份清单
  // 按选中学院 targetOrgId 收口（与 hasCollegeMutationApprovalInFlight 同口径）。
  // 纯函数 resolveViewScopedMutationPendingApprovals 与单测共用；every() 的发起人
  // 比对与撤回窗口逐条不变。
  const canWithdrawMutationInFlight = computed(() => {
    const pendingApprovals = resolveViewScopedMutationPendingApprovals({
      isCollegeScopeActive: isCollegePlanContextActive.value,
      collegeOrgId: resolveDepartmentIdByName(selectedCollege.value),
      mainEntries: departmentMutationPendingApprovals.value,
      chainEntries: departmentChainMutationPendingApprovals.value
    })
    if (pendingApprovals.length === 0) {
      return false
    }
    const currentUserName = String(
      authStore.user?.realName || authStore.user?.userName || ''
    ).trim()
    if (!currentUserName) {
      return false
    }
    return pendingApprovals.every(entry => {
      const submitterName = String(entry.submitterName || '').trim()
      if (!submitterName || submitterName !== currentUserName) {
        return false
      }
      const stepName = String(entry.currentStepName || '')
      return !stepName.includes('终审') && !stepName.includes('分管校领导')
    })
  })

  // 2026-10-28 迭代计划 M5（互斥可见化）：「发起异动」不再整体隐藏，改为置灰 + tooltip。
  // 拦截口径与 submitMutationDraft 的提交守卫一致，只是把「为什么不能点」亮给用户看。
  // 2026-10-30 用户定案（退回可感知）：异动链退回发起人后按钮必须常驻可见。
  // 2026-10-31 用户定案修订（退回填报人节点两按钮常驻）：「发起异动」与「取消异动」
  // 并排常驻；发起异动可不修改原样重发（无草稿 = 按上次提交内容重发，见
  // resubmitReturnedMutationBatches），置灰仅保留在审互斥口径（上报在审/异动在审）。
  // 2026-11-14（B4 用户实测：未下发计划上下文入口露出）：学院页签「新增行 / 发起异动 /
  // 导入」按当前解析出的学院子计划相位 gating——异动的前提是计划已下发（DISTRIBUTED）。
  // 学院 × 归口部门组合解析出的子计划未下发（effectivePlanStatus 非 DISTRIBUTED，
  // 含「未下发 / 草稿 / 审批中」，含子计划解析不到 collegeSubPlanUnresolved——该组合
  // 本来就没有已下发计划）→ 写入口一律置灰 + tooltip。此前只有后端守卫兜底
  // （assertPlanDistributedForIndicator / 无法确定目标学院 400），界面上「没下发的
  // 计划也能新增/发起」全部露出。职能页签不 gating（行为零变化）。
  // 判定数据源与页头「计划状态」签同源（effectivePlanStatus ← effectivePlanContext
  // ← resolveSelectedCollegeReportScope），gate 与显示永不打架。
  const collegeTabPlanNotDistributed = computed(() => {
    if (!isCollegePlanContextActive.value) {
      return false
    }
    return effectivePlanStatus.value !== 'DISTRIBUTED'
  })

  const mutationSubmitBlocked = computed(
    () =>
      isReportApprovalInFlight.value ||
      isMutationApprovalInFlight.value ||
      // 2026-11-14（B4）：学院页签子计划未下发时不允许发起异动（仅学院页签生效）
      (isCollegePlanContextActive.value && collegeTabPlanNotDistributed.value)
  )
  const mutationSubmitBlockedReason = computed(() => {
    if (isReportApprovalInFlight.value) {
      return '当前计划的上报正在审批中，暂不能发起异动；请等上报审批结束或撤回后再操作'
    }
    if (isMutationApprovalInFlight.value) {
      return '当前部门存在进行中的异动审批，暂不能重复发起；请先在审批中心处理完'
    }
    if (isCollegePlanContextActive.value && collegeTabPlanNotDistributed.value) {
      return '该学院×部门的计划未下发，暂不能发起异动：异动的前提是计划已下发（DISTRIBUTED）'
    }
    return ''
  })

  // ==================== 2026-10-30 取消异动（退回待重报整链终结） ====================

  /** 退回待重报链按批次归组（无批次号的孤例按实例自成一组），一次「取消异动」终结整批。 */
  const groupReturnedMutationChains = () => {
    const groups = new Map<string, (typeof returnedMutationChains.value)[number]>()
    for (const chain of returnedMutationChains.value) {
      const key = chain.batch_id || `instance-${chain.instance_id}`
      if (!groups.has(key)) {
        groups.set(key, chain)
      }
    }
    return [...groups.values()]
  }

  /** 存在被驳回退回的异动链（活链，可重新发起或取消），用于按钮分流与可感知提示。 */
  const returnedMutationChainCount = computed(() => groupReturnedMutationChains().length)
  const hasReturnedMutationChain = computed(() => returnedMutationChainCount.value > 0)

  // 2026-10-31 用户定案：退回填报人节点两按钮常驻，「取消异动」是发起人专属动作——
  // 退回链里存在 requester_id === 当前用户 id 的链才显示按钮（后端 cancel-returned
  // 仍会二次校验 requester，这里只是前端预判）。id 取不到数值时兜底用 submitter_name
  // 与当前用户姓名比对，口径同 canWithdrawMutationInFlight。
  const isReturnedChainRequester = computed(() => {
    const chains = returnedMutationChains.value
    if (chains.length === 0) {
      return false
    }
    const numericId = Number(
      (authStore.user as { userId?: number | string; id?: number | string } | null)?.userId ??
        (authStore.user as { id?: number | string } | null)?.id ??
        NaN
    )
    if (Number.isFinite(numericId) && numericId > 0) {
      return chains.some(chain => Number(chain.requester_id) === numericId)
    }
    const currentUserName = String(
      authStore.user?.realName || authStore.user?.userName || ''
    ).trim()
    if (!currentUserName) {
      return false
    }
    return chains.some(chain => String(chain.submitter_name || '').trim() === currentUserName)
  })

  // 2026-10-28 迭代计划 M6：草稿丢失可感知——顶部横幅计数 + 离开/刷新前确认。
  // 2026-11-14（新增行不落库）：学院页签内存草稿行一并计入。
  const mutationDraftCount = computed(
    () =>
      mutationDrafts.value.filter(
        draft => draft.deleteRequested || Object.keys(draft.changes || {}).length > 0
      ).length +
      taskNameDrafts.value.length +
      pendingCreatedIndicatorIds.value.length +
      pendingCreateDrafts.value.length
  )

  const currentPlanFillApprovalSummary = ref<{
    loaded: boolean
    hasRows: boolean
    hasSubmitted: boolean
    hasRejected: boolean
    hasUnfilled: boolean
  }>({
    loaded: false,
    hasRows: false,
    hasSubmitted: false,
    hasRejected: false,
    hasUnfilled: false
  })

  let fillApprovalSummaryRequestId = 0

  async function refreshCurrentPlanFillApprovalSummary(): Promise<void> {
    // 只在学院页签聚合：职能部门页签没有逐指标状态列，不存在该矛盾，保持原有计划级语义。
    // 2026-11-14（新增行不落库）：内存草稿行没有数据库 id（draft-*），不能进聚合——
    // 它们还没有落库、不该出现在上报完成度/「有未填报」口径里，也会对临时 id 发起
    // 无意义的后端查询
    const rows = collegeFillStatusScope.value
      ? collegeTableIndicators.value.filter(row => !isPendingCreateDraftRow(row))
      : []
    const requestId = ++fillApprovalSummaryRequestId

    if (rows.length === 0) {
      currentPlanFillApprovalSummary.value = {
        loaded: true,
        hasRows: false,
        hasSubmitted: false,
        hasRejected: false,
        hasUnfilled: false
      }
      return
    }

    try {
      // 先统一失效再重取：useIndicatorFills 缓存按 indicatorId 长期驻留，
      // 不失效则审批流转后拿到的仍是首屏旧响应，头部会卡在旧状态直到整页重载。
      invalidateIndicatorFills()
      const fillsPerIndicator = await Promise.all(rows.map(row => useIndicatorFills(row.id)))
      // 丢弃过期响应，避免快速切换学院/部门时旧数据覆盖新数据
      if (requestId !== fillApprovalSummaryRequestId) {
        return
      }

      let hasSubmitted = false
      let hasRejected = false
      let hasUnfilled = false

      fillsPerIndicator.forEach(fills => {
        const latest = fills[0]
        if (!latest) {
          hasUnfilled = true
          return
        }
        if (latest.status === 'submitted') {
          hasSubmitted = true
        } else if (latest.status === 'rejected') {
          hasRejected = true
        } else if (latest.status !== 'approved') {
          hasUnfilled = true
        }
      })

      currentPlanFillApprovalSummary.value = {
        loaded: true,
        hasRows: true,
        hasSubmitted,
        hasRejected,
        hasUnfilled
      }

      // 缓存已重填，广播让「上报状态」单元格直接重读：两端同源同鲜度，且不产生重复请求
      notifyIndicatorFillsRefresh()
    } catch (error) {
      // 拉取失败时保持既有计划级语义，不阻塞页面渲染
      logger.warn('[StrategicTaskView] 聚合指标填报审批态失败:', { error })
    }
  }

  watch(
    () =>
      [
        collegeFillStatusScope.value ? 'college' : 'functional',
        selectedCollege.value,
        collegeTableIndicators.value.map(indicator => indicator.id).join(',')
      ].join('|'),
    () => {
      void refreshCurrentPlanFillApprovalSummary()
    },
    { immediate: true }
  )

  // 2026-11-08（单层下发）：学院指标不再有父级核心指标，学院表格的「核心指标」列与其
  // 合并单元格（collegeSpanMetaMap / collegeSpanMethod，按 parentIndicatorId 分组）一并移除。
  // 每行自成一条学院指标，表格按行平铺即可，不再需要 span-method。

  const _selectTask = (index: number) => {
    currentTaskIndex.value = index
  }

  // 表格选择变化处理
  const handleSelectionChange = (selection: StrategicIndicator[]) => {
    selectedIndicators.value = selection
  }

  // 任务下发相关方法
  const handleCancelAssignment = () => {
    showAssignmentDialog.value = false
    assignmentTarget.value = ''
    assignmentMethod.value = 'self'
  }

  const confirmAssignment = () => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!assignmentTarget.value) {
      ElMessage.warning('请选择下发目标')
      return
    }

    const indicatorNames = selectedIndicators.value.map(ind => ind.name).join('、')
    const targetName =
      assignmentMethod.value === 'self' ? '自己完成' : `下发给${assignmentTarget.value}`

    ElMessageBox.confirm(`确认将以下指标${targetName}？\n\n${indicatorNames}`, '确认下发', {
      confirmButtonText: '确定下发',
      cancelButtonText: '取消',
      type: 'info'
    })
      .then(() => {
        // 这里应该调用API进行任务下发
        ElMessage.success(
          `成功下发${selectedIndicators.value.length}项指标到${assignmentTarget.value}`
        )
        showAssignmentDialog.value = false
        assignmentTarget.value = ''
        assignmentMethod.value = 'self'
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // ================== 详情抽屉 & 单个下发/撤回 ==================

  // 详情抽屉状态
  const detailDrawerVisible = ref(false)
  const currentDetail = ref<StrategicIndicator | null>(null)
  // P3 上报记录分区
  const reportHistoryOpen = ref<string[]>([])

  // 专门用于审批抽屉的指标列表（显示当前选中部门的所有指标，一个部门的所有指标状态应该统一）
  // 2026-11-13 用户反馈修复（学院页签审批详情卡降级「指标 #ID / -- / --」）：
  // 学院页签两选齐时，上报快照明细挂的是**学院子指标**（二级），旧过滤
  // `isStrategic===true` 只留核心指标 + responsibleDept=选中职能部门（子指标是
  // 计算机学院）——两条全不命中 → props.indicators 无子指标行，快照按 ID 匹配
  // 全失败。学院上下文改传 collegeTableIndicators（两选收口的行集，含子指标）；
  // 职能页签口径原样保留（零回归）。
  const approvalIndicators = computed(() => {
    if (isCollegePlanContextActive.value) {
      return collegeTableIndicators.value
    }
    if (!selectedDepartment.value) {
      return []
    }
    return normalizedIndicators.value
      .filter(i => resolveIndicatorYear(i, timeContext.currentYear) === timeContext.currentYear)
      .filter(i => i.responsibleDept === selectedDepartment.value) // 只显示当前选中部门的指标
      .filter(i => i.isStrategic === true) // 只显示战略指标（一级指标）
  })

  // 判断当前选中部门是否有待审批的指标（用于按钮显示和状态判断）
  const _hasPendingApprovalForDept = computed(() => {
    if (!selectedDepartment.value) {
      return false
    }
    return approvalIndicators.value.some(i => i.progressApprovalStatus === 'PENDING')
  })

  function resetApprovalWorkflowStateCache(): void {
    preloadedPlanWorkflowDetail.value = null
    currentPlanReportSummary.value = null
    // 2026-11-11（D-02）：部门/年度切换会让 collegeScope 解析目标失效，
    // 学院专用摘要一并清空（selectCollege / 切学院页签会带 force 重拉）。
    collegeScopePlanReportSummary.value = null
    latestPlanReportSummary.value = null
    currentPlanReportSummaryPromise = null
    currentPlanReportSummaryKey = ''
  }

  async function refreshApprovalWorkflowSummaries(): Promise<void> {
    await syncCurrentPlanReportSummaries({ force: true })
  }

  function normalizeWorkflowRuntimeStatus(value: unknown): string {
    return String(value || '')
      .trim()
      .toUpperCase()
  }

  function isActiveApprovalWorkflowDetail(
    detail: WorkflowInstanceDetailResponse | null | undefined
  ): boolean {
    const status = normalizeWorkflowRuntimeStatus(detail?.status)
    if (['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(status)) {
      return true
    }

    if (
      ['WITHDRAWN', 'CANCELLED', 'REJECTED', 'RETURNED', 'APPROVED', 'DISTRIBUTED'].includes(status)
    ) {
      return false
    }

    return false
  }

  async function waitForPlanWorkflowReady(
    options: { maxAttempts?: number; delayMs?: number } = {}
  ): Promise<void> {
    const maxAttempts = options.maxAttempts ?? 16
    const delayMs = options.delayMs ?? 500

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      await preloadApprovalWorkflowDetail()

      const detail = preloadedPlanWorkflowDetail.value
      const isActiveDetail = isActiveApprovalWorkflowDetail(detail)
      const hasPendingTask =
        Array.isArray(detail?.tasks) &&
        detail.tasks.some(
          task =>
            String(task.status || '')
              .trim()
              .toUpperCase() === 'PENDING'
        )
      const hasWorkflowPointer = Boolean(
        detail?.currentTaskId || detail?.currentApproverId || detail?.currentStepName
      )

      if (isActiveDetail && (hasPendingTask || hasWorkflowPointer)) {
        return
      }

      const planId = currentPlan.value?.id
      if (planId !== undefined && planId !== null && planId !== '') {
        await planStore.loadPlanDetails(planId, { force: true, background: true })
      }

      if (attempt < maxAttempts - 1) {
        await sleep(delayMs)
      }
    }

    preloadedPlanWorkflowDetail.value = null
  }

  async function preloadApprovalWorkflowDetail(): Promise<void> {
    preloadedPlanWorkflowDetail.value = null

    // 2026-11-13（学院口径锚定）：学院页签两选齐时，抽屉详情直接按子计划查 flow6 实例，
    // 不走职能页签的 report 优先/职能部门计划分支。
    if (isCollegePlanContextActive.value) {
      const collegePlanId = selectedCollegeDispatchPlanId.value
      if (Number.isFinite(collegePlanId) && Number(collegePlanId) > 0) {
        try {
          const response = await getWorkflowInstanceDetailByBusiness(
            'PLAN',
            Number(collegePlanId),
            {
              force: true
            }
          )
          if (response.success && response.data) {
            preloadedPlanWorkflowDetail.value = response.data
          }
        } catch (error) {
          logger.warn('[StrategicTaskView] 预加载学院子计划审批详情失败:', { collegePlanId, error })
        }
      }
      return
    }

    const reportId = Number(
      hasApprovalWorkflowReportBinding.value
        ? (approvalWorkflowReportSummary.value?.id ?? NaN)
        : NaN
    )
    if (shouldPreferCurrentReportWorkflow.value && Number.isFinite(reportId) && reportId > 0) {
      try {
        // 2026-10-10 跨窗口实时修复：审批详情预加载必须拿最新实例状态，
        // 绕过 30s WORKFLOW_DETAIL 内存缓存，否则撤回/重发的推送会被旧缓存吃掉。
        const response = await getWorkflowInstanceDetailByBusiness('PLAN_REPORT', reportId, {
          force: true
        })
        if (response.success && response.data) {
          preloadedPlanWorkflowDetail.value = response.data
          // 2026-10-07：偏好的上报实例若已终态（撤回/退回），不能就此返回——
          // 重新发起审批后新实例挂在 PLAN 业务上，必须回落继续查，
          // 否则 waitForPlanWorkflowReady 每轮都拿旧实例、必然超时。
          if (isActiveApprovalWorkflowDetail(response.data)) {
            return
          }
        }
      } catch (error) {
        logger.warn('[StrategicTaskView] 优先预加载 PlanReport 审批详情失败，回退 PLAN:', {
          reportId,
          error
        })
      }
    }

    const planId = currentPlan.value?.id
    if (planId === undefined || planId === null || planId === '') {
      if (Number.isFinite(reportId) && reportId > 0) {
        try {
          const response = await getWorkflowInstanceDetailByBusiness('PLAN_REPORT', reportId, {
            force: true
          })
          if (response.success && response.data) {
            preloadedPlanWorkflowDetail.value = response.data
          }
        } catch (error) {
          logger.warn('[StrategicTaskView] 预加载 PlanReport 审批抽屉工作流详情失败:', {
            reportId,
            error
          })
        }
      }
      return
    }

    await planStore.loadPlanDetails(planId, { force: true, background: true })

    const latestPlan = currentPlan.value
    if (!latestPlan) {
      return
    }

    try {
      const businessEntityId = Number(latestPlan.id ?? 0)
      if (Number.isFinite(businessEntityId) && businessEntityId > 0) {
        const response = await getWorkflowInstanceDetailByBusiness('PLAN', businessEntityId, {
          force: true
        })
        if (response.success && response.data) {
          preloadedPlanWorkflowDetail.value = response.data
        }
        return
      }

      const workflowInstanceId = Number(latestPlan.workflowInstanceId ?? 0)
      if (Number.isFinite(workflowInstanceId) && workflowInstanceId > 0) {
        const response = await getWorkflowInstanceDetail(String(workflowInstanceId))
        if (response.success && response.data) {
          preloadedPlanWorkflowDetail.value = response.data
        }
      }
    } catch (error) {
      logger.warn('[StrategicTaskView] 预加载审批抽屉工作流详情失败:', {
        planId,
        error
      })
    }

    if (Number.isFinite(reportId) && reportId > 0) {
      try {
        const response = await getWorkflowInstanceDetailByBusiness('PLAN_REPORT', reportId)
        if (response.success && response.data) {
          preloadedPlanWorkflowDetail.value = response.data
        }
      } catch (error) {
        logger.warn(
          '[StrategicTaskView] PLAN detail 不可用，回退加载 PlanReport 审批抽屉工作流详情失败:',
          {
            reportId,
            error
          }
        )
      }
    }
  }

  // 打开任务审批抽屉
  const handleOpenApproval = async () => {
    // 2026-10-30 修复：打开审批中心必须重拉异动审批实例——loadDepartmentMutationWorkflowEntities
    // 此前只在 handleApprovalRefresh（审批动作后）被调，新发起的异动在「计划审批」页签
    // 无卡片（空态「暂无审批中的计划」）、「审批流程」页签也无异动流程可看。
    await Promise.all([
      refreshApprovalWorkflowSummaries(),
      preloadApprovalWorkflowDetail(),
      loadDepartmentMutationWorkflowEntities()
    ])
    taskApprovalVisible.value = true
  }

  const handleApprovalStatusPopoverShow = async () => {
    if (!hasApprovalWorkflowReportBinding.value && !currentPlan.value?.id) {
      return
    }

    approvalStatusPopoverLoading.value = true

    try {
      if (!preloadedPlanWorkflowDetail.value) {
        await refreshApprovalWorkflowSummaries()
        await preloadApprovalWorkflowDetail()
      }

      const previewWorkflowCode =
        currentApprovalWorkflowCode.value || PLAN_APPROVAL_SUBMIT_WORKFLOW_CODE
      if (
        previewWorkflowCode &&
        approvalWorkflowPreview.value?.workflowCode !== previewWorkflowCode
      ) {
        try {
          const response = await getWorkflowDefinitionPreviewByCode(previewWorkflowCode)
          if (response.success && response.data) {
            approvalWorkflowPreview.value = response.data
          }
        } catch (error) {
          logger.warn('[StrategicTaskView] 加载流程状态候选审批人失败:', error)
        }
      }
    } finally {
      approvalStatusPopoverLoading.value = false
    }
  }

  // ==================== 2026-10-26 部门计划族补充历史实体 ====================
  // 战略任务页部门卡片抽屉锚定主计划（战略部→本部门），而「本部门→学院」的
  // FUNC_TO_COLLEGE 子计划与各自学院上报（PLAN_REPORT）挂在子计划实体上，
  // 不在锚定范围内，审批历史因此缺「学院→本部门」的上报链。
  // 按当前部门构造：子计划 PLAN + 各自 latestReport 的 PLAN_REPORT 实体 id，
  // 经 relatedWorkflowEntities prop 传给审批中心抽屉。
  const departmentPlanFamilyWorkflowEntities = ref<
    Array<{ entityType: 'PLAN' | 'PLAN_REPORT'; entityId: number }>
  >([])
  const departmentPlanFamilyLoadKey = ref('')
  const loadDepartmentPlanFamilyWorkflowEntities = async () => {
    const orgId = resolveDepartmentIdByName(selectedDepartment.value)
    const loadKey = `${orgId ?? ''}:${timeContext.currentYear}`
    if (!orgId) {
      departmentPlanFamilyWorkflowEntities.value = []
      departmentPlanFamilyLoadKey.value = loadKey
      return
    }
    // planStore 尚未加载完成时不写缓存 key——部门 watch 是 immediate 的，
    // 若此刻 plans 为空就固化 key，后续永不重试，学院上报历史将一直缺失
    if (!Array.isArray(planStore.plans) || planStore.plans.length === 0) {
      return
    }
    if (loadKey === departmentPlanFamilyLoadKey.value) {
      return
    }
    departmentPlanFamilyLoadKey.value = loadKey
    const anchoredPlanId = Number(currentPlan.value?.id ?? NaN)
    const familyPlans = planStore.plans.filter(p => {
      const planAny = p as Record<string, unknown>
      const createdByOrgId = Number(planAny.createdByOrgId ?? planAny.created_by_org_id ?? NaN)
      const planLevel = String(planAny.planLevel || planAny.plan_level || '')
        .trim()
        .toUpperCase()
      return (
        createdByOrgId === orgId &&
        planLevel === 'FUNC_TO_COLLEGE' &&
        resolvePlanYear(planAny) === timeContext.currentYear &&
        Number(planAny.id ?? NaN) !== anchoredPlanId
      )
    })
    const entities: Array<{ entityType: 'PLAN' | 'PLAN_REPORT'; entityId: number }> = []
    await Promise.all(
      familyPlans.map(async plan => {
        const planAny = plan as Record<string, unknown>
        const planId = Number(planAny.id ?? NaN)
        if (!Number.isFinite(planId) || planId <= 0) {
          return
        }
        entities.push({ entityType: 'PLAN', entityId: planId })
        const reportOrgId = Number(planAny.targetOrgId ?? planAny.org_id ?? planAny.orgId ?? NaN)
        if (!(Number.isFinite(reportOrgId) && reportOrgId > 0)) {
          return
        }
        try {
          const summaries = await indicatorFillApi.getCurrentMonthPlanReportSummaries(
            planId,
            reportOrgId
          )
          const reportId = Number(summaries?.latestReport?.id ?? NaN)
          if (Number.isFinite(reportId) && reportId > 0) {
            entities.push({ entityType: 'PLAN_REPORT', entityId: reportId })
          }
        } catch (error) {
          logger.warn('[StrategicTaskView] 加载子计划上报摘要失败:', { planId, error })
        }
      })
    )
    departmentPlanFamilyWorkflowEntities.value = entities
  }

  // 2026-11-13（学院口径上报审批可见）：抽屉 related 实体合并——学院页签两选齐且
  // collegeScope 摘要命中报告时，在该部门计划族实体**前部**拼接「学院×部门」报告实体
  // （上报 flow4 历史）；职能页签原样只传部门计划族（零回归）。historyTargets 由
  // useApprovalProgressState 的 related 循环追加并按 type:id 去重，顺序无语义、
  // 报告实体放前部便于排查。声明在 departmentPlanFamilyWorkflowEntities 之后（依赖顺序）。
  const drawerRelatedWorkflowEntities = computed<
    Array<{ entityType: 'PLAN' | 'PLAN_REPORT'; entityId: number }>
  >(() => {
    const family = departmentPlanFamilyWorkflowEntities.value
    const reportEntity = collegeScopeReportWorkflowEntity.value
    if (!isCollegePlanContextActive.value || !reportEntity) {
      return family
    }
    return [reportEntity, ...family]
  })

  // 审批后刷新
  const handleApprovalRefresh = async () => {
    // 使用统一的变更后刷新逻辑，确保指标列表、计划详情、上报摘要、待办数量全部同步
    await refreshTaskPageAfterIndicatorMutation()

    // 异动卡片的数据源是父组件按部门拉取的（经 prop 传入抽屉），
    // 审批/撤回后必须重新拉一次，否则卡片仍停留在旧状态。
    await loadDepartmentMutationWorkflowEntities()
    // 学院上报有新终态时，部门计划族的上报实体也会变，同步刷新
    departmentPlanFamilyLoadKey.value = ''
    await loadDepartmentPlanFamilyWorkflowEntities()

    // 额外刷新 planStore 的详情（与 strategicStore 不同步）
    const planId = currentPlan.value?.id
    if (planId !== undefined && planId !== null && planId !== '') {
      await planStore.loadPlanDetails(planId, { force: true, background: true })
    }

    // 强制关闭抽屉以避免旧数据残留
    taskApprovalVisible.value = false
    nextTick(() => {
      updateEditTime()
    })
  }

  // 下发弹窗状态
  const distributeDialogVisible = ref(false)
  const currentDistributeItem = ref<StrategicIndicator | null>(null)
  const currentDistributeGroup = ref<{ taskContent: string; rows: StrategicIndicator[] } | null>(
    null
  )
  const distributeTarget = ref<string[]>([])

  // ================== 进度审批相关 ==================
  // 旧的本地审批弹窗已停用，统一改为从真实工作流待办入口处理。

  // 查看详情
  const handleViewDetail = (row: StrategicIndicator) => {
    currentDetail.value = row
    detailDrawerVisible.value = true
  }

  // ================== 指标审核工作流方法 ==================

  // 判断是否为战略发展部
  const isStrategicDept = computed(() => {
    return authStore.userRole === 'strategic_dept' || props.selectedRole === 'strategic_dept'
  })

  // 审核通过指标定义
  const approveIndicatorReview = async (indicatorId: string) => {
    try {
      const indicator = indicators.value.find(i => i.id.toString() === indicatorId)
      if (!indicator) {
        ElMessage.error('找不到指标')
        return
      }

      ElMessageBox.confirm(
        `确认审核通过指标 "${indicator.name}"？\n\n审核通过后，指标将变为已下发状态。`,
        '审核通过',
        {
          confirmButtonText: '确认通过',
          cancelButtonText: '取消',
          type: 'success'
        }
      )
        .then(async () => {
          const loading = ElLoading.service({
            lock: true,
            text: '正在审核...',
            background: 'rgba(0, 0, 0, 0.7)'
          })

          try {
            await indicatorApi.approveIndicatorReview(indicatorId)
            ElMessage.success('审核通过')

            await refreshTaskPageAfterIndicatorMutation()
            updateEditTime()
          } catch (error) {
            logger.error('审核通过失败:', error)
            ElMessage.error('审核通过失败，请重试')
          } finally {
            loading.close()
          }
        })
        .catch(() => {
          // 用户取消操作
        })
    } catch (error) {
      logger.error('审核通过失败:', error)
      ElMessage.error('审核通过失败')
    }
  }

  // 驳回指标定义审核
  const rejectIndicatorReview = async (indicatorId: string) => {
    try {
      const indicator = indicators.value.find(i => i.id.toString() === indicatorId)
      if (!indicator) {
        ElMessage.error('找不到指标')
        return
      }

      // 使用 ElMessageBox.prompt 收集驳回原因
      ElMessageBox.prompt(`请输入驳回指标 "${indicator.name}" 的原因：`, '审核驳回', {
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputType: 'textarea',
        inputPlaceholder: '请输入驳回原因（必填）',
        inputValidator: value => {
          if (!value || !value.trim()) {
            return '驳回原因不能为空'
          }
          return true
        }
      })
        .then(async ({ value: reason }) => {
          const loading = ElLoading.service({
            lock: true,
            text: '正在驳回...',
            background: 'rgba(0, 0, 0, 0.7)'
          })

          try {
            await indicatorApi.rejectIndicatorReview(indicatorId, reason)
            ElMessage.info('已驳回审核')

            await refreshTaskPageAfterIndicatorMutation()
            updateEditTime()
          } catch (error) {
            logger.error('驳回审核失败:', error)
            ElMessage.error('驳回审核失败，请重试')
          } finally {
            loading.close()
          }
        })
        .catch(() => {
          // 用户取消操作
        })
    } catch (error) {
      logger.error('驳回审核失败:', error)
      ElMessage.error('驳回审核失败')
    }
  }

  // 打开下发弹窗
  const _openDistributeDialog = (row: StrategicIndicator) => {
    currentDistributeItem.value = row
    // 默认选中左侧当前选择的部门
    distributeTarget.value = selectedDepartment.value ? [selectedDepartment.value] : []
    distributeDialogVisible.value = true
  }

  const triggerApprovalForDistribution = async (indicator: StrategicIndicator) => {
    const indicatorId = Number(indicator.id)
    if (!Number.isFinite(indicatorId) || indicatorId <= 0) {
      return { skipped: true as const, reason: 'temporary_indicator' }
    }

    const requesterId = Number(getCurrentActorUserId() || 0)
    const rawOrgId = Number((authStore.user as { orgId?: number | string } | null)?.orgId || 0)
    const fallbackOrgId =
      departmentNameIdMap.value.get(
        authStore.effectiveDepartment || authStore.userDepartment || ''
      ) || 0
    const requesterOrgId = rawOrgId > 0 ? rawOrgId : Number(fallbackOrgId)
    const traceId = `dist-${indicatorId}-${Date.now()}`

    if (
      !Number.isFinite(requesterId) ||
      requesterId <= 0 ||
      !Number.isFinite(requesterOrgId) ||
      requesterOrgId <= 0
    ) {
      return { skipped: true as const, reason: 'missing_requester_context', traceId }
    }

    // Use new workflow API
    await startWorkflow({
      workflowCode: 'TASK_DISTRIBUTION',
      businessEntityId: indicatorId,
      businessEntityType: 'TASK'
    })
    const requestId = traceId

    logger.info('[StrategicTaskView] Distribution approval triggered', {
      traceId,
      requestId,
      indicatorId,
      requesterId,
      requesterOrgId
    })

    return { skipped: false as const, traceId, requestId, instanceId: undefined }
  }

  // 确认下发（支持单个和整体下发）
  const confirmDistribute = () => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!ensurePlanCanDistribute()) {
      return
    }

    if (distributeTarget.value.length === 0) {
      ElMessage.warning('请选择下发目标部门')
      return
    }

    const targetDepts = distributeTarget.value.join('、')

    // 整体下发模式
    if (currentDistributeGroup.value) {
      const pendingRows = currentDistributeGroup.value.rows.filter(r => r.canWithdraw)
      ElMessageBox.confirm(
        `确认将任务 "${currentDistributeGroup.value.taskContent}" 下的 ${pendingRows.length} 个指标下发到以下部门？\n\n${targetDepts}`,
        '整体下发确认',
        {
          confirmButtonText: '确认下发',
          cancelButtonText: '取消',
          type: 'info'
        }
      )
        .then(async () => {
          try {
            // 为每个目标部门创建指标副本
            for (const row of pendingRows) {
              const persistedIndicatorId = String(row.id)
              if (!/^\d+$/.test(persistedIndicatorId)) {
                throw new Error(`指标 ${persistedIndicatorId} 尚未持久化，无法执行下发`)
              }

              // 构建审计记录
              const newAuditEntry = {
                id: `audit-${row.id}-${Date.now()}`,
                operator: String(getCurrentActorUserId() || 'admin'),
                operatorName: authStore.user?.name || '管理员',
                operatorDept:
                  authStore.effectiveDepartment || authStore.userDepartment || '战略发展部',
                action: 'distribute' as const,
                comment: `下发到 ${distributeTarget.value.join('、')}`,
                timestamp: new Date()
              }

              for (const [index, dept] of distributeTarget.value.entries()) {
                const targetOrgId = departmentNameIdMap.value.get(dept)
                if (!Number.isFinite(targetOrgId)) {
                  throw new Error(`未找到部门 ${dept} 对应的组织ID`)
                }

                if (index === 0) {
                  await indicatorApi.distributeIndicator({
                    parentIndicatorId: persistedIndicatorId,
                    targetOrgId: String(targetOrgId),
                    actorUserId: String(getCurrentActorUserId() || '')
                  })
                } else {
                  await strategicStore.addIndicator({
                    ...(row as StrategicIndicator & { taskId?: string | number }),
                    id: `${Date.now()}-${index}-${row.id}`,
                    parentIndicatorId: persistedIndicatorId,
                    taskId: getIndicatorTaskId(row) ?? undefined,
                    responsibleDept: dept,
                    ownerDept: '战略发展部',
                    canWithdraw: false,
                    progress: 0,
                    statusAudit: [newAuditEntry]
                  })
                }
              }

              const approvalTriggerResult = await triggerApprovalForDistribution(row)
              if (!approvalTriggerResult.skipped) {
                ElMessage.info(
                  `审批流已触发（实例ID: ${approvalTriggerResult.instanceId || '待回填'}，requestId: ${approvalTriggerResult.requestId || approvalTriggerResult.traceId}）`
                )
              } else {
                ElMessage.warning(
                  `指标 ${row.id} 下发成功，但审批未触发（${approvalTriggerResult.reason}）`
                )
              }
            }
            ElMessage.success(
              `已成功下发 ${pendingRows.length} 个指标到 ${distributeTarget.value.length} 个部门`
            )
            closeDistributeDialog()
            await refreshTaskPageAfterIndicatorMutation()
            updateEditTime()
          } catch (error) {
            logger.error('Failed to distribute indicators:', error)
            ElMessage.error('下发失败，请稍后重试')
          }
        })
        .catch(() => {
          // 用户取消操作
        })
      return
    }

    // 单个下发模式
    if (!currentDistributeItem.value) {
      return
    }

    ElMessageBox.confirm(
      `确认将指标 "${currentDistributeItem.value.name}" 下发到以下部门？\n\n${targetDepts}`,
      '下发确认',
      {
        confirmButtonText: '确认下发',
        cancelButtonText: '取消',
        type: 'info'
      }
    )
      .then(async () => {
        try {
          const row = currentDistributeItem.value
          if (!row) {
            return
          }

          const persistedIndicatorId = String(row.id)
          if (!/^\d+$/.test(persistedIndicatorId)) {
            throw new Error(`指标 ${persistedIndicatorId} 尚未持久化，无法执行下发`)
          }

          // 构建审计记录
          const newAuditEntry = {
            id: `audit-${row.id}-${Date.now()}`,
            operator: String(getCurrentActorUserId() || 'admin'),
            operatorName: authStore.user?.name || '管理员',
            operatorDept: authStore.effectiveDepartment || authStore.userDepartment || '战略发展部',
            action: 'distribute' as const,
            comment: `下发到 ${distributeTarget.value.join('、')}`,
            timestamp: new Date()
          }

          // 为每个目标部门处理
          for (const [index, dept] of distributeTarget.value.entries()) {
            const targetOrgId = departmentNameIdMap.value.get(dept)
            if (!Number.isFinite(targetOrgId)) {
              throw new Error(`未找到部门 ${dept} 对应的组织ID`)
            }

            if (index === 0) {
              await indicatorApi.distributeIndicator({
                parentIndicatorId: persistedIndicatorId,
                targetOrgId: String(targetOrgId),
                actorUserId: String(getCurrentActorUserId() || '')
              })
            } else {
              await strategicStore.addIndicator({
                ...(row as StrategicIndicator & { taskId?: string | number }),
                id: `${Date.now()}-${index}-${row.id}`,
                parentIndicatorId: persistedIndicatorId,
                taskId: getIndicatorTaskId(row) ?? undefined,
                responsibleDept: dept,
                ownerDept: '战略发展部',
                canWithdraw: false,
                progress: 0,
                statusAudit: [newAuditEntry]
              })
            }
          }
          const approvalTriggerResult = await triggerApprovalForDistribution(row)
          ElMessage.success(`指标已成功下发到 ${distributeTarget.value.length} 个部门`)
          if (!approvalTriggerResult.skipped) {
            ElMessage.info(
              `审批流已触发（实例ID: ${approvalTriggerResult.instanceId || '待回填'}，requestId: ${approvalTriggerResult.requestId || approvalTriggerResult.traceId}）`
            )
          } else {
            ElMessage.warning(`下发成功，但审批未触发（${approvalTriggerResult.reason}）`)
          }
          closeDistributeDialog()
          await refreshTaskPageAfterIndicatorMutation()
          updateEditTime()
        } catch (error) {
          logger.error('Failed to distribute indicator:', error)
          ElMessage.error('下发失败，请稍后重试')
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 关闭下发弹窗
  const closeDistributeDialog = () => {
    distributeDialogVisible.value = false
    currentDistributeItem.value = null
    currentDistributeGroup.value = null
    distributeTarget.value = []
  }

  // 单个撤回
  const _handleWithdraw = async (row: StrategicIndicator) => {
    // 检查 Plan 状态：是否可以撤回
    if (!canWithdrawPlan.value) {
      if (currentPlanStatus.value === 'DISTRIBUTED') {
        ElMessage.warning('当前 Plan 已下发，无法撤回')
      } else if (currentPlanStatus.value === 'PENDING') {
        ElMessage.warning('当前审批进度不支持撤回')
      } else {
        ElMessage.warning('当前状态无法撤回')
      }
      return
    }

    ElMessageBox.confirm(
      `撤回后，该指标将重新变为可下发状态。确认撤回 "${row.name}"？`,
      '撤回操作',
      {
        confirmButtonText: '确认撤回',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
      .then(async () => {
        try {
          await strategicStore.withdrawIndicator(row.id.toString())
          await refreshTaskPageAfterIndicatorMutation()
          ElMessage.info('指标已撤回')
          updateEditTime()
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : '未知错误'
          ElMessage.error({
            message: `撤回失败: ${errorMsg}`,
            duration: 5000,
            showClose: true
          })
          logger.error('Withdraw failed:', err)
          await refreshTaskPageAfterIndicatorMutation()
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 全部下发（下发当前界面所有未下发的指标）
  const handleDistributeAll = async () => {
    if (!ensurePlanCanDistribute()) {
      return
    }

    // 检查是否有待审批的进度
    if (pendingApprovalCount.value > 0) {
      ElMessage.warning(
        `有 ${pendingApprovalCount.value} 个指标有待审批的进度，请先完成审批后再下发`
      )
      return
    }

    // 基于生命周期状态判断可下发的指标
    const pendingRows = indicators.value.filter(r => {
      if (!r.name) {
        return false
      } // 只下发有核心指标的记录
      // 草稿或待审核状态的指标可以下发（使用大写枚举值）
      return !r.status || r.status === IndicatorStatus.DRAFT || r.status === IndicatorStatus.PENDING
    })

    if (pendingRows.length === 0) {
      ElMessage.warning('当前没有待下发的指标')
      return
    }

    ElMessageBox.confirm(
      `确认下发当前部门的全部 ${pendingRows.length} 个待下发指标？`,
      '全部下发确认',
      {
        confirmButtonText: '确认下发',
        cancelButtonText: '取消',
        type: 'info'
      }
    )
      .then(async () => {
        // 显示加载状态
        const loading = ElMessage({
          message: '正在下发指标...',
          type: 'info',
          duration: 0
        })

        try {
          const approvalResults: Array<{
            skipped: boolean
            traceId?: string
            requestId?: string
            instanceId?: number
            reason?: string
          }> = []

          // 更新所有指标状态为已下发，并逐条触发审批流
          for (const row of pendingRows) {
            const indicatorId = String(row.id)
            const targetOrgId = departmentNameIdMap.value.get(row.responsibleDept)

            if (/^\d+$/.test(indicatorId) && Number.isFinite(targetOrgId)) {
              await indicatorApi.distributeIndicator({
                parentIndicatorId: indicatorId,
                targetOrgId: String(targetOrgId),
                actorUserId: String(getCurrentActorUserId() || '')
              })
            } else {
              throw new Error(`指标 ${indicatorId} 缺少持久化 ID 或目标部门映射，无法执行批量下发`)
            }

            const approvalTriggerResult = await triggerApprovalForDistribution(row)
            approvalResults.push(approvalTriggerResult)
          }

          // 重新从后端加载数据，确保前端状态与后端一致
          await refreshTaskPageAfterIndicatorMutation()

          loading.close()
          ElMessage.success({
            message: `已成功下发 ${pendingRows.length} 个指标`,
            duration: 5000,
            showClose: true
          })
          const triggered = approvalResults.filter(r => !r.skipped)
          if (triggered.length > 0) {
            const sample = triggered[0]
            ElMessage.info(
              `审批流已触发 ${triggered.length} 条（示例 实例ID: ${sample.instanceId || '待回填'}，requestId: ${sample.requestId || sample.traceId || 'N/A'}）`
            )
          } else {
            const firstSkipped = approvalResults[0]
            if (firstSkipped) {
              ElMessage.warning(
                `下发成功，但审批未触发（${firstSkipped.reason || 'unknown_reason'}）`
              )
            }
          }
          updateEditTime()
        } catch (err) {
          loading.close()
          const errorMsg = err instanceof Error ? err.message : '未知错误'
          ElMessage.error({
            message: `下发失败: ${errorMsg}`,
            duration: 5000,
            showClose: true
          })
          logger.error('Distribute all failed:', err)
          await refreshTaskPageAfterIndicatorMutation()
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 全部撤回（撤回当前界面所有已下发的指标）
  const handleWithdrawAll = async () => {
    // 检查 Plan 状态：是否可以撤回
    if (!canWithdrawPlan.value) {
      if (isPlanDistributed.value) {
        ElMessage.warning('当前 Plan 已下发，无法撤回')
      } else if (currentPlanStatus.value === 'PENDING') {
        ElMessage.warning('当前审批进度不支持撤回')
      } else {
        ElMessage.warning('当前状态无法撤回')
      }
      return
    }

    const planId = Number(currentPlan.value?.id ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      ElMessage.warning('当前没有可撤回的计划')
      return
    }

    ElMessageBox.confirm(
      '确认撤回当前部门的下发申请？撤回后，当前 Plan 将恢复为草稿状态。',
      '全部撤回确认',
      {
        confirmButtonText: '确认撤回',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
      .then(async () => {
        // 显示加载状态
        const loading = ElMessage({
          message: '正在撤回 Plan...',
          type: 'info',
          duration: 0
        })

        try {
          await planStore.withdrawPlan(planId)
          if (currentPlan.value) {
            currentPlan.value = {
              ...currentPlan.value,
              status: 'DRAFT',
              workflowStatus: 'WITHDRAWN',
              canWithdraw: false,
              currentTaskId: undefined,
              currentStepName: undefined,
              currentApproverId: undefined,
              currentApproverName: undefined
            }
          }
          applyLocalPlanWorkflowUiPatch('withdrawn')
          await planStore.loadPlans({ force: true, background: true })
          loading.close()
          ElMessage.success('已成功撤回当前 Plan')

          try {
            await refreshTaskPageAfterIndicatorMutation()
            await refreshApprovalCenterLiveView()
            notifyApprovalStateRefresh({ source: 'strategic-task-plan-withdraw' })
          } catch (refreshError) {
            logger.warn('[StrategicTaskView] Plan 撤回成功，但刷新指标列表失败:', refreshError)
            ElMessage.warning('Plan 已撤回成功，但指标列表刷新失败，请手动刷新页面确认最新状态')
          }

          updateEditTime()
        } catch (err) {
          loading.close()
          const errorMsg = err instanceof Error ? err.message : '未知错误'
          ElMessage.error({
            message: `撤回失败: ${errorMsg}`,
            duration: 5000,
            showClose: true
          })
          logger.error('Withdraw failed:', err)
          await refreshTaskPageAfterIndicatorMutation()
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 2026-10-30（多态撤回·异动分支，同日定案修订：撤回=退回填报人活链）：
  // 工具栏「撤回」在异动在审时的执行体——改为逐批次调
  // POST /indicators/mutations/{instanceId}/withdraw（后端
  // BusinessWorkflowApplicationService.withdrawMutationBatchToRequester 校验只有
  // 发起人可撤、流程限 PLAN_MUTATION_STRATEGY，按 batch_id 把整批在审实例一次
  // 退回填报人节点：实例 WITHDRAWN、completed_at 为空、追加退回提交步骤，
  // 形态与「驳回退回填报人」同构——链保持存活，不再像旧 cancelWorkflow 那样
  // 置 completed_at 终结归历史）。退回后：「发起异动」恢复可点（重新发起走既有
  // resume 机制复用同链）；红色横幅 + 「取消异动」照常可用（取消才是终结）。
  // 计划下发撤回（handleWithdrawAll → POST /plans/{id}/withdraw）行为不变。
  const handleWithdrawMutationBatch = async () => {
    // 按批次归组（与取消异动的 groupReturnedMutationChains 同款口径）：
    // 每批传任一实例 ID，后端按 batch_id 整批退回并校验发起人
    // 2026-11-14（学院子指标异动撤回入口修复）：与 canWithdrawMutationInFlight 同款
    // 合并口径——学院新增行发起的异动只落在链下学院追回清单，不合并则这里
    // batchGroups 恒为空，点击只弹「未找到进行中的异动审批实例」。
    // 2026-11-15（撤回异动按钮全局显示回归修复）：归组清单与按钮判定同源，改走
    // resolveViewScopedMutationPendingApprovals 按当前视角收口——学院页签只归组
    // 选中学院的批次、职能页签只归组主清单，杜绝「点一次撤回把全部学院的批次
    // 一并退回」的越权放大（确认框文案里的「本次异动共 N 项」同口径收窄）。
    const batchGroups = new Map<string, { instanceId: number; count: number }>()
    for (const entry of resolveViewScopedMutationPendingApprovals({
      isCollegeScopeActive: isCollegePlanContextActive.value,
      collegeOrgId: resolveDepartmentIdByName(selectedCollege.value),
      mainEntries: departmentMutationPendingApprovals.value,
      chainEntries: departmentChainMutationPendingApprovals.value
    })) {
      const instanceId = Number(entry.instanceId)
      if (!Number.isFinite(instanceId) || instanceId <= 0) {
        continue
      }
      const key = String(entry.batchId || `instance-${instanceId}`)
      const group = batchGroups.get(key)
      if (group) {
        group.count += 1
      } else {
        batchGroups.set(key, { instanceId, count: 1 })
      }
    }
    if (batchGroups.size === 0) {
      ElMessage.warning('未找到进行中的异动审批实例，请刷新后重试')
      return
    }

    const totalInstances = [...batchGroups.values()].reduce((sum, group) => sum + group.count, 0)
    try {
      const batchSuffix =
        totalInstances > 1 ? `\n\n本次异动共 ${totalInstances} 项，将一并退回。` : ''
      await ElMessageBox.confirm(
        `确认撤回本次异动审批？${batchSuffix}\n\n撤回后异动退回到填报人节点（审批链保持存活）：可修改后重新发起，或点「取消异动」终结该批异动。`,
        '撤回异动审批',
        { confirmButtonText: '确定撤回', cancelButtonText: '取消', type: 'warning' }
      )
    } catch {
      return
    }

    const loadingInstance = ElLoading.service({
      lock: true,
      text: '正在撤回...',
      background: 'rgba(0, 0, 0, 0.7)'
    })
    try {
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')
      const failures: string[] = []
      for (const [key, group] of batchGroups) {
        try {
          const response = await mutationApi.withdraw(group.instanceId)
          if (!response.success) {
            failures.push(`${key}: ${response.message || '撤回失败'}`)
          }
        } catch (error) {
          failures.push(`${key}: ${(error as Error)?.message || '撤回失败'}`)
        }
      }
      if (failures.length > 0) {
        ElMessage.error(`有 ${failures.length} 批撤回未成功：${failures[0]}`)
        return
      }
      ElMessage.success(
        totalInstances > 1
          ? `已撤回本次异动全部 ${totalInstances} 项（已退回填报人，可修改后重新发起或取消异动）`
          : '已撤回本次异动审批（已退回填报人，可修改后重新发起或取消异动）'
      )
      // 重拉异动在途清单 + 退回链清单（互斥锁 / 异动角标 / 撤回判定 /
      // 红色横幅 / 「取消异动」可点性都依赖）
      await loadDepartmentMutationWorkflowEntities()
      try {
        await refreshTaskPageAfterIndicatorMutation()
        notifyApprovalStateRefresh({ source: 'strategic-task-mutation-withdraw' })
      } catch (refreshError) {
        logger.warn('[StrategicTaskView] 异动撤回成功，但看板刷新失败:', refreshError)
        ElMessage.warning('异动已撤回成功，但看板刷新失败，请手动刷新页面确认最新状态')
      }
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '撤回失败')
    } finally {
      loadingInstance.close()
    }
  }

  // 按任务整体下发（复用下发弹窗）
  const _handleBatchDistributeByTask = (group: {
    taskContent: string
    rows: StrategicIndicator[]
  }) => {
    if (!ensurePlanCanDistribute()) {
      return
    }

    const pendingRows = group.rows.filter(r => r.canWithdraw)
    if (pendingRows.length === 0) {
      ElMessage.warning('该任务下所有指标已下发')
      return
    }

    currentDistributeGroup.value = group
    currentDistributeItem.value = null
    distributeTarget.value = selectedDepartment.value ? [selectedDepartment.value] : []
    distributeDialogVisible.value = true
  }

  // 按任务整体撤回
  const _handleBatchWithdrawByTask = async (group: {
    taskContent: string
    rows: StrategicIndicator[]
  }) => {
    const distributedRows = getPersistedWithdrawableRows(group.rows)
    if (distributedRows.length === 0) {
      ElMessage.warning('该任务下没有已下发的指标')
      return
    }

    ElMessageBox.confirm(
      `确认撤回任务 "${group.taskContent}" 下的 ${distributedRows.length} 个已下发指标？`,
      '批量撤回确认',
      {
        confirmButtonText: '确认撤回',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
      .then(async () => {
        // 显示加载状态
        const loading = ElMessage({
          message: '正在撤回指标...',
          type: 'info',
          duration: 0
        })

        try {
          // 1. 先调用后端 API 更新所有指标
          await Promise.all(
            distributedRows.map(row => strategicStore.withdrawIndicator(row.id.toString()))
          )

          await refreshTaskPageAfterIndicatorMutation()

          loading.close()
          ElMessage.success(`已成功撤回 ${distributedRows.length} 个指标`)
          updateEditTime()
        } catch (err) {
          loading.close()
          const errorMsg = err instanceof Error ? err.message : '未知错误'
          ElMessage.error({
            message: `撤回失败: ${errorMsg}`,
            duration: 5000,
            showClose: true
          })
          logger.error('Batch withdraw failed:', err)
          await refreshTaskPageAfterIndicatorMutation()
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 按任务整体删除
  const _handleBatchDeleteByTask = (group: { taskContent: string; rows: StrategicIndicator[] }) => {
    if (group.rows.length === 0) {
      ElMessage.warning('该任务下没有指标')
      return
    }

    ElMessageBox.confirm(
      `确定要删除任务 "${group.taskContent}" 下的全部 ${group.rows.length} 个指标吗？删除后无法恢复。`,
      '批量删除确认',
      {
        confirmButtonText: '确定删除',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
      .then(async () => {
        const loading = ElLoading.service({
          lock: true,
          text: '正在批量删除并刷新数据...',
          background: 'rgba(0, 0, 0, 0.5)'
        })

        try {
          await Promise.all(
            group.rows.map(row => strategicStore.deleteIndicator(row.id.toString()))
          )
          await refreshTaskPageAfterIndicatorMutation()
          ElMessage.success(`已成功删除 ${group.rows.length} 个指标`)
          updateEditTime()
        } catch (error) {
          logger.error('[StrategicTaskView] 批量删除指标失败:', error)
          ElMessage.error('批量删除失败，请稍后重试')
        } finally {
          loading.close()
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // 删除单个指标
  const handleDeleteIndicator = (row: StrategicIndicator) => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-11-14（新增行不落库）：内存草稿行（学院页签新增、尚未落库）——
    // 行内删除 = 直接从内存移除，不进确认框后的任何后端删除路径
    // （草稿行没有数据库 id，store.deleteIndicator 会打到不存在的实体上）。
    if (isPendingCreateDraftRow(row)) {
      removePendingCreateDraftRow(row)
      ElMessage.info('已撤销本次新增的草稿行')
      return
    }

    if (!canDeleteIndicator(row)) {
      ElMessage.warning(
        hasDistributedIndicators.value
          ? '该指标已有异动在审批中，不能重复发起'
          : '只有未下发的草稿计划才能直接删除指标'
      )
      return
    }

    const indicatorId = row?.id
    if (indicatorId === null || indicatorId === undefined || indicatorId === '') {
      ElMessage.warning('当前行不是可删除的指标数据')
      return
    }

    // 已下发计划：删除进异动草稿，随「发起异动」统一提交，审批通过后才生效
    if (hasDistributedIndicators.value) {
      applyDeleteMutationDraft(row)
      return
    }

    ElMessageBox.confirm(`确定要删除指标 "${row.name}" 吗？删除后无法恢复。`, '删除确认', {
      confirmButtonText: '确定删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
      .then(async () => {
        const loading = ElLoading.service({
          lock: true,
          text: '正在删除指标并刷新数据...',
          background: 'rgba(0, 0, 0, 0.5)'
        })

        try {
          await strategicStore.deleteIndicator(indicatorId.toString())
          // 已删除的指标不能再留在待发起异动列表里，否则下次提交会带上一条已归档的实体
          pendingCreatedIndicatorIds.value = pendingCreatedIndicatorIds.value.filter(
            id => String(id) !== String(indicatorId)
          )
          await refreshTaskPageAfterIndicatorMutation()
          ElMessage.success('指标已删除')
          updateEditTime()
        } catch (error) {
          logger.error('[StrategicTaskView] 删除指标失败:', error)
          ElMessage.error('删除失败，请稍后重试')
        } finally {
          loading.close()
        }
      })
      .catch(() => {
        // 用户取消操作
      })
  }

  // ================== 审批流程相关 ==================

  /**
   * 获取待审批计划数量
   */
  const pendingPlanApprovalCount = ref(0)

  /**
   * 加载待审批计划数量
   */
  const loadPendingPlanApprovalCount = async () => {
    try {
      const userId = getCurrentActorUserId() || 1
      const response = await taskApprovalApi.countPendingApprovals(userId)
      if (response.success && response.data !== undefined) {
        pendingPlanApprovalCount.value = response.data
      }
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : error && typeof error === 'object' && 'message' in error
            ? String((error as { message: unknown }).message)
            : '未知错误'
      logger.error('[StrategicTaskView] 加载待审批计划数量失败:', msg)
    }
  }

  // 组件挂载时加载待审批计划数量
  onMounted(() => {
    loadPendingPlanApprovalCount()
  })

  // 任务类别颜色映射
  const getCategoryColor = (type2: string) => {
    if (type2 === '发展性') {
      return '#409EFF'
    }
    if (type2 === '基础性') {
      return '#67C23A'
    }
    return '#909399'
  }

  const getCategoryText = (type2?: string): string => {
    if (type2 === '发展性' || type2 === '基础性') {
      return type2
    }
    return '其他'
  }

  // 表格滚动状态
  const _tableScrollRef = ref<HTMLElement | null>(null)
  const isTableScrolling = ref(false)

  // 监听表格滚动，判断是否需要显示操作列的固定效果
  const _handleTableScroll = (e: Event) => {
    const target = e.target as HTMLElement
    const scrollLeft = target.scrollLeft
    const scrollWidth = target.scrollWidth
    const clientWidth = target.clientWidth
    // 当滚动到最右侧时（允许2px误差），隐藏固定效果
    isTableScrolling.value = scrollLeft < scrollWidth - clientWidth - 2
  }

  // 进度条颜色计算
  // 未下发：灰色 | 任务周期内未达标：黄色 | 超过任务周期未达标：红色 | 任务周期内已达标：绿色
  // 使用统一的进度条颜色规则 (Requirements: 10.2)
  const getProgressColor = (row: StrategicIndicator): string => {
    // 未下发的进度条为灰色
    if (row.canWithdraw) {
      return 'var(--text-placeholder)' // 使用CSS变量 #C0C4CC
    }

    const progress = row.progress || 0
    const targetValue = row.targetValue || 100
    const isAchieved = progress >= targetValue

    // 里程碑移除后无法依据里程碑截止日期判断是否超期，未达标统一显示黄色
    if (isAchieved) {
      return 'var(--color-success)' // 绿色：已达标
    } else {
      return 'var(--color-warning)' // 黄色：任务周期内未达标
    }
  }

  // 获取进度状态 - 使用统一的进度条颜色规则 (Requirements: 10.2)
  // 规则: progress >= 80: success, 50 <= progress < 80: warning, progress < 50: exception
  const getProgressStatus = (progress: number): 'success' | 'warning' | 'exception' => {
    if (progress >= 80) {
      return 'success'
    }
    if (progress >= 50) {
      return 'warning'
    }
    return 'exception'
  }

  const hasPendingProgressValue = (indicator: StrategicIndicator): boolean => {
    const pendingProgress = Number(indicator.pendingProgress)
    if (!Number.isFinite(pendingProgress)) {
      return false
    }

    const currentProgress = Number(indicator.progress || 0)
    return pendingProgress !== currentProgress
  }

  const getPendingProgressDelta = (indicator: StrategicIndicator): number => {
    const pendingProgress = Number(indicator.pendingProgress)
    if (!Number.isFinite(pendingProgress)) {
      return 0
    }

    return pendingProgress - Number(indicator.progress || 0)
  }

  const hasPendingProgressContent = (indicator: StrategicIndicator): boolean => {
    const pendingRemark = String(indicator.pendingRemark || '').trim()
    return hasPendingProgressValue(indicator) || Boolean(pendingRemark)
  }

  const getDisplayedReportedProgress = (indicator: StrategicIndicator): number | null => {
    const reportedProgress = Number(
      (indicator as StrategicIndicator & { reportProgress?: number | null }).reportProgress
    )
    if (!Number.isFinite(reportedProgress)) {
      return null
    }
    return reportedProgress
  }

  const shouldShowReportedProgress = (indicator: StrategicIndicator): boolean => {
    const reportedProgress = getDisplayedReportedProgress(indicator)
    if (reportedProgress === null) {
      return false
    }
    return reportedProgress !== Number(indicator.progress || 0)
  }

  const currentDetailId = computed(() => currentDetail.value?.id ?? null)

  return {
    PLAN_APPROVAL_HISTORY_WORKFLOW_CODES,
    PLAN_APPROVAL_SUBMIT_WORKFLOW_CODE,
    // 2026-11-17 用户反馈第 2.2 条：导出必须与页面同口径取数。
    // 页面表格（indicators）套了 reportDetail 覆盖层（自评进度/进度说明/附件），
    // 而导出取的是未套覆盖层的 normalizedIndicators，导致导出的「自评进度」「进度说明」恒为空。
    // （承接 PR #122 @Nerdlet369 的导出 overlay 部分）
    applyReportDetailOverlayToRow,
    _addIndicatorToCategory,
    _currentDate,
    _currentTask,
    _deleteIndicator,
    _formatUpdateTime,
    _getProgressClass,
    _goToIndicator,
    _groupedBasicIndicators,
    _groupedDevelopmentIndicators,
    _handleBatchDeleteByTask,
    _handleBatchDistributeByTask,
    _handleBatchWithdrawByTask,
    _handleDoubleClick,
    _handleTableScroll,
    _handleWithdraw,
    _handleWithdrawTask,
    _hasPendingApprovalForDept,
    _openDistributeDialog,
    _saveEdit,
    _selectTask,
    _tableScrollRef,
    _toggleViewMode,
    addNewRow,
    addRowFormRef,
    // 2026-11-13（学院口径锚定）：审批中心抽屉的学院口径绑定（学院页签两选齐时
    // 换锚 FUNC_TO_COLLEGE 子计划，职能页签回落 currentPlan / 现行 primary 解析）
    approvalDrawerPlan,
    approvalDrawerPlanName,
    approvalDrawerDepartmentName,
    approvalDrawerWorkflowEntityType,
    approvalDrawerWorkflowEntityId,
    approvalDrawerSecondaryWorkflowEntityType,
    approvalDrawerSecondaryWorkflowEntityId,
    approvalEntryButtonText,
    approvalEntryButtonTextWithMutation,
    approvalEntryCanHandle,
    approvalFlowStatusMeta,
    allDepartmentMutationPendingApprovals,
    approvalIndicators,
    approvalPreviewLoading,
    approvalSetupDialogVisible,
    approvalSubmitComment,
    approvalStatusPopoverLoading,
    approvalStore,
    approvalSubmitting,
    approvalWorkflowPreview,
    approvalWorkflowReportSummary,
    approveIndicatorReview,
    assignmentMethod,
    assignmentTarget,
    authStore,
    backendTaskTypeMap,
    basicIndicators,
    buildTaskIdSet,
    buildTaskTypeMap,
    canCurrentUserHandleCurrentIndicatorWorkflow,
    canCurrentUserSubmitCurrentPlan,
    canDeleteIndicator,
    canDeleteCollegeIndicator,
    canDistribute,
    canEdit,
    canEditIndicators,
    canWriteStrategicTask,
    // 2026-12-09：超级管理员组织只读查看者（写按钮置灰 + tooltip）
    superadminReadOnly,
    superadminReadOnlyTip,
    isStrategicDeptLogin,
    // 2026-11-05（issue #96 · 1.3）：学院下发操作区需要下发方（战略发展部）的 id 与名称
    strategicDeptOrgId,
    strategicDeptName,
    canWithdrawPlan,
    cancelAdd,
    cancelEdit,
    cancelIndicatorEdit,
    closeDistributeDialog,
    confirmAssignment,
    confirmDistribute,
    confirmPlanApprovalSubmission,
    currentApprovalApproverName,
    currentApprovalCandidateNames,
    currentApprovalFlowName,
    currentApprovalStepName,
    currentApprovalStepPreview,
    currentApprovalWorkflowStatus,
    isCurrentPlanUnderApproval,
    currentDepartmentOrgId,
    currentDetail,
    reportHistoryOpen,
    currentDetailId,
    currentDistributeGroup,
    currentDistributeItem,
    currentIndicator,
    currentIndicatorIndex,
    currentIndicatorWorkflow,
    currentIndicatorWorkflowLoading,
    currentPlan,
    currentPlanReportSummary,
    currentPlanScopeLoading,
    currentPlanStatus,
    currentPlanTaskIdSet,
    currentPlanTaskIdSetSignature,
    currentPlanTaskTypeMap,
    currentTaskIndex,
    currentUserId,
    currentUserOrgId,
    currentUserPermissionCodes,
    currentUserRoleCodes,
    departmentAliasNameMap,
    departmentIdNameMap,
    departmentNameIdMap,
    departmentTotalWeight,
    departmentViewLoadingRequestId,
    departmentViewRequestId,
    detailDrawerVisible,
    developmentIndicators,
    distributeButtonDisabled,
    distributeButtonDisabledReason,
    distributeButtonIcon,
    distributeButtonText,
    distributeButtonType,
    distributeDialogVisible,
    distributeTarget,
    editingField,
    editingIndicatorField,
    editingIndicatorId,
    editingIndicatorValue,
    editingValue,
    ensurePersistedTaskIdForIndicator,
    ensurePlanCanDistribute,
    existingTaskNames,
    querySearchTask,
    onTaskOptionSelect,
    onTaskInputBlur,
    findCurrentPlanByDepartment,
    findCurrentPlanByOrgId,
    findExistingTaskIdByName,
    formatDetailDate,
    functionalDepartments,
    collegeDepartments,
    selectedCollege,
    selectCollege,
    collegeTableIndicators,
    // 2026-11-19（学院页签「全部导出」改造）：某学院跨全部归口线的指标行集 + 行级归口解析
    collegeAllLineIndicators,
    collegeAllCollegesExportGroups,
    resolveCollegeRowFunctionalDeptName,
    // 2026-11-09（用户要求）：学院页签右侧的「职能部门」下拉筛选器
    collegeDispatchDeptFilter,
    collegeDispatchDeptEffective,
    // 2026-11-17（学院线粒度改造）：所选归口部门的组织 ID（导入请求 functionalOrgId）
    collegeDispatchDeptOrgId,
    // 2026-11-17（学院线粒度改造）：审批中心抽屉详情的归口部门行（卡片标题保持两段不变）
    approvalDrawerFunctionalOrgName,
    collegeDeptDispatchOptions,
    collegeDeptDropdownItems,
    collegeDeptCurrent,
    // 2026-11-09（页签分流）：二级学院页签的「基础性权重合计」（学院口径，分母 100）
    collegeBasicWeightTotal,
    collegeDepartmentsScoped,
    indicatorById,
    collegeFillStatusScope,
    refreshCurrentPlanFillApprovalSummary,
    isReportApprovalInFlight,
    isMutationApprovalInFlight,
    // 2026-11-12（C3-D1）：学院页签退回链补拉 + 学院口径在审异动判定（新增行互斥）
    loadCollegeReturnedMutationChains,
    isCollegeMutationApprovalInFlight,
    // 2026-11-17（e2e 缺陷①修复）：学院线级在审异动判定（归口维度收窄，导入/新增行）
    isCollegeLineMutationApprovalInFlight,
    // 2026-11-11（学院页签按钮体系修正）：学院页签按钮按子计划相位分流所需——
    // 生效计划上下文（学院页签 → FUNC_TO_COLLEGE 子计划）与异动在审可撤判定/执行体
    effectivePlanContext,
    canWithdrawMutationInFlight,
    handleWithdrawMutationBatch,
    mutationSubmitBlocked,
    // 2026-11-14（B4）：学院页签子计划未下发时锁写入口（新增行/导入）——发起异动走
    // mutationSubmitBlocked 合并判定，视图侧不再单独消费本值也可
    collegeTabPlanNotDistributed,
    // 2026-11-14（D1 首次下发死锁解锁）：「尚无计划」组合识别（子计划未解析）透传——
    // 视图的发起下发审批按钮 v-if 兜底（fallback 到战略部 org）与导入入口 gating 消费
    collegeSubPlanUnresolved,
    mutationSubmitBlockedReason,
    mutationDraftCount,
    reportMonth,
    getCategoryColor,
    getCategoryText,
    getCurrentActorUserId,
    getCurrentCycleId,
    getIndicatorCategoryLabel,
    getIndicatorMappedTaskType,
    getIndicatorTaskId,
    getIndicatorWorkflowStatusLabel,
    getIndicatorWorkflowTagType,
    getPersistedWithdrawableRows,
    getProgressColor,
    getProgressStatus,
    getDisplayedReportedProgress,
    getPendingProgressDelta,
    getRouteQueryText,
    getSpanMethod,
    getTaskCategoryLabel,
    getTaskGroup,
    getTaskStatus,
    getTaskTypeForPersistence,
    hasPendingProgressContent,
    hasPendingProgressValue,
    shouldShowReportedProgress,
    goToNextIndicator,
    goToPrevIndicator,
    groupIndicatorsByTask,
    handleAddIndicatorToTask,
    handleApprovalRefresh,
    departmentMutationWorkflowEntities,
    loadDepartmentMutationWorkflowEntities,
    isEntityMutationInFlight,
    isEntityMutationReturned,
    // 2026-10-30 修复：审批中心「计划审批」页签的异动卡片数据源此前从未导出——
    // 页面解构得到 undefined，抽屉 prop 落到默认空数组，卡片/审批按钮永远不渲染
    // （角标走模型闭包内的 isEntityMutationInFlight 不受影响，造成「角标亮、卡片无」）。
    departmentMutationPendingApprovals,
    departmentPlanFamilyWorkflowEntities,
    // 2026-11-13（学院口径上报审批可见）：「学院×部门」报告实体 + 抽屉 related 合并
    // （学院页签 = 报告实体在前、部门计划族在后；职能页签 = 原部门计划族，零回归）
    collegeScopeReportWorkflowEntity,
    drawerRelatedWorkflowEntities,
    loadDepartmentPlanFamilyWorkflowEntities,
    handleApprovalStatusPopoverShow,
    handleApproveCurrentIndicatorWorkflow,
    handleCancelAssignment,
    handleCloseApprovalSetupDialog,
    handleDeleteIndicator,
    handleDistributeAll,
    handleDistributeOrWithdraw,
    handleGlobalClick,
    handleIndicatorDblClick,
    hasMutationDraft,
    mutationDrafts,
    taskNameDrafts,
    pendingCreatedIndicatorIds,
    // 2026-11-14（新增行不落库）：内存草稿行识别/集合透传（视图按行屏蔽异动历史徽章等
    // 需要真实数据库 id 的渲染，避免对 draft-* 临时 id 发起无意义请求）
    pendingCreateDrafts,
    isPendingCreateDraftRow,
    submitMutationDraft,
    cancelMutationDraft,
    // 2026-10-30（取消闭环）：取消异动按退回链状态分流 + 被驳回可感知提示
    // 2026-10-31 用户定案：取消异动按钮恢复常驻（两按钮并排），仅发起人可见
    handleCancelMutation,
    isReturnedChainRequester,
    hasReturnedMutationChain,
    returnedMutationChainCount,
    // 2026-10-30（审批中心退回卡）：退回链清单透传给审批抽屉
    // returnedMutationApprovals prop——流程没终结前活链不得在审批中心消失
    returnedMutationChains,
    handleOpenApproval,
    handleRejectCurrentIndicatorWorkflow,
    handleSelectionChange,
    handleTaskSelect,
    handleTaskVisibleChange,
    handleViewDetail,
    handleWithdrawAll,
    hasApprovalPreview,
    hasApprovalStepCandidates,
    hasApprovalWorkflowReportBinding,
    hasDistributedIndicators,
    hasWorkflowBinding,
    hydrateCurrentPlanWorkflowState,
    hydratingPlanDetail,
    indicatorByIdMap,
    indicatorWorkflowCache,
    indicators,
    isDepartmentSwitching,
    isAddingOrEditing,
    isBasicIndicatorForCurrentRules,
    isBasicTaskType,
    isBootstrappingPage,
    isCurrentUserReporter,
    isDevelopmentTaskType,
    isIndicatorInCurrentPlanScope,
    isIndicatorInFlowStage,
    isInitialDataLoading,
    isPlanDistributed,
    isReadOnly,
    isSavingIndicatorCell,
    isSavingIndicatorEdit,
    isStrategicDept,
    isTableScrolling,
    lastEditTime,
    latestPlanReportSummary,
    loadBackendTaskTypeMap,
    loadCurrentPlanTaskScope,
    loadIndicatorWorkflowSnapshot,
    loadPendingPlanApprovalCount,
    newRow,
    collegeAddMode,
    collegeParentIndicatorOptions,
    // 2026-11-13（对齐 main 原版）：学院新增行「关联指标」下拉按任务分组的分组数据源
    collegeParentIndicatorGroups,
    normalizeDepartmentName,
    normalizeEditableText,
    normalizePreviewCandidateDisplayName,
    normalizeTaskId,
    normalizeWorkflowStepName,
    normalizedIndicators,
    openApprovalSetupDialog,
    openNewRowDialog,
    orgStore,
    overallStatus,
    pageTransitionLoading,
    pendingApprovalCount,
    pendingPlanApprovalCount,
    permissionUtil,
    persistTaskContentEdit,
    planStore,
    planUiPhase,
    preloadApprovalWorkflowDetail,
    // 2026-11-05（issue #96 · 1.3）：学院下发操作区需要「本学院的下发计划 id」；
    // 2026-11-13（方案甲恢复）：导入模板预填改用 collegeImportParentIndicators
    // （右侧下拉所选部门已接收的已下发核心指标 seeds，id 升序）。
    selectedCollegeDispatchPlanId,
    collegeImportParentIndicators,
    // 2026-11-19（学院全部导入）：该学院全部归口的核心指标锚点全集 + 对应模板 seeds
    collegeAllDeptAnchorGroups,
    collegeAllImportParentIndicators,
    preloadedPlanWorkflowDetail,
    preservePrefilledTaskBindingOnce,
    primaryApprovalWorkflowEntityId,
    primaryApprovalWorkflowEntityType,
    secondaryApprovalWorkflowEntityId,
    secondaryApprovalWorkflowEntityType,
    refreshApprovalWorkflowSummaries,
    refreshCurrentDepartmentView,
    refreshIndicatorWorkflowContext,
    refreshTaskPageAfterIndicatorMutation,
    registerTaskLocally,
    rejectIndicatorReview,
    resetApprovalSetupDialog,
    resetApprovalWorkflowStateCache,
    resetNewRow,
    resolveDepartmentIdByName,
    resolveExpectedApproverOrgIdForCurrentPlan,
    resolveExpectedApproverRoleCodesForCurrentPlan,
    resolvePlanYear,
    route,
    router,
    saveIndicatorEdit,
    saveNewRow,
    savingIndicatorField,
    savingIndicatorId,
    selectedDepartment,
    selectedIndicators,
    selectDepartment,
    showAssignmentDialog,
    syncCurrentPlanReportSummaries,
    syncSelectedDepartmentFromRoute,
    tableRef,
    taskApprovalVisible,
    taskList,
    taskSelectRef,
    taskSpanMetaMap,
    taskTypeMap,
    taskTypeMapLoading,
    taskTableMaxHeight,
    timeContext,
    triggerApprovalForDistribution,
    updateEditTime,
    viewMode,
    waitPlanViewConvergedAfterImport
  }
}
