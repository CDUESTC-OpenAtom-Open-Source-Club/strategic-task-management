/**
 * 指标下发与审批页面（职能部门专用）
 * 功能：接收战略任务 → 查看战略指标 → 拆分子指标 → 下发给学院 → 审批学院提交
 */
import { ref, computed, reactive, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import {
  Plus,
  Promotion,
  Check,
  Close,
  View,
  Search,
  RefreshLeft,
  Timer,
  Delete
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox, ElLoading } from 'element-plus'
import type { StrategicIndicator } from '@/shared/types'
import { useStrategicStore } from '@/features/task/model/strategic'
import { useAuthStore } from '@/features/auth/model/store'
import { useTimeContextStore } from '@/shared/lib/timeContext'
import { useOrgStore } from '@/features/organization/model/store'
import { usePlanStore } from '@/features/plan/model/store'
import { useApprovalRouteAutopen } from '@/features/approval/lib'
import { indicatorFillApi } from '@/features/plan/api/planApi'
import { getUsersByOrgId } from '@/features/user/api/query'
import { indicatorApi } from '@/features/indicator/api'
import { formatPendingApprovalLabel } from '@/shared/lib/utils/workflowStepLabel'
import { logger } from '@/shared/lib/utils/logger'
import { alertApi, type ManualAlertSeverity } from '@/shared/api/monitoringApi'
import type { Plan } from '@/shared/types'
import { canUseAsFunctionalParentIndicator } from '@/features/indicator/lib/scope'
import {
  collegeDispatchExpectedWorkflowCodes,
  resolveDispatchSubmitWorkflowCode
} from '@/features/indicator/lib/dispatchWorkflowCodes'
import { resolveDistributionSubmitLockReason } from '@/features/indicator/lib/distributionSubmitGate'
import {
  filterDispatchOwnedCollegeIndicators,
  filterDispatchOwnedCollegeIndicatorsByOwningDept,
  groupDispatchCollegeChildIndicators,
  isDepartmentSwitcherView,
  resolveDispatchRowOwningDept
} from '@/features/indicator/lib/distributeRowOwnership'
import {
  matchesCollegePlanAnchor,
  selectCollegeFunctionalPlan,
  type AnchorPlanLike
} from '@/features/indicator/lib/collegeFunctionalPlanAnchor'
import { getPlanStatusDisplay, normalizePlanStatus } from '@/features/task/lib/planStatus'
import {
  MANUAL_ALERT_LOCKED_HINT,
  MANUAL_ALERT_WORKFLOW_LOCKED_HINT
} from '@/features/task/lib/warning-level'
import { strategicApi } from '@/features/task/api/strategicApi'
import { getWorkflowDefinitionPreviewByCode } from '@/features/workflow/api'
import type {
  WorkflowDefinitionPreviewResponse,
  WorkflowInstanceDetailResponse
} from '@/features/workflow/api/types'
import {
  getWorkflowInstanceDetailByBusiness,
  getMyPendingTasks
} from '@/features/workflow/api/queries'
import { buildQueryKey, invalidateQueries } from '@/shared/lib/utils/cache'
import {
  canOperateDistributionPage,
  canWithdrawDispatchPlan,
  canWithdrawDistributionPlan,
  canWriteDispatchOwnedRow,
  canWriteDistributionPage,
  isDispatchOwnerVisible,
  STRATEGIC_DEPT_ROLE
} from '@/5-shared/lib/permissions/strategyDispatchAccess'
import {
  isSuperadminReadOnlyViewer,
  SUPERADMIN_READONLY_TIP
} from '@/5-shared/lib/permissions/strategicOrgAccess'
import {
  GLOBAL_DATA_REFRESH_REQUEST_EVENT,
  requestGlobalDataRefresh,
  shouldRefreshForDomains,
  type GlobalDataRefreshDetail
} from '@/5-shared/lib/dataFreshness'
import { requestMessageCenterRefresh } from '@/shared/lib/messageCenterRefresh'

export interface IndicatorDistributeViewProps {
  viewingRole?: string
  viewingDept?: string
}

export function useIndicatorDistributeView(props: IndicatorDistributeViewProps) {
  // Stores
  const strategicStore = useStrategicStore()
  const authStore = useAuthStore()
  const timeContext = useTimeContextStore()
  const orgStore = useOrgStore()
  const planStore = usePlanStore()
  let globalDataRefreshPromise: Promise<void> | null = null

  // 当前用户部门（优先使用视角切换的部门）
  const currentDept = computed(
    () => props.viewingDept || authStore.effectiveDepartment || authStore.userDepartment || ''
  )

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

  const normalizeDepartmentName = (value?: string | null): string => {
    const trimmed = String(value || '').trim()
    if (!trimmed) {
      return ''
    }

    return departmentAliasNameMap.value.get(trimmed) || trimmed
  }

  const isSameDepartment = (left?: string | null, right?: string | null): boolean => {
    const normalizedLeft = normalizeDepartmentName(left)
    const normalizedRight = normalizeDepartmentName(right)
    return Boolean(normalizedLeft) && normalizedLeft === normalizedRight
  }

  const currentDepartmentOrgId = computed(() => {
    const authOrgId = Number(authStore.user?.orgId ?? NaN)
    const matchedOrgId = getOrgIdByDeptName(currentDept.value)
    if (matchedOrgId != null) {
      return matchedOrgId
    }
    return Number.isFinite(authOrgId) && authOrgId > 0 ? authOrgId : null
  })

  const currentDepartmentOrgIdFromTable = computed(() => {
    const matchedOrgId = getOrgIdByDeptName(currentDept.value)
    return matchedOrgId != null ? matchedOrgId : null
  })

  const getIndicatorTaskId = (indicator: StrategicIndicator): string => {
    const raw = indicator as StrategicIndicator & {
      taskId?: string | number
      task_id?: string | number
      planId?: string | number
      strategicTaskId?: string | number
      cycleId?: string | number
      parentIndicatorId?: string | number
    }
    const directTaskId = String(
      raw.taskId ?? raw.task_id ?? raw.planId ?? raw.strategicTaskId ?? raw.cycleId ?? ''
    ).trim()
    if (directTaskId) {
      return directTaskId
    }

    const indicatorById = new Map(
      strategicStore.indicators.map(item => [String(item.id), item] as const)
    )
    const visited = new Set<string>()
    let currentParentId = String(raw.parentIndicatorId ?? '').trim()

    while (currentParentId && !visited.has(currentParentId)) {
      visited.add(currentParentId)
      const parent = indicatorById.get(currentParentId)
      if (!parent) {
        break
      }
      const parentRaw = parent as StrategicIndicator & {
        taskId?: string | number
        task_id?: string | number
        planId?: string | number
        strategicTaskId?: string | number
        cycleId?: string | number
        parentIndicatorId?: string | number
      }
      const parentTaskId = String(
        parentRaw.taskId ??
          parentRaw.task_id ??
          parentRaw.planId ??
          parentRaw.strategicTaskId ??
          parentRaw.cycleId ??
          ''
      ).trim()
      if (parentTaskId) {
        return parentTaskId
      }
      currentParentId = String(parentRaw.parentIndicatorId ?? '').trim()
    }

    return ''
  }

  const getOrgIdByDeptName = (deptName: string): number | undefined => {
    const normalized = normalizeDepartmentName(deptName)
    if (!normalized) {
      return undefined
    }
    const match = orgStore.departments.find(
      dept => normalizeDepartmentName(dept.name) === normalized
    )
    if (!match) {
      return undefined
    }
    const id = Number(match.id)
    return Number.isFinite(id) && id > 0 ? id : undefined
  }

  const getDeptNameByOrgId = (orgId?: number | string | null): string | null => {
    const numericOrgId = Number(orgId ?? NaN)
    if (!Number.isFinite(numericOrgId) || numericOrgId <= 0) {
      return null
    }

    const match = orgStore.departments.find(dept => Number(dept.id ?? NaN) === numericOrgId)
    return match?.name ? normalizeDepartmentName(match.name) : null
  }

  const matchesDepartment = (value: string | string[] | undefined, deptName: string): boolean => {
    const normalizedDeptName = normalizeDepartmentName(deptName)
    if (!normalizedDeptName || !value) {
      return false
    }

    if (Array.isArray(value)) {
      return value.some(dept => normalizeDepartmentName(dept) === normalizedDeptName)
    }

    return normalizeDepartmentName(value) === normalizedDeptName
  }

  const resolvePlanYear = (
    plan: Partial<Plan> & { year?: number | string; cycleId?: number | string }
  ) => {
    const planRecord = plan as Partial<Plan> & {
      year?: number | string
      cycleId?: number | string
      cycle?: { year?: number | string }
    }
    const explicitYear = planRecord.year ?? planRecord.cycle?.year
    if (explicitYear != null && explicitYear !== '') {
      const numericYear = Number(explicitYear)
      return Number.isFinite(numericYear) ? numericYear : null
    }

    return timeContext.resolveCycleYear(planRecord.cycleId)
  }

  function getPlanIndicatorText(indicator: Record<string, unknown>, ...keys: string[]): string {
    for (const key of keys) {
      const value = indicator[key]
      if (value !== undefined && value !== null) {
        const text = String(value).trim()
        if (text) {
          return text
        }
      }
    }
    return ''
  }

  function normalizeIndicatorTypeLabel(value?: unknown): '定性' | '定量' | '' {
    const normalized = String(value || '')
      .trim()
      .toUpperCase()
    if (!normalized) {
      return ''
    }
    if (normalized === '定性' || normalized === 'QUALITATIVE') {
      return '定性'
    }
    if (normalized === '定量' || normalized === 'QUANTITATIVE') {
      return '定量'
    }
    return ''
  }

  function getIndicatorTypeLabel(
    indicator?:
      | (Partial<StrategicIndicator> & {
          type?: unknown
          indicatorType?: unknown
          indicatorType1?: unknown
          isQualitative?: unknown
        })
      | null
  ): '定性' | '定量' {
    if (!indicator) {
      return '定量'
    }

    return (
      normalizeIndicatorTypeLabel(indicator.type1) ||
      normalizeIndicatorTypeLabel(indicator.indicatorType1) ||
      normalizeIndicatorTypeLabel(indicator.indicatorType) ||
      normalizeIndicatorTypeLabel(indicator.type) ||
      (indicator.isQualitative === true ? '定性' : '') ||
      '定量'
    )
  }

  function isQualitativeIndicator(
    indicator?:
      | (Partial<StrategicIndicator> & {
          type?: unknown
          indicatorType?: unknown
          indicatorType1?: unknown
          isQualitative?: unknown
        })
      | null
  ): boolean {
    return getIndicatorTypeLabel(indicator) === '定性'
  }

  function getPlanIndicatorNumber(indicator: Record<string, unknown>, ...keys: string[]): number {
    for (const key of keys) {
      const value = indicator[key]
      const numericValue = Number(value)
      if (Number.isFinite(numericValue)) {
        return numericValue
      }
    }
    return 0
  }

  function normalizeTaskTypeToCategory(taskType: unknown): '发展性' | '基础性' | '' {
    const normalized = String(taskType || '')
      .trim()
      .toUpperCase()
    if (normalized === 'DEVELOPMENT') {
      return '发展性'
    }
    if (normalized === 'BASIC') {
      return '基础性'
    }
    return ''
  }

  // 判断是否为战略发展部（只能查看，不能编辑）
  const isStrategicDept = computed(() => {
    // 使用视角角色判断
    return props.viewingRole === 'strategic_dept'
  })

  // 判断是否为职能部门（可以编辑子指标）
  const isFunctionalDept = computed(() => {
    return props.viewingRole === 'functional_dept'
  })

  // ============================================================================
  // 登录角色 vs 视角角色（2026-11-05 战略部直发学院指标改造）
  // ----------------------------------------------------------------------------
  // ⚠️ 两套角色不可混用：
  // - 登录角色（authStore.userRole）：账号真实角色，恒定。判断「能不能操作」只用它。
  // - 视角角色（props.viewingRole）：战略部用部门切换器切到职能部门视角时会变成
  //   'functional_dept'。判断「数据属于哪个部门」才用它。
  // 改造前把「视角角色 = 战略部」当只读开关，导致战略部一切换视角就被误锁只读。
  // ============================================================================
  const loginRole = computed(() => authStore.userRole)

  /** 登录角色是战略发展部（真实登录角色，不随视角切换变化） */
  const isStrategicDeptLogin = computed(() => loginRole.value === STRATEGIC_DEPT_ROLE)

  /** 登录角色是职能部门（真实登录角色，不随视角切换变化） */
  const isFunctionalDeptLogin = computed(() => loginRole.value === 'functional_dept')

  /** 本页可参与者：战略部（可操作）+ 职能部门（只读，但保留撤回） */
  const canOperateDistribution = computed(() => canOperateDistributionPage(loginRole.value))

  /** 本页写操作（新增/编辑/删除/导入/复制/发起下发审批）：仅战略部 */
  const canWriteDistribution = computed(() => canWriteDistributionPage(loginRole.value))

  /** 本页撤回权限：战略部 + 职能部门（职能部门历史上发起的在审计划要能撤回） */
  const canWithdrawDistribution = computed(() => canWithdrawDistributionPlan(loginRole.value))

  /**
   * 超级管理员组织「只读查看者」（2026-12-09 用户定案）。
   *
   * 超级管理员组织（orgType=admin 且 orgId !== 35）的账号在本页只读：
   * 新增子指标/导入/复制/下发提交/审批等写入口统一置灰 + tooltip，
   * 避免点击后才被后端 @PreAuthorize 以 403 拒绝。orgId=35（战略发展部）不受影响；
   * 导出/下载/查看审批等读操作保持可点。
   */
  const superadminReadOnly = computed(() =>
    isSuperadminReadOnlyViewer(authStore.user?.orgType, authStore.user?.orgId)
  )
  /** 写按钮置灰提示（非超管只读时为空串，便于直接绑 :title） */
  const superadminReadOnlyTip = computed(() =>
    superadminReadOnly.value ? SUPERADMIN_READONLY_TIP : ''
  )
  /** 超管只读兜底守卫：拦截直调 handler 的写路径，弹提示后返回 true */
  const blockSuperadminWrite = (): boolean => {
    if (!superadminReadOnly.value) {
      return false
    }
    ElMessage.warning(SUPERADMIN_READONLY_TIP)
    return true
  }

  /**
   * 下发方（归属部门）口径：战略部登录时恒为「战略发展部」——
   * 改造后学院指标由战略发展部下发，视角部门只用于浏览他部门历史数据，
   * 不再决定新建指标的归属。职能部门登录时沿用原口径（当前视角部门）。
   */
  const dispatchOwnerDept = computed(() => {
    if (isStrategicDeptLogin.value) {
      return orgStore.getStrategicDeptName()
    }
    return currentDept.value
  })

  /** 战略发展部名称（归属解析用：识别「战略部自有行」，与战略任务页同源 orgStore 口径） */
  const strategicDeptName = computed(() => orgStore.getStrategicDeptName())

  /**
   * 部门切换器视角（2026-12-14 切换器口径统一）。
   *
   * 战略部登录 + 顶部切换器切到某个职能部门（视角部门 ≠ 战略发展部）时，本页**所有**
   * 与「部门」相关的取值都必须按「视角部门」收口，否则同一页面内三处数据互相矛盾：
   * - 表格行集：按归口 == 视角部门 收口（2026-12-10 上游已修，groupDispatchCollegeChildIndicators）；
   * - 「该学院计划」锚定：ownerOrgId 必须取视角部门的 orgId，否则锚到别的归口线的计划；
   * - 「自评进度 / 上报资料」：依赖锚定计划的 planId 取报告摘要，锚错线 → 两列整列「—」；
   * - 「基础性权重合计」：行集必须含归口维度，否则同一学院所有归口线权重相加（500/100）。
   *
   * 判定与 groupDispatchCollegeChildIndicators 内 strategicViewingOtherDept 同源，
   * 收敛到 lib/distributeRowOwnership.ts 的 isDepartmentSwitcherView（单一事实源）。
   */
  const switcherView = computed(() =>
    isDepartmentSwitcherView({
      loginRole: loginRole.value,
      currentDept: currentDept.value,
      strategicDeptName: strategicDeptName.value,
      normalizeDepartmentName
    })
  )

  const dispatchOwnerOrgId = computed(() => {
    if (isStrategicDeptLogin.value) {
      const strategicOrgId = Number(orgStore.strategicDept?.id ?? NaN)
      return Number.isFinite(strategicOrgId) && strategicOrgId > 0 ? strategicOrgId : null
    }
    return getOrgIdByDeptName(currentDept.value) ?? null
  })

  // 下发审批流程码：按「登录角色」判定，不按视角角色。
  //
  // 2026-11-10：学院指标下发（FUNC_TO_COLLEGE，created_by=战略发展部）改用专用流程
  // PLAN_DISPATCH_COLLEGE「Plan下发审批（二级学院）」（三步：填报人提交 → 战略发展部
  // 负责人 → 分管校领导终审，席位全部在战略部 org35）。后端提交校验只认新码，
  // 旧码提交会被 400 拒绝。职能部门下发（STRAT_TO_FUNC）继续走 PLAN_DISPATCH_STRATEGY。
  // 若这里按视角角色判定，战略部用部门切换器切到职能部门视角后会拿到已停用的
  // PLAN_DISPATCH_FUNCDEPT → 发起下发必然失败（2026-11-05 起按登录角色的定案沿用）。
  // 职能部门登录时仍取 FUNCDEPT：用于识别其历史在审实例的流程（只读/撤回场景）。
  const currentDispatchWorkflowCode = computed(() => {
    return resolveDispatchSubmitWorkflowCode(loginRole.value)
  })

  // 只读模式：只认历史快照模式。
  // ⚠️ 改造前这里是 `timeContext.isReadOnly || isStrategicDept.value`——把「视角角色=战略部」
  // 当成了只读开关，战略部切到职能部门视角后会被误锁成只读（违反「职能部门能力补充给战略部」）。
  const _isReadOnly = computed(() => timeContext.isReadOnly)

  // 获取所有学院（从数据库动态获取）
  const colleges = computed(() => orgStore.getAllCollegeNames())

  // ================== 学院模式 ==================
  // 当前选中的学院
  const selectedCollege = ref<string | null>(null)
  type CurrentCollegePlanReportSummary = Awaited<
    ReturnType<typeof indicatorFillApi.getCurrentMonthPlanReport>
  >
  const currentCollegePlanReportSummary = ref<CurrentCollegePlanReportSummary>(null)
  const latestCollegePlanReportSummary = ref<{ id: number } | null>(null)
  /**
   * 该计划下**有明细**的报告轮次（2026-12-14 修「自评进度」「上报资料」整列「—」）。
   *
   * 背景：planApi 的 currentReport 遵循「可编辑草稿优先」（2026-10-24 填报入口定案，
   * 不可改全局函数）。但下发页是只读展示场景——学院开了个还没填任何明细的草稿时，
   * 该草稿抢占 currentReport → 明细 map 为空 → 上一轮已上报轮次的自评进度/附件
   * 被整片遮蔽 → 两列整列「—」（实测：plan 404455 / 404457 / 404459 均有此现象）。
   *
   * 修法：下发页额外拉一次该计划的报告列表，在**视图层**挑出「有明细」的轮次作为
   * 明细覆盖源；填报页的草稿优先语义完全不受影响。
   */
  const collegeReportsWithDetails = ref<CurrentCollegePlanReportSummary[]>([])
  const pendingCollegePlanUiState = ref<null | 'submitted' | 'withdrawn' | 'approved' | 'rejected'>(
    null
  )
  const isBatchDistributing = ref(false)
  const pageBootstrapPromise = ref<Promise<void> | null>(null)
  const refreshDistributionPromise = ref<Promise<void> | null>(null)
  const copyIndicatorDialogVisible = ref(false)
  const copySourceCollege = ref('')
  const copyClearExisting = ref(false)

  // 搜索关键词
  const searchKeyword = ref('')

  // 指标详情侧边栏
  const detailDrawerVisible = ref(false)
  const currentDetailIndicator = ref<StrategicIndicator | null>(null)
  // P3 上报记录分区
  const reportHistoryOpen = ref<string[]>([])
  const addRowFormRef = ref<HTMLElement | null>(null)
  const lastEditTime = ref(new Date().toLocaleString())

  // 任务审批抽屉状态
  const taskApprovalVisible = ref(false)
  const currentCollegeWorkflowDetail = ref<WorkflowInstanceDetailResponse | null>(null)
  const approvalStatusPopoverLoading = ref(false)

  // 专门用于审批抽屉的指标列表（当前选中学院的所有子指标，只显示归口为当前部门的）
  // 2026-11-13 用户反馈修复：旧过滤按 ownerDept=当前部门——战略部直发改造后学院子指标
  // owner 恒为战略发展部，全被滤空 → 审批详情卡快照匹配失败，降级「指标 #ID / 责任部门
  // -- / 权重 --」。归口口径改为父级核心指标的目标部门（resolveDispatchRowOwningDept，
  // 与本页表格归口可见性同源）；存量 owner=职能部门的行 ownerDept 原样兼容。
  const approvalIndicators = computed(() => {
    if (!selectedCollege.value) {
      return []
    }
    // 归口为当前部门的指标（含当前部门存量下发 + 战略部直发挂本部门归口的）
    return strategicStore.indicators.filter(i => {
      if (i.isStrategic) {
        return false
      }
      const owningDept = resolveDispatchRowOwningDept({
        row: i,
        indicators: strategicStore.indicators,
        strategicDeptName: '战略发展部',
        normalizeDepartmentName
      })
      if (!isSameDepartment(owningDept, currentDept.value)) {
        return false
      }
      return matchesDepartment(i.responsibleDept, selectedCollege.value!)
    }) as StrategicIndicator[]
  })

  // 待审批数量（用于按钮显示）- 基于 progressApprovalStatus === 'PENDING'
  // 注意：这是进度审批状态（progress approval），不是指标定义审核状态（lifecycle status）
  const pendingApprovalCount = computed(() => {
    const reportWorkflowStatus = String(
      currentCollegePlanReportSummary.value?.workflowStatus ||
        currentCollegePlanReportSummary.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()

    if (currentCollegePlanReportSummary.value?.id) {
      return ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(reportWorkflowStatus) ? 1 : 0
    }

    if (!selectedCollege.value) {
      return 0
    }

    return 0
  })

  const currentDepartmentPlan = computed<Plan | null>(() => {
    const departmentName = normalizeDepartmentName(currentDept.value)
    if (!departmentName) {
      return null
    }

    const departmentId = getOrgIdByDeptName(departmentName)

    return (
      planStore.plans.find(plan => {
        const planAny = plan as Plan & {
          targetOrgId?: number | string
          targetOrgName?: string
          orgId?: number | string
          orgName?: string
          year?: number | string
          cycleId?: number | string
        }
        const planYear = resolvePlanYear(planAny)
        const targetOrgId = Number(planAny.targetOrgId ?? planAny.org_id ?? planAny.orgId ?? NaN)
        const targetOrgName = normalizeDepartmentName(
          planAny.targetOrgName || planAny.orgName || ''
        )
        const matchesOrgId =
          departmentId != null && Number.isFinite(targetOrgId) && targetOrgId === departmentId
        const matchesOrgName = targetOrgName === departmentName

        return planYear === timeContext.currentYear && (matchesOrgId || matchesOrgName)
      }) || null
    )
  })

  const currentSelectedCollegePlan = computed<Plan | null>(() => {
    const collegeName = normalizeDepartmentName(selectedCollege.value)
    if (!collegeName) {
      return null
    }

    const collegeOrgId = getOrgIdByDeptName(collegeName)
    // 2026-11-05（codex P2-3）：学院下发计划的「创建方」是**下发方**，不是当前视角部门。
    // 改造前下发方=职能部门，用 currentDepartmentOrgId（视角部门）比对恰好正确；
    // 改造后下发方=战略部，若仍用视角部门比对，战略部切到职能部门/学院视角时会
    // 选中遗留的职能部门计划、或一条都选不中 → 编辑能进行但提交用错 plan ID。
    // 故：战略部登录用 dispatchOwnerOrgId（=战略部），职能部门登录保持原口径（零变化）。
    //
    // 2026-12-14（切换器口径统一）：战略部登录 + 切换器切到某职能部门视角时，
    // 上面的「战略部恒用 dispatchOwnerOrgId」会把锚定打到 legacy 桶
    // （created_by_org_id === 35 && 有存活指标）——该条件**不含归口维度**，
    // 同一学院的 5 条归口线全部命中，再按 id 倒序取一条 → 锚到的是**别的归口线**的计划。
    // 后果链：报告摘要按锚错线的 planId 取 → indicatorDetails 的指标 id 与本页行对不上
    // → 「自评进度」「上报资料」两列整列「—」。
    // 修法：切换器视角下改用**视角部门**的 orgId 作锚定方（与该部门账号直登同口径）：
    // 归口桶 functional_org_id === 视角部门 → 命中本归口线；legacy 桶同理。
    // 总览（视角=战略发展部）与职能部门登录两种既有模式零变化。
    const currentOrgId =
      isStrategicDeptLogin.value && !switcherView.value
        ? dispatchOwnerOrgId.value
        : currentDepartmentOrgId.value

    // 2026-11-13（归口锚定修正）：锚定口径收口到 lib/collegeFunctionalPlanAnchor.ts——
    // 归口计划（functional_org_id=本部门）优先；回退 legacy（created_by_org_id=本部门）
    // 且必须有存活指标（legacy 空壳 DRAFT 不参与状态展示）。改造后 FUNC_TO_COLLEGE
    // 计划 created_by 恒为战略部（35）、归口部门在 functional_org_id，旧
    // 「createdByOrgId===本部门」口径会让教务处登录锚到 legacy 空壳草稿（404456 等）
    // → 头部「草稿 / 权重 0」，真正已下发的归口计划（705488）反而锚不到。
    // 同层级多份计划时优先取已下发（有审批链），其次按 id 倒序取最新（lib 内同款排序）。
    return (
      (selectCollegeFunctionalPlan(planStore.plans as AnchorPlanLike[], {
        collegeOrgId: collegeOrgId ?? null,
        collegeName,
        ownerOrgId: currentOrgId,
        currentYear: timeContext.currentYear,
        resolvePlanYear: planAny => resolvePlanYear(planAny),
        normalizeOrgName: normalizeDepartmentName
      }) as Plan | null) || null
    )
  })

  const currentDepartmentPlanDetails = ref<Plan | null>(null)
  const currentSelectedCollegePlanDetails = ref<Plan | null>(null)
  const currentPlanTaskTypeMap = ref<Record<string, string>>({})

  const resolveCurrentCycleId = (): number | undefined => {
    const selectedPlan = currentSelectedCollegePlan.value as
      | (Plan & { cycleId?: number | string; cycle_id?: number | string })
      | null
    const selectedPlanDetails = currentSelectedCollegePlanDetails.value as
      | (Plan & { cycleId?: number | string; cycle_id?: number | string })
      | null
    const departmentPlan = currentDepartmentPlan.value as
      | (Plan & { cycleId?: number | string; cycle_id?: number | string })
      | null
    const departmentPlanDetails = currentDepartmentPlanDetails.value as
      | (Plan & { cycleId?: number | string; cycle_id?: number | string })
      | null

    const directCycleId =
      selectedPlanDetails?.cycleId ??
      selectedPlanDetails?.cycle_id ??
      selectedPlan?.cycleId ??
      selectedPlan?.cycle_id ??
      departmentPlanDetails?.cycleId ??
      departmentPlanDetails?.cycle_id ??
      departmentPlan?.cycleId ??
      departmentPlan?.cycle_id
    const numericDirectCycleId = Number(directCycleId)
    if (Number.isFinite(numericDirectCycleId) && numericDirectCycleId > 0) {
      return numericDirectCycleId
    }

    const cycle = timeContext.cycles.find(item => Number(item.year) === timeContext.currentYear) as
      | { cycleId?: number | string; id?: number | string }
      | undefined
    const numericCycleId = Number(cycle?.cycleId ?? cycle?.id)
    return Number.isFinite(numericCycleId) && numericCycleId > 0 ? numericCycleId : undefined
  }

  const getApiErrorMessage = (error: unknown, fallback: string): string => {
    const candidates = [
      (error as { details?: { message?: unknown } } | null)?.details?.message,
      (error as { response?: { data?: { message?: unknown } } } | null)?.response?.data?.message,
      (error as { message?: unknown } | null)?.message
    ]

    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim()
        if (trimmed && trimmed !== '[object Object]') {
          return trimmed
        }
      }
    }

    return fallback
  }

  const matchesCurrentDepartmentPlanContext = (plan: Plan | null | undefined): plan is Plan => {
    if (!plan) {
      return false
    }

    const departmentName = normalizeDepartmentName(currentDept.value)
    if (!departmentName) {
      return false
    }

    const departmentId = getOrgIdByDeptName(departmentName)
    const planAny = plan as Plan & {
      targetOrgId?: number | string
      targetOrgName?: string
      orgId?: number | string
      orgName?: string
    }
    const planYear = resolvePlanYear(planAny)
    const targetOrgId = Number(planAny.targetOrgId ?? planAny.org_id ?? planAny.orgId ?? NaN)
    const targetOrgName = normalizeDepartmentName(planAny.targetOrgName || planAny.orgName || '')
    const matchesOrgId =
      departmentId != null && Number.isFinite(targetOrgId) && targetOrgId === departmentId
    const matchesOrgName = targetOrgName === departmentName

    return planYear === timeContext.currentYear && (matchesOrgId || matchesOrgName)
  }

  const matchesCurrentSelectedCollegePlanContext = (
    plan: Plan | null | undefined
  ): plan is Plan => {
    if (!plan) {
      return false
    }

    const collegeName = normalizeDepartmentName(selectedCollege.value)
    if (!collegeName) {
      return false
    }

    // 2026-11-13（归口锚定修正）：与 currentSelectedCollegePlan 同口径
    // （lib/collegeFunctionalPlanAnchor.matchesCollegePlanAnchor）——
    // 归口计划（functional_org_id=本部门）或「有存活指标的 legacy 计划」
    // （created_by_org_id=本部门）命中即视为当前上下文；空壳不参与。
    // 2026-12-14（切换器口径统一）：ownerOrgId 与 currentSelectedCollegePlan 的
    // 锚定方保持同一口径（战略部总览 = 战略部；切换器视角 / 职能部门登录 = 视角部门），
    // 否则守卫会与锚定互相打架（锚到的计划被判「不属于当前上下文」→ 详情反复重载）。
    return matchesCollegePlanAnchor(plan as AnchorPlanLike, {
      collegeOrgId: getOrgIdByDeptName(collegeName) ?? null,
      collegeName,
      ownerOrgId:
        isStrategicDeptLogin.value && !switcherView.value
          ? dispatchOwnerOrgId.value
          : currentDepartmentOrgId.value,
      currentYear: timeContext.currentYear,
      resolvePlanYear: planAny => resolvePlanYear(planAny),
      normalizeOrgName: normalizeDepartmentName
    })
  }

  const buildTaskTypeMap = (tasks: Array<Record<string, unknown>>): Record<string, string> => {
    const map: Record<string, string> = {}
    tasks.forEach(task => {
      const taskId = String(
        (task as { taskId?: string | number; id?: string | number }).taskId ?? ''
      ).trim()
      const fallbackTaskId = String((task as { id?: string | number }).id ?? '').trim()
      const taskType = String((task as { taskType?: string }).taskType || '').trim()
      const key = taskId || fallbackTaskId
      if (key && taskType) {
        map[key] = taskType
      }
    })
    return map
  }

  const loadCurrentDepartmentPlanTaskTypeMap = async (planId: number | string | undefined) => {
    const normalizedPlanId = Number(planId ?? NaN)
    if (!Number.isFinite(normalizedPlanId) || normalizedPlanId <= 0) {
      currentPlanTaskTypeMap.value = {}
      return
    }

    try {
      const response = await strategicApi.getTasksByPlanId(normalizedPlanId)
      if (!response?.success || !Array.isArray(response.data)) {
        currentPlanTaskTypeMap.value = {}
        return
      }
      currentPlanTaskTypeMap.value = buildTaskTypeMap(
        response.data as Array<Record<string, unknown>>
      )
    } catch (error) {
      currentPlanTaskTypeMap.value = {}
      logger.warn('[IndicatorDistributeView] 加载当前计划任务类型映射失败:', error)
    }
  }

  const normalizedCurrentDepartmentPlanStatus = computed(() => {
    const stableDepartmentPlanDetails = matchesCurrentDepartmentPlanContext(
      currentDepartmentPlanDetails.value
    )
      ? currentDepartmentPlanDetails.value
      : null

    return normalizePlanStatus(
      stableDepartmentPlanDetails?.status || currentDepartmentPlan.value?.status || null
    )
  })

  const normalizedSelectedCollegePlanStatus = computed(() => {
    const stableSelectedCollegePlanDetails = matchesCurrentSelectedCollegePlanContext(
      currentSelectedCollegePlanDetails.value
    )
      ? currentSelectedCollegePlanDetails.value
      : null

    return normalizePlanStatus(
      stableSelectedCollegePlanDetails?.status || currentSelectedCollegePlan.value?.status || null
    )
  })

  const currentActiveCollegePlan = computed<Plan | null>(() => {
    const stableSelectedCollegePlanDetails = matchesCurrentSelectedCollegePlanContext(
      currentSelectedCollegePlanDetails.value
    )
      ? currentSelectedCollegePlanDetails.value
      : null

    return stableSelectedCollegePlanDetails || currentSelectedCollegePlan.value || null
  })

  const normalizedCurrentActiveCollegeWorkflowStatus = computed(() => {
    const reportWorkflowStatus = String(
      currentCollegePlanReportSummary.value?.workflowStatus ||
        currentCollegePlanReportSummary.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()

    if (reportWorkflowStatus) {
      return reportWorkflowStatus
    }

    return String(currentActiveCollegePlan.value?.workflowStatus || '')
      .trim()
      .toUpperCase()
  })

  const currentCollegePlanReportUiStatus = computed(() => {
    const reportBusinessStatus = String(currentCollegePlanReportSummary.value?.status || '')
      .trim()
      .toUpperCase()
    const reportWorkflowStatus = String(currentCollegePlanReportSummary.value?.workflowStatus || '')
      .trim()
      .toUpperCase()

    if (
      pendingCollegePlanUiState.value === 'submitted' &&
      (!reportWorkflowStatus || ['DRAFT', 'WITHDRAWN', 'CANCELLED'].includes(reportWorkflowStatus))
    ) {
      return 'SUBMITTED'
    }

    if (
      pendingCollegePlanUiState.value === 'withdrawn' &&
      (!reportWorkflowStatus ||
        ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(reportWorkflowStatus))
    ) {
      return 'DRAFT'
    }

    if (
      pendingCollegePlanUiState.value === 'approved' &&
      ['DRAFT', 'PENDING', 'IN_REVIEW', 'SUBMITTED', ''].includes(reportWorkflowStatus)
    ) {
      return 'APPROVED'
    }

    if (
      pendingCollegePlanUiState.value === 'rejected' &&
      ['DRAFT', 'PENDING', 'IN_REVIEW', 'SUBMITTED', ''].includes(reportWorkflowStatus)
    ) {
      return 'REJECTED'
    }

    if (reportBusinessStatus === 'DRAFT') {
      return 'DRAFT'
    }

    if (reportWorkflowStatus) {
      return reportWorkflowStatus
    }

    return reportBusinessStatus
  })

  const selectedCollegePlanUiStatus = computed(() => {
    const reportWorkflowStatus = currentCollegePlanReportUiStatus.value

    if (['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(reportWorkflowStatus)) {
      return reportWorkflowStatus
    }

    // 2026-10-27 用户反馈：已下发是稳定终态。学院上报 summary 在学院未填报时恒为
    // DRAFT，不能把职能部门视角拉回草稿态——否则「新增指标 / 发起下发审批」
    // 在计划已下发后仍然显示（status tag 显示「已下发」、按钮却是草稿态的错位）。
    const planStatus = normalizedSelectedCollegePlanStatus.value

    if (reportWorkflowStatus === 'DRAFT' && planStatus !== 'DISTRIBUTED') {
      return 'DRAFT'
    }

    if (['DRAFT', 'RETURNED', 'DISTRIBUTED'].includes(planStatus)) {
      return planStatus
    }

    const workflowStatus = normalizedCurrentActiveCollegeWorkflowStatus.value
    if (['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(workflowStatus)) {
      return workflowStatus
    }

    return planStatus || workflowStatus
  })

  const currentCollegePlanActionState = computed<
    'draft' | 'pending_withdrawable' | 'pending_locked' | 'distributed'
  >(() => {
    const uiStatus = selectedCollegePlanUiStatus.value

    if (['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(uiStatus)) {
      return canWithdrawCurrentCollegePlan.value ? 'pending_withdrawable' : 'pending_locked'
    }

    if (uiStatus === 'DISTRIBUTED') {
      return 'distributed'
    }

    return 'draft'
  })

  const canEditCurrentCollegePlan = computed(() => {
    return currentCollegePlanActionState.value === 'draft'
  })

  const canWithdrawCurrentCollegePlan = computed(() => {
    if (currentCollegePlanReportUiStatus.value === 'DRAFT') {
      return false
    }

    const canWithdraw =
      currentCollegePlanReportSummary.value?.canWithdraw ??
      currentActiveCollegePlan.value?.canWithdraw

    // 2026-11-05（codex P1-2）：撤回是「撤销自己刚提交的下发」，
    // 战略发展部账号未必持有 ROLE_REPORTER（填报人角色）——若此处仍强制该角色，
    // 战略部提交下发后计划进入 pending_locked，撤回按钮消失，即便后端返回
    // canWithdraw=true 也无法撤回，审批卡死只能等他人处理。
    // 口径：登录角色是战略发展部时放行（该页对战略部本就可操作）；
    // 职能部门仍按原口径要求 ROLE_REPORTER（行为零变化）。
    const canWithdrawByRole = canWithdrawDispatchPlan({
      loginRole: loginRole.value,
      isReporter: isCurrentUserReporter.value
    })

    return (
      ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(selectedCollegePlanUiStatus.value) &&
      canWithdrawByRole &&
      Boolean(canWithdraw)
    )
  })

  // 是否可以编辑子指标（改造后：战略部可编辑；职能部门在本页只读；审批中锁定）
  const canEditChild = computed(() => {
    if (!canWriteDistribution.value) {
      return false
    }
    if (timeContext.isReadOnly) {
      return false
    }
    if (!canEditCurrentCollegePlan.value) {
      return false
    }
    // 战略部：以战略发展部身份直接下发，不受「本部门填报人」限制；
    // 职能部门：沿用原口径（本部门组织下的填报人才可编辑）。
    if (isStrategicDeptLogin.value) {
      return true
    }
    return canCurrentUserSubmitCurrentDepartmentDistribution.value
  })

  const retainedRouteApprovalEntityType = ref<'PLAN' | 'PLAN_REPORT' | undefined>(undefined)
  const retainedRouteApprovalEntityId = ref<string | undefined>(undefined)
  const retainedRouteApprovalDepartment = ref<string | undefined>(undefined)
  // 2026-10-24（铃铛跳转修复）：autopen 清参数前直读 route 的下发方向字段，
  // 上报审批（PLAN_REPORT）落地时据此选中提交方学院
  const retainedRouteApprovalSourceOrg = ref<string | undefined>(undefined)
  const retainedRouteApprovalTargetOrg = ref<string | undefined>(undefined)

  const effectiveRouteApprovalEntityType = computed<'PLAN' | 'PLAN_REPORT' | undefined>(() => {
    return routeApprovalEntityType.value || retainedRouteApprovalEntityType.value
  })

  const effectiveRouteApprovalEntityId = computed<string | undefined>(() => {
    return routeApprovalEntityId.value || retainedRouteApprovalEntityId.value
  })

  const effectiveRouteApprovalDepartment = computed<string | undefined>(() => {
    return routeApprovalDepartment.value || retainedRouteApprovalDepartment.value
  })

  const routeApprovalPlan = computed<Plan | null>(() => {
    if (effectiveRouteApprovalEntityType.value === 'PLAN_REPORT') {
      return null
    }

    const routePlanId = Number(effectiveRouteApprovalEntityId.value ?? NaN)
    if (!Number.isFinite(routePlanId) || routePlanId <= 0) {
      return null
    }

    const candidatePlans = [
      currentDepartmentPlanDetails.value,
      currentDepartmentPlan.value,
      currentSelectedCollegePlanDetails.value,
      currentSelectedCollegePlan.value,
      planStore.getPlanById(routePlanId) || null
    ]

    return (
      candidatePlans.find(plan => Number(plan?.id ?? NaN) === routePlanId) ||
      planStore.getPlanById(routePlanId) ||
      null
    )
  })

  const approvalDrawerPlan = computed<Plan | null>(() => {
    return (
      routeApprovalPlan.value ||
      currentActiveCollegePlan.value ||
      currentDepartmentPlanDetails.value ||
      currentDepartmentPlan.value ||
      null
    )
  })

  const hasActiveCollegePlanWorkflow = computed(() => {
    const workflowStatus = String(currentActiveCollegePlan.value?.workflowStatus || '')
      .trim()
      .toUpperCase()
    const currentTaskId = Number(currentActiveCollegePlan.value?.currentTaskId ?? NaN)
    const currentStepName = String(currentActiveCollegePlan.value?.currentStepName || '').trim()

    return (
      ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(workflowStatus) ||
      (Number.isFinite(currentTaskId) && currentTaskId > 0) ||
      Boolean(currentStepName)
    )
  })

  const hasPlanReportWorkflowContext = (
    summary:
      | {
          id?: number | string
          status?: string | null
          workflowStatus?: string | null
          workflowInstanceId?: number | string | null
          currentTaskId?: number | string | null
          currentStepName?: string | null
        }
      | null
      | undefined
  ) => {
    if (!summary?.id) {
      return false
    }

    const workflowStatus = String(summary.workflowStatus || summary.status || '')
      .trim()
      .toUpperCase()
    const workflowInstanceId = Number(summary.workflowInstanceId ?? NaN)
    const currentTaskId = Number(summary.currentTaskId ?? NaN)
    const currentStepName = String(summary.currentStepName || '').trim()

    return (
      (workflowStatus !== '' &&
        workflowStatus !== 'DRAFT' &&
        workflowStatus !== 'WITHDRAWN' &&
        workflowStatus !== 'CANCELLED') ||
      (Number.isFinite(workflowInstanceId) && workflowInstanceId > 0) ||
      (Number.isFinite(currentTaskId) && currentTaskId > 0) ||
      Boolean(currentStepName)
    )
  }

  const approvalWorkflowReportSummary = computed(() => {
    if (hasActiveCollegePlanWorkflow.value) {
      return null
    }

    if (hasPlanReportWorkflowContext(currentCollegePlanReportSummary.value)) {
      return currentCollegePlanReportSummary.value
    }

    if (hasPlanReportWorkflowContext(latestCollegePlanReportSummary.value)) {
      return latestCollegePlanReportSummary.value
    }

    return latestCollegePlanReportSummary.value
  })

  const currentApprovalWorkflowCode = computed<string | string[]>(() => {
    // 下发链期望码：按登录角色取（战略部 = 学院下发新码 + 存量借道码；职能部门 = FUNCDEPT
    // 历史识别码，零变化）。战略部集合里的存量借道码 PLAN_DISPATCH_STRATEGY 保证
    // 切换上线时仍以旧码在审的学院下发实例不被误滤（抽屉空白 / 撤回不可达）。
    const dispatchChainCodes = collegeDispatchExpectedWorkflowCodes(loginRole.value)

    if (
      approvalWorkflowReportSummary.value?.id ||
      hasPlanReportWorkflowContext(latestCollegePlanReportSummary.value)
    ) {
      return ['PLAN_APPROVAL_COLLEGE', ...dispatchChainCodes]
    }

    // 2026-10-24（铃铛跳转修复）：上报深链打开时报告摘要尚未加载，
    // 退化为只剩下发链会把 my-tasks 里的 PLAN_APPROVAL_COLLEGE 待办过滤掉
    // （抽屉「计划审批」页签空白）。上报实体深链恒带上学院上报链。
    if (
      effectiveRouteApprovalEntityType.value === 'PLAN_REPORT' ||
      String(props.workflowEntityType || '')
        .trim()
        .toUpperCase() === 'PLAN_REPORT'
    ) {
      return ['PLAN_APPROVAL_COLLEGE', ...dispatchChainCodes]
    }

    return dispatchChainCodes
  })

  const normalizeWorkflowStepName = (value?: string | null) => {
    return String(value || '')
      .replace(/\s+/g, '')
      .trim()
  }

  const normalizePreviewCandidateDisplayName = (
    candidate: WorkflowDefinitionPreviewResponse['steps'][number]['candidateApprovers'][number]
  ) => {
    return candidate.realName || candidate.username || `用户${candidate.userId}`
  }

  const {
    routeApprovalEntityType,
    routeApprovalEntityId,
    routeApprovalDepartment,
    routeApprovalSourceOrg,
    routeApprovalTargetOrg,
    shouldAutoOpenApprovalFromRoute
  } = useApprovalRouteAutopen({
    supportedEntityTypes: ['PLAN', 'PLAN_REPORT', 'INDICATOR'] as const,
    onAutoOpen: () => Promise.resolve().then(() => handleOpenApproval()),
    onClearFailure: error => {
      logger.warn('[IndicatorDistributeView] 清理审批自动打开参数失败:', error)
    }
  })

  // 2026-10-24（TDZ 修复）：必须在 autopen 解构之后声明——getter 引用了上面的
  // routeApprovalSourceOrg / routeApprovalTargetOrg；放在文件更早处会因
  // const 暂时性死区在首次求值时抛 ReferenceError（线上实测踩坑）。
  const notificationSourceOrgName = computed<string | undefined>(() => routeApprovalSourceOrg.value)
  const notificationTargetOrgName = computed<string | undefined>(() => routeApprovalTargetOrg.value)

  const currentApprovalEntityType = computed<'PLAN' | 'PLAN_REPORT'>(() => {
    if (effectiveRouteApprovalEntityType.value) {
      return effectiveRouteApprovalEntityType.value
    }
    if (hasActiveCollegePlanWorkflow.value) {
      return 'PLAN'
    }
    if (approvalWorkflowReportSummary.value?.id) {
      return 'PLAN_REPORT'
    }
    return currentActiveCollegePlan.value?.id ? 'PLAN' : 'PLAN_REPORT'
  })

  const currentApprovalEntityId = computed<number | string | undefined>(() => {
    if (effectiveRouteApprovalEntityId.value) {
      return effectiveRouteApprovalEntityId.value
    }
    if (hasActiveCollegePlanWorkflow.value) {
      return currentActiveCollegePlan.value?.id
    }
    if (approvalWorkflowReportSummary.value?.id) {
      return approvalWorkflowReportSummary.value.id
    }

    return currentActiveCollegePlan.value?.id || latestCollegePlanReportSummary.value?.id
  })

  const secondaryApprovalEntityType = computed<'PLAN' | 'PLAN_REPORT' | undefined>(() => {
    if (currentApprovalEntityType.value === 'PLAN_REPORT') {
      return 'PLAN'
    }

    return latestCollegePlanReportSummary.value?.id ? 'PLAN_REPORT' : undefined
  })

  const secondaryApprovalEntityId = computed<number | string | undefined>(() => {
    if (currentApprovalEntityType.value === 'PLAN_REPORT') {
      return currentActiveCollegePlan.value?.id
    }

    if (currentApprovalEntityType.value === 'PLAN') {
      return latestCollegePlanReportSummary.value?.id
    }

    return latestCollegePlanReportSummary.value?.id
  })

  const currentApprovalType = computed<'distribution' | 'submission'>(() => {
    return currentApprovalEntityType.value === 'PLAN_REPORT' ? 'submission' : 'distribution'
  })

  const usePlanReportFlow = computed(() => currentApprovalType.value === 'submission')

  // 2026-10-24 用户定案：审批入口/chip 不能只看当前选中学院计划的流程——
  // 当前用户名下存在待办审批（如本部门上报审批停在「职能部门审批人审批」）时，
  // 红点、黄色按钮与审批状态 chip 都要点亮，与审批中心待办一致。
  const myPendingApprovalTasks = ref<
    Array<{
      taskId: string
      currentStepName?: string
      entityType?: string
      entityId?: number | string
    }>
  >([])
  const loadMyPendingApprovalTasks = async () => {
    try {
      const response = await getMyPendingTasks(1)
      const items = response.success && response.data ? response.data.items : []
      myPendingApprovalTasks.value = (items || []).filter(task =>
        ['PENDING', 'RUNNING'].includes(
          String(task.status || '')
            .trim()
            .toUpperCase()
        )
      )
    } catch (error) {
      // 2026-10-29 用户定案：刷新失败保留上一次的待办列表，不把已显示的条目清空
      logger.warn('[IndicatorDistributeView] 加载我的待办审批失败:', error)
    }
  }
  const hasMyPendingApprovalTasks = computed(() => myPendingApprovalTasks.value.length > 0)

  // 2026-10-31（P-11 状态串味守卫）：currentCollegeWorkflowDetail 可能短暂残留
  // 上一学院的实例（切学院后 preload 完成前），状态兜底链不得采用与当前选中学院
  // 不符的实例状态。判定口径与既有 currentSelectedCollegePlan 同款——实例的
  // targetOrg（下发链收件学院）或 sourceOrg（上报链提交学院）命中当前选中学院
  // （orgId 或 orgName 任一匹配）即采信；未选中学院时维持原行为。
  const isCurrentCollegeWorkflowDetailMatched = computed(() => {
    const detail = currentCollegeWorkflowDetail.value
    if (!detail) {
      return false
    }

    const collegeName = normalizeDepartmentName(selectedCollege.value)
    if (!collegeName) {
      return true
    }

    const detailTargetOrgName = normalizeDepartmentName(detail.targetOrgName)
    const detailSourceOrgName = normalizeDepartmentName(detail.sourceOrgName)
    if (detailTargetOrgName === collegeName || detailSourceOrgName === collegeName) {
      return true
    }

    const collegeOrgId = getOrgIdByDeptName(collegeName)
    if (collegeOrgId == null) {
      return false
    }
    const detailTargetOrgId = Number(detail.targetOrgId ?? NaN)
    const detailSourceOrgId = Number(detail.sourceOrgId ?? NaN)
    return (
      (Number.isFinite(detailTargetOrgId) && detailTargetOrgId === collegeOrgId) ||
      (Number.isFinite(detailSourceOrgId) && detailSourceOrgId === collegeOrgId)
    )
  })

  // 2026-10-31 定稿（审批状态接上报链）：上报摘要状态提到下发链详情之前——
  // 上报链有自己独立的生命周期（SUBMITTED/WITHDRAWN），不能被学院计划
  // 下发链的实例状态（已完成/在审）遮住。
  const currentApprovalWorkflowStatus = computed(() => {
    return String(
      currentCollegePlanReportSummary.value?.workflowStatus ||
        currentCollegePlanReportSummary.value?.status ||
        // 2026-10-31（P-11）：detail 归属学院与当前选中学院不符时不采用，防状态串味
        (isCurrentCollegeWorkflowDetailMatched.value
          ? currentCollegeWorkflowDetail.value?.status
          : '') ||
        currentActiveCollegePlan.value?.workflowStatus ||
        selectedCollegePlanUiStatus.value ||
        ''
    )
      .trim()
      .toUpperCase()
  })

  // 2026-10-31 定稿：当前审批状态是否来自上报链——
  // 用于「上报审批中 · 节点名」「上报已撤回（待重新上报）」口径（与任务页 meta 同口径）。
  // 仅认上报链的活状态；DRAFT/APPROVED 等不抢占下发链语境。
  const currentApprovalStatusFromReportChain = computed(() => {
    const reportStatus = String(
      currentCollegePlanReportSummary.value?.workflowStatus ||
        currentCollegePlanReportSummary.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()
    return ['SUBMITTED', 'IN_REVIEW', 'PENDING', 'WITHDRAWN'].includes(reportStatus)
  })

  const currentApprovalStepName = computed(() => {
    return String(
      currentCollegeWorkflowDetail.value?.currentStepName ||
        currentActiveCollegePlan.value?.currentStepName ||
        currentCollegePlanReportSummary.value?.currentStepName ||
        ''
    ).trim()
  })

  const currentApprovalApproverName = computed(() => {
    return String(
      currentCollegeWorkflowDetail.value?.currentApproverName ||
        currentActiveCollegePlan.value?.currentApproverName ||
        currentCollegePlanReportSummary.value?.currentApproverName ||
        ''
    ).trim()
  })

  const currentApprovalFlowName = computed(() => {
    return String(
      currentCollegeWorkflowDetail.value?.flowName ||
        currentCollegeWorkflowDetail.value?.definitionName ||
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
    const currentTaskId = Number(
      currentCollegeWorkflowDetail.value?.currentTaskId ??
        currentCollegePlanReportSummary.value?.currentTaskId ??
        currentActiveCollegePlan.value?.currentTaskId ??
        NaN
    )
    const currentTask = Array.isArray(currentCollegeWorkflowDetail.value?.tasks)
      ? currentCollegeWorkflowDetail.value.tasks.find(
          task => Number(task.taskId ?? NaN) === currentTaskId
        )
      : null
    const orgId =
      Number(currentTask?.approverOrgId ?? NaN) > 0 ? Number(currentTask?.approverOrgId) : null

    const stepName = String(
      currentCollegeWorkflowDetail.value?.currentStepName ||
        currentCollegePlanReportSummary.value?.currentStepName ||
        currentActiveCollegePlan.value?.currentStepName ||
        ''
    ).trim()

    const roleCodes = (() => {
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
    })()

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
      logger.warn('[IndicatorDistributeView] 加载页面级审批候选人失败:', {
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
      String(currentCollegeWorkflowDetail.value?.currentTaskId || ''),
      JSON.stringify(currentCollegeWorkflowDetail.value?.tasks || [])
    ],
    () => {
      void loadCurrentApprovalRuntimeCandidateNames()
    },
    { immediate: true }
  )

  const approvalFlowStatusMeta = computed(() => {
    // 2026-10-24：名下有待办审批时，chip 优先反映「审批中」，不再显示「已完成审批」
    if (hasMyPendingApprovalTasks.value) {
      // 2026-10-24 用户定案：直接显示当前环节名，不带「审批中 ·」前缀
      const topTask = myPendingApprovalTasks.value[0]
      return {
        label: topTask?.currentStepName?.trim() || '审批中',
        tagType: 'warning' as const,
        description: '有等待你处理的审批事项，点击「查看审批进度」处理。'
      }
    }
    const workflowStatus = currentApprovalWorkflowStatus.value
    const stepName = currentApprovalStepName.value
    const approverName = currentApprovalApproverName.value
    const candidateNames = currentApprovalCandidateNames.value

    if (
      workflowStatus === 'APPROVED' ||
      workflowStatus === 'COMPLETED' ||
      workflowStatus === 'FINISHED' ||
      workflowStatus === 'DISTRIBUTED'
    ) {
      return {
        label: '已完成审批',
        tagType: 'success' as const,
        description: '当前计划审批流程已完成。'
      }
    }

    // 2026-10-31 定稿（与任务页 meta 同口径）：上报链撤回单列——
    // WITHDRAWN 在上报链语境是「上报已撤回，等重新上报」，不是计划链的「已回退」。
    if (workflowStatus === 'WITHDRAWN' && currentApprovalStatusFromReportChain.value) {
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
      ['SUBMITTED', 'IN_REVIEW', 'PENDING'].includes(workflowStatus)
    ) {
      // 2026-10-31 定稿：上报链在途 → 「上报审批中 · 节点名」；
      // 下发链在途保持原「待X审批」口径
      const label =
        currentApprovalStatusFromReportChain.value &&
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

    if (
      approvalWorkflowReportSummary.value?.id ||
      currentActiveCollegePlan.value?.workflowInstanceId
    ) {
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

  const currentUserNormalizedRoleCodes = computed(() => {
    return currentUserRoleCodes.value.map(role => role.trim().toUpperCase()).filter(Boolean)
  })

  const isCurrentUserReporter = computed(() => {
    return currentUserNormalizedRoleCodes.value.includes('ROLE_REPORTER')
  })

  const currentUserOrgId = computed(() => {
    const rawOrgId = Number(authStore.user?.orgId ?? NaN)
    return Number.isFinite(rawOrgId) && rawOrgId > 0 ? rawOrgId : null
  })

  const canCurrentUserSubmitCurrentDepartmentDistribution = computed(() => {
    const currentOrgId = currentDepartmentOrgIdFromTable.value
    if (!currentOrgId || !currentUserOrgId.value || !isCurrentUserReporter.value) {
      return false
    }

    return currentUserOrgId.value === currentOrgId
  })

  /**
   * 2026-11-05：可在本页发起下发的判定（改造后由战略发展部统一发起）。
   *
   * - 战略部登录：以战略发展部身份直接下发，不受「本部门组织下的填报人」限制——
   *   战略部账号通常不带 ROLE_REPORTER，沿用旧判定会被误锁成「不可下发」。
   * - 职能部门登录：沿用原口径（本部门组织下的填报人），行为零变化（本页已是只读）。
   */
  const canSubmitCurrentDepartmentDistribution = computed(() => {
    if (!canWriteDistribution.value) {
      return false
    }
    if (isStrategicDeptLogin.value) {
      return true
    }
    return canCurrentUserSubmitCurrentDepartmentDistribution.value
  })

  const resolveCurrentStepExpectedRoleCodes = () => {
    const stepName = String(currentActiveCollegePlan.value?.currentStepName || '').trim()
    if (!stepName) {
      return []
    }

    // 2026-10-31 修复：补上流程 4（学院上报链）的「学院审核人审批」「分管职能部门
    // 负责人审批」两节点（席位均为审核人）——映射缺失会让角色校验静默跳过，
    // 红点退化为纯组织相等判定（与 /indicators 角标同族缺陷同修）。
    if (
      stepName.includes('学院审核人审批') ||
      stepName.includes('分管职能部门负责人审批') ||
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

  // 2026-10-31 同族顺修（与 /indicators 角标口径对齐，2026-10-30 任务页定案的修法）：
  // 旧口径=「节点角色 + 审批组织与本人组织相等」，流程 4 两节点名不在映射表 → 角色校验
  // 静默跳过 → 组织相等恒真（同组织填报人被误亮红点），且解析不出组织时无条件 return true。
  // 现优先采用 my-tasks 范式：复用本模型既有 myPendingApprovalTasks
  // （GET /workflows/my-tasks，后端只返回 assignee=当前登录人的 PENDING 任务，
  // refreshDistributionData 已维护，不新增请求），按 entityType/entityId 匹配当前选中
  // 学院的链（上报链 PLAN_REPORT→上报单 id；下发链 PLAN→学院计划 id）——
  // 「当前链出现在我的待办」⇔「当前节点轮到本人处理」。链身份识别不了时降级走既有
  // 「角色 + 组织」判定（映射表已补全），且兜底收紧为 false（名下确有待办时
  // hasMyPendingApprovalTasks 仍会点亮红点，不丢信号）。
  const currentApprovalChainInMyTasks = computed<boolean | null>(() => {
    const chainKeys: Array<{ entityType: string; entityId: number }> = []
    const reportSummary = hasPlanReportWorkflowContext(currentCollegePlanReportSummary.value)
      ? currentCollegePlanReportSummary.value
      : latestCollegePlanReportSummary.value
    const reportId = Number(reportSummary?.id ?? NaN)
    if (Number.isFinite(reportId) && reportId > 0) {
      chainKeys.push({ entityType: 'PLAN_REPORT', entityId: reportId })
    }
    const planId = Number(currentActiveCollegePlan.value?.id ?? NaN)
    if (Number.isFinite(planId) && planId > 0) {
      chainKeys.push({ entityType: 'PLAN', entityId: planId })
    }
    if (chainKeys.length === 0) {
      return null
    }
    return myPendingApprovalTasks.value.some(task => {
      const entityType = String(task.entityType || '')
        .trim()
        .toUpperCase()
      const entityId = Number(task.entityId ?? NaN)
      return chainKeys.some(key => key.entityType === entityType && key.entityId === entityId)
    })
  })

  const canCurrentUserApproveCurrentPlan = computed(() => {
    if (!['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(selectedCollegePlanUiStatus.value)) {
      return false
    }

    // 「轮到我」主判定：my-tasks 命中即亮、未命中即灭（链身份可识别时一票定音）
    const chainInMyTasks = currentApprovalChainInMyTasks.value
    if (chainInMyTasks !== null) {
      return chainInMyTasks
    }

    const currentStepName = String(
      currentCollegeWorkflowDetail.value?.currentStepName ||
        currentCollegePlanReportSummary.value?.currentStepName ||
        currentActiveCollegePlan.value?.currentStepName ||
        ''
    ).trim()

    const expectedRoles = (() => {
      if (!currentStepName) {
        return []
      }

      // 2026-10-31 修复：补上流程 4 的「学院审核人审批」「分管职能部门负责人审批」
      // （席位均为审核人），角色校验不再被映射缺失静默跳过
      if (
        currentStepName.includes('学院审核人审批') ||
        currentStepName.includes('分管职能部门负责人审批') ||
        currentStepName.includes('职能部门审批') ||
        currentStepName.includes('职能部门终审') ||
        currentStepName.includes('二级学院审批')
      ) {
        return ['ROLE_APPROVER']
      }

      if (currentStepName.includes('战略发展部')) {
        return ['ROLE_STRATEGY_DEPT_HEAD']
      }

      if (currentStepName.includes('分管校领导') || currentStepName.includes('学院院长')) {
        return ['ROLE_VICE_PRESIDENT']
      }

      return []
    })()
    if (expectedRoles.length > 0) {
      const hasExpectedRole = expectedRoles.some(role => currentUserRoleCodes.value.includes(role))
      if (!hasExpectedRole) {
        return false
      }
    }

    const currentTaskId = Number(
      currentCollegeWorkflowDetail.value?.currentTaskId ??
        currentCollegePlanReportSummary.value?.currentTaskId ??
        currentActiveCollegePlan.value?.currentTaskId ??
        NaN
    )
    const currentTask = Array.isArray(currentCollegeWorkflowDetail.value?.tasks)
      ? currentCollegeWorkflowDetail.value.tasks.find(
          task => Number(task.taskId ?? NaN) === currentTaskId
        )
      : null

    const currentOrgId =
      Number(currentTask?.approverOrgId ?? NaN) > 0
        ? Number(currentTask?.approverOrgId)
        : currentDepartmentOrgId.value
    if (
      currentOrgId != null &&
      Number.isFinite(currentUserOrgId.value) &&
      currentUserOrgId.value > 0
    ) {
      return currentUserOrgId.value === currentOrgId
    }

    // 2026-10-31 收紧兜底：解析不出期望组织时不再无条件放行（宁缺勿滥；
    // 名下确有待办时 hasMyPendingApprovalTasks 仍点亮红点，信号不丢）
    return false
  })

  const hasCurrentCollegePendingApproval = computed(() => {
    return currentCollegePlanActionState.value.startsWith('pending')
  })

  const distributionApprovalButtonType = computed(() => {
    // 2026-10-24：名下有待办（任意流程）也点亮黄色
    return hasCurrentCollegePendingApproval.value || hasMyPendingApprovalTasks.value
      ? 'warning'
      : 'default'
  })

  const distributionApprovalButtonText = computed(() => {
    if (currentCollegePlanActionState.value.startsWith('pending')) {
      return '审批中'
    }
    return '查看审批进度'
  })

  const withdrawButtonVisible = computed(() => {
    if (!selectedCollege.value) {
      return false
    }

    return currentCollegePlanActionState.value === 'pending_withdrawable'
  })

  const withdrawButtonType = computed(() => {
    return canWithdrawCurrentCollegePlan.value ? 'warning' : 'info'
  })

  const withdrawButtonDisabledReason = computed(() => {
    if (timeContext.isReadOnly) {
      return '历史快照为只读状态'
    }

    const status = selectedCollegePlanUiStatus.value
    if (
      ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(status) &&
      !canWithdrawCurrentCollegePlan.value
    ) {
      return isCurrentUserReporter.value
        ? '当前审批进度不支持撤回'
        : '当前登录身份不是填报人，不能撤回'
    }

    if (!withdrawButtonVisible.value) {
      return '当前状态不可撤回'
    }

    return ''
  })

  const withdrawButtonDisabled = computed(() => {
    return isBatchDistributing.value || Boolean(withdrawButtonDisabledReason.value)
  })

  // 2026-10-29：与后端 PlanApplicationService 的下发守卫同口径——
  // 战略发展部正在异动「该职能部门自己的指标」时，后端会拒绝职能部门的
  // PLAN_DISPATCH_FUNCDEPT 下发；前端据此提前置灰按钮并给出原因。
  // 注意：必须按 target_org_id（异动实际作用的组织）精确过滤，不能把
  // owner_org_id 也算进来，否则会把与该部门无关的异动算上，造成过度置灰。
  const functionalDeptMutationInFlight = ref(false)
  // 2026-10-31 缺陷修复（学院级联全锁，2026-10-11 定案口径）：学院子计划异动在审
  // （异动条目 target_org 为学院，target_org_type='academic'）时，任何向学院的下发
  // 都要锁——线上实证计算机学院异动在审时向商学院下发前端未置灰、后端受理成功。
  // 判定数据源与后端 listMutationApprovals 同一份响应（已补 target_org_type 字段）。
  const collegeMutationInFlight = ref(false)
  // 2026-10-31「灰而可点」：锁信号同时留下命中条目的学院名/当前环节名，
  // 供点击置灰按钮时的提示文案使用（判定谓词与判定范围不变，仅多带展示字段）。
  const collegeMutationLockDetail = ref<{ collegeName: string; stepName: string } | null>(null)
  const functionalMutationLockDetail = ref<{ stepName: string } | null>(null)
  const loadFunctionalDeptMutationSignal = async () => {
    const orgId = Number(currentDepartmentOrgIdFromTable.value ?? NaN)
    if (!Number.isFinite(orgId) || orgId <= 0) {
      functionalDeptMutationInFlight.value = false
      collegeMutationInFlight.value = false
      collegeMutationLockDetail.value = null
      functionalMutationLockDetail.value = null
      return
    }

    try {
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')
      const response = await mutationApi.approvals(orgId)
      const items = Array.isArray(response.data) ? response.data : []
      const functionalMatch = items.find(item => {
        const status = String(item.status || '').toUpperCase()
        const entityType = String(item.entity_type || 'INDICATOR').toUpperCase()
        return (
          status === 'IN_REVIEW' &&
          entityType === 'INDICATOR' &&
          Number(item.target_org_id) === orgId
        )
      })
      functionalDeptMutationInFlight.value = Boolean(functionalMatch)
      functionalMutationLockDetail.value = functionalMatch
        ? { stepName: String(functionalMatch.current_step_name || '').trim() }
        : null
      const collegeMatch = items.find(item => {
        const status = String(item.status || '').toUpperCase()
        return (
          status === 'IN_REVIEW' &&
          String(item.target_org_type || '')
            .trim()
            .toLowerCase() === 'academic'
        )
      })
      collegeMutationInFlight.value = Boolean(collegeMatch)
      collegeMutationLockDetail.value = collegeMatch
        ? {
            collegeName: String(collegeMatch.target_org_name || '').trim(),
            stepName: String(collegeMatch.current_step_name || '').trim()
          }
        : null
    } catch {
      functionalDeptMutationInFlight.value = false
      collegeMutationInFlight.value = false
      collegeMutationLockDetail.value = null
      functionalMutationLockDetail.value = null
    }
  }

  // 切换部门时重新拉取异动信号，避免沿用上一个部门的置灰结论
  watch(currentDepartmentOrgIdFromTable, () => {
    void loadFunctionalDeptMutationSignal()
  })

  // 2026-10-31「灰而可点」重构：置灰原因收敛到共享纯函数
  // resolveDistributionSubmitLockReason（lib/distributionSubmitGate.ts），
  // 置灰判定 / 悬停 title / 点击 gate toast 三处共用同一份条件与优先级。
  // 条件清单与优先级（第一条命中即用）：只读 → 组织未匹配 → 非本部门填报人 →
  // 本部门异动锁 → 学院级联异动锁 → 无子指标 → 权重合计≠100 → 下发在途。
  // 注意：getter 体内读取 collegeTotalWeight / getCurrentScopeCollegeIndicators（声明在
  // 本文件更后方），依赖 computed 惰性求值，与既有 TDZ 收口口径一致——
  // 不得把本 computed 的求值提前到这些 const 声明之前（如 watch 的 source）。
  const distributionSubmitButtonDisabledReason = computed(() => {
    return resolveDistributionSubmitLockReason({
      isReadOnly: timeContext.isReadOnly,
      hasDepartmentOrg: Boolean(currentDepartmentOrgIdFromTable.value),
      canCurrentUserSubmit: canSubmitCurrentDepartmentDistribution.value,
      functionalDeptMutationInFlight: functionalDeptMutationInFlight.value,
      collegeMutationInFlight: collegeMutationInFlight.value,
      collegeMutationLockCollegeName: collegeMutationLockDetail.value?.collegeName,
      collegeMutationLockStepName: collegeMutationLockDetail.value?.stepName,
      functionalMutationLockStepName: functionalMutationLockDetail.value?.stepName,
      // 2026-12-14（切换器口径统一）：与权重合计同一行集口径（切换器视角按归口收口），
      // 否则会出现「头部显示 100/100，按钮却因跨线合计 500 被拦」的自相矛盾。
      hasChildIndicators: getCurrentScopeCollegeIndicators(selectedCollege.value || '').length > 0,
      collegeTotalWeight: collegeTotalWeight.value,
      isBatchDistributing: isBatchDistributing.value
    })
  })

  const distributionSubmitButtonType = computed(() => {
    return distributionSubmitButtonStableDisabledReason.value ? 'info' : 'success'
  })

  // 2026-10-27 用户反馈：双击编辑保存后的强制刷新会让 store 指标短暂清空，
  // 权重合计瞬间归零，把「发起下发审批」按钮在 可下发(绿)/不可下发(灰) 之间
  // 打闪。刷新期间冻结按钮判定，沿用上一次稳定结论。
  // 2026-10-31 缺陷修复（/distribution 首次进入偶发 TDZ 白屏，线上
  // ReferenceError: Cannot access 'Cr' before initialization）：watch 的 source
  // 是 computed，Vue 创建 watch 时会同步求值一次取初始值——该 getter 条件性
  // 读取 collegeTotalWeight.value（其 const 声明在本文件 ~2400 行之后）。从
  // 仪表盘热进入时 store 已有数据、getter 不会提前 return，直接命中 TDZ；
  // 刷新后冷启动 store 为空、getter 提前 return 才侥幸不炸（间歇性的根源）。
  // watch 本体移到 collegeTotalWeight 声明之后（见下方 stable 冻结块旁），
  // 与既有同族缺陷（watch 参数插错位置访问未初始化 const）同口径收口。
  const isRefreshingDistribution = ref(false)
  const lastStableSubmitDisabledReason = ref('')
  const distributionSubmitButtonStableDisabledReason = computed(() =>
    isRefreshingDistribution.value
      ? lastStableSubmitDisabledReason.value
      : distributionSubmitButtonDisabledReason.value
  )

  const distributionSubmitButtonText = computed(() => {
    return '发起下发审批'
  })

  const approvalSetupDialogVisible = ref(false)
  const approvalPreviewLoading = ref(false)
  const approvalSubmitting = ref(false)
  const approvalSubmitComment = ref('')
  const approvalWorkflowPreview = ref<WorkflowDefinitionPreviewResponse | null>(null)

  const resetApprovalSetupDialog = () => {
    approvalWorkflowPreview.value = null
    approvalSubmitComment.value = ''
  }

  const handleCloseApprovalSetupDialog = () => {
    approvalSetupDialogVisible.value = false
    resetApprovalSetupDialog()
  }

  const openDistributionApprovalSetupDialog = async () => {
    const planId = Number(currentActiveCollegePlan.value?.id ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      ElMessage.warning('当前学院还没有可提交审批的计划')
      return
    }

    approvalPreviewLoading.value = true
    approvalSetupDialogVisible.value = true

    try {
      const response = await getWorkflowDefinitionPreviewByCode(currentDispatchWorkflowCode.value)
      if (!response.success || !response.data) {
        throw new Error(response.message || '加载审批流程失败')
      }
      approvalWorkflowPreview.value = response.data
    } catch (error) {
      approvalSetupDialogVisible.value = false
      resetApprovalSetupDialog()
      logger.error('[IndicatorDistributeView] Failed to load workflow preview:', error)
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

  const confirmDepartmentPlanApprovalSubmission = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    const planId = Number(currentActiveCollegePlan.value?.id ?? NaN)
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
    try {
      await planStore.submitPlanForApproval(planId, {
        workflowCode: preview.workflowCode || currentDispatchWorkflowCode.value,
        comment: approvalSubmitComment.value.trim() || undefined
      })
      applyLocalCollegePlanPatch({
        status: 'PENDING' as Plan['status'],
        workflowStatus: 'IN_REVIEW',
        canWithdraw: true,
        currentStepName: preview.steps[0]?.stepName || '审批中'
      })
      applyLocalCollegePlanReportSummaryPatch('submitted')
      await refreshDistributionData()
      broadcastDistributionMutation({ todosChanged: true })
      handleCloseApprovalSetupDialog()
      taskApprovalVisible.value = true
      ElMessage.success('已发起下发审批')
    } catch (error) {
      logger.error('[IndicatorDistributeView] Failed to submit dispatch approval:', error)
    } finally {
      approvalSubmitting.value = false
    }
  }

  // 2026-10-07 实际回源广播：下发视图的指标/计划变更完成后，通知任务页/看板等
  // 并行视图定向刷新；本视图数据由 refreshDistributionData 真实刷新，广播会被
  // 自身 handler 按 source 跳过，不会重复重刷。
  const broadcastDistributionMutation = (options?: { todosChanged?: boolean }) => {
    if (options?.todosChanged) {
      // 下发提交/撤回会改变审批人待办，消息中心一并刷新
      requestMessageCenterRefresh()
    }
    requestGlobalDataRefresh({
      source: 'indicator-distribution-mutation',
      silent: true,
      domains: ['indicator', 'plan']
    })
  }

  const loadCurrentDepartmentPlanDetails = async (force = false) => {
    const stablePlan = matchesCurrentDepartmentPlanContext(currentDepartmentPlanDetails.value)
      ? currentDepartmentPlanDetails.value
      : null
    const plan = stablePlan ?? currentDepartmentPlan.value
    if (!plan?.id) {
      currentDepartmentPlanDetails.value = null
      currentPlanTaskTypeMap.value = {}
      return null
    }

    const currentDetail = currentDepartmentPlanDetails.value
    if (!force && currentDetail?.id === plan.id) {
      return currentDetail
    }

    try {
      const latestPlan = await planStore.loadPlanDetails(plan.id, { force, background: true })
      currentDepartmentPlanDetails.value = latestPlan ?? plan
      await loadCurrentDepartmentPlanTaskTypeMap(plan.id)
      return currentDepartmentPlanDetails.value
    } catch (error) {
      currentDepartmentPlanDetails.value = plan
      await loadCurrentDepartmentPlanTaskTypeMap(plan.id)
      logger.warn('[IndicatorDistributeView] 加载当前部门计划详情失败:', error)
      return currentDepartmentPlanDetails.value
    }
  }

  const loadCurrentSelectedCollegePlanDetails = async (force = false) => {
    const stablePlan = matchesCurrentSelectedCollegePlanContext(
      currentSelectedCollegePlanDetails.value
    )
      ? currentSelectedCollegePlanDetails.value
      : null
    const plan = stablePlan ?? currentSelectedCollegePlan.value
    if (!plan?.id) {
      currentSelectedCollegePlanDetails.value = null
      currentPlanTaskTypeMap.value = {}
      return null
    }

    const currentDetail = currentSelectedCollegePlanDetails.value
    if (!force && currentDetail?.id === plan.id) {
      return currentDetail
    }

    try {
      const latestPlan = await planStore.loadPlanDetails(plan.id, { force, background: true })
      currentSelectedCollegePlanDetails.value = latestPlan ?? plan
      await loadCurrentDepartmentPlanTaskTypeMap(plan.id)
      return currentSelectedCollegePlanDetails.value
    } catch (error) {
      currentSelectedCollegePlanDetails.value = plan
      await loadCurrentDepartmentPlanTaskTypeMap(plan.id)
      logger.warn('[IndicatorDistributeView] 加载当前学院计划详情失败:', error)
      return currentSelectedCollegePlanDetails.value
    }
  }

  const refreshDistributionData = async () => {
    // 2026-10-27 修复：并发刷新不能只复用进行中的那次。
    // 复制/批量下发这类「先删后建」的操作会中途触发数据变更广播，广播处理器
    // 立刻发起一次刷新（fire-and-forget）；等操作结束再调 refreshDistributionData 时，
    // 之前只是 await 那个「进行中」的 promise —— 而它恰好在「删完、还没建」的窗口
    // 返回，把中间态写进 store，界面于是残留旧行/缺新行，只有整页刷新才正确。
    // 改为：有刷新在跑时，排队等它结束后【再跑一次】，保证最终状态是最新数据。
    if (refreshDistributionPromise.value) {
      await refreshDistributionPromise.value
      if (refreshDistributionPromise.value) {
        await refreshDistributionPromise.value
      }
    }

    refreshDistributionPromise.value = (async () => {
      isRefreshingDistribution.value = true
      invalidateQueries([
        'indicator.list',
        'task.list',
        'task.scope',
        'plan.list',
        'plan.detail',
        'dashboard.overview',
        'workflow.todo',
        buildQueryKey('task', 'list', { year: timeContext.currentYear })
      ])

      const reloadJobs: Array<{ source: string; job: Promise<unknown> }> = [
        {
          source: 'indicators',
          job: strategicStore.loadIndicatorsByYear(timeContext.currentYear, { force: true })
        },
        {
          source: 'plans',
          job: planStore.loadPlans({ force: true, background: true })
        },
        {
          source: 'reportSummary',
          job: loadCurrentCollegePlanReportSummary()
        },
        {
          source: 'myPendingApprovalTasks',
          job: loadMyPendingApprovalTasks()
        },
        {
          source: 'taskTypeMap',
          job: loadCurrentDepartmentPlanTaskTypeMap(currentActiveCollegePlan.value?.id)
        },
        {
          // 异动锁：战略部正在异动本部门指标时置灰「发起下发审批」
          source: 'functionalDeptMutation',
          job: loadFunctionalDeptMutationSignal()
        }
      ]

      const results = await Promise.allSettled(reloadJobs.map(item => item.job))

      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          const source = reloadJobs[index]?.source || 'unknown'
          logger.warn(`[IndicatorDistributeView] 加载 ${source} 数据失败:`, result.reason)
        }
      })

      await loadCurrentDepartmentPlanDetails(true)
      await loadCurrentSelectedCollegePlanDetails(true)
      await loadCurrentCollegePlanReportSummary()
      await preloadCurrentCollegeWorkflowDetail()
      lastEditTime.value = new Date().toLocaleString()
      isRefreshingDistribution.value = false
    })()

    try {
      await refreshDistributionPromise.value
    } finally {
      refreshDistributionPromise.value = null
    }
  }

  const waitForPageBootstrap = async () => {
    if (pageBootstrapPromise.value) {
      await pageBootstrapPromise.value
    }
  }

  const loadCurrentCollegePlanReportSummary = async () => {
    if (!selectedCollege.value) {
      currentCollegePlanReportSummary.value = null
      latestCollegePlanReportSummary.value = null
      collegeReportsWithDetails.value = []
      return
    }

    const planId = Number(currentActiveCollegePlan.value?.id ?? NaN)
    const reportOrgId = Number(getOrgIdByDeptName(selectedCollege.value) ?? NaN)

    if (
      !Number.isFinite(planId) ||
      planId <= 0 ||
      !Number.isFinite(reportOrgId) ||
      reportOrgId <= 0
    ) {
      currentCollegePlanReportSummary.value = null
      latestCollegePlanReportSummary.value = null
      collegeReportsWithDetails.value = []
      return
    }

    try {
      // 页面态与 /strategic-tasks 对齐：
      // 优先展示当前轮次 report 的业务状态（如退回后回到草稿），
      // 审批中心再通过 workflow 详情补足历史轨迹。
      //
      // ⚠️ 本次**不**透传 functionalOrgId（实测证伪，2026-12-14）：
      // ① 后端 findReportsByPlanId(planId, functionalOrgId) 是严格等值过滤
      //    （functionalOrgId.equals(report.getFunctionalOrgId())，null 不匹配）；
      // ② plan_report.functional_org_id **无存量回填**（V104 只回填了 plan 表，
      //    该表当时 0 行）——实测本地库 12 条报告有 10 条为 NULL；
      // ③ 前端 reportMatchesFunctionalOrg 对 null 同样判为不匹配。
      // 传参会把这些历史报告**全部滤空**：本来有数据的线（实测 404459 / 404460）
      // 反而从「有值」变成整列「—」——把一个缺陷换成另一个。
      // 归口串台的根治在**计划锚定修复**（planId 按归口线锚定，见
      // currentSelectedCollegePlan），不在报告查询参数。
      //
      // 另：同时拉该计划的全部报告轮次，供视图层挑出「有明细」的轮次
      // （空明细草稿会抢占 currentReport → 遮蔽上一轮已上报数据 → 三列整列「—」）。
      const reportFunctionalOrgId = null
      currentCollegePlanReportSummary.value = await indicatorFillApi.getCurrentMonthPlanReport(
        planId,
        reportOrgId,
        undefined,
        reportFunctionalOrgId
      )
      latestCollegePlanReportSummary.value = await indicatorFillApi.getLatestCurrentMonthPlanReport(
        planId,
        reportOrgId,
        undefined,
        reportFunctionalOrgId
      )

      // 该计划下所有报告轮次——视图层挑「有明细」的轮次用。
      // 失败不阻断主流程（明细覆盖退化为只用 currentReport）。
      try {
        const allReports = await indicatorFillApi.getPlanReportList(planId)
        const resolveReportTimestamp = (
          report: {
            updatedAt?: string | null
            createdAt?: string | null
          } | null
        ): number => new Date(report?.updatedAt || report?.createdAt || 0).getTime()
        collegeReportsWithDetails.value = Array.isArray(allReports)
          ? [...(allReports as CurrentCollegePlanReportSummary[])].sort(
              (left, right) => resolveReportTimestamp(right) - resolveReportTimestamp(left)
            )
          : []
      } catch (reportListError) {
        collegeReportsWithDetails.value = []
        logger.warn(
          '[IndicatorDistributeView] 加载当前学院计划报告列表失败（明细覆盖退化为当前轮次）:',
          reportListError
        )
      }

      const rawReportStatus = String(currentCollegePlanReportSummary.value?.status || '')
        .trim()
        .toUpperCase()
      const rawWorkflowStatus = String(currentCollegePlanReportSummary.value?.workflowStatus || '')
        .trim()
        .toUpperCase()

      if (
        pendingCollegePlanUiState.value === 'submitted' &&
        (Boolean(currentCollegePlanReportSummary.value?.canWithdraw) ||
          ['APPROVED', 'WITHDRAWN', 'CANCELLED', 'REJECTED'].includes(
            rawWorkflowStatus || rawReportStatus
          ))
      ) {
        pendingCollegePlanUiState.value = null
      }

      if (
        pendingCollegePlanUiState.value === 'withdrawn' &&
        (rawReportStatus === 'DRAFT' || rawWorkflowStatus === 'WITHDRAWN')
      ) {
        pendingCollegePlanUiState.value = null
      }

      if (
        pendingCollegePlanUiState.value === 'approved' &&
        (rawReportStatus === 'APPROVED' || rawWorkflowStatus === 'APPROVED')
      ) {
        pendingCollegePlanUiState.value = null
      }

      if (
        pendingCollegePlanUiState.value === 'rejected' &&
        (rawReportStatus === 'REJECTED' || rawWorkflowStatus === 'REJECTED')
      ) {
        pendingCollegePlanUiState.value = null
      }
    } catch (error) {
      // 2026-10-29 用户定案：刷新失败保留上一次的学院上报摘要，不清空状态章
      logger.warn('[IndicatorDistributeView] 加载当前学院 plan_report 失败:', {
        planId,
        reportOrgId,
        error
      })
    }
  }

  function applyLocalCollegePlanPatch(
    patch: Partial<Plan> & {
      workflowStatus?: string
      canWithdraw?: boolean
      currentTaskId?: number | undefined
      currentStepName?: string | undefined
      currentApproverId?: number | undefined
      currentApproverName?: string | undefined
    }
  ) {
    const effectivePatch = (() => {
      if (!usePlanReportFlow.value) {
        return patch
      }

      const { status: _ignoredStatus, ...rest } = patch
      return rest
    })()

    if (currentDepartmentPlanDetails.value) {
      currentDepartmentPlanDetails.value = {
        ...currentDepartmentPlanDetails.value,
        ...effectivePatch
      }
    }

    if (currentSelectedCollegePlanDetails.value) {
      currentSelectedCollegePlanDetails.value = {
        ...currentSelectedCollegePlanDetails.value,
        ...effectivePatch
      }
    }
  }

  function applyLocalCollegePlanReportSummaryPatch(target: 'submitted' | 'withdrawn') {
    pendingCollegePlanUiState.value = target
    const nextSummary = {
      ...(currentCollegePlanReportSummary.value || {}),
      status: target === 'withdrawn' ? 'DRAFT' : 'SUBMITTED',
      workflowStatus: target === 'withdrawn' ? 'WITHDRAWN' : 'IN_REVIEW',
      canWithdraw: target === 'submitted'
    }

    currentCollegePlanReportSummary.value = nextSummary
    if (Number.isFinite(Number(nextSummary.id)) && Number(nextSummary.id) > 0) {
      latestCollegePlanReportSummary.value = { id: Number(nextSummary.id) }
    }
  }

  const formatDetailDate = (time: string | Date | undefined): string => {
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

  const syncSelectedCollegeFromApprovalRoute = async () => {
    let routeDepartmentName = normalizeDepartmentName(effectiveRouteApprovalDepartment.value)

    // 2026-10-24（铃铛跳转修复）：上报审批（PLAN_REPORT）深链的 org 名是「下发方向」
    // （source=职能部门、target=学院）。审批方要选中的是「提交方学院」= target。
    // routeApprovalDepartment 现由通知层按 PLAN_REPORT 反转（useNotificationCenter），
    // 此处再兜底一次：department 与本部门同名且 source/target 可辨时取 target。
    if (effectiveRouteApprovalEntityType.value === 'PLAN_REPORT') {
      try {
        const payloadSource = normalizeDepartmentName(notificationSourceOrgName.value)
        const payloadTarget = normalizeDepartmentName(notificationTargetOrgName.value)
        if (payloadSource && payloadTarget && payloadSource !== payloadTarget) {
          // 下发方向 source=职能部门、target=学院；上报提交方=学院（target）
          routeDepartmentName = payloadTarget
        }
      } catch (directionError) {
        logger.warn(
          '[IndicatorDistributeView] 上报方向解析失败，降级用 department:',
          directionError
        )
      }
    }

    // bootstrap 只保证组织/计划列表就绪；学院名解析不依赖它，
    // 放在赋值前等待即可（此前放在函数开头会因 bootstrap 未完成而整段挂起，
    // 线上实测：铃铛深链打开时 bootstrap 可能持续未落定 → 学院永不选中）
    // 2026-10-24 实测：bootstrap promise 在深链打开窗口期可能长时间不落定，
    // 任何形式的 await 都会挂死选学院流程。改为：先赋值 selectedCollege（纯 ref，
    // 不依赖组织列表），后续 loadCurrentSelectedCollegePlanDetails 内部自带容错。
    // 不再等待 bootstrap。

    let nextCollege = routeDepartmentName

    if (!nextCollege && effectiveRouteApprovalEntityType.value !== 'PLAN_REPORT') {
      const routePlanId = Number(effectiveRouteApprovalEntityId.value ?? NaN)
      if (!Number.isFinite(routePlanId) || routePlanId <= 0) {
        return
      }

      let routePlan = planStore.getPlanById(routePlanId) || null
      if (!routePlan) {
        routePlan = await planStore.loadPlanDetails(routePlanId, { force: true, background: true })
      }

      if (!routePlan) {
        return
      }

      const planAny = routePlan as Plan & {
        targetOrgId?: number | string
        targetOrgName?: string
        orgId?: number | string
        orgName?: string
      }

      nextCollege =
        normalizeDepartmentName(planAny.targetOrgName || planAny.orgName || '') ||
        getDeptNameByOrgId(planAny.targetOrgId ?? planAny.org_id ?? planAny.orgId) ||
        ''
    }

    if (
      !nextCollege ||
      (selectedCollege.value && isSameDepartment(selectedCollege.value, nextCollege))
    ) {
      return
    }

    selectedCollege.value = nextCollege
    await nextTick()
    await loadCurrentSelectedCollegePlanDetails(true)
    await loadCurrentCollegePlanReportSummary()
  }

  // 打开任务审批抽屉
  const handleOpenApproval = async () => {
    if (shouldAutoOpenApprovalFromRoute.value) {
      retainedRouteApprovalEntityType.value = routeApprovalEntityType.value
      retainedRouteApprovalEntityId.value = routeApprovalEntityId.value
      retainedRouteApprovalDepartment.value = routeApprovalDepartment.value
      retainedRouteApprovalSourceOrg.value = notificationSourceOrgName.value
      retainedRouteApprovalTargetOrg.value = notificationTargetOrgName.value
    }

    await syncSelectedCollegeFromApprovalRoute()
    await loadCurrentCollegePlanReportSummary()
    await preloadCurrentCollegeWorkflowDetail()
    taskApprovalVisible.value = true
  }

  watch(taskApprovalVisible, visible => {
    if (visible) {
      return
    }

    retainedRouteApprovalEntityType.value = undefined
    retainedRouteApprovalEntityId.value = undefined
    retainedRouteApprovalDepartment.value = undefined
  })

  async function preloadCurrentCollegeWorkflowDetail(): Promise<void> {
    currentCollegeWorkflowDetail.value = null

    const entityType = currentApprovalEntityType.value
    const entityId = Number(currentApprovalEntityId.value ?? NaN)
    if (!entityType || !Number.isFinite(entityId) || entityId <= 0) {
      return
    }

    try {
      // 2026-10-10 跨窗口实时修复：审批详情预加载绕过 30s WORKFLOW_DETAIL 缓存，
      // 与战略任务页同口径——推送触发的刷新必须拿到最新实例状态。
      const response = await getWorkflowInstanceDetailByBusiness(entityType, entityId, {
        force: true
      })
      if (response.success && response.data) {
        currentCollegeWorkflowDetail.value = response.data
      }
    } catch (error) {
      logger.warn('[IndicatorDistributeView] 预加载审批工作流详情失败:', {
        entityType,
        entityId,
        error
      })
    }
  }

  const handleApprovalStatusPopoverShow = async () => {
    if (!selectedCollege.value) {
      return
    }

    approvalStatusPopoverLoading.value = true
    try {
      if (!currentCollegeWorkflowDetail.value) {
        await preloadCurrentCollegeWorkflowDetail()
      }

      if (!approvalWorkflowPreview.value) {
        try {
          const response = await getWorkflowDefinitionPreviewByCode(
            currentDispatchWorkflowCode.value
          )
          if (response.success && response.data) {
            approvalWorkflowPreview.value = response.data
          }
        } catch (error) {
          logger.warn('[IndicatorDistributeView] 加载流程状态候选审批人失败:', error)
        }
      }
    } finally {
      approvalStatusPopoverLoading.value = false
    }
  }

  // 审批后刷新
  const handleApprovalRefresh = async (
    payload?: Partial<Plan> & {
      workflowStatus?: string
      canWithdraw?: boolean
      currentTaskId?: number | null
      currentStepName?: string | null
      currentApproverId?: number | null
      currentApproverName?: string | null
    }
  ) => {
    if (payload) {
      applyLocalCollegePlanPatch({
        ...payload,
        currentTaskId:
          payload.currentTaskId === null ? undefined : (payload.currentTaskId ?? undefined),
        currentStepName:
          payload.currentStepName === null ? undefined : (payload.currentStepName ?? undefined),
        currentApproverId:
          payload.currentApproverId === null ? undefined : (payload.currentApproverId ?? undefined),
        currentApproverName:
          payload.currentApproverName === null
            ? undefined
            : (payload.currentApproverName ?? undefined)
      })

      if (payload.workflowStatus === 'APPROVED') {
        pendingCollegePlanUiState.value = 'approved'
        applyLocalCollegePlanReportSummaryPatch('submitted')
        if (currentCollegePlanReportSummary.value) {
          currentCollegePlanReportSummary.value = {
            ...currentCollegePlanReportSummary.value,
            workflowStatus: 'APPROVED',
            status: 'APPROVED',
            canWithdraw: false
          }
        }
      } else if (payload.workflowStatus === 'REJECTED') {
        pendingCollegePlanUiState.value = 'rejected'
        applyLocalCollegePlanReportSummaryPatch('withdrawn')
        if (currentCollegePlanReportSummary.value) {
          currentCollegePlanReportSummary.value = {
            ...currentCollegePlanReportSummary.value,
            workflowStatus: 'REJECTED',
            status: 'REJECTED',
            canWithdraw: false
          }
        }
      }
    }

    void refreshDistributionData()
  }

  // ================== 数据获取 ==================

  // 筛选后的学院列表（用于侧边栏搜索）
  const filteredColleges = computed(() => {
    if (!searchKeyword.value) {
      return colleges.value
    }
    const keyword = searchKeyword.value.toLowerCase()
    return colleges.value.filter(c => c.toLowerCase().includes(keyword))
  })

  const copySourceCollegeOptions = computed(() => {
    const currentCollege = normalizeDepartmentName(selectedCollege.value)
    return colleges.value
      .filter(college => normalizeDepartmentName(college) !== currentCollege)
      .map(college => ({
        value: college,
        label: college,
        count: getCollegeChildCount(college)
      }))
      .filter(option => option.count > 0)
  })

  const distributionRecordCount = computed(() => {
    if (!selectedCollege.value) {
      return 0
    }

    return collegeTableData.value.length
  })

  const isCollegeSidebarLoading = computed(
    () => orgStore.loading && !orgStore.loaded && colleges.value.length === 0
  )

  // ================== 单一事实源：按学院分组的子指标 ==================
  // 2026-10-27 缺陷修复：左侧「N 个子指标」计数与右侧表格口径不一致——
  // 计数遍历「本部门下发 + 责任部门=该学院」的全部子指标，表格却要求子指标必须
  // 挂在「本部门可见的根父指标」下；父指标被软删 / 非根 / 不属于本部门时，
  // 计数仍为 1 而表格 No Data。现在两侧共用这一份数据：计数取 Map 长度，表格取 Map 明细。
  // 2026-11-10 归口可见性修复：部门归属口径改用共享归属解析（战略部自有行 → 父级核心
  // 指标的目标部门 = 归口职能部门；存量行 → ownerDept 原样；孤儿行退回 ownerDept），
  // 归口职能部门登录也能看到「本部门归口的战略部下发子指标」；可见性政策由
  // isDispatchOwnerVisible 统一裁决（战略部总览恒全量可见，不回归）。
  // 2026-12-10 部门切换器过滤修复：战略部登录 + 切换器视角落在其它部门时，
  // 学院列表按「归口 == 视角部门」收口（此前切换器形同虚设——马院列表混入全部部门的行）。
  // 判定逻辑在 lib/distributeRowOwnership.ts（纯函数，与单测共用同一份实现）。
  const collegeChildIndicators = computed<Map<string, StrategicIndicator[]>>(() => {
    return groupDispatchCollegeChildIndicators({
      indicators: strategicStore.indicators,
      loginRole: loginRole.value,
      currentDept: currentDept.value,
      strategicDeptName: strategicDeptName.value,
      normalizeDepartmentName: normalizeDepartmentName
    })
  })

  // 获取学院的子指标数量（与右侧表格同源，保证「计数 = 表格行数」）
  const getCollegeChildCount = (college: string) => {
    const collegeKey = normalizeDepartmentName(college)
    if (!collegeKey) {
      return 0
    }
    return collegeChildIndicators.value.get(collegeKey)?.length ?? 0
  }

  // 获取选中学院的所有子指标（按父指标分组，只显示当前部门下发的）
  const currentDepartmentPlanIndicators = computed<StrategicIndicator[]>(() => {
    const plan = currentSelectedCollegePlanDetails.value as
      | (Plan & { indicators?: unknown[] })
      | null
    if (!plan || !Array.isArray(plan.indicators)) {
      return []
    }

    const storeIndicatorMap = new Map(
      strategicStore.indicators.map(indicator => [String(indicator.id), indicator] as const)
    )

    return plan.indicators.map(rawIndicator => {
      const source =
        rawIndicator && typeof rawIndicator === 'object'
          ? (rawIndicator as Record<string, unknown>)
          : {}
      const indicatorId = String(source.id ?? source.indicatorId ?? '')
      const storeIndicator = indicatorId ? storeIndicatorMap.get(indicatorId) : undefined
      const parentIndicatorId =
        getPlanIndicatorText(source, 'parentIndicatorId', 'parent_indicator_id', 'parentId') ||
        storeIndicator?.parentIndicatorId ||
        ''
      const parentIndicator = parentIndicatorId
        ? strategicStore.indicators.find(item => String(item.id) === parentIndicatorId)
        : undefined
      const planIndicatorTaskId = String(
        source.taskId ??
          source.task_id ??
          source.planId ??
          source.strategicTaskId ??
          source.cycleId ??
          ''
      ).trim()
      const mappedTaskType =
        currentPlanTaskTypeMap.value[planIndicatorTaskId] ||
        currentPlanTaskTypeMap.value[getIndicatorTaskId(storeIndicator as StrategicIndicator)] ||
        currentPlanTaskTypeMap.value[getIndicatorTaskId(parentIndicator as StrategicIndicator)] ||
        ''
      const resolvedType2 =
        normalizeTaskTypeToCategory(getPlanIndicatorText(source, 'taskType')) ||
        normalizeTaskTypeToCategory(mappedTaskType) ||
        String(storeIndicator?.type2 || '').trim() ||
        String(parentIndicator?.type2 || '').trim() ||
        '其他'

      const normalizedIndicator = {
        ...(storeIndicator || {}),
        id: indicatorId || storeIndicator?.id || String(Date.now()),
        name: getPlanIndicatorText(source, 'indicatorName', 'name') || storeIndicator?.name || '',
        taskContent:
          getPlanIndicatorText(source, 'taskName', 'taskContent') ||
          storeIndicator?.taskContent ||
          '',
        type1:
          normalizeIndicatorTypeLabel(
            getPlanIndicatorText(source, 'type1', 'indicatorType', 'indicatorType1', 'type')
          ) ||
          normalizeIndicatorTypeLabel(source.type) ||
          normalizeIndicatorTypeLabel(storeIndicator?.type1) ||
          (storeIndicator?.isQualitative ? '定性' : '') ||
          '定量',
        type2: resolvedType2,
        status: (getPlanIndicatorText(source, 'status').toUpperCase() ||
          storeIndicator?.status ||
          'DISTRIBUTED') as StrategicIndicator['status'],
        isStrategic: storeIndicator?.isStrategic ?? true,
        responsibleDept:
          getPlanIndicatorText(source, 'targetOrgName', 'responsibleDept') ||
          storeIndicator?.responsibleDept ||
          selectedCollege.value ||
          currentDept.value,
        ownerDept:
          getPlanIndicatorText(source, 'ownerOrgName', 'ownerDept') ||
          storeIndicator?.ownerDept ||
          '',
        progress: getPlanIndicatorNumber(source, 'progress') || storeIndicator?.progress || 0,
        weight:
          getPlanIndicatorNumber(source, 'weightPercent', 'weight') || storeIndicator?.weight || 0,
        year: Number(source.year) || storeIndicator?.year || timeContext.currentYear,
        statusAudit: storeIndicator?.statusAudit || [],
        parentIndicatorId: parentIndicatorId || undefined
      } as StrategicIndicator & {
        targetOrgId?: number
        ownerOrgId?: number
      }

      const targetOrgId =
        getPlanIndicatorNumber(source, 'targetOrgId', 'target_org_id') ||
        Number(
          (storeIndicator as StrategicIndicator & { targetOrgId?: number | string })?.targetOrgId ??
            0
        )
      if (Number.isFinite(targetOrgId) && targetOrgId > 0) {
        normalizedIndicator.targetOrgId = targetOrgId
      }

      const ownerOrgId =
        getPlanIndicatorNumber(source, 'ownerOrgId', 'owner_org_id') ||
        Number(
          (storeIndicator as StrategicIndicator & { ownerOrgId?: number | string })?.ownerOrgId ?? 0
        )
      if (Number.isFinite(ownerOrgId) && ownerOrgId > 0) {
        normalizedIndicator.ownerOrgId = ownerOrgId
      }

      return normalizedIndicator
    })
  })

  const availableParentIndicators = computed<StrategicIndicator[]>(() => {
    // 2026-11-05：判定改用**登录角色**（原为视角角色）。
    // 改造后学院指标由战略发展部下发，父级核心指标是「战略发展部 → 职能部门」那一批，
    // 因此战略部登录时取全部战略指标；职能部门登录时沿用原口径（本部门可见的核心指标）。
    if (!isFunctionalDeptLogin.value) {
      return strategicStore.indicators.filter(i => i.isStrategic)
    }

    const currentOrgId = currentDepartmentOrgId.value
    const mergedIndicators = new Map<string, StrategicIndicator>()

    strategicStore.indicators.forEach(indicator => {
      const indicatorId = String(indicator.id || '').trim()
      if (!indicatorId) {
        return
      }
      mergedIndicators.set(indicatorId, indicator)
    })

    currentDepartmentPlanIndicators.value.forEach(indicator => {
      const indicatorId = String(indicator.id || '').trim()
      if (!indicatorId) {
        return
      }

      const existingIndicator = mergedIndicators.get(indicatorId)
      mergedIndicators.set(indicatorId, {
        ...(existingIndicator || {}),
        ...indicator
      })
    })

    return Array.from(mergedIndicators.values()).filter(indicator => {
      if (!indicator.isStrategic) {
        return false
      }

      const isRootIndicator = String(indicator.parentIndicatorId || '').trim().length === 0
      if (!isRootIndicator) {
        return false
      }

      if (canUseAsFunctionalParentIndicator(indicator, currentOrgId, true)) {
        return true
      }

      const runtimeIndicator = indicator as StrategicIndicator & {
        targetOrgName?: string
        ownerOrgName?: string
      }

      return (
        matchesDepartment(indicator.responsibleDept, currentDept.value) ||
        isSameDepartment(runtimeIndicator.targetOrgName, currentDept.value) ||
        isSameDepartment(runtimeIndicator.ownerOrgName, currentDept.value)
      )
    })
  })

  const receivedParentIndicators = computed<StrategicIndicator[]>(() => {
    return availableParentIndicators.value
  })

  const collegeIndicators = computed(() => {
    if (!selectedCollege.value) {
      return []
    }

    return receivedParentIndicators.value
  })

  // 获取指标的子指标（只显示当前部门下发的）
  // 2026-11-05：战略部登录放宽为「本下发方 + 存量兼容」，职能部门登录口径不变。
  const _getChildIndicators = (parentId: string) => {
    return strategicStore.indicators.filter(
      i =>
        i.parentIndicatorId === parentId &&
        !i.isStrategic &&
        isDispatchOwnerVisible({
          loginRole: loginRole.value,
          ownerMatchesCurrentDept: isSameDepartment(i.ownerDept, currentDept.value)
        })
    )
  }

  // ================== 添加指标弹框相关 ==================

  // 添加指标表单是否可见（改为底部表单）
  const isAddingIndicator = ref(false)

  // 新增指标保存中状态
  const isSavingIndicator = ref(false)
  const deletingChildId = ref<string | null>(null)

  // 新增指标数据（单个）
  const newIndicatorForm = ref<NewIndicatorItem>({
    id: '',
    parentIndicatorId: '',
    parentIndicatorName: '',
    taskContent: '',
    type1: '定量',
    name: '',
    remark: '',
    weight: 10,
    targetProgress: 100
  })

  // 选择关联指标弹框是否可见（保留用于内联选择）
  const selectParentDialogVisible = ref(false)

  // 新增指标列表（支持一次添加多个）
  interface NewIndicatorItem {
    id: string
    parentIndicatorId: string // 关联的父指标ID
    parentIndicatorName: string // 关联的父指标名称（用于显示）
    taskContent: string // 父指标所属的战略任务
    type1: '定量' | '定性' // 指标类型
    name: string // 指标内容
    remark: string // 备注
    weight: number // 权重
    targetProgress: number // 定量指标目标进度
  }

  // 弹框中的新增指标列表
  const _newIndicatorList = ref<NewIndicatorItem[]>([])

  // 当前正在选择关联指标的新增指标索引
  const _selectingParentForIndex = ref<number>(-1)

  // 计划和指标数据（用于选择关联指标弹框）
  const plansWithIndicators = computed(() => {
    const indicators = availableParentIndicators.value

    const taskMap = new Map<string, StrategicIndicator[]>()

    indicators.forEach(indicator => {
      const taskContent = indicator.taskContent || '未分类'
      if (!taskMap.has(taskContent)) {
        taskMap.set(taskContent, [])
      }
      taskMap.get(taskContent)!.push(indicator)
    })

    return Array.from(taskMap.entries()).map(([taskContent, indicators]) => ({
      taskContent,
      type2: indicators[0]?.type2 || '发展性',
      indicators
    }))
  })

  // 选择关联指标弹框 - 展平的表格数据（用于合并单元格显示）
  interface SelectParentTableRow {
    taskContent: string
    type2: '发展性' | '基础性'
    indicator: StrategicIndicator
    isFirstOfTask: boolean // 是否是该任务的第一行
    taskRowSpan: number // 任务单元格需要合并的行数
  }

  const selectParentTableData = computed((): SelectParentTableRow[] => {
    const data: SelectParentTableRow[] = []

    plansWithIndicators.value.forEach(task => {
      const taskIndicators = task.indicators
      taskIndicators.forEach((indicator, index) => {
        data.push({
          taskContent: task.taskContent,
          type2: task.type2 as '发展性' | '基础性',
          indicator,
          isFirstOfTask: index === 0,
          taskRowSpan: index === 0 ? taskIndicators.length : 0
        })
      })
    })

    return data
  })

  // 选择关联指标弹框 - 单元格合并方法
  const _selectParentSpanMethod = ({
    row,
    columnIndex
  }: {
    row: SelectParentTableRow
    columnIndex: number
  }) => {
    // 第一列（战略任务）需要合并
    if (columnIndex === 0) {
      if (row.isFirstOfTask) {
        return { rowspan: row.taskRowSpan, colspan: 1 }
      } else {
        return { rowspan: 0, colspan: 0 }
      }
    }
    return { rowspan: 1, colspan: 1 }
  }

  // 打开添加指标表单
  const openAddIndicatorForm = () => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-11-05：改造后新增子指标是战略部的操作，职能部门在本页只读
    if (!canWriteDistribution.value) {
      ElMessage.warning('学院指标下发由战略发展部统一发起；如需调整请通过异动审批流程')
      return
    }

    if (!canEditCurrentCollegePlan.value) {
      ElMessage.warning('当前计划审批中，暂不能编辑或新增子指标')
      return
    }

    // 检查是否有已下发的指标（下发后不能再添加）
    if (selectedCollege.value) {
      const collegeStatus = getCollegeStatus(selectedCollege.value)
      if (
        collegeStatus.distributed > 0 ||
        collegeStatus.pending > 0 ||
        collegeStatus.approved > 0
      ) {
        ElMessage.warning('存在已下发的指标，请先撤回后再添加新指标')
        return
      }
    }

    // 重置表单
    newIndicatorForm.value = {
      id: `new-${Date.now()}`,
      parentIndicatorId: '',
      parentIndicatorName: '',
      taskContent: '',
      type1: '定量',
      name: '',
      remark: '',
      weight: 10,
      targetProgress: 100
    }
    isAddingIndicator.value = true

    nextTick(() => {
      addRowFormRef.value?.scrollIntoView({
        behavior: 'smooth',
        block: 'start'
      })
    })
  }

  const openCopyIndicatorsDialog = () => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!selectedCollege.value) {
      ElMessage.warning('请先选择学院')
      return
    }
    if (!canEditChild.value || currentCollegePlanActionState.value !== 'draft') {
      ElMessage.warning('当前学院计划不处于可复制指标的草稿状态')
      return
    }
    if (copySourceCollegeOptions.value.length === 0) {
      ElMessage.warning('暂无其它学院可复制指标')
      return
    }

    copySourceCollege.value = copySourceCollegeOptions.value[0]?.value || ''
    // 2026-10-27 用户反馈：复制策略的选择不该每次打开对话框都被重置。
    // 此前固定重置为 false，用户勾上「复制前清空」后若对话框被重开（切学院、
    // 关闭再打开），勾选会悄悄丢失 → 变成「仅追加」，当前学院旧指标留在界面上，
    // 看起来像"清空没生效"。改为保留用户上一次的选择。
    copyIndicatorDialogVisible.value = true
  }

  const closeCopyIndicatorsDialog = () => {
    copyIndicatorDialogVisible.value = false
    copySourceCollege.value = ''
  }

  // 取消添加指标
  const cancelAddIndicator = () => {
    isAddingIndicator.value = false
    newIndicatorForm.value = {
      id: '',
      parentIndicatorId: '',
      parentIndicatorName: '',
      taskContent: '',
      type1: '定量',
      name: '',
      remark: '',
      weight: 10,
      targetProgress: 100
    }
  }

  const resolveParentTargetProgress = (indicator: StrategicIndicator): number => {
    const targetValue = Number(indicator.targetValue ?? NaN)
    if (Number.isFinite(targetValue) && targetValue >= 0) {
      return targetValue
    }

    // 里程碑移除后无里程碑进度可回退，统一默认 100
    return 100
  }

  // 选择关联指标
  const selectParentIndicator = (indicator: StrategicIndicator) => {
    const resolvedType = getIndicatorTypeLabel(indicator)

    newIndicatorForm.value.parentIndicatorId = indicator.id.toString()
    newIndicatorForm.value.parentIndicatorName = indicator.name
    newIndicatorForm.value.taskContent = indicator.taskContent || ''
    // 继承父指标的名称和说明
    newIndicatorForm.value.name = indicator.name || ''
    newIndicatorForm.value.remark = indicator.remark || ''
    newIndicatorForm.value.weight = Number(indicator.weight ?? 10) || 10
    newIndicatorForm.value.targetProgress = resolveParentTargetProgress(indicator)
    newIndicatorForm.value.type1 = resolvedType
    selectParentDialogVisible.value = false
  }

  const handleParentIndicatorChange = (value: string) => {
    const indicator = plansWithIndicators.value
      .flatMap(task => task.indicators)
      .find(item => item.id.toString() === value)

    if (indicator) {
      selectParentIndicator(indicator)
    }
  }

  // 保存新增指标（状态为草稿）- 立即调用后端API创建
  const saveNewIndicator = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-11-05：新增子指标是战略部的操作，职能部门在本页只读（兜底，防止绕过 UI 闸门）
    if (!canWriteDistribution.value) {
      ElMessage.warning('学院指标下发由战略发展部统一发起；如需调整请通过异动审批流程')
      return
    }
    // 验证数据
    if (!newIndicatorForm.value.parentIndicatorId) {
      ElMessage.warning('请选择关联的核心指标')
      return
    }
    if (!newIndicatorForm.value.name) {
      ElMessage.warning('请填写指标内容')
      return
    }

    if (!selectedCollege.value) {
      ElMessage.warning('请先选择学院')
      return
    }

    const weight = Number(newIndicatorForm.value.weight)
    if (!Number.isFinite(weight) || weight <= 0) {
      ElMessage.warning('请填写大于 0 的权重')
      return
    }

    // 开始保存
    isSavingIndicator.value = true

    try {
      // 获取父指标信息
      const parentIndicator = availableParentIndicators.value.find(
        i => i.id.toString() === newIndicatorForm.value.parentIndicatorId
      )

      if (!parentIndicator) {
        throw new Error('找不到关联的核心指标')
      }

      const indicatorTaskId = Number(getIndicatorTaskId(parentIndicator as StrategicIndicator))
      const parentIndicatorId = Number(newIndicatorForm.value.parentIndicatorId)
      // 2026-11-05：归属部门口径改用「下发方」——战略部登录时恒为战略发展部（org 35），
      // 职能部门登录时仍为当前部门（口径不变）。
      const ownerOrgId = dispatchOwnerOrgId.value
      const targetOrgId = getOrgIdByDeptName(selectedCollege.value)

      // 验证必要参数
      if (!Number.isFinite(indicatorTaskId) || indicatorTaskId <= 0) {
        throw new Error('指标缺少有效 taskId')
      }
      if (!ownerOrgId) {
        throw new Error(`无法解析下发方组织ID: ${dispatchOwnerDept.value}`)
      }
      if (!targetOrgId) {
        throw new Error(`无法解析目标学院组织ID: ${selectedCollege.value}`)
      }

      // 调用后端API创建指标
      const createResp = await indicatorApi.createIndicator({
        taskId: indicatorTaskId,
        indicatorDesc: newIndicatorForm.value.name,
        ownerOrgId,
        targetOrgId,
        weightPercent: weight,
        sortOrder: 0,
        remark: newIndicatorForm.value.remark || '',
        progress: 0,
        cycleId: resolveCurrentCycleId(),
        year: timeContext.currentYear,
        canWithdraw: false,
        parentIndicatorId,
        type: newIndicatorForm.value.type1
      })

      if (!createResp.success || !createResp.data) {
        throw new Error(createResp.message || '创建指标失败')
      }

      // 后端返回的真实ID
      const backendId = createResp.data.id
      if (!backendId) {
        throw new Error('后端返回的数据缺少ID字段')
      }
      const newBackendId = String(backendId)

      // 创建本地指标对象用于前端显示
      const newIndicator: StrategicIndicator = {
        id: newBackendId,
        name: newIndicatorForm.value.name,
        isQualitative: newIndicatorForm.value.type1 === '定性',
        type1: newIndicatorForm.value.type1,
        type2: parentIndicator?.type2 || '发展性',
        progress: 0,
        createTime: new Date().toLocaleDateString('zh-CN'),
        weight,
        remark: newIndicatorForm.value.remark,
        canWithdraw: false,
        taskContent: newIndicatorForm.value.taskContent,
        // 里程碑移除后目标值默认 100
        targetValue: 100,
        unit: newIndicatorForm.value.type1 === '定量' ? '%' : '项',
        responsibleDept: selectedCollege.value!,
        responsiblePerson: '',
        status: 'draft',
        isStrategic: false,
        ownerDept: dispatchOwnerDept.value,
        parentIndicatorId: newIndicatorForm.value.parentIndicatorId,
        year: timeContext.currentYear,
        statusAudit: []
      }
      ;(newIndicator as StrategicIndicator & { taskId?: string }).taskId = String(indicatorTaskId)

      // 添加到前端store
      strategicStore.addDraftIndicator(newIndicator)

      ElMessage.success('已添加指标（草稿状态）')
      cancelAddIndicator()
      await refreshDistributionData()
      broadcastDistributionMutation()
    } catch (error: any) {
      logger.error('[IndicatorDistributeView] saveNewIndicator failed:', error)
      ElMessage.error(getApiErrorMessage(error, '保存指标失败，请重试'))
    } finally {
      isSavingIndicator.value = false
    }
  }

  const clearLocalDraftRowsForCollege = (college: string) => {
    Object.entries(newChildIndicators).forEach(([parentId, children]) => {
      const remainingChildren = children.filter(child => !child.college.includes(college))
      if (remainingChildren.length === 0) {
        delete newChildIndicators[parentId]
        return
      }
      newChildIndicators[parentId] = remainingChildren
    })
  }

  const copyIndicatorsFromCollege = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    const targetCollege = selectedCollege.value
    const sourceCollege = copySourceCollege.value

    if (!targetCollege) {
      ElMessage.warning('请先选择目标学院')
      return
    }
    if (!sourceCollege) {
      ElMessage.warning('请选择来源学院')
      return
    }
    if (!canEditChild.value || currentCollegePlanActionState.value !== 'draft') {
      ElMessage.warning('当前学院计划不处于可复制指标的草稿状态')
      return
    }

    // 2026-11-05（战略部直发学院指标）：复制路径必须用「本下发方」窄口径。
    // getMyCollegeIndicators 在战略部登录时返回该学院**全部 owner** 的子指标，
    // 而下面的「清空已有」会逐条 deleteIndicator —— 用宽口径会把其它职能部门 owner 的
    // 存量历史指标真删掉（弹窗文案自称不可恢复），违反「存量只保留为只读历史」，
    // 且批量撤回正依赖这些在审指标存在。源侧同理，避免把他部门指标复制成本次下发的新指标。
    // 职能部门登录时 dispatchOwnerDept === 当前部门，本改动等价于原口径（零变化）。
    // 2026-12-14（切换器口径统一）：切换器视角下再按「归口 == 视角部门」收口——
    // 否则会把别的归口线的行复制成当前归口线的新指标（跨归口串台）。
    // 总览 / 职能部门登录两种模式下与原口径逐字等价。
    const sourceIndicators = getCurrentScopeCollegeIndicators(sourceCollege)
    if (sourceIndicators.length === 0) {
      ElMessage.warning('来源学院当前没有可复制的子指标')
      return
    }

    const currentIndicators = getCurrentScopeCollegeIndicators(targetCollege)
    if (copyClearExisting.value) {
      const blockedIndicator = currentIndicators.find(indicator => !canManageChildDraft(indicator))
      if (blockedIndicator) {
        ElMessage.warning('当前学院存在已进入流程的指标，不能执行清空复制')
        return
      }
    }

    const loading = ElLoading.service({
      lock: true,
      text: '正在复制学院指标...',
      background: 'rgba(0, 0, 0, 0.45)'
    })

    try {
      if (copyClearExisting.value) {
        cancelAddIndicator()
        clearLocalDraftRowsForCollege(targetCollege)
        // 2026-10-27 修复：清空复制时逐条删除，单条失败不中断整批。
        // 此前任一条删除抛错会跳出 try，剩余旧指标留在后端与界面上，
        // 表现为"勾了清空、旧行却还在"（后端已软删一部分、前端残留另一部分）。
        for (const indicator of currentIndicators) {
          try {
            await strategicStore.deleteIndicator(String(indicator.id))
          } catch (deleteError) {
            logger.warn('[IndicatorDistributeView] 清空复制时删除指标失败，继续处理其余指标', {
              indicatorId: indicator.id,
              error: deleteError
            })
          }
        }
      }

      let copiedCount = 0
      for (const sourceIndicator of sourceIndicators) {
        const parentIndicatorId = Number(sourceIndicator.parentIndicatorId ?? NaN)
        if (!Number.isFinite(parentIndicatorId) || parentIndicatorId <= 0) {
          logger.warn('[IndicatorDistributeView] skip copying indicator without valid parent', {
            sourceIndicatorId: sourceIndicator.id
          })
          continue
        }

        const parentIndicator = availableParentIndicators.value.find(
          indicator => Number(indicator.id) === parentIndicatorId
        )
        const ownerOrgId = dispatchOwnerOrgId.value
        const targetOrgId = getOrgIdByDeptName(targetCollege)
        const indicatorTaskId = Number(
          parentIndicator
            ? getIndicatorTaskId(parentIndicator)
            : getIndicatorTaskId(sourceIndicator)
        )

        if (
          !ownerOrgId ||
          !targetOrgId ||
          !Number.isFinite(indicatorTaskId) ||
          indicatorTaskId <= 0
        ) {
          logger.warn('[IndicatorDistributeView] skip copying indicator due to missing context', {
            sourceIndicatorId: sourceIndicator.id,
            ownerOrgId,
            targetOrgId,
            indicatorTaskId
          })
          continue
        }

        const type1 = getIndicatorTypeLabel(sourceIndicator)
        const weight = Number(sourceIndicator.weight ?? 0)
        const targetProgress = resolveParentTargetProgress(sourceIndicator)

        const createResp = await indicatorApi.createIndicator({
          taskId: indicatorTaskId,
          indicatorDesc: sourceIndicator.name,
          ownerOrgId,
          targetOrgId,
          weightPercent: Number.isFinite(weight) && weight > 0 ? weight : 10,
          sortOrder: 0,
          remark: sourceIndicator.remark || '',
          progress: 0,
          cycleId: resolveCurrentCycleId(),
          year: timeContext.currentYear,
          canWithdraw: false,
          parentIndicatorId,
          type: type1
        })

        if (!createResp.success || !createResp.data?.id) {
          throw new Error(createResp.message || `复制指标 ${sourceIndicator.name} 失败`)
        }

        copiedCount += 1
      }

      await refreshDistributionData()
      broadcastDistributionMutation()
      closeCopyIndicatorsDialog()
      ElMessage.success(
        copyClearExisting.value
          ? `已清空并复制 ${copiedCount} 个子指标`
          : `已复制追加 ${copiedCount} 个子指标`
      )
    } catch (error) {
      logger.error('[IndicatorDistributeView] copyIndicatorsFromCollege failed:', error)
      await refreshDistributionData()
      ElMessage.error(getApiErrorMessage(error, '复制学院指标失败'))
    } finally {
      loading.close()
    }
  }

  // 判断当前学院是否可以新增指标（没有已下发状态的指标）
  const _canAddIndicator = computed(() => {
    if (!selectedCollege.value) {
      return false
    }
    const status = getCollegeStatus(selectedCollege.value)
    return status.distributed === 0 && status.pending === 0 && status.approved === 0
  })

  // ================== 子指标新增相关 ==================

  // 新增子指标的临时存储（按父指标ID分组）
  interface NewChildIndicator {
    id: string
    name: string
    college: string[] // 改为数组支持多选
    targetValue: number
    unit: string
    weight: number
    remark: string
    type1: '定量' | '定性' // 指标类型
    targetProgress: number // 定量指标目标进度 0-100
    isNew: boolean // 标记是否为新增的未保存行
  }

  // 导出供模板使用
  type _NewChild = NewChildIndicator

  const newChildIndicators = reactive<Record<string, NewChildIndicator[]>>({})

  // 正在添加子指标的父指标ID
  const addingParentId = ref<string | null>(null)

  // 当前正在编辑的新增子指标ID（用于点击外部保存）
  const editingNewChildId = ref<string | null>(null)

  // 验证并保存新增子指标（点击外部时调用）
  const validateAndSaveNewChild = (parentId: string, childId: string) => {
    if (blockSuperadminWrite()) {
      return
    }
    const children = newChildIndicators[parentId]
    if (!children) {
      return
    }

    const childIndex = children.findIndex(c => c.id === childId)
    if (childIndex === -1) {
      return
    }

    const child = children[childIndex]
    if (!child) {
      return
    }

    // 如果名称和学院都为空，删除该行
    if (!child.name && (!child.college || child.college.length === 0)) {
      children.splice(childIndex, 1)
      if (children.length === 0) {
        delete newChildIndicators[parentId]
      }
      editingNewChildId.value = null
      return
    }

    // 数据有效，保持该行，退出编辑状态
    editingNewChildId.value = null
  }

  // 点击新增子指标行时进入编辑状态
  const handleNewChildRowClick = (childId: string, parentId: string) => {
    editingNewChildId.value = childId
    addingParentId.value = parentId
  }

  // 添加新的子指标行
  const _addNewChildRow = (parentIndicatorId: string) => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!canEditChild.value) {
      ElMessage.warning('您没有权限添加子指标')
      return
    }

    // 如果有正在编辑的新增子指标，先保存它
    if (editingNewChildId.value && addingParentId.value) {
      validateAndSaveNewChild(addingParentId.value, editingNewChildId.value)
    }

    // 获取父指标信息
    const parentIndicator = collegeIndicators.value.find(i => i.id.toString() === parentIndicatorId)
    const resolvedType =
      parentIndicator?.type1 || (parentIndicator?.isQualitative ? '定性' : '定量') || '定性'

    if (!newChildIndicators[parentIndicatorId]) {
      newChildIndicators[parentIndicatorId] = []
    }

    const newChildId = `new-${Date.now()}`

    // 自动设置当前选中的学院
    const defaultCollege = selectedCollege.value ? [selectedCollege.value] : []

    newChildIndicators[parentIndicatorId].push({
      id: newChildId,
      name: parentIndicator?.name || '', // 继承父指标名称
      college: defaultCollege,
      // 里程碑移除后目标值默认 100
      targetValue: resolvedType === '定量' ? 100 : 0,
      unit: resolvedType === '定量' ? '%' : '项',
      weight: Number(parentIndicator?.weight ?? 10) || 10,
      remark: parentIndicator?.remark || '', // 继承父指标备注
      type1: resolvedType,
      targetProgress: resolvedType === '定量' ? 100 : 0,
      isNew: true
    })

    addingParentId.value = parentIndicatorId
    editingNewChildId.value = newChildId // 设置当前编辑的新增子指标
  }

  // 删除临时子指标行
  const removeNewChildRow = (parentId: string, index: number) => {
    if (newChildIndicators[parentId]) {
      newChildIndicators[parentId].splice(index, 1)
      if (newChildIndicators[parentId].length === 0) {
        delete newChildIndicators[parentId]
      }
    }
  }

  // 删除已有子指标
  const removeChildIndicator = async (child: StrategicIndicator) => {
    if (blockSuperadminWrite()) {
      return
    }
    if (deletingChildId.value === String(child.id)) {
      return
    }

    if (!canManageChildDraft(child)) {
      ElMessage.warning('当前学院指标需按批量流程统一管理，请先批量撤回后再删除')
      return
    }

    try {
      await ElMessageBox.confirm(`确认删除子指标"${child.name}"？此操作不可恢复。`, '删除确认', {
        confirmButtonText: '确认删除',
        cancelButtonText: '取消',
        type: 'warning'
      })
    } catch {
      return
    }

    try {
      deletingChildId.value = String(child.id)
      cancelChildEdit()
      await strategicStore.deleteIndicator(String(child.id))

      await refreshDistributionData()
      broadcastDistributionMutation()
      const stillExists = strategicStore.indicators.some(
        indicator => String(indicator.id) === String(child.id)
      )

      if (stillExists) {
        throw new Error('删除请求已提交，但刷新后该指标仍存在，请稍后重试')
      }

      ElMessage.success('已删除子指标')
    } catch (error) {
      await refreshDistributionData()
      const stillExists = strategicStore.indicators.some(
        indicator => String(indicator.id) === String(child.id)
      )
      if (!stillExists) {
        ElMessage.success('已删除子指标')
        return
      }

      logger.error('[IndicatorDistributeView] 删除子指标失败:', {
        indicatorId: child.id,
        error
      })
      ElMessage.error(error instanceof Error ? error.message : '删除失败，请稍后重试')
    } finally {
      if (deletingChildId.value === String(child.id)) {
        deletingChildId.value = null
      }
    }
  }

  // 获取所有待下发的子指标数量
  const _getPendingChildCount = (parentId: string) => {
    return (newChildIndicators[parentId] || []).length
  }

  // 下发所有新增的子指标
  const _distributeNewChildren = (parentIndicator: StrategicIndicator) => {
    const parentId = parentIndicator.id.toString()
    const parentTaskId = getIndicatorTaskId(parentIndicator)
    const children = newChildIndicators[parentId] || []

    if (children.length === 0) {
      ElMessage.warning('没有待下发的子指标')
      return
    }

    // 验证所有子指标数据
    for (const child of children) {
      if (!child.name) {
        ElMessage.warning('请填写子指标名称')
        return
      }
      if (!child.college || child.college.length === 0) {
        ElMessage.warning('请选择下发学院')
        return
      }
    }

    ElMessageBox.confirm(
      `确认发起下发审批，将 ${children.length} 个子指标下发到对应学院？`,
      '发起下发审批确认',
      {
        confirmButtonText: '确认发起',
        cancelButtonText: '取消',
        type: 'info'
      }
    ).then(() => {
      // 创建子指标
      children.forEach(child => {
        const newIndicator: StrategicIndicator = {
          id: `${Date.now()}-${child.college}-${Math.random().toString(36).substr(2, 9)}`,
          name: child.name,
          isQualitative: child.type1 === '定性',
          type1: child.type1,
          type2: parentIndicator.type2,
          progress: 0,
          createTime: new Date().toLocaleDateString('zh-CN'),
          weight: child.weight,
          remark: child.remark,
          canWithdraw: false,
          taskContent: parentIndicator.taskContent,
          // 里程碑移除后目标值默认 100
          targetValue: child.type1 === '定量' ? 100 : 0,
          unit: child.type1 === '定量' ? '%' : '项',
          responsibleDept: Array.isArray(child.college) ? child.college.join(',') : child.college,
          responsiblePerson: '',
          status: 'draft',
          isStrategic: false,
          ownerDept: dispatchOwnerDept.value,
          parentIndicatorId: parentId,
          year: timeContext.currentYear,
          statusAudit: [] // 默认为空，状态为草稿
        }
        ;(newIndicator as StrategicIndicator & { taskId?: string }).taskId = parentTaskId
        // Step1: 只保存到前端临时状态，不调用后端
        strategicStore.addDraftIndicator(newIndicator)
      })

      // 清空临时数据
      delete newChildIndicators[parentId]
      addingParentId.value = null

      ElMessage.success(`已成功添加 ${children.length} 个子指标，请点击“发起下发审批”按钮继续操作`)
    })
  }

  // ================== 子指标编辑相关 ==================

  // 当前编辑的子指标
  const editingChildId = ref<string | null>(null)
  const editingChildField = ref<string | null>(null)
  const editingChildValue = ref<Record<string, unknown> | null>(null)
  const savingChildId = ref<string | null>(null)
  const savingChildField = ref<string | null>(null)

  // 学院下拉菜单是否打开
  const collegeDropdownVisible = ref(false)
  // 是否正在与学院选择器交互（点击 select 或其 dropdown）
  const isInteractingWithCollegeSelect = ref(false)

  // 全局 mousedown 监听器
  const handleGlobalMousedown = (e: MouseEvent) => {
    const target = e.target as HTMLElement
    // 检查是否点击了编辑中的 select 或其 dropdown
    const isInSelect = !!target.closest('.college-select-editing')
    const isInDropdown = !!target.closest('.el-select-dropdown')
    isInteractingWithCollegeSelect.value = isInSelect || isInDropdown

    if (isAddingIndicator.value) {
      const clickedInsideAddForm = !!addRowFormRef.value && addRowFormRef.value.contains(target)
      const clickedInsidePopup =
        !!target.closest('.el-popper') ||
        !!target.closest('.el-select-dropdown') ||
        !!target.closest('.el-picker__popper')

      if (!clickedInsideAddForm && !clickedInsidePopup) {
        cancelAddIndicator()
        return
      }
    }

    // 处理新增子指标行的点击外部保存
    if (editingNewChildId.value && addingParentId.value) {
      // 检查是否点击在新增子指标行内
      const isInNewChildRow = !!target.closest('.new-child-row')
      // 检查是否点击在下拉菜单内
      const isInPopper = !!target.closest('.el-popper') || !!target.closest('.el-select-dropdown')

      if (!isInNewChildRow && !isInPopper) {
        // 点击在新增行外部，保存并退出编辑
        validateAndSaveNewChild(addingParentId.value, editingNewChildId.value)
      }
    }
  }

  onMounted(() => {
    document.addEventListener('mousedown', handleGlobalMousedown, true)
    pageBootstrapPromise.value = (async () => {
      await orgStore.loadDepartments()
      await refreshDistributionData()
    })().finally(() => {
      pageBootstrapPromise.value = null
    })
    if (typeof window !== 'undefined') {
      window.addEventListener(
        GLOBAL_DATA_REFRESH_REQUEST_EVENT,
        handleGlobalDataRefreshRequest as EventListener
      )
    }
  })

  onBeforeUnmount(() => {
    document.removeEventListener('mousedown', handleGlobalMousedown, true)
    if (typeof window !== 'undefined') {
      window.removeEventListener(
        GLOBAL_DATA_REFRESH_REQUEST_EVENT,
        handleGlobalDataRefreshRequest as EventListener
      )
    }
  })

  // 2026-10-07 心跳/聚焦等轻源节流：与战略任务页同口径，45s 内不重复重刷下发数据
  // 2026-10-29 用户定案：DATA_CHANGED 广播（他人连续编辑指标）也归入轻源——
  // 下发页每轮刷新要跑 10 个左右请求，不能跟着别人的编辑节奏走。
  const LIGHT_REFRESH_SOURCES: string[] = [
    'heartbeat',
    'window-focus',
    'visibility-return',
    'data-change-push'
  ]
  let lastLightRefreshAt = 0

  const handleGlobalDataRefreshRequest = (event: Event) => {
    if (globalDataRefreshPromise) {
      return
    }

    const detail = (event as CustomEvent<GlobalDataRefreshDetail>).detail
    // 2026-09-27 细粒度异步刷新：仅指标/计划/审批域变更才刷本视图
    if (!shouldRefreshForDomains(detail, ['indicator', 'plan', 'workflow'])) {
      return
    }
    if (detail?.source && LIGHT_REFRESH_SOURCES.includes(detail.source)) {
      const now = Date.now()
      if (now - lastLightRefreshAt < 45 * 1000) {
        return
      }
      lastLightRefreshAt = now
    }
    // 本视图自己发出的变更广播（indicator-distribution-mutation）：变更点已完成
    // refreshDistributionData 真实刷新，这里跳过，避免同一份数据短时间重复重刷
    if (detail?.source === 'indicator-distribution-mutation') {
      return
    }
    globalDataRefreshPromise = (async () => {
      logger.info('[IndicatorDistributeView] handling global data refresh request', detail)
      await waitForPageBootstrap()
      await refreshDistributionData()
    })().finally(() => {
      globalDataRefreshPromise = null
    })
  }

  watch(
    () => [currentDept.value, timeContext.currentYear, currentDepartmentPlan.value?.id],
    () => {
      void (async () => {
        await waitForPageBootstrap()
        await loadCurrentDepartmentPlanDetails()
      })()
    },
    { immediate: true }
  )

  watch(
    () => [
      selectedCollege.value,
      currentSelectedCollegePlanDetails.value?.id,
      currentSelectedCollegePlan.value?.id
    ],
    () => {
      void (async () => {
        await waitForPageBootstrap()
        await loadCurrentSelectedCollegePlanDetails()
        await loadCurrentCollegePlanReportSummary()
        // 2026-10-31（P-11 状态串味修复）：切学院后同步重预载工作流详情——
        // 此前只刷 planDetails+reportSummary，currentCollegeWorkflowDetail
        // 残留上一学院的实例，审批状态 chip / 流程状态卡短暂显示上一学院的状态
        await preloadCurrentCollegeWorkflowDetail()
      })()
    },
    { immediate: true }
  )

  // 双击编辑子指标
  const handleChildDblClick = (child: StrategicIndicator, field: string) => {
    if (!canEditChild.value) {
      return
    }

    if (isDeletingChild(child)) {
      return
    }

    if (savingChildId.value === child.id.toString()) {
      return
    }

    // 检查状态：只有草稿状态才能编辑
    if (!canManageChildDraft(child)) {
      ElMessage.warning('当前学院指标需按批量流程统一管理，请先批量撤回后再编辑')
      return
    }

    editingChildId.value = child.id.toString()
    editingChildField.value = field

    // 如果编辑学院字段，需要将字符串解析为数组
    if (field === 'responsibleDept') {
      editingChildValue.value = parseColleges(child.responsibleDept)
    } else {
      editingChildValue.value = child[field as keyof StrategicIndicator]
    }

    // 自动聚焦到编辑元素
    nextTick(() => {
      const editingEl = document.querySelector('.editing-field') as HTMLElement
      if (editingEl) {
        // 处理不同类型的输入元素
        const input = editingEl.querySelector('input, textarea') as
          | HTMLInputElement
          | HTMLTextAreaElement
        if (input) {
          input.focus()
          // 如果是文本输入框，选中所有文本
          if (input.select) {
            input.select()
          }
        }
      }
    })
  }

  const isSavingChildCell = (child: StrategicIndicator | undefined, field: string) => {
    if (!child) {
      return false
    }

    return savingChildId.value === child.id.toString() && savingChildField.value === field
  }

  const isDeletingChild = (child: StrategicIndicator | undefined) => {
    if (!child) {
      return false
    }

    return deletingChildId.value === child.id.toString()
  }

  // 保存子指标编辑
  const saveChildEdit = async (child: StrategicIndicator, field: string) => {
    if (blockSuperadminWrite()) {
      cancelChildEdit()
      return
    }
    if (editingChildId.value === null) {
      return
    }

    if (!canEditChild.value) {
      cancelChildEdit()
      ElMessage.warning('当前计划已进入审批或下发流程，暂不允许编辑子指标')
      return
    }

    if (!canManageChildDraft(child)) {
      cancelChildEdit()
      ElMessage.warning('当前学院指标需按批量流程统一管理，请先批量撤回后再编辑')
      return
    }

    let valueToSave = editingChildValue.value

    // 如果是学院字段，需要验证至少有一个学院
    if (field === 'responsibleDept') {
      if (!Array.isArray(valueToSave) || valueToSave.length === 0) {
        ElMessage.warning('至少选择一个学院')
        return
      }
      // 将数组转换为逗号分隔的字符串
      valueToSave = valueToSave.join(',')
    }

    // 如果是进度字段，需要验证范围
    if (field === 'progress') {
      const progressValue = Number(valueToSave)
      if (isNaN(progressValue) || progressValue < 0 || progressValue > 100) {
        ElMessage.warning('进度必须在0-100之间')
        return
      }
      valueToSave = progressValue
    }

    const updates = {
      [field]: valueToSave
    } as Record<string, unknown>

    // 2026-10-30 用户定案：与战略任务页同口径改乐观更新——本地先行生效、
    // 接口后台落库，「保存中」不再展示；失败回滚本地值并报错。
    // 权重合计等汇总由 refreshDistributionData 后台静默刷新（原实现
    // await 整表刷新才结束保存，单格编辑体感接近秒级）。
    const localPatch = { ...updates }
    const revertSnapshot: Record<string, unknown> = {}
    for (const patchKey of Object.keys(localPatch)) {
      revertSnapshot[patchKey] = (child as Record<string, unknown>)[patchKey]
    }

    savingChildId.value = child.id.toString()
    cancelChildEdit()
    strategicStore.patchIndicator(child.id.toString(), localPatch as Partial<StrategicIndicator>)

    try {
      await strategicStore.updateIndicator(child.id.toString(), updates)
      // 刷新失败不应报「保存失败」（落库已成功）：静默记日志，等下次刷新收敛
      void refreshDistributionData().catch(refreshError => {
        logger.warn('[IndicatorDistributeView] 保存后刷新汇总数据失败:', refreshError)
      })
      broadcastDistributionMutation()
    } catch (error) {
      strategicStore.patchIndicator(
        child.id.toString(),
        revertSnapshot as Partial<StrategicIndicator>
      )
      logger.error('[IndicatorDistributeView] 保存子指标编辑失败:', {
        indicatorId: child.id,
        field,
        error
      })
      ElMessage.error(error instanceof Error ? error.message : '保存失败，请稍后重试')
    } finally {
      savingChildId.value = null
      savingChildField.value = null
    }
  }

  // 学院选择器下拉框可见性变化
  const _handleCollegeSelectClose = (visible: boolean) => {
    collegeDropdownVisible.value = visible
  }

  // 学院选择器失焦处理
  const _handleCollegeSelectBlur = (child: StrategicIndicator) => {
    // 延迟检查，确保 mousedown 事件先处理完成
    setTimeout(() => {
      // 如果正在与 select 或 dropdown 交互，不保存
      if (isInteractingWithCollegeSelect.value) {
        isInteractingWithCollegeSelect.value = false
        return
      }
      // 如果下拉菜单还开着，不保存
      if (collegeDropdownVisible.value) {
        return
      }
      // 确认当前仍在编辑学院字段
      if (
        editingChildId.value === child.id.toString() &&
        editingChildField.value === 'responsibleDept'
      ) {
        saveChildEdit(child, 'responsibleDept')
      }
    }, 100)
  }

  // 取消子指标编辑
  const cancelChildEdit = () => {
    editingChildId.value = null
    editingChildField.value = null
    editingChildValue.value = null
  }

  // ================== 审批相关 ==================

  // 辅助函数：获取当前部门下发给指定学院的子指标
  // 2026-11-05：战略部登录放宽为「本下发方 + 存量兼容」，职能部门登录口径不变。
  const getMyCollegeIndicators = (college: string) => {
    return strategicStore.indicators.filter(i => {
      if (i.isStrategic) {
        return false
      }
      if (
        !isDispatchOwnerVisible({
          loginRole: loginRole.value,
          ownerMatchesCurrentDept: i.ownerDept === currentDept.value
        })
      ) {
        return false
      }
      if (Array.isArray(i.responsibleDept)) {
        return i.responsibleDept.includes(college)
      }
      return i.responsibleDept === college
    })
  }

  /**
   * 读取指标归属部门（store 的指标类型未声明 ownerDept，这里按运行时真实字段读取）。
   * 语义与直接读 `indicator.ownerDept` 完全一致（非字符串一律当 undefined）。
   */
  const readIndicatorOwnerDept = (indicator: unknown): string | undefined => {
    const raw = (indicator as Record<string, unknown>).ownerDept
    return typeof raw === 'string' ? raw : undefined
  }

  /**
   * 本次下发所属计划的子指标（按「下发方」口径收窄）。
   *
   * 2026-11-05：改造后学院指标由战略发展部下发（owner=战略发展部），职能部门的历史数据
   * （owner=职能部门）挂在旧计划上，不参与本次下发的权重合计与草稿判定——
   * 否则战略部会把存量权重一并计入，永远凑不满 100、无法发起下发。
   * 职能部门登录时本过滤等价于原口径（ownerDept === 当前部门），行为零变化。
   *
   * 2026-11-10：判定逻辑收口到 lib/distributeRowOwnership.ts 的
   * filterDispatchOwnedCollegeIndicators（纯函数，与单测共用同一份实现，行为逐字等价）。
   * 注意：2026-11-10 归口可见性修复只放宽「看得见」（计数/表格），本写路径口径不变——
   * 战略部直发行不计入职能部门的权重合计与下发门禁。
   */
  const getDispatchOwnerCollegeIndicators = (college: string) => {
    return filterDispatchOwnedCollegeIndicators({
      indicators: strategicStore.indicators,
      college,
      loginRole: loginRole.value,
      currentDept: currentDept.value,
      dispatchOwnerDept: dispatchOwnerDept.value
    })
  }

  /**
   * 本页「当前口径行集」（权重合计 / 下发门禁 / 复制 / 按钮锁共用，2026-12-14 切换器口径统一）。
   *
   * 在 getDispatchOwnerCollegeIndicators 之上，切换器视角额外按「归口 == 视角部门」收口，
   * 与本页表格行集（groupDispatchCollegeChildIndicators，2026-12-10 上游已修）同源：
   * 页面上看见的行 = 计入权重的行 = 发起下发审批的行。
   *
   * 修掉的实测缺陷：切换到人力资源部后「基础性权重合计 500 / 100」——同一学院的
   * 5 条归口线（教务处 / 人力资源部 / 科技处 …）每条各 100，被一次性加总。
   * 后端 BasicTaskWeightValidationService 的口径是「某条计划线的 BASIC 任务集合
   * + 目标学院」求和 = 100，逐线校验；前端必须与之一致。
   *
   * 非切换器视角零变化：战略部总览沿用原「下发方自有行」口径（写操作场景不变），
   * 职能部门登录沿用原口径。
   */
  const getCurrentScopeCollegeIndicators = (college: string) => {
    return filterDispatchOwnedCollegeIndicatorsByOwningDept({
      indicators: strategicStore.indicators,
      college,
      loginRole: loginRole.value,
      currentDept: currentDept.value,
      dispatchOwnerDept: dispatchOwnerDept.value,
      strategicDeptName: strategicDeptName.value,
      normalizeDepartmentName
    })
  }

  const resolveIndicatorTaskType = (indicator: StrategicIndicator): string => {
    // 2026-12-14（切换器口径统一 · 权重合计修复）：
    // 「基础性」判定必须以**后端行级 task_type** 为准（/indicators 列表逐行富化，
    // 服务端直查 sys_task，无任务列表的 org 权限过滤）。此前只看 type2，而 type2 在
    // 后端库表已移除、前端映射缺省恒为「基础性」→ 发展性子指标被误计入合计。
    // 与战略任务页 isCollegeTabBasicWeightRow（collegeTabDistribute.ts）同款优先级：
    // 行级 taskType → 任务类型映射 → type2 兜底。
    const rowTaskType = String(
      (indicator as StrategicIndicator & { taskType?: string | null }).taskType || ''
    )
      .trim()
      .toUpperCase()
    if (rowTaskType) {
      // 有行级 task_type 即以其为准（严格判定：非 BASIC 即非基础性）——
      // 与 isCollegeTabBasicWeightRow「有值即严格判 BASIC」口径一致。
      return rowTaskType === 'BASIC' ? '基础性' : '发展性'
    }

    // 任务类型映射层（currentPlanTaskTypeMap：当前计划的任务 → taskType）：
    // 覆盖「行级 taskType 缺失」的行（如本地新增的内存草稿行、后端旧响应）。
    const mappedTaskType = String(currentPlanTaskTypeMap.value[getIndicatorTaskId(indicator)] || '')
      .trim()
      .toUpperCase()
    if (mappedTaskType) {
      return mappedTaskType === 'BASIC' ? '基础性' : '发展性'
    }

    // type2 兜底：后端库表已移除 type2，前端缺省恒为「基础性」，仅作最后兜底。
    const directType = String(indicator.type2 || '').trim()
    if (directType) {
      return directType
    }

    const parentIndicatorId = String(indicator.parentIndicatorId || '').trim()
    if (!parentIndicatorId) {
      return ''
    }

    const parentIndicator = availableParentIndicators.value.find(
      item => String(item.id) === parentIndicatorId
    )
    return String(parentIndicator?.type2 || '').trim()
  }

  const isBasicTaskIndicator = (indicator: StrategicIndicator): boolean =>
    resolveIndicatorTaskType(indicator) === '基础性'

  // 进度审批已统一迁移到真实工作流待办抽屉，避免前端直接改写审批状态。

  // 批量撤回（2026-10-31 撤回路径修复）：本按钮仅在计划的「下发审批在审且可撤回」
  // 状态（pending_withdrawable）出现，语义是撤回「计划下发审批」本身，因此走与
  // 战略任务页 handleWithdrawAll 相同的计划级撤回端点 POST /plans/{id}/withdraw——
  // 由后端 withdrawPlan 撤销在审工作流步骤、计划回 DRAFT 并把指标同步回草稿。
  // 此前实现调的是 /indicators/batch-withdraw（按 owner+target 撤指标）：下发审批
  // 在审期间指标仍为 DRAFT，该端点只会返回 successCount=0 的空撤回，且不会取消
  // 计划工作流，用户点撤回后计划永远停在 PENDING、再次发起下发审批直接报错。
  // 计划级 withdrawPlan / 指标级 batch-withdraw 的既有业务逻辑均未改动，仅换本页
  // 按钮调用的端点。
  const handleBatchWithdraw = async (college: string) => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-11-05：撤回是本页唯一对职能部门开放的写操作（职能部门历史上发起的在审计划要能撤回）
    if (!canWithdrawDistribution.value) {
      ElMessage.warning('当前登录身份不能执行撤回')
      return
    }

    if (!canWithdrawCurrentCollegePlan.value) {
      ElMessage.warning('当前计划不处于可撤回状态')
      return
    }

    const planId = Number(currentActiveCollegePlan.value?.id ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      ElMessage.error('无法识别当前部门计划，不能执行撤回')
      return
    }

    try {
      await ElMessageBox.confirm(
        `确认撤回【${college}】的下发审批申请？撤回后，当前计划将恢复为草稿状态，子指标恢复为可编辑。`,
        '批量撤回确认',
        {
          confirmButtonText: '确认撤回',
          cancelButtonText: '取消',
          type: 'warning'
        }
      )
    } catch {
      return
    }

    try {
      isBatchDistributing.value = true
      await planStore.withdrawPlan(planId)
      applyLocalCollegePlanPatch({
        status: 'DRAFT' as Plan['status'],
        workflowStatus: 'WITHDRAWN',
        canWithdraw: false,
        currentTaskId: undefined,
        currentStepName: undefined,
        currentApproverId: undefined,
        currentApproverName: undefined
      })
      applyLocalCollegePlanReportSummaryPatch('withdrawn')
      await refreshDistributionData()
      broadcastDistributionMutation({ todosChanged: true })
    } catch (err) {
      // planStore.withdrawPlan 失败时已弹过错误提示，这里仅兜底记录并刷新回真实状态
      logger.error('[IndicatorDistributeView] batch withdraw failed:', err)
      await refreshDistributionData()
    } finally {
      isBatchDistributing.value = false
    }
  }

  // 下发：针对学院下所有草稿状态的子指标
  const handleBatchDistribute = async (college: string) => {
    if (blockSuperadminWrite()) {
      return
    }
    if (isBatchDistributing.value) {
      return
    }

    // 2026-11-05：改造后下发由战略发展部统一发起，职能部门在本页只读（按钮已隐藏，
    // 这里再兜一道，避免深链/脚本直调绕过 UI 闸门）。
    if (!canWriteDistribution.value) {
      ElMessage.warning('学院指标下发由战略发展部统一发起；如需调整请通过异动审批流程')
      return
    }

    // 异动锁兜底：按钮虽已置灰（is-disabled/aria-disabled 仅视觉态），
    // 点击仍会走到这里，与后端 PlanApplicationService 守卫保持同口径直接拦截。
    if (functionalDeptMutationInFlight.value) {
      ElMessage.warning(
        '该职能部门的指标正在异动审批中，暂不能下发；请等异动审批结束或撤回后再操作'
      )
      return
    }

    // 2026-10-31 学院级联全锁兜底：任意学院子计划异动在审时直接拦截
    // （与后端 PlanApplicationService 学院级联分支同文案）
    if (collegeMutationInFlight.value) {
      ElMessage.warning(
        '学院子计划的异动正在审批中，暂不能向学院下发；请等异动审批结束或撤回后再操作'
      )
      return
    }

    if (!canSubmitCurrentDepartmentDistribution.value) {
      ElMessage.warning('只有当前部门组织下的填报人才可以下发')
      return
    }

    if (!canEditCurrentCollegePlan.value) {
      ElMessage.warning('当前计划审批中，暂不能继续下发')
      return
    }

    // 权重合计与草稿判定按「本次下发的下发方」口径（战略部 → 战略发展部新下发的子指标），
    // 职能部门历史存量不计入（否则存量权重会把合计顶过 100）。
    // 2026-12-14（切换器口径统一）：与头部「基础性权重合计」同一行集口径
    // （切换器视角按归口收口）——否则会出现「头部显示 100/100，点下发却报
    // 权重合计不是 100（实际按跨线 500 判定）」的自相矛盾。
    const childIndicators = getCurrentScopeCollegeIndicators(college)
    const basicTaskIndicators = childIndicators.filter(isBasicTaskIndicator)
    const basicTaskWeightTotal = basicTaskIndicators.reduce(
      (sum, indicator) => sum + Number(indicator.weight || 0),
      0
    )

    if (basicTaskWeightTotal !== 100) {
      ElMessage.warning('仅当基础性任务下子指标权重合计恰好为 100 时，才可以下发')
      return
    }

    const draftIndicators = childIndicators.filter(
      i => getChildLifecycleStatus(i as StrategicIndicator) === 'draft'
    )
    const planId = Number(currentActiveCollegePlan.value?.id ?? NaN)

    if (draftIndicators.length === 0) {
      if (childIndicators.length === 0) {
        ElMessage.warning('没有可下发的子指标')
        return
      }

      if (!Number.isFinite(planId) || planId <= 0) {
        ElMessage.error('无法识别当前学院计划，不能发起下发审批')
        return
      }

      try {
        isBatchDistributing.value = true
        await planStore.submitPlanForApproval(planId, {
          workflowCode: currentDispatchWorkflowCode.value
        })
        applyLocalCollegePlanPatch({
          status: 'PENDING' as Plan['status'],
          workflowStatus: 'IN_REVIEW',
          canWithdraw: true,
          currentStepName: '审批中'
        })
        applyLocalCollegePlanReportSummaryPatch('submitted')
        await refreshDistributionData()
        broadcastDistributionMutation({ todosChanged: true })
        ElMessage.success('已发起下发审批')
      } catch (error) {
        logger.error('[IndicatorDistributeView] submit distribution approval failed:', error)
        ElMessage.error(error instanceof Error ? error.message : '发起下发审批失败')
      } finally {
        isBatchDistributing.value = false
      }
      return
    }

    try {
      await ElMessageBox.confirm(
        `确认发起下发审批，将【${college}】的 ${draftIndicators.length} 个子指标提交三级审批？审批通过后正式下发。`,
        '发起下发审批确认',
        {
          confirmButtonText: '确认发起',
          cancelButtonText: '取消',
          type: 'success'
        }
      )
    } catch {
      return
    }

    if (!Number.isFinite(planId) || planId <= 0) {
      ElMessage.error('无法识别当前学院计划，不能发起下发审批')
      return
    }

    let loadingInstance: ReturnType<typeof ElLoading.service> | null = null

    try {
      isBatchDistributing.value = true
      loadingInstance = ElLoading.service({
        lock: true,
        text: '正在发起下发审批，请稍候...',
        background: 'rgba(0, 0, 0, 0.45)'
      })

      // 下发只允许经 submit-dispatch 走三级审批；指标状态由后端在终审通过后统一置为 DISTRIBUTED。
      // 不得在此处调用直发接口（batch-distribute 会绕过审批直接改状态）。
      await planStore.submitPlanForApproval(planId, {
        workflowCode: currentDispatchWorkflowCode.value
      })
      applyLocalCollegePlanPatch({
        status: 'PENDING' as Plan['status'],
        workflowStatus: 'IN_REVIEW',
        canWithdraw: true,
        currentStepName: '审批中'
      })
      applyLocalCollegePlanReportSummaryPatch('submitted')
      await refreshDistributionData()
      broadcastDistributionMutation({ todosChanged: true })
      ElMessage.success('已发起下发审批，审批通过后指标将正式下发')
    } catch (error) {
      logger.error('[IndicatorDistributeView] submit distribution approval failed:', error)
      ElMessage.error(error instanceof Error ? error.message : '发起下发审批失败，请重试')
    } finally {
      loadingInstance?.close()
      isBatchDistributing.value = false
    }
  }

  /**
   * 「发起下发审批」点击门禁（2026-10-31 用户定案「灰而可点」，同
   * useIndicatorAppraisal.unlockAppraisal 范式：点击 → 校验 → 不满足当场弹原因，
   * 满足才走原流程）。按钮不再用原生 disabled（原生 disabled 会吞掉点击事件），
   * 置灰观感由 is-disabled 样式类保持；点击进本 gate：
   * - 有条件不满足 → toast 弹第一条命中的原因（条件与优先级同按钮置灰判定，单一事实源）；
   * - 条件全满足 → 走既有 handleBatchDistribute（其内部守卫保留作双保险）。
   * 后端 assertXXX 守卫不动，本改动纯前端 UX 层。
   */
  const handleDistributionSubmitGate = (college: string) => {
    if (blockSuperadminWrite()) {
      return
    }
    const reason = distributionSubmitButtonStableDisabledReason.value
    if (reason) {
      ElMessage.warning(reason)
      return
    }
    void handleBatchDistribute(college)
  }

  // 获取学院下子指标的统一状态（用于判断显示哪些批量操作按钮，只统计当前部门下发的）
  const getCollegeStatus = (college: string) => {
    // 只统计当前部门下发给该学院的指标
    // 2026-11-05：战略部登录放宽为「本下发方 + 存量兼容」，职能部门登录口径不变。
    // 2026-12-14（切换器口径统一）：切换器视角下改用与表格同源的归口收口行集——
    // 否则别的归口线的已下发行会让本学院被误判为「已有已下发指标」，
    // 把「新增指标」入口挡掉（页面显示了行、却不让新增）。
    const childIndicators = strategicStore.indicators.filter(i => {
      if (i.isStrategic) {
        return false
      }
      if (switcherView.value) {
        const owningDept = resolveDispatchRowOwningDept({
          row: i,
          indicators: strategicStore.indicators,
          strategicDeptName: strategicDeptName.value,
          normalizeDepartmentName
        })
        if (normalizeDepartmentName(currentDept.value) !== owningDept) {
          return false
        }
      }
      if (
        !isDispatchOwnerVisible({
          loginRole: loginRole.value,
          ownerMatchesCurrentDept: i.ownerDept === currentDept.value
        })
      ) {
        return false
      }
      if (Array.isArray(i.responsibleDept)) {
        return i.responsibleDept.includes(college)
      }
      return i.responsibleDept === college
    })
    if (childIndicators.length === 0) {
      return { draft: 0, distributed: 0, pending: 0, approved: 0 }
    }

    // 统计各状态数量
    const statusCounts = {
      draft: 0,
      distributed: 0,
      pending: 0,
      approved: 0
    }

    childIndicators.forEach(i => {
      const status = getChildStatus(i as StrategicIndicator) as keyof typeof statusCounts
      if (status in statusCounts) {
        statusCounts[status]++
      }
    })

    return statusCounts
  }

  // 计算当前选中学院的整体状态（用于表头显示）
  // 统一对齐 /strategic-tasks：
  // 直接映射 plan.status，不再把 DRAFT 二次包装成“待下发”。
  const collegeOverallStatus = computed(() => {
    if (!selectedCollege.value) {
      return { label: '暂无指标', type: 'info' }
    }

    const status = getCollegeStatus(selectedCollege.value)
    const total = status.draft + status.distributed + status.pending + status.approved
    if (currentCollegePlanActionState.value === 'draft') {
      return { label: '草稿', type: 'info' }
    }

    if (currentCollegePlanActionState.value === 'distributed') {
      return { label: '已下发', type: 'success' }
    }

    if (currentCollegePlanActionState.value.startsWith('pending')) {
      return { label: '审批中', type: 'warning' }
    }

    if (total === 0) {
      return { label: '暂无指标', type: 'info' }
    }

    // plan 状态缺失时，再退回到内容态兜底。
    if (status.pending > 0) {
      return { label: '审批中', type: 'warning' }
    }
    if (status.draft > 0) {
      return { label: '草稿', type: 'info' }
    }
    if (status.distributed > 0 || status.approved > 0) {
      return { label: '已下发', type: 'success' }
    }

    return { label: '暂无指标', type: 'info' }
  })

  const currentCollegePlanStatusMeta = computed(() => {
    if (!selectedCollege.value) {
      return { label: '暂无指标', type: 'info' as const }
    }

    if (currentActiveCollegePlan.value) {
      return getPlanStatusDisplay(
        currentActiveCollegePlan.value.status || currentActiveCollegePlan.value.workflowStatus
      )
    }

    const planStatus = normalizedSelectedCollegePlanStatus.value
    if (planStatus) {
      return getPlanStatusDisplay(planStatus)
    }

    return collegeOverallStatus.value
  })

  // 2026-10-30 用户定案：下发管理页与站内任务页/指标填报页统一展示「当前填报周期」，
  // 由共享组件 ReportCycleTag 渲染。数据源 = 选中学院计划详情的 dispatchMonth
  // （后端按计划审批实例完成时刻所在月计算），与任务看板同源。
  const currentCollegeReportMonth = computed(() => {
    const raw = String(currentActiveCollegePlan.value?.dispatchMonth || '').trim()
    return /^\d{6}$/.test(raw) ? raw : ''
  })

  // 计算当前选中学院基础性任务下子指标的总权重
  // 2026-11-05：按「本次下发的下发方」口径统计（战略部 → 只统计战略发展部下发的子指标，
  // 不把职能部门历史存量计入），否则战略部永远凑不满 100。
  // 2026-11-13（归口锚定修正）：职能部门登录改按「归口可见行集」（与表格同源
  // collegeChildIndicators）统计——归口计划（functional_org_id=本部门）的子指标
  // owner=战略发展部，旧 ownerDept===本部门过滤会把它漏计（工学院×教务处
  // 已下发 100 却显示 0/100）。战略部登录保持「下发方自有行」口径不变（写路径零回归）。
  // 2026-12-14（切换器口径统一）：战略部登录 + 切换器切到某职能部门视角时，行集额外按
  // 「归口 == 视角部门」收口（getCurrentScopeCollegeIndicators），与本页表格行集同源。
  // 此前跨归口线加总 → 同一学院 5 条线 × 100 = 500（实测 500/100 红色超标）。
  // 非切换器视角（战略部总览 / 职能部门登录）口径不变。
  const collegeTotalWeight = computed(() => {
    if (!selectedCollege.value) {
      return 0
    }

    if (switcherView.value) {
      return getCurrentScopeCollegeIndicators(selectedCollege.value)
        .filter(isBasicTaskIndicator)
        .reduce((sum, indicator) => sum + Number(indicator.weight || 0), 0)
    }

    if (!isStrategicDeptLogin.value) {
      const collegeKey = normalizeDepartmentName(selectedCollege.value)
      const visibleRows = collegeChildIndicators.value.get(collegeKey) ?? []
      return visibleRows
        .filter(isBasicTaskIndicator)
        .reduce((sum, indicator) => sum + Number(indicator.weight || 0), 0)
    }

    return getDispatchOwnerCollegeIndicators(selectedCollege.value)
      .filter(isBasicTaskIndicator)
      .reduce((sum, indicator) => sum + Number(indicator.weight || 0), 0)
  })

  // 2026-10-27 用户反馈：编辑保存后的强制刷新会让指标短暂清空，权重合计
  // 瞬间跳到 0/100 再跳回——「基础性权重合计」tag 跟着闪。与下发按钮同款
  // 冻结：刷新期间沿用上一次稳定值。
  const lastStableCollegeTotalWeight = ref(0)
  watch(collegeTotalWeight, value => {
    if (!isRefreshingDistribution.value) {
      lastStableCollegeTotalWeight.value = value
    }
  })
  const collegeTotalWeightStable = computed(() =>
    isRefreshingDistribution.value ? lastStableCollegeTotalWeight.value : collegeTotalWeight.value
  )

  // 2026-10-31 缺陷修复：本 watch 必须在 collegeTotalWeight 声明之后创建——
  // watch 的 source（computed）创建时会同步求值一次，其 getter 条件性读取
  // collegeTotalWeight.value，提前创建会在热进入时命中 TDZ（详见上方注释）。
  watch(distributionSubmitButtonDisabledReason, reason => {
    if (!isRefreshingDistribution.value) {
      lastStableSubmitDisabledReason.value = reason
    }
  })

  // 下发/撤销统一处理函数
  const _handleDistributeOrWithdraw = (command: string) => {
    if (!selectedCollege.value) {
      return
    }

    if (command === 'distribute') {
      handleBatchDistribute(selectedCollege.value)
    } else if (command === 'withdraw') {
      handleBatchWithdraw(selectedCollege.value)
    }
  }

  // 单条指标进度审批也统一由工作流待办处理。

  // 查看详情
  const handleViewDetail = async (indicator: StrategicIndicator) => {
    const indicatorId = String(indicator.id ?? '').trim()
    const persistedIndicator = indicatorId
      ? strategicStore.indicators.find(item => String(item.id) === indicatorId)
      : null

    const detailIndicator: StrategicIndicator = {
      ...(persistedIndicator || indicator),
      ...indicator
    }

    currentDetailIndicator.value = detailIndicator
    detailDrawerVisible.value = true
  }

  const resolveSelectedCollegePlanDrivenChildStatus = (
    child: StrategicIndicator
  ): 'draft' | 'distributed' | 'pending' | 'approved' | null => {
    if (!selectedCollege.value) {
      return null
    }

    const belongsToSelectedCollege = Array.isArray(child.responsibleDept)
      ? child.responsibleDept.includes(selectedCollege.value)
      : child.responsibleDept === selectedCollege.value

    if (!belongsToSelectedCollege) {
      return null
    }

    switch (normalizedSelectedCollegePlanStatus.value) {
      case 'DRAFT':
      case 'RETURNED':
        return 'draft'
      case 'PENDING':
        return 'pending'
      case 'DISTRIBUTED':
        return 'distributed'
      default:
        return null
    }
  }

  // 获取子指标状态
  // 状态流转：draft(草稿) → distributed(已下发) → pending(待审批，下级提交后) → approved(已通过)
  // 打回后回到 distributed 状态，撤销后回到 draft 状态
  // 注意：这里的 pending 状态是指进度审批待审批（progressApprovalStatus），不是指标定义审核（lifecycle status 的 PENDING_REVIEW）
  // Legacy ACTIVE status is treated as equivalent to DISTRIBUTED
  const getChildStatus = (child: StrategicIndicator) => {
    const planDrivenStatus = resolveSelectedCollegePlanDrivenChildStatus(child)
    if (planDrivenStatus) {
      return planDrivenStatus
    }

    const normalizedStatus = String(child.status || '').toUpperCase()
    const statusMap: Record<string, string> = {
      DRAFT: 'draft',
      PENDING: 'pending',
      PENDING_REVIEW: 'pending',
      DISTRIBUTED: 'distributed',
      ACTIVE: 'distributed',
      APPROVED: 'approved',
      REJECTED: 'distributed'
    }
    if (normalizedStatus) {
      return statusMap[normalizedStatus] ?? 'draft'
    }

    // fallback：兼容本地 statusAudit 推导
    const audit = child.statusAudit || []
    if (audit.length === 0) {
      return 'draft'
    }
    const lastAudit = audit[audit.length - 1]
    if (!lastAudit) {
      return 'draft'
    }
    const lastAction = lastAudit.action
    if (lastAction === 'submit') {
      return 'pending'
    }
    if (lastAction === 'approve') {
      return 'approved'
    }
    if (lastAction === 'reject') {
      return 'distributed'
    }
    if (lastAction === 'distribute') {
      return 'distributed'
    }
    if (lastAction === 'withdraw') {
      return 'draft'
    }
    return 'draft'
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

  const getChildLifecycleStatus = (child: StrategicIndicator) => {
    const normalizedStatus = String(child.status || '').toUpperCase()
    const statusMap: Record<string, string> = {
      DRAFT: 'draft',
      PENDING: 'pending',
      PENDING_REVIEW: 'pending',
      DISTRIBUTED: 'distributed',
      ACTIVE: 'distributed',
      APPROVED: 'approved',
      REJECTED: 'distributed'
    }
    if (normalizedStatus) {
      return statusMap[normalizedStatus] ?? 'draft'
    }

    const audit = child.statusAudit || []
    if (audit.length === 0) {
      return 'draft'
    }
    const lastAudit = audit[audit.length - 1]
    if (!lastAudit) {
      return 'draft'
    }
    const lastAction = lastAudit.action
    if (lastAction === 'submit') {
      return 'pending'
    }
    if (lastAction === 'approve') {
      return 'approved'
    }
    if (lastAction === 'reject') {
      return 'distributed'
    }
    if (lastAction === 'distribute') {
      return 'distributed'
    }
    if (lastAction === 'withdraw') {
      return 'draft'
    }
    return 'draft'
  }

  /**
   * 该子指标是否由「本次下发方」拥有（可写）。
   *
   * 2026-11-05（codex P1-1）：可见性已按「战略部可见全部」放宽（isDispatchOwnerVisible），
   * 但写闸门若只看「计划状态=draft + 指标状态=draft」，战略部就能改写/删除**职能部门 owner
   * 的存量行** —— 而需求 4 要求存量保留为只读历史。
   * 因此可见性放宽、写入收紧：只有归属本次下发方的行才可写。
   *
   * 职能部门登录时 dispatchOwnerDept 等于当前部门，本判定与改造前的
   * 「ownerDept === 当前部门」逐字等价 → 职能部门视角零变化。
   */
  const isDispatchOwnedChild = (child: StrategicIndicator | undefined): boolean => {
    if (!child) {
      return false
    }
    return canWriteDispatchOwnedRow({
      loginRole: loginRole.value,
      rowOwnerDept: readIndicatorOwnerDept(child) || '',
      dispatchOwnerDept: dispatchOwnerDept.value
    })
  }

  const canManageChildDraft = (child: StrategicIndicator | undefined): boolean => {
    if (!child || !canEditChild.value) {
      return false
    }

    // 该页面按“学院维度”统一下发与撤回；
    // 一旦学院整体已进入待审批/进行中，不再允许对单条草稿指标做逐条编辑或删除。
    if (currentCollegePlanActionState.value !== 'draft') {
      return false
    }

    // 2026-11-05（codex P1-1）：只允许改「本次下发方」的指标，其余（职能部门 owner 的存量行）只读。
    if (!isDispatchOwnedChild(child)) {
      return false
    }

    return getChildStatus(child) === 'draft'
  }

  const canDeletePersistedChild = (child: StrategicIndicator | undefined): boolean => {
    return canManageChildDraft(child)
  }

  // 获取状态标签类型
  const _getStatusTagType = (status: string) => {
    switch (status) {
      case 'draft':
        return 'info' // 草稿 - 灰色 (Element Plus info 是灰色)
      case 'distributed':
        return 'primary' // 已下发 - 蓝色 (Element Plus primary 是蓝色)
      case 'active':
        return 'primary' // 已下发 (legacy) - 蓝色
      case 'pending':
        return 'warning' // 待审批 - 橙色
      case 'approved':
        return 'success' // 已通过 - 绿色
      default:
        return 'info'
    }
  }

  // 获取状态文本
  const _getStatusText = (status: string) => {
    switch (status) {
      case 'draft':
        return '草稿'
      case 'distributed':
        return '已下发'
      case 'active':
        return '已下发' // Legacy ACTIVE status
      case 'pending':
        return '审批中'
      case 'approved':
        return '已通过'
      default:
        return '已下发'
    }
  }

  // 格式化学院显示（完整列表）
  const _formatColleges = (depts: string | string[] | undefined): string => {
    if (!depts) {
      return '-'
    }
    if (Array.isArray(depts)) {
      return depts.join('、')
    }
    return depts.split(',').join('、')
  }

  // 格式化学院显示（简短版，超过2个显示+N）
  const _formatCollegesShort = (depts: string | string[] | undefined): string => {
    if (!depts) {
      return '-'
    }
    const arr = Array.isArray(depts) ? depts : depts.split(',')
    if (arr.length <= 2) {
      return arr.join('、')
    }
    return `${arr.slice(0, 2).join('、')} +${arr.length - 2}`
  }

  // 解析学院字符串为数组（用于编辑时）
  const parseColleges = (depts: string | string[] | undefined): string[] => {
    if (!depts) {
      return []
    }
    if (Array.isArray(depts)) {
      return depts
    }
    return depts.split(',')
  }

  // 获取任务类型对应的颜色（基于指标的type2：发展性/基础性）
  const _getTaskTypeColor = (type2: string) => {
    return type2 === '发展性' ? '#409EFF' : '#67C23A'
  }

  // 获取指标类型颜色（定性/定量）
  const _getIndicatorTypeColor = (type1: string) => {
    return type1 === '定性'
      ? 'var(--color-qualitative, #9333ea)'
      : 'var(--color-quantitative, #0891b2)'
  }

  // 处理子指标类型变更
  const _handleChildTypeChange = async (
    child: NewChildIndicator | StrategicIndicator,
    newType: '定量' | '定性'
  ) => {
    // 检查状态：只有草稿状态才能编辑
    if (!('isNew' in child && child.isNew)) {
      const status = getChildStatus(child as StrategicIndicator)
      if (status !== 'draft') {
        ElMessage.warning('只有草稿状态的指标才能编辑，请先撤销下发')
        return
      }
    }

    if ('isNew' in child && child.isNew) {
      child.type1 = newType
      child.targetProgress = newType === '定量' ? 100 : 0
    } else {
      const indicator = child as StrategicIndicator
      const updates: Partial<StrategicIndicator> = {
        type1: newType,
        isQualitative: newType === '定性',
        targetValue: newType === '定量' ? 100 : 0
      }
      await strategicStore.updateIndicator(indicator.id.toString(), updates)
      await refreshDistributionData()
    }

    ElMessage.success(`已切换为${newType}指标`)
  }

  // ================== 表格数据类型 ==================

  // 表格行数据类型
  interface TableRowData {
    type: 'child' | 'new-child' | 'indicator-only' // indicator-only 表示没有子指标的父指标
    taskTitle: string
    // 父指标；孤儿子指标（父指标被软删 / 非根 / 不属于本部门）无可见父指标时为空
    indicator?: StrategicIndicator | undefined
    child?: StrategicIndicator | NewChildIndicator // 子指标
    parentIndicatorId: string
    rowIndex?: number // 新增子指标的索引
  }

  // ================== 学院视图数据 ==================

  // 2026-10-27 用户定案（草稿隔离 + 三列同源）：下发页的自评进度/进度说明/上报资料列
  // 与战略任务管理页同一数据源——报告列表接口返回的「当期轮次」明细覆盖到子指标行。
  // 不再直接展示计划详情内嵌的 pending 字段：草稿期那会外泄学院未提交的填报内容，
  // 且审批全部通过后计划详情当期上下文为空会导致三列整列空白。
  //
  // 2026-12-14（切换器口径统一 · 修「自评进度」「上报资料」整列「—」）：
  // 实测根因是「**空明细草稿抢占 currentReport**」——planApi 的 currentReport 选取
  // 遵循「可编辑草稿优先」（2026-10-24 填报入口定案，**不能改全局函数**），
  // 但下发页是**只读展示**场景：学院开了个还没填任何明细的草稿（DRAFT，
  // indicatorDetails 为空）时，该草稿会抢占 currentReport → 明细 map 为空 →
  // 上一轮已上报轮次的自评进度/附件被整片遮蔽 → 两列整列「—」。
  //
  // 修法（视图层局部，不动全局取值口径）：本页的明细覆盖源改为
  // 「currentReport 若为**空明细草稿**则回退到有明细的轮次」。
  // 填报页的草稿优先语义完全不受影响（它读的是 planApi 的原始返回值）。
  const collegeReportDetailByIndicatorId = computed(() => {
    const map = new Map<string, Record<string, unknown>>()
    const summary = currentCollegePlanReportSummary.value
    const hasReportDetails = (report: { indicatorDetails?: unknown } | null | undefined): boolean =>
      Array.isArray(report?.indicatorDetails) && report.indicatorDetails.length > 0

    const isEmptyDraft = (report: { status?: unknown; indicatorDetails?: unknown } | null) => {
      if (!report) {
        return false
      }
      const normalizedStatus = String(report.status || '')
        .trim()
        .toUpperCase()
      return ['DRAFT', 'REJECTED'].includes(normalizedStatus) && !hasReportDetails(report)
    }

    // 收集明细来源：
    // - currentReport 不是空明细草稿 → 用它（常规路径，行为不变）；
    // - currentReport 是空明细草稿 → 改用「该计划下所有有明细的轮次」**合并**
    //   （collegeReportsWithDetails 已按更新时间倒序，后轮次覆盖前轮次）。
    //
    // ⚠️ 必须**合并**而非只取一个轮次：实测同一学院同月的多个轮次里，
    // 较新的轮次可能只含部分指标的明细（如 report 19 只有 2 条、report 2 有 3 条），
    // 只取一个会让另一批指标整列落空「—」。
    const sourceReports: Array<{ indicatorDetails?: unknown }> = isEmptyDraft(summary)
      ? (collegeReportsWithDetails.value.filter(hasReportDetails) as Array<{
          indicatorDetails?: unknown
        }>)
      : summary
        ? [summary as { indicatorDetails?: unknown }]
        : []

    sourceReports.forEach(report => {
      const details = report.indicatorDetails
      if (!Array.isArray(details)) {
        return
      }
      details.forEach((detail: Record<string, unknown>) => {
        const indicatorId = detail?.indicatorId
        if (indicatorId !== undefined && indicatorId !== null) {
          map.set(String(indicatorId), detail)
        }
      })
    })
    return map
  })

  const applyCollegeReportDetailOverlay = (child: StrategicIndicator): StrategicIndicator => {
    const detail = collegeReportDetailByIndicatorId.value.get(String(child.id))
    if (!detail) {
      return child
    }
    const remark = String(detail.description ?? detail.comment ?? '').trim()
    const attachments = detail.attachments
    return {
      ...child,
      selfRating: (detail.selfRating as string | null) || child.selfRating,
      pendingRemark: remark || child.pendingRemark || null,
      pendingAttachments: Array.isArray(attachments)
        ? attachments
            .map((attachment: { fileName?: unknown; url?: unknown }) =>
              String(attachment?.fileName || attachment?.url || '')
            )
            .filter(Boolean)
        : child.pendingAttachments,
      pendingAttachmentDetails: Array.isArray(attachments)
        ? (attachments as StrategicIndicator['pendingAttachmentDetails'])
        : child.pendingAttachmentDetails
    }
  }

  // 学院视图表格数据（与左侧「N 个子指标」计数同源）
  const collegeTableData = computed<TableRowData[]>(() => {
    if (!selectedCollege.value) {
      return []
    }

    const data: TableRowData[] = []
    const indicators = collegeIndicators.value
    // 单一事实源：按学院归一化名取子指标集合（计数与表格用同一份数据）
    const collegeKey = normalizeDepartmentName(selectedCollege.value)
    const collegeChildren = collegeChildIndicators.value.get(collegeKey) ?? []
    const renderedChildIds = new Set<string>()

    indicators.forEach(indicator => {
      const indicatorId = String(indicator.id)

      // 获取下发给该学院的子指标（父指标可见时，按父指标归组）
      const children = collegeChildren.filter(
        child => String(child.parentIndicatorId ?? '') === indicatorId
      )

      // 获取新增的子指标（只显示分配给当前学院的）
      const newChildren = (newChildIndicators[indicatorId] || []).filter(nc =>
        nc.college.includes(selectedCollege.value!)
      )

      // 仅显示真实存在的子指标和正在新增的子指标，不再为“尚未分解”的父指标补空占位行
      children.forEach(child => {
        renderedChildIds.add(String(child.id))
        data.push({
          type: 'child',
          taskTitle: indicator.taskContent || '',
          indicator,
          child: applyCollegeReportDetailOverlay(child),
          parentIndicatorId: indicatorId
        })
      })

      newChildren.forEach((newChild, newIdx) => {
        // 查找原始索引
        const originalIdx = (newChildIndicators[indicatorId] || []).findIndex(
          nc => nc.id === newChild.id
        )
        data.push({
          type: 'new-child',
          taskTitle: indicator.taskContent || '',
          indicator,
          child: newChild,
          parentIndicatorId: indicatorId,
          rowIndex: originalIdx >= 0 ? originalIdx : newIdx
        })
      })
    })

    // 孤儿子指标兜底（2026-10-27）：父指标不可见（被软删 / 非根 / 不属于本部门）时，
    // 子指标仍要成行渲染，否则会出现「左侧计数 1、右侧表格 No Data」。
    collegeChildren.forEach(child => {
      const childId = String(child.id)
      if (renderedChildIds.has(childId)) {
        return
      }
      data.push({
        type: 'child',
        taskTitle: child.taskContent || '',
        indicator: undefined,
        child: applyCollegeReportDetailOverlay(child),
        parentIndicatorId: String(child.parentIndicatorId ?? '')
      })
    })

    return data
  })

  // ==================== 子指标进度等级（与战略任务管理页共用后端能力） ====================
  // 业务口径与战略任务管理页一致：计划正式下发后才能调整进度等级；
  // 写权限当前仅战略部负责人/分管校领导/系统管理员（后端校验），职能部门后续放开时只需调整 canEditChildManualAlert。
  const MANUAL_ALERT_WRITE_ROLES = [
    'ROLE_STRATEGY_DEPT_HEAD',
    'ROLE_VICE_PRESIDENT',
    'ROLE_SYSTEM_ADMIN'
  ]
  const childManualAlertLevels = ref<Record<string, ManualAlertSeverity>>({})
  const savingChildManualAlertId = ref<string | null>(null)
  const isLoadingChildManualAlerts = ref(false)

  const canEditChildManualAlert = computed(() => {
    const roles = (authStore.user as { roles?: unknown } | null)?.roles
    if (!Array.isArray(roles)) {
      return false
    }
    const normalized = roles.map(role =>
      String(role ?? '')
        .trim()
        .toUpperCase()
    )
    return normalized.some(role => MANUAL_ALERT_WRITE_ROLES.includes(role))
  })

  // 2026-10-18 用户定案：审核进度是上报审批过程中的状态——
  // 仅「计划已下发 + 上报审批流程进行中」可调整；平时（流程未发起/已结束/已回退）锁死。
  const childManualAlertWorkflowInFlight = computed(() =>
    ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(
      normalizedCurrentActiveCollegeWorkflowStatus.value
    )
  )

  const childManualAlertEditable = computed(
    () =>
      canEditChildManualAlert.value &&
      normalizedSelectedCollegePlanStatus.value === 'DISTRIBUTED' &&
      childManualAlertWorkflowInFlight.value
  )

  const childManualAlertLockHint = computed(() => {
    if (normalizedSelectedCollegePlanStatus.value !== 'DISTRIBUTED') {
      return MANUAL_ALERT_LOCKED_HINT
    }
    return MANUAL_ALERT_WORKFLOW_LOCKED_HINT
  })

  const getChildManualAlertSeverity = (
    child: StrategicIndicator | NewChildIndicator | null | undefined
  ): ManualAlertSeverity => {
    if (!child) {
      return null
    }
    const key = String(child.id)
    return childManualAlertLevels.value[key] ?? null
  }

  const loadChildManualAlertLevels = async () => {
    const ids = collegeTableData.value
      .map(row => (row.type === 'child' ? row.child?.id : undefined))
      .filter((id): id is number => typeof id === 'number' && Number.isFinite(id) && id > 0)
    if (ids.length === 0 || isLoadingChildManualAlerts.value) {
      return
    }

    isLoadingChildManualAlerts.value = true
    try {
      const levels = await alertApi.getManualAlertLevels(ids)
      const next: Record<string, ManualAlertSeverity> = {}
      ids.forEach(id => {
        const severity = levels[String(id)] ?? levels[id] ?? null
        next[String(id)] = severity
      })
      childManualAlertLevels.value = next
    } catch (error) {
      logger.warn('[IndicatorDistributeView] 加载子指标进度等级失败（不影响其它功能）:', error)
    } finally {
      isLoadingChildManualAlerts.value = false
    }
  }

  watch(
    () => collegeTableData.value.map(row => (row.type === 'child' ? row.child?.id : '')).join(','),
    () => {
      void loadChildManualAlertLevels()
    },
    { immediate: true }
  )

  const handleChildManualAlertChange = async (
    child: StrategicIndicator,
    selectedSeverity: Exclude<ManualAlertSeverity, null> | ''
  ) => {
    if (blockSuperadminWrite()) {
      return
    }
    // '' 表示未评定，存储时落库为 null（与战略任务管理页同一套口径）
    const severity: ManualAlertSeverity = selectedSeverity === '' ? null : selectedSeverity
    const previousSeverity = childManualAlertLevels.value[String(child.id)] ?? null
    if (previousSeverity === severity) {
      return
    }

    const label = getChildManualAlertLabel(severity)

    try {
      await ElMessageBox.confirm(
        `确认将「${child.name || '该子指标'}」的进度等级调整为「${label}」？确认后会通知对应下级部门。`,
        '调整进度等级',
        {
          confirmButtonText: '确认调整',
          cancelButtonText: '取消',
          type: severity ? 'warning' : 'info'
        }
      )

      savingChildManualAlertId.value = String(child.id)
      await alertApi.setManualAlertLevel(String(child.id), severity)
      childManualAlertLevels.value = {
        ...childManualAlertLevels.value,
        [String(child.id)]: severity
      }
      ElMessage.success(severity ? '进度等级已调整，并已通知对应下级部门' : '进度等级已恢复未评定')
      // 2026-10-07 实际回源：同步共享指标仓库并广播（含看板域），任务页鉴定
      // 等级列与看板告警统计立即收敛，不再等下一次全量刷新
      strategicStore.patchIndicator(String(child.id), { manualAlertSeverity: severity })
      requestGlobalDataRefresh({
        source: 'indicator-distribution-mutation',
        silent: true,
        domains: ['indicator', 'dashboard']
      })
    } catch (error) {
      if (error !== 'cancel' && error !== 'close') {
        ElMessage.error(
          error instanceof Error && error.message ? error.message : '进度等级调整失败'
        )
      }
    } finally {
      savingChildManualAlertId.value = null
    }
  }

  const getChildManualAlertLabel = (severity: ManualAlertSeverity): string => {
    if (severity === 'AHEAD') {
      return '超前完成'
    }
    if (severity === 'NORMAL') {
      return '正常'
    }
    if (severity === 'WARNING') {
      return '滞后'
    }
    return '未评定'
  }

  const getChildManualAlertTagType = (
    severity: ManualAlertSeverity
  ): 'success' | 'info' | 'warning' | 'danger' => {
    if (severity === 'AHEAD' || severity === 'NORMAL') {
      return 'success'
    }
    if (severity === 'WARNING') {
      return 'warning'
    }
    return 'info'
  }

  // 获取行的 class 名称（用于标识新增子指标行）
  const getRowClassName = ({ row }: { row: TableRowData }) => {
    if (row.type === 'child' && isDeletingChild(row.child as StrategicIndicator | undefined)) {
      return 'deleting-child-row'
    }

    if (row.type === 'new-child') {
      return 'new-child-row'
    }
    return ''
  }

  const currentDetailId = computed(() => currentDetailIndicator.value?.id ?? null)

  return {
    // 2026-12-09：超级管理员组织只读查看者（写按钮置灰 + tooltip）
    superadminReadOnly,
    superadminReadOnlyTip,
    _addNewChildRow,
    _canAddIndicator,
    _distributeNewChildren,
    _formatColleges,
    _formatCollegesShort,
    _getChildIndicators,
    _getIndicatorTypeColor,
    _getPendingChildCount,
    _getStatusTagType,
    _getStatusText,
    _getTaskTypeColor,
    _handleChildTypeChange,
    _handleCollegeSelectBlur,
    _handleCollegeSelectClose,
    _handleDistributeOrWithdraw,
    _isReadOnly,
    _newIndicatorList,
    _selectParentSpanMethod,
    _selectingParentForIndex,
    addRowFormRef,
    addingParentId,
    applyLocalCollegePlanPatch,
    applyLocalCollegePlanReportSummaryPatch,
    approvalDrawerPlan,
    approvalFlowStatusMeta,
    hasMyPendingApprovalTasks,
    approvalIndicators,
    approvalPreviewLoading,
    approvalSetupDialogVisible,
    approvalSubmitComment,
    approvalStatusPopoverLoading,
    approvalSubmitting,
    approvalWorkflowPreview,
    approvalWorkflowReportSummary,
    authStore,
    availableParentIndicators,
    buildTaskTypeMap,
    canCurrentUserApproveCurrentPlan,
    canCurrentUserSubmitCurrentDepartmentDistribution,
    canDeletePersistedChild,
    canEditChild,
    canEditCurrentCollegePlan,
    canManageChildDraft,
    canWithdrawCurrentCollegePlan,
    cancelAddIndicator,
    cancelChildEdit,
    collegeDropdownVisible,
    collegeIndicators,
    collegeOverallStatus,
    collegeTableData,
    collegeTotalWeight,
    collegeTotalWeightStable,
    // ===== 子指标进度等级（与战略任务管理页同一后端能力；写权限后续按角色放开）=====
    canEditChildManualAlert,
    childManualAlertEditable,
    childManualAlertLockHint,
    childManualAlertLevels,
    getChildManualAlertLabel,
    getChildManualAlertSeverity,
    getChildManualAlertTagType,
    handleChildManualAlertChange,
    savingChildManualAlertId,
    // 2026-12-14（切换器口径统一）：导出路径按归口收口时需要与表格同源的行集
    collegeChildIndicators,
    colleges,
    switcherView,
    closeCopyIndicatorsDialog,
    confirmDepartmentPlanApprovalSubmission,
    copyClearExisting,
    copyIndicatorDialogVisible,
    copyIndicatorsFromCollege,
    copySourceCollege,
    copySourceCollegeOptions,
    currentActiveCollegePlan,
    currentApprovalApproverName,
    currentApprovalCandidateNames,
    currentApprovalEntityId,
    currentApprovalEntityType,
    currentApprovalFlowName,
    currentApprovalStepName,
    currentApprovalStepPreview,
    currentApprovalType,
    currentApprovalWorkflowCode,
    currentApprovalWorkflowStatus,
    currentCollegePlanActionState,
    currentCollegePlanReportSummary,
    currentCollegePlanReportUiStatus,
    currentCollegePlanStatusMeta,
    currentCollegeReportMonth,
    currentCollegeWorkflowDetail,
    currentDepartmentOrgId,
    currentDepartmentOrgIdFromTable,
    currentDepartmentPlan,
    // 2026-11-05（codex P2-4）：导入来源必须是「本次下发方」——
    // 后端已收紧为「来源组织必须是战略部」，若仍传视角部门，切到职能部门/学院视角时导入必被拒。
    dispatchOwnerOrgId,
    dispatchOwnerDept,
    currentDepartmentPlanDetails,
    currentDepartmentPlanIndicators,
    currentDept,
    currentDetailIndicator,
    reportHistoryOpen,
    currentDetailId,
    currentDispatchWorkflowCode,
    currentPlanTaskTypeMap,
    currentSelectedCollegePlan,
    currentSelectedCollegePlanDetails,
    currentUserNormalizedRoleCodes,
    currentUserOrgId,
    currentUserPermissionCodes,
    currentUserRoleCodes,
    deletingChildId,
    departmentAliasNameMap,
    detailDrawerVisible,
    distributionApprovalButtonText,
    distributionApprovalButtonType,
    distributionRecordCount,
    distributionSubmitButtonDisabledReason,
    distributionSubmitButtonStableDisabledReason,
    distributionSubmitButtonText,
    distributionSubmitButtonType,
    editingChildField,
    editingChildId,
    editingChildValue,
    editingNewChildId,
    filteredColleges,
    formatDetailDate,
    getChildLifecycleStatus,
    getChildStatus,
    getCollegeChildCount,
    getCollegeStatus,
    getDeptNameByOrgId,
    getDisplayedReportedProgress,
    getIndicatorTaskId,
    getIndicatorTypeLabel,
    getMyCollegeIndicators,
    getOrgIdByDeptName,
    getPlanIndicatorNumber,
    getPlanIndicatorText,
    getRowClassName,
    handleApprovalRefresh,
    handleApprovalStatusPopoverShow,
    handleBatchDistribute,
    handleDistributionSubmitGate,
    handleBatchWithdraw,
    handleChildDblClick,
    handleCloseApprovalSetupDialog,
    handleGlobalMousedown,
    handleNewChildRowClick,
    handleOpenApproval,
    handleParentIndicatorChange,
    handleViewDetail,
    hasCurrentCollegePendingApproval,
    isAddingIndicator,
    isBasicTaskIndicator,
    isBatchDistributing,
    isCollegeSidebarLoading,
    isCurrentUserReporter,
    isDeletingChild,
    isFunctionalDept,
    isFunctionalDeptLogin,
    isInteractingWithCollegeSelect,
    isQualitativeIndicator,
    isSameDepartment,
    isSavingChildCell,
    isSavingIndicator,
    isStrategicDept,
    isStrategicDeptLogin,
    canOperateDistribution,
    canWriteDistribution,
    canWithdrawDistribution,
    lastEditTime,
    latestCollegePlanReportSummary,
    loadCurrentCollegePlanReportSummary,
    loadCurrentDepartmentPlanDetails,
    loadCurrentDepartmentPlanTaskTypeMap,
    loadCurrentSelectedCollegePlanDetails,
    matchesCurrentDepartmentPlanContext,
    matchesCurrentSelectedCollegePlanContext,
    matchesDepartment,
    newChildIndicators,
    newIndicatorForm,
    normalizeDepartmentName,
    normalizeIndicatorTypeLabel,
    normalizePreviewCandidateDisplayName,
    normalizeTaskTypeToCategory,
    normalizeWorkflowStepName,
    normalizedCurrentActiveCollegeWorkflowStatus,
    normalizedCurrentDepartmentPlanStatus,
    normalizedSelectedCollegePlanStatus,
    openAddIndicatorForm,
    openCopyIndicatorsDialog,
    openDistributionApprovalSetupDialog,
    orgStore,
    pageBootstrapPromise,
    parseColleges,
    pendingApprovalCount,
    pendingCollegePlanUiState,
    planStore,
    plansWithIndicators,
    preloadCurrentCollegeWorkflowDetail,
    receivedParentIndicators,
    refreshDistributionData,
    refreshDistributionPromise,
    removeChildIndicator,
    removeNewChildRow,
    resetApprovalSetupDialog,
    resolveCurrentStepExpectedRoleCodes,
    resolveIndicatorTaskType,
    resolveParentTargetProgress,
    resolvePlanYear,
    routeApprovalPlan,
    saveChildEdit,
    saveNewIndicator,
    savingChildField,
    savingChildId,
    searchKeyword,
    secondaryApprovalEntityId,
    secondaryApprovalEntityType,
    selectParentDialogVisible,
    selectParentIndicator,
    selectParentTableData,
    selectedCollege,
    selectedCollegePlanUiStatus,
    strategicStore,
    shouldShowReportedProgress,
    syncSelectedCollegeFromApprovalRoute,
    taskApprovalVisible,
    timeContext,
    validateAndSaveNewChild,
    waitForPageBootstrap,
    withdrawButtonDisabled,
    withdrawButtonDisabledReason,
    withdrawButtonType,
    withdrawButtonVisible
  }
}
