import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import {
  Plus,
  View,
  Download,
  Delete as _Delete,
  ArrowDown as _ArrowDown,
  Promotion,
  RefreshLeft,
  Check,
  Close,
  Upload,
  Edit,
  Refresh
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { UploadProps, UploadUserFile } from 'element-plus'
import type { ElTable } from 'element-plus'
/* eslint-disable no-restricted-syntax -- Backend-aligned types */
import type {
  StrategicTask as _StrategicTask,
  StrategicIndicator,
  Plan,
  Attachment
} from '@/shared/types'
/* eslint-enable no-restricted-syntax */
import { useStrategicStore } from '@/features/task/model/strategic'
import { useAuthStore } from '@/features/auth/model/store'
import { useTimeContextStore } from '@/shared/lib/timeContext'
import { useApprovalStore } from '@/features/approval/model/store'
import { useApprovalRouteAutopen, notifyApprovalStateRefresh } from '@/features/approval/lib'
import { resolveIndicatorYear } from '@/shared/lib/utils/indicatorYear'
import {
  getProgressStatus,
  getProgressColor as _getProgressColor,
  getStatusTagType as _getStatusTagType
} from '@/shared/lib/utils'
import { useOrgStore } from '@/features/organization/model/store'
import { usePlanStore } from '@/features/plan/model/store'
import { indicatorFillApi } from '@/features/plan/api/planApi'
import {
  findEarliestUnfilledReportMonth,
  isLockingPlanReportStatus,
  resolvePlanReportEntryLock,
  type PlanReportEntryLockState
} from '@/features/indicator/model/planReportEntryLock'
import {
  buildSelfRatingGateMessage,
  collectExistingAttachmentIds,
  resolveBatchSelfRating,
  resolveSavedSelfRating
} from '@/features/indicator/lib/reportBatch'
import {
  resolveReportSubmitLockReason,
  isReportReturnedChainAlive,
  isReportReturnedToSubmitter,
  isReportAtFirstApprovalStage
} from '@/features/indicator/lib/reportSubmitGate'
// 2026-11-13（学院上报按归口部门分批提交）：归属部门口径的纯函数（选项聚合/行过滤）
import {
  aggregateFunctionalDeptOptions,
  filterRowsByFunctionalDept,
  normalizeFunctionalDeptSelection,
  resolveFunctionalOrgIdForContext,
  resolveParentFunctionalDeptName,
  resolveSelectedFunctionalDeptOption,
  type FunctionalDeptOption,
  type ParentFunctionalBrief
} from '@/features/indicator/lib/functionalDeptScope'
import { getUsersByOrgId } from '@/features/user/api/query'
// 2026-11-25（看板来源归属修复）：父指标归口水合抽到共享 parentIndicatorCore，与数据看板同源避免两处漂移
import {
  fetchParentIndicatorCores,
  type ParentIndicatorCore
} from '@/features/indicator/model/parentIndicatorCore'
import { ApprovalProgressDrawer } from '@/features/approval'
import { approveTask, rejectTask } from '@/features/workflow/api'
import { getWorkflowDefinitionPreviewByCode } from '@/features/workflow/api'
import {
  getWorkflowInstanceDetail,
  getWorkflowInstanceDetailByBusiness
} from '@/features/workflow/api/queries'
import type {
  WorkflowDefinitionPreviewResponse,
  WorkflowInstanceDetailResponse,
  WorkflowTaskResponse
} from '@/features/workflow/api/types'
import { useDataValidator } from '@/shared/lib/validation/dataValidator'
import { showCriticalErrorNotice } from '@/shared/lib/criticalErrorNotice'
import { markErrorHandled } from '@/shared/lib/utils/errorToast'
// 2026-11-26（模板动态行）：下载填报导入模板的数据行 = 当前视角真实已下发子指标
import type {
  ReportFillDynamicTemplateRow,
  ReportFillTemplateVariant
} from '@/features/import/lib/reportFillImportTemplate'
import { getPlanStatusDisplay, normalizePlanStatus } from '@/features/task/lib/planStatus'
import type { StatusTagType } from '@/shared/lib/utils/formatters'
import { formatPendingApprovalLabel } from '@/shared/lib/utils/workflowStepLabel'
import { logger } from '@/shared/lib/utils/logger'
import { apiClient, apiService } from '@/shared/api'
import { buildQueryKey, invalidateQueries } from '@/shared/lib/utils/cache'
import {
  GLOBAL_DATA_REFRESH_REQUEST_EVENT,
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
import {
  filterIndicatorsForViewerRole,
  getIndicatorTargetOrgId
} from '@/features/indicator/lib/scope'
import {
  isCollegePlanCandidate,
  resolveCollegePlanSourceDept
} from '@/features/indicator/lib/collegePlanModule'
import {
  buildCollegePlanLineSnapshots,
  mergeCollegeLineRows,
  resolveCollegeAggregateDispatchMonth,
  resolveCollegeLinePlanIdByFunctionalDept,
  selectCollegeFillRows,
  type CollegePlanLineSource
} from '@/features/indicator/lib/collegeMultiLineRowset'
import { canViewReceivedPlanContent as canViewReceivedPlanContentByStatus } from '@/features/indicator/lib/visibility'
import {
  PROGRESS_APPROVAL_STATUS_VALUES,
  type ProgressApprovalStatusValue
} from '@/shared/config/validationRules'
import {
  isSuperadminReadOnlyViewer,
  SUPERADMIN_READONLY_TIP
} from '@/5-shared/lib/permissions/strategicOrgAccess'

interface PersistedIndicatorDraft {
  indicatorId: string
  progress: number
  remark: string
  attachments: string[]
  attachmentDetails?: Attachment[]
  savedAt: string
}

interface ReportUploadFile extends UploadUserFile {
  attachmentId?: number
}

interface DisplayAttachmentItem {
  name: string
  url: string
  attachmentId?: number
}

class AttachmentUploadError extends Error {
  cause: unknown

  constructor(message: string, cause: unknown) {
    super(message)
    this.name = 'AttachmentUploadError'
    this.cause = cause
  }
}

// --- 自定义指令，用于自动聚焦 ---
const vFocus = {
  mounted: (el: HTMLElement) => {
    const input = el.querySelector('input') || el.querySelector('textarea')
    if (input) {
      input.focus()
    } else {
      el.focus()
    }
  }
}

export interface IndicatorListViewProps {
  viewingRole?: string
  viewingDept?: string
}

export function useIndicatorListView(props: IndicatorListViewProps) {
  // 使用共享 Store
  const strategicStore = useStrategicStore()
  const authStore = useAuthStore()
  const timeContext = useTimeContextStore()
  const approvalStore = useApprovalStore()
  const planStore = usePlanStore()
  const orgStore = useOrgStore()
  const indicatorRefreshTick = ref(0)
  let globalDataRefreshPromise: Promise<void> | null = null

  // 内部刷新信号（可通过暴露给子组件，或在 computed 强制依赖它）
  // 注意：不要去 watch 这个值再调用 refresh()，否则会死循环！
  const currentUserId = computed(() => Number(authStore.user?.userId ?? 0))
  const currentDraftOwnerKey = computed(() => {
    const userId = authStore.user?.userId ?? authStore.user?.id
    const username = authStore.user?.username ?? authStore.userName
    const orgId = authStore.user?.orgId ?? authStore.user?.department
    const ownerParts = [userId, username, orgId].filter(
      value => value !== undefined && value !== null && value !== ''
    )
    return ownerParts.length > 0 ? ownerParts.join(':') : 'anonymous'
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
  const currentUserOrgId = computed(() => {
    const rawOrgId = Number((authStore.user as { orgId?: string | number } | null)?.orgId ?? NaN)
    return Number.isFinite(rawOrgId) && rawOrgId > 0 ? rawOrgId : 0
  })

  const isCurrentUserReporter = computed(() => {
    const user = authStore.user as {
      username?: unknown
      realName?: unknown
      name?: unknown
      roles?: unknown
    } | null

    const username = String(user?.username ?? '')
      .trim()
      .toLowerCase()
    const realName = String(user?.realName ?? user?.name ?? '').trim()
    const roles = Array.isArray(user?.roles)
      ? user!.roles
          .map(role => (typeof role === 'string' ? role.trim().toUpperCase() : ''))
          .filter(Boolean)
      : []

    return (
      roles.includes('ROLE_REPORTER') || username.endsWith('_report') || realName.includes('填报人')
    )
  })

  function getIndicatorDraftStorageKey(indicatorId: number | string): string {
    return `indicator-draft:${timeContext.currentYear}:${currentDraftOwnerKey.value}:${String(indicatorId)}`
  }

  function readPersistedIndicatorDraft(
    indicatorId: number | string
  ): PersistedIndicatorDraft | null {
    if (typeof window === 'undefined') {
      return null
    }

    try {
      const raw = window.localStorage.getItem(getIndicatorDraftStorageKey(indicatorId))
      if (!raw) {
        return null
      }

      const parsed = JSON.parse(raw) as Partial<PersistedIndicatorDraft>
      if (!parsed || typeof parsed !== 'object') {
        return null
      }

      const progress = Number(parsed.progress)
      return {
        indicatorId: String(parsed.indicatorId ?? indicatorId),
        progress: Number.isFinite(progress) ? progress : 0,
        remark: String(parsed.remark ?? ''),
        attachments: Array.isArray(parsed.attachments)
          ? parsed.attachments.map(item => String(item))
          : [],
        attachmentDetails: Array.isArray(parsed.attachmentDetails)
          ? (parsed.attachmentDetails as Attachment[])
          : [],
        savedAt: String(parsed.savedAt ?? '')
      }
    } catch (error) {
      logger.warn('[IndicatorListView] 读取本地指标草稿失败:', { indicatorId, error })
      return null
    }
  }

  function persistIndicatorDraft(
    indicatorId: number | string,
    draft: Omit<PersistedIndicatorDraft, 'indicatorId' | 'savedAt'>
  ): void {
    if (typeof window === 'undefined') {
      return
    }

    try {
      const payload: PersistedIndicatorDraft = {
        indicatorId: String(indicatorId),
        progress: Number(draft.progress) || 0,
        remark: draft.remark || '',
        attachments: Array.isArray(draft.attachments) ? draft.attachments : [],
        attachmentDetails: Array.isArray(draft.attachmentDetails) ? draft.attachmentDetails : [],
        savedAt: new Date().toISOString()
      }
      window.localStorage.setItem(getIndicatorDraftStorageKey(indicatorId), JSON.stringify(payload))
    } catch (error) {
      logger.warn('[IndicatorListView] 保存本地指标草稿失败:', { indicatorId, error })
    }
  }

  function clearPersistedIndicatorDraft(indicatorId: number | string): void {
    if (typeof window === 'undefined') {
      return
    }

    try {
      window.localStorage.removeItem(getIndicatorDraftStorageKey(indicatorId))
    } catch (error) {
      logger.warn('[IndicatorListView] 清理本地指标草稿失败:', { indicatorId, error })
    }
  }

  onMounted(async () => {
    await Promise.allSettled([
      orgStore.loadDepartments(),
      planStore.loadPlans({ background: true }),
      strategicStore.loadIndicatorsByYear(timeContext.currentYear),
      loadMutationInFlightSignal()
    ])

    await loadCollegePlanDetails()
    // 2026-10-27 用户定案：审核进度是审批人对「指标」的评定，新一个月的填报轮次
    // 应沿用最近一轮已上报通过时的评定显示，而不是回到「未评定」。
    // 手动设置的等级（若有）优先，此处只做鉴定结果的兜底回显。
    void hydrateAppraisalLevelsFromLastApprovedRound()
    restartPlanApprovalPolling()
    if (typeof window !== 'undefined') {
      window.addEventListener(
        GLOBAL_DATA_REFRESH_REQUEST_EVENT,
        handleGlobalDataRefreshRequest as EventListener
      )
    }
  })

  onUnmounted(() => {
    reportAttachmentObjectUrls.forEach(url => {
      window.URL.revokeObjectURL(url)
    })
    reportAttachmentObjectUrls.clear()

    if (planApprovalPollTimer) {
      clearInterval(planApprovalPollTimer)
      planApprovalPollTimer = null
    }

    if (typeof window !== 'undefined') {
      window.removeEventListener(
        GLOBAL_DATA_REFRESH_REQUEST_EVENT,
        handleGlobalDataRefreshRequest as EventListener
      )
    }
  })

  // 2026-10-07 心跳/聚焦等轻源节流：与战略任务页同口径，45s 内不重复重刷列表
  // 2026-10-29 用户定案：DATA_CHANGED 广播（他人连续编辑指标）也归入轻源——
  // 此前每改一条就整页回源一次，频率跟着别人的编辑节奏走。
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
    // 本视图自己发出的变更广播（indicator-list-mutation）：变更点已完成真实刷新，
    // 这里跳过，避免同一份数据短时间内重复重刷
    if (detail?.source === 'indicator-list-mutation') {
      return
    }
    globalDataRefreshPromise = (async () => {
      logger.info('[IndicatorListView] handling global data refresh request', detail)
      await refreshIndicatorListAfterMutation()
    })().finally(() => {
      globalDataRefreshPromise = null
    })
  }

  // 使用数据验证器
  const { safeGet, validateEnum } = useDataValidator({ logErrors: true })

  // ============================================================================
  // 审批状态枚举值验证与容错处理
  // @requirement 2.6 - progressApprovalStatus enum validation
  // ============================================================================

  /**
   * 默认审批状态值 - 当状态无效时使用
   */
  const DEFAULT_APPROVAL_STATUS: ProgressApprovalStatusValue = 'NONE'
  const PLAN_REPORT_UI_STATE_KEY = 'indicator-plan-report-ui-state'

  function readPlanReportUiState(): 'submitted' | 'withdrawn' | null {
    if (typeof window === 'undefined') {
      return null
    }

    try {
      const value = window.sessionStorage.getItem(PLAN_REPORT_UI_STATE_KEY)
      return value === 'submitted' || value === 'withdrawn' ? value : null
    } catch {
      return null
    }
  }

  function writePlanReportUiState(value: 'submitted' | 'withdrawn' | null): void {
    if (typeof window === 'undefined') {
      return
    }

    try {
      if (value) {
        window.sessionStorage.setItem(PLAN_REPORT_UI_STATE_KEY, value)
      } else {
        window.sessionStorage.removeItem(PLAN_REPORT_UI_STATE_KEY)
      }
    } catch {
      // ignore sessionStorage failure
    }
  }

  /**
   * 安全获取审批状态值
   *
   * 检查 progressApprovalStatus 是否为有效枚举值，无效时返回默认值 'NONE'
   * 确保 UI 不会因为无效状态值而崩溃
   *
   * @param status - 原始状态值
   * @returns 有效的审批状态值
   *
   * @requirement 2.6 - progressApprovalStatus enum validation
   */
  function getSafeApprovalStatus(status: unknown): ProgressApprovalStatusValue {
    // 如果状态为空或未定义，返回默认值
    if (status === null || status === undefined || status === '') {
      return DEFAULT_APPROVAL_STATUS
    }

    // 验证是否为有效枚举值
    if (validateEnum(status, PROGRESS_APPROVAL_STATUS_VALUES)) {
      return status as ProgressApprovalStatusValue
    }

    // 无效状态值，记录警告并返回默认值
    console.warn(
      `[IndicatorListView] 无效的审批状态值: "${status}"，使用默认值 "${DEFAULT_APPROVAL_STATUS}"`
    )
    return DEFAULT_APPROVAL_STATUS
  }

  /**
   * 检查指标是否处于指定的审批状态
   *
   * @requirement: Plan-centric status - 改为检查 Plan 的状态，而不是单个指标的状态
   * 一个 Plan 下的所有指标共享同一个 Plan 的状态
   *
   * @param _indicator - 指标对象（保留参数以保持兼容性，但不再使用）
   * @param targetStatus - 目标状态或状态数组
   * @returns 是否匹配目标状态
   */
  function isApprovalStatus(
    indicator: StrategicIndicator,
    targetStatus: ProgressApprovalStatusValue | ProgressApprovalStatusValue[]
  ): boolean {
    const indicatorStatus = getSafeApprovalStatus(indicator.progressApprovalStatus)
    if (indicatorStatus !== 'NONE') {
      if (Array.isArray(targetStatus)) {
        return targetStatus.includes(indicatorStatus)
      }

      return indicatorStatus === targetStatus
    }

    // @requirement: Plan-centric - 使用 Plan 的状态作为当前页面的提交态来源。
    // 对职能部门/学院页面来说，DISTRIBUTED 代表“已下发，待本部门填写并提交”，
    // 不能误判为已经审批通过或不可再次填报。
    let effectiveStatus: ProgressApprovalStatusValue = 'DRAFT'

    if (usePlanReportFlow.value) {
      const reportStatus = normalizedCurrentPlanReportStatus.value
      switch (reportStatus) {
        case 'PENDING':
        case 'IN_REVIEW':
        case 'SUBMITTED':
          effectiveStatus = 'PENDING'
          break
        case 'APPROVED':
          effectiveStatus = 'APPROVED'
          break
        case 'REJECTED':
          effectiveStatus = 'REJECTED'
          break
        default:
          effectiveStatus = 'DRAFT'
      }
    } else {
      const planStatus = normalizedCurrentPlanStatus.value
      switch (planStatus) {
        case 'PENDING':
          effectiveStatus = 'PENDING'
          break
        case 'DISTRIBUTED':
        case 'DRAFT':
        case null:
          effectiveStatus = 'DRAFT'
          break
        case 'active':
          effectiveStatus = 'APPROVED'
          break
        default:
          effectiveStatus = 'DRAFT'
      }
    }

    if (Array.isArray(targetStatus)) {
      return targetStatus.includes(effectiveStatus)
    }

    return effectiveStatus === targetStatus
  }

  // 接收父组件传递的选中角色和部门

  // 当前有效角色与部门（支持独立页面直接访问，不依赖外层传参）
  const effectiveViewingRole = computed(
    () => props.viewingRole || authStore.effectiveRole || authStore.userRole || ''
  )
  const effectiveViewingDept = computed(() => {
    return props.viewingDept || authStore.effectiveDepartment || authStore.userDepartment || ''
  })

  // 判断当前是否为战略发展部角色
  const isStrategicDept = computed(() => {
    return effectiveViewingRole.value === 'strategic_dept'
  })

  // 判断当前是否为二级学院角色
  const isSecondaryCollege = computed(() => {
    return effectiveViewingRole.value === 'secondary_college'
  })

  // 2026-10-28 用户定案：学院端填报页改为「核心指标 + 子指标名称」双列——
  // 学院的行是职能部门下发的子指标，前面要补它所属的核心指标。
  // 计划详情接口不返回父指标名称/类型，按 parentIndicatorId 逐个拉取
  // （getIndicatorById 走 fetchWithCache，同 id 不重复请求）。
  // 2026-11-25（看板来源归属修复）：字段口径（含 2026-11-13 归口 targetOrg 注记）移入共享
  // ParentIndicatorCore，本页保留原类型名别名，水合行为不变。
  type ParentIndicatorBrief = ParentIndicatorCore
  const parentIndicatorMap = ref<Record<string, ParentIndicatorBrief>>({})

  const resolveParentIndicator = (row: {
    parentIndicatorId?: string | number | null
  }): ParentIndicatorBrief | null => {
    const pid = String(row?.parentIndicatorId ?? '').trim()
    if (!pid) {
      return null
    }
    return parentIndicatorMap.value[pid] ?? null
  }

  // 2026-10-28 用户定案：跨页面同一顺序——核心指标按（sortOrder, id）排，
  // 同核心指标下的子指标按（sortOrder, id）排；与学院管理视图/下发审批页完全一致。
  const compareCollegeIndicatorRows = (
    a: {
      parentIndicatorId?: string | number | null
      sortOrder?: number | string | null
      id: string | number
    },
    b: {
      parentIndicatorId?: string | number | null
      sortOrder?: number | string | null
      id: string | number
    }
  ) => {
    const pidA = String(a.parentIndicatorId ?? '').trim()
    const pidB = String(b.parentIndicatorId ?? '').trim()
    if (pidA !== pidB) {
      const soA = Number(parentIndicatorMap.value[pidA]?.sortOrder ?? NaN)
      const soB = Number(parentIndicatorMap.value[pidB]?.sortOrder ?? NaN)
      if (Number.isFinite(soA) && Number.isFinite(soB) && soA !== soB) {
        return soA - soB
      }
      return (Number(pidA) || 0) - (Number(pidB) || 0)
    }
    const orderA = Number(a.sortOrder ?? 0) || 0
    const orderB = Number(b.sortOrder ?? 0) || 0
    if (orderA !== orderB) {
      return orderA - orderB
    }
    return Number(a.id) - Number(b.id)
  }

  // 判断当前是否为职能部门角色
  const isFunctionalDept = computed(() => {
    return effectiveViewingRole.value === 'functional_dept'
  })

  // 判断当前角色是否走 PlanReport 提交/撤回流程。
  // 规则：除战略发展部外，其它视角统一走 PlanReport，避免误操作 Plan 生命周期状态。
  const usePlanReportFlow = computed(() => {
    return !isStrategicDept.value
  })

  // 当前计划的状态
  const currentPlanStatus = computed(() => {
    return currentPlanDetails.value?.status || currentUserPlan.value?.status || null
  })

  const normalizedCurrentPlanStatus = computed(() => {
    return normalizePlanStatus(currentPlanStatus.value)
  })

  const hydratingPlanDetail = ref(false)

  async function hydrateCurrentPlanWorkflowState(options: { force?: boolean } = {}): Promise<void> {
    const planId = Number(currentPlanDetails.value?.id ?? currentUserPlanId.value ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      return
    }

    const status = normalizedCurrentPlanStatus.value
    if (status !== 'PENDING' && status !== 'DISTRIBUTED') {
      return
    }

    const plan = currentPlanDetails.value as
      | ({
          canWithdraw?: boolean
          workflowInstanceId?: number
          currentTaskId?: number
        } & Record<string, unknown>)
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
      await refreshCurrentPlanDetails(planId)
    } finally {
      hydratingPlanDetail.value = false
    }
  }

  const PLAN_APPROVAL_WORKFLOW_CODE_FUNCDEPT = 'PLAN_APPROVAL_FUNCDEPT'
  const PLAN_APPROVAL_WORKFLOW_CODE_COLLEGE = 'PLAN_APPROVAL_COLLEGE'
  const PLAN_DISPATCH_WORKFLOW_CODE_FUNCDEPT = 'PLAN_DISPATCH_FUNCDEPT'
  // 战略发展部发起的计划下发审批。职能部门/学院页面同样可能遇到该流程的实例
  // （如战略部对全包计划走下发审批），不纳入白名单会导致工作流详情被拒收、
  // hasPlanWorkflowData=false、审批按钮消失（缺陷 3 断点 C）。
  const PLAN_DISPATCH_WORKFLOW_CODE_STRATEGY = 'PLAN_DISPATCH_STRATEGY'
  // 2026-11-10：学院下发改用专用流程 PLAN_DISPATCH_COLLEGE「Plan下发审批（二级学院）」，
  // 学院计划被下发审批推进到 IN_REVIEW 时实例以新码存在——学院侧白名单不含新码会导致
  // 工作流详情被拒收、审批进度展示缺失（与上方 STRATEGY 同一缺陷形态）。仅加白名单，
  // 不改学院侧任何填报/上报提交行为。
  const PLAN_DISPATCH_WORKFLOW_CODE_COLLEGE = 'PLAN_DISPATCH_COLLEGE'
  // 指标异动审批流（填报人修改→战略部负责人→分管校领导），实体类型 INDICATOR
  const PLAN_MUTATION_WORKFLOW_CODE = 'PLAN_MUTATION_STRATEGY'
  // 2026-09-27 用户拍板：15s 高频轮询给服务器造成压力（生产曾出现整波请求超时），
  // 放宽到 60s；页面隐藏时本来就跳过（pollCurrentPlanApprovalState 有 document.hidden 守卫）。
  // 2026-10-29 用户定案（客户反馈）：自动刷新太频繁，5 分钟一次足够；
  // 审批流转的实时性由 WS 推送保证，本定时器只做漏推兜底。
  const PLAN_APPROVAL_POLL_INTERVAL_MS = 5 * 60 * 1000
  let planApprovalPollTimer: ReturnType<typeof setInterval> | null = null

  function getCurrentPlanId(): number | null {
    const planId = Number(currentPlanDetails.value?.id ?? currentUserPlanId.value ?? NaN)
    return Number.isFinite(planId) && planId > 0 ? planId : null
  }

  function resolvePlanApprovalWorkflowCode(): string | string[] {
    // 实体归属由 isRetainableWorkflowDetail 的 entityType/entityId 匹配兜底，
    // 这里只需覆盖全部 PLAN 级流程码 + 指标异动流程码，避免合法实例被白名单误杀。
    if (isSecondaryCollege.value) {
      return [
        PLAN_APPROVAL_WORKFLOW_CODE_COLLEGE,
        PLAN_DISPATCH_WORKFLOW_CODE_FUNCDEPT,
        PLAN_DISPATCH_WORKFLOW_CODE_STRATEGY,
        PLAN_DISPATCH_WORKFLOW_CODE_COLLEGE,
        PLAN_MUTATION_WORKFLOW_CODE
      ]
    }
    return [
      PLAN_APPROVAL_WORKFLOW_CODE_FUNCDEPT,
      PLAN_DISPATCH_WORKFLOW_CODE_STRATEGY,
      PLAN_MUTATION_WORKFLOW_CODE
    ]
  }

  async function refreshCurrentPlanDetails(planId: number): Promise<void> {
    const latestPlan = await planStore.loadPlanDetails(planId, { force: true, background: true })
    if (latestPlan) {
      currentPlanDetails.value = latestPlan
      if (isSecondaryCollege.value) {
        collegePlanDetailsMap.value = {
          ...collegePlanDetailsMap.value,
          [String(planId)]: latestPlan as Plan
        }
      }
    }
    await loadCurrentPlanReportSummary(planId)
    // 2026-10-07：刷新等级/说明回显覆盖层（补签月草稿不在当月摘要里）
    await refreshReportDetailOverlay()
    await loadCurrentPlanWorkflowDetail(planId)
  }

  async function loadCurrentPlanWorkflowDetail(planId?: number | null): Promise<void> {
    const resolvedPlanId = Number(planId ?? getCurrentPlanId() ?? NaN)
    const reportId = Number(currentPlanReportSummary.value?.id ?? NaN)
    const workflowInstanceId = Number(
      usePlanReportFlow.value
        ? (currentPlanReportSummary.value?.workflowInstanceId ?? NaN)
        : (currentPlanReportSummary.value?.workflowInstanceId ??
            currentPlanDetails.value?.workflowInstanceId ??
            NaN)
    )

    try {
      if (Number.isFinite(workflowInstanceId) && workflowInstanceId > 0) {
        const response = await getWorkflowInstanceDetail(String(workflowInstanceId))
        currentPlanWorkflowDetail.value = response.data ?? null
        return
      }

      if (usePlanReportFlow.value && Number.isFinite(reportId) && reportId > 0) {
        const response = await getWorkflowInstanceDetailByBusiness('PLAN_REPORT', reportId, {
          force: true
        })
        currentPlanWorkflowDetail.value = response.data ?? null
        return
      }

      if (usePlanReportFlow.value) {
        currentPlanWorkflowDetail.value = null
        return
      }

      if (Number.isFinite(resolvedPlanId) && resolvedPlanId > 0) {
        const response = await getWorkflowInstanceDetailByBusiness('PLAN', resolvedPlanId, {
          force: true
        })
        currentPlanWorkflowDetail.value = response.data ?? null
        return
      }
    } catch (error) {
      // 2026-10-29 用户定案：拉取失败保留上一次的工作流详情（审批状态/按钮不回落）
      logger.warn('[IndicatorListView] 加载当前计划工作流详情失败:', {
        planId: resolvedPlanId,
        reportId,
        workflowInstanceId,
        error
      })
      return
    }

    currentPlanWorkflowDetail.value = null
  }

  function clearCurrentPlanReportDerivedState(): void {
    if (!currentPlanDetails.value?.indicators?.length) {
      return
    }

    currentPlanDetails.value = {
      ...currentPlanDetails.value,
      indicators: currentPlanDetails.value.indicators.map((item: any) => {
        if (!item || typeof item !== 'object') {
          return item
        }

        const nextItem = { ...(item as Record<string, unknown>) }
        delete nextItem.reportProgress
        delete nextItem.report_progress
        delete nextItem.pendingProgress
        delete nextItem.pending_progress
        delete nextItem.pendingRemark
        delete nextItem.pending_remark
        delete nextItem.pendingAttachments
        delete nextItem.currentReportId
        delete nextItem.current_report_id

        return nextItem
      })
    }
  }

  async function loadCurrentPlanReportSummary(planId?: number | null): Promise<void> {
    if (!usePlanReportFlow.value) {
      currentPlanReportSummary.value = null
      latestPlanReportSummary.value = null
      planReportEntryLockState.value = null
      reportApprovalSummaryState.value = null
      return
    }

    const resolvedPlanId = Number(planId ?? getCurrentPlanId() ?? NaN)
    const reportOrgId = Number(currentViewingOrgId.value ?? NaN)
    if (
      !Number.isFinite(resolvedPlanId) ||
      resolvedPlanId <= 0 ||
      !Number.isFinite(reportOrgId) ||
      reportOrgId <= 0
    ) {
      currentPlanReportSummary.value = null
      latestPlanReportSummary.value = null
      planReportEntryLockState.value = null
      reportApprovalSummaryState.value = null
      return
    }

    // 填报入口锁定依赖「最早未填报月」的报告状态，随上报摘要一起刷新（不阻塞主流程）。
    void refreshPlanReportEntryLockState(resolvedPlanId, reportOrgId)

    // 2026-11-13：学院选中归属部门后，摘要只看该部门的报告（functionalOrgId）；
    // 未选/非学院=undefined → 聚合口径（旧行为）
    const functionalOrgIdForSummary = currentFunctionalOrgId.value

    try {
      currentPlanReportSummary.value = await indicatorFillApi.getCurrentMonthPlanReport(
        resolvedPlanId,
        reportOrgId,
        undefined,
        functionalOrgIdForSummary
      )
      latestPlanReportSummary.value = await indicatorFillApi.getLatestCurrentMonthPlanReport(
        resolvedPlanId,
        reportOrgId,
        undefined,
        functionalOrgIdForSummary
      )
      if (!currentPlanReportSummary.value) {
        clearCurrentPlanReportDerivedState()
      }

      const rawReportStatus = String(currentPlanReportSummary.value?.status || '')
        .trim()
        .toUpperCase()
      const rawWorkflowStatus = String(currentPlanReportSummary.value?.workflowStatus || '')
        .trim()
        .toUpperCase()
      const effectiveBackendStatus = rawWorkflowStatus || rawReportStatus
      if (
        pendingPlanReportUiState.value === 'submitted' &&
        ['SUBMITTED', 'PENDING', 'IN_REVIEW', 'APPROVED'].includes(effectiveBackendStatus)
      ) {
        pendingPlanReportUiState.value = null
        writePlanReportUiState(null)
      }
      if (
        pendingPlanReportUiState.value === 'withdrawn' &&
        (rawReportStatus === 'DRAFT' || rawWorkflowStatus === 'WITHDRAWN')
      ) {
        pendingPlanReportUiState.value = null
        writePlanReportUiState(null)
      }
    } catch (error) {
      // 2026-10-29 用户定案：刷新失败保留上一次的摘要与派生状态，不清空。
      // 页面已显示的审批状态/填报入口必须原样保留，等待下一次刷新收敛。
      logger.warn('[IndicatorListView] 加载当前上报摘要失败:', {
        planId: resolvedPlanId,
        reportOrgId,
        error
      })
    }
  }

  /**
   * 刷新「最早未填报月 + 其报告状态」，供填报入口锁定判定使用。
   * 数据不可得时将锁定状态置空（isCurrentPlanReportLocked 降级为当前月报告口径）。
   */
  async function refreshPlanReportEntryLockState(
    planId?: number | null,
    orgId?: number | null
  ): Promise<void> {
    const resolvedPlanId = Number(planId ?? getCurrentPlanId() ?? NaN)
    const reportOrgId = Number(orgId ?? currentViewingOrgId.value ?? NaN)
    if (
      !usePlanReportFlow.value ||
      !Number.isFinite(resolvedPlanId) ||
      resolvedPlanId <= 0 ||
      !Number.isFinite(reportOrgId) ||
      reportOrgId <= 0
    ) {
      planReportEntryLockState.value = null
      reportApprovalSummaryState.value = null
      return
    }

    try {
      // 2026-11-13：学院选中归属部门后，填报入口锁/审批状态章按所选部门的报告判定
      const functionalOrgIdForLock = currentFunctionalOrgId.value
      const existingMonths = await indicatorFillApi.getExistingReportMonths(
        resolvedPlanId,
        reportOrgId,
        functionalOrgIdForLock
      )
      const earliestUnfilledMonth = findEarliestUnfilledReportMonth(
        existingMonths,
        new Date().getFullYear(),
        currentDispatchMonth.value
      )
      if (earliestUnfilledMonth === null) {
        // 已上报月份集合不可得（加载失败）→ 交由旧口径降级判断
        planReportEntryLockState.value = null
        reportApprovalSummaryState.value = null
        return
      }

      // 最早未填月正常情况下没有报告（可新填）；此处兜底校验其报告状态，
      // 覆盖月份数据与报告数据短暂不一致（如刚创建/被撤回）的场景。
      let targetMonthReportStatus = ''
      if (earliestUnfilledMonth) {
        const targetMonthReport = await indicatorFillApi.getCurrentMonthPlanReport(
          resolvedPlanId,
          reportOrgId,
          earliestUnfilledMonth,
          functionalOrgIdForLock
        )
        targetMonthReportStatus = String(targetMonthReport?.status || '')
          .trim()
          .toUpperCase()
      }

      planReportEntryLockState.value = { earliestUnfilledMonth, targetMonthReportStatus }

      // 2026-10-27：顺带取该组织的上报审批汇总（是否已有走完的一轮），
      // 供审批状态章显示「已上报 / 审批中 / 已回退」。
      const approvalSummary = await indicatorFillApi.getReportApprovalSummary(
        resolvedPlanId,
        reportOrgId,
        functionalOrgIdForLock
      )
      reportApprovalSummaryState.value = {
        status: approvalSummary.status,
        approved: approvalSummary.approved
      }
    } catch (error) {
      // 2026-10-29 用户定案：失败保留上一次的锁定判定与审批汇总，避免入口锁/状态章闪变
      logger.warn('[IndicatorListView] 刷新填报入口锁定状态失败:', {
        planId: resolvedPlanId,
        reportOrgId,
        error
      })
    }
  }

  async function pollCurrentPlanApprovalState(): Promise<void> {
    const planId = getCurrentPlanId()
    if (!planId || document.hidden) {
      return
    }

    try {
      await refreshCurrentPlanDetails(planId)
    } catch (error) {
      logger.warn('[IndicatorListView] 轮询计划审批状态失败:', { planId, error })
    }
  }

  function restartPlanApprovalPolling(): void {
    if (planApprovalPollTimer) {
      clearInterval(planApprovalPollTimer)
      planApprovalPollTimer = null
    }

    if (!getCurrentPlanId()) {
      return
    }

    planApprovalPollTimer = setInterval(() => {
      void pollCurrentPlanApprovalState()
    }, PLAN_APPROVAL_POLL_INTERVAL_MS)
  }

  function formatDetailDate(time: string | Date | undefined): string {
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

  // 判断计划是否处于草稿状态
  const isPlanDraft = computed(() => {
    return (
      normalizedCurrentPlanStatus.value === 'DRAFT' || normalizedCurrentPlanStatus.value === null
    )
  })

  // 判断计划是否已下发
  const isPlanDistributed = computed(() => {
    return normalizedCurrentPlanStatus.value === 'DISTRIBUTED'
  })

  const shouldShowDetailLifecycleTag = computed(() => {
    return isStrategicDept.value && (isPlanDraft.value || isPlanDistributed.value)
  })

  const shouldShowDetailResponsibleDept = computed(() => {
    return isStrategicDept.value
  })

  const normalizedCurrentPlanWorkflowStatus = computed(() => {
    return String(currentPlanDetails.value?.workflowStatus || '')
      .trim()
      .toUpperCase()
  })

  const canViewReceivedPlanContent = computed(() => {
    if (!hasCurrentUserPlanData.value) {
      return false
    }

    return canViewReceivedPlanContentByStatus(currentPlanStatus.value, isStrategicDept.value)
  })

  /**
   * 编辑权只属于填报人（2026-10-21 用户定案，与战略任务管理页同一口径）。
   * 前端 `userRole` 把所有战略部账号都压成 `strategic_dept`，无法区分填报人/负责人/校领导，
   * 因此看后端下发的原始角色码 ROLE_REPORTER。
   * 兼容：无 roles 的旧会话退回「战略部即可编辑」，避免把正常填报人锁死。
   */
  const isReporter = computed(() => {
    const roles = (authStore.user as { roles?: unknown[] } | null)?.roles
    const roleCodes = Array.isArray(roles)
      ? roles.map(role => (typeof role === 'string' ? role.trim() : '')).filter(Boolean)
      : []
    if (roleCodes.length === 0) {
      return authStore.userRole === 'strategic_dept'
    }
    return roleCodes.includes('ROLE_REPORTER')
  })

  // 判断是否可以编辑（只有填报人可以编辑，且计划处于草稿状态，历史年份只读）
  const canEdit = computed(() => {
    return isReporter.value && isStrategicDept.value && !timeContext.isReadOnly && isPlanDraft.value
  })

  /**
   * 超级管理员组织「只读查看者」（2026-12-09 用户定案）。
   *
   * 超级管理员组织（orgType=admin 且 orgId !== 35）的账号在本页只读：
   * 新增行/填报提交/撤回/删除等写入口统一置灰 + tooltip，避免点击后吃 403。
   * orgId=35（战略发展部）不受影响；导出/下载/查看审批/详情保持可点。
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

  const showOwnerDeptDetail = computed(() => isSecondaryCollege.value)

  // 当前选中任务索引
  const currentTaskIndex = ref(0)
  const isAddingOrEditing = ref(false)

  // 选中的部门
  const selectedDepartment = ref('')

  // 筛选条件
  const filterType2 = ref('') // 任务类型筛选
  const filterType1 = ref('') // 指标类型筛选
  // 2026-11-13 口径变更：学院筛选由「来源部门」改为「归属部门」——
  // 选项=当前行集按父级核心指标反查出的归口职能部门集合（不再是 ownerDept/战略发展部）
  // 写入侧归一（2026-11-13 白屏修复）：el-select clearable 点叉叉清空时 Element Plus
  // 默认 emit undefined（valueOnClear 默认值），直落 ref 会让下游
  // filterIndicatorsByOwnerDept / selectedCollegePlan / selectedFunctionalDeptOption
  // 的 .trim() 在渲染期抛 TypeError → 整页白屏。在写入口归一回 ''（未选态语义不变）。
  const filterOwnerDeptModel = ref('') // 归属部门筛选实际存储（恒为字符串；空=未选择）
  const filterOwnerDept = computed<string>({
    get: () => filterOwnerDeptModel.value,
    set: value => {
      // 写入口归一（normalizeFunctionalDeptSelection）：叉叉清空的 undefined → ''
      filterOwnerDeptModel.value = normalizeFunctionalDeptSelection(value)
    }
  })

  /**
   * 一行学院子指标的「归属部门」名（2026-11-13 口径）：
   * 父级核心指标反查（parentIndicatorMap 缓存的 targetOrgName）；
   * 父级缺失 / 未加载完成时返回 null（不过滤误删、不产生选项）。
   * 注意：**不改**后端返回的 ownerDept 字段本身（战略任务页等消费方依赖它）。
   */
  const getRowFunctionalDeptName = (row: {
    parentIndicatorId?: string | number | null
  }): string | null => {
    if (!isSecondaryCollege.value) {
      return null
    }
    const parent = resolveParentIndicator(row)
    return resolveParentFunctionalDeptName(parent as ParentFunctionalBrief | null)
  }

  /**
   * 学院「归属部门」筛选（2026-11-13 口径变更：原「来源部门」按 ownerDept 过滤退役）。
   *
   * 选中部门后按行级 functionalDeptName（父级反查归口）精确过滤；守卫语义保留——
   * 归口未加载完成的行（父级还没拉完，解析不出部门名）不误删，宁多显示不滤空；
   * 选中值与全部行都对不上（父级全未加载/选中项失效）时不过滤整页。
   */
  const filterIndicatorsByOwnerDept = <T extends object>(list: T[]): T[] => {
    const filter = filterOwnerDept.value.trim()
    if (!filter) {
      return list
    }

    // filterRowsByFunctionalDept 内置「筛不对不过滤」守卫（整页零命中时原样返回）
    return filterRowsByFunctionalDept(list, filter, item => getRowFunctionalDeptName(item))
  }
  const collegePlanDetailsMap = ref<Record<string, Plan>>({})
  const collegePlanDetailsLoading = ref(false)

  const collegePlanCandidates = computed<Plan[]>(() => {
    if (!isSecondaryCollege.value) {
      return []
    }

    return planStore.plans.filter(plan =>
      isCollegePlanCandidate(plan as Plan, {
        currentYear: timeContext.currentYear,
        viewingOrgId: currentViewingOrgId.value,
        viewingDept: effectiveViewingDept.value,
        resolvePlanYear: candidate => resolvePlanYear(candidate)
      })
    )
  })

  // （2026-11-13 归属部门选项聚合的 computeds 移至 hasCurrentUserPlan/currentPlanIndicators
  // 声明之后统一收口——watch 注册即求值 source，放本处会在 setup 期触发
  // collegeFunctionalDeptRows → hasCurrentUserPlan 的 TDZ，见下方实现区注释。）

  const currentViewingOrgId = computed(() => {
    const viewingDept = effectiveViewingDept.value || authStore.userDepartment || ''
    if (!viewingDept) {
      const rawUserOrgId = Number(authStore.user?.orgId ?? NaN)
      return Number.isFinite(rawUserOrgId) && rawUserOrgId > 0 ? rawUserOrgId : null
    }

    const matchedDepartment = orgStore.getDepartmentByName(viewingDept)
    const matchedOrgId = Number(matchedDepartment?.id ?? NaN)
    if (Number.isFinite(matchedOrgId) && matchedOrgId > 0) {
      return matchedOrgId
    }

    const rawUserOrgId = Number(authStore.user?.orgId ?? NaN)
    return Number.isFinite(rawUserOrgId) && rawUserOrgId > 0 ? rawUserOrgId : null
  })

  /**
   * 2026-11-18（学院×多线填报修复）：单条计划源 → 标准化行集的映射抽成可复用函数。
   * - 职能部门/战略部视角 = 当前计划（currentPlanDetails）一次映射（行为零变化红线）；
   * - 学院视角 = 逐条可见线各映射一次后合并（collegePlanLineRowsets → collegeAggregatedIndicators）。
   * 仅做「计划明细 × store 标准化行」合并 + 视角过滤，不含上报摘要合并
   * （摘要按线生效，仍在 currentPlanIndicators 学院分支收口）。
   */
  function mapPlanSourceIndicators(
    planSource: Plan | Record<string, unknown> | null | undefined,
    options: { canViewGate?: boolean } = {}
  ): StrategicIndicator[] {
    const plan = planSource as { indicators?: unknown[] } | null
    if (!plan || !plan.indicators) {
      return []
    }

    const storeIndicatorMap = new Map(
      strategicStore.indicators.map(indicator => [String(indicator.id), indicator] as const)
    )

    // Plan 详情接口字段仍然偏瘦，这里优先复用 strategicStore 已标准化的数据，
    // 再用当前 plan 明细里的实时字段覆盖，避免任务名等字段被硬编码丢失。
    const mappedIndicators = plan.indicators.map((ind: any) => {
      const source = ind && typeof ind === 'object' ? (ind as Record<string, unknown>) : {}
      const indicatorId = String(source.id ?? source.indicatorId ?? '')
      const storeIndicator = indicatorId ? storeIndicatorMap.get(indicatorId) : undefined
      const progress = getPlanIndicatorOptionalNumber(source, 'progress')
      const weight = getPlanIndicatorOptionalNumber(source, 'weightPercent', 'weight')
      const reportProgress = getPlanIndicatorOptionalNumber(
        source,
        'reportProgress',
        'report_progress'
      )
      const pendingProgress = getPlanIndicatorOptionalNumber(
        source,
        'pendingProgress',
        'pending_progress'
      )
      const pendingRemark = getPlanIndicatorText(source, 'pendingRemark', 'pending_remark')
      const pendingAttachments = getPlanIndicatorAttachments(source)
      const currentReportId = getPlanIndicatorOptionalNumber(
        source,
        'currentReportId',
        'current_report_id'
      )
      const pendingAttachmentDetails =
        Array.isArray(source.pendingAttachmentDetails) && source.pendingAttachmentDetails.length > 0
          ? (source.pendingAttachmentDetails as Attachment[])
          : ((storeIndicator as StrategicIndicator & { pendingAttachmentDetails?: Attachment[] })
              ?.pendingAttachmentDetails ?? [])
      const sourceApprovalStatus = getPlanIndicatorText(
        source,
        'progressApprovalStatus',
        'progress_approval_status'
      )

      const normalizedIndicator = {
        ...(storeIndicator || {}),
        id: indicatorId || storeIndicator?.id || String(Date.now()),
        name: getPlanIndicatorText(source, 'indicatorName', 'name') || storeIndicator?.name || '',
        indicator_desc:
          getPlanIndicatorText(source, 'indicatorDesc', 'description') ||
          (storeIndicator as StrategicIndicator & { indicator_desc?: string })?.indicator_desc ||
          '',
        description:
          getPlanIndicatorText(source, 'indicatorDesc', 'description') ||
          (storeIndicator as StrategicIndicator & { description?: string })?.description ||
          '',
        progress: progress ?? storeIndicator?.progress ?? 0,
        weight: weight ?? storeIndicator?.weight ?? 0,
        type1:
          (getPlanIndicatorText(
            source,
            'type1',
            'indicatorType',
            'indicatorType1'
          ) as StrategicIndicator['type1']) ||
          storeIndicator?.type1 ||
          '定量',
        type2: resolveIndicatorType2(source.taskType, storeIndicator?.type2 || '其他'),
        status: (getPlanIndicatorText(source, 'status').toUpperCase() ||
          storeIndicator?.status ||
          'ACTIVE') as StrategicIndicator['status'],
        isStrategic: storeIndicator?.isStrategic ?? true,
        year: Number(source.year) || storeIndicator?.year || timeContext.currentYear,
        ownerDept:
          getPlanIndicatorText(source, 'ownerOrgName', 'ownerDept') ||
          storeIndicator?.ownerDept ||
          '战略发展部',
        responsibleDept:
          getPlanIndicatorText(source, 'targetOrgName', 'responsibleDept') ||
          storeIndicator?.responsibleDept ||
          effectiveViewingDept.value ||
          authStore.userDepartment ||
          '',
        taskContent:
          getPlanIndicatorText(source, 'taskName', 'taskContent') ||
          storeIndicator?.taskContent ||
          '',
        remark: getPlanIndicatorText(source, 'remark') || storeIndicator?.remark || '',
        progressApprovalStatus: sourceApprovalStatus
          ? getSafeApprovalStatus(sourceApprovalStatus)
          : getSafeApprovalStatus(storeIndicator?.progressApprovalStatus),
        pendingProgress: pendingProgress ?? storeIndicator?.pendingProgress ?? null,
        pendingRemark: pendingRemark || storeIndicator?.pendingRemark || null,
        pendingAttachments: pendingAttachments ?? storeIndicator?.pendingAttachments ?? [],
        pendingAttachmentDetails,
        createdAt:
          getPlanIndicatorText(source, 'createdAt') ||
          (storeIndicator as StrategicIndicator & { createdAt?: string })?.createdAt ||
          '',
        updatedAt:
          getPlanIndicatorText(source, 'updatedAt') ||
          (storeIndicator as StrategicIndicator & { updatedAt?: string })?.updatedAt ||
          ''
      } as StrategicIndicator & {
        reportProgress?: number | null
        targetOrgId?: number
        ownerOrgId?: number
        targetOrgName?: string
        ownerOrgName?: string
      }

      if (reportProgress !== undefined) {
        normalizedIndicator.reportProgress = reportProgress
      } else if (
        (storeIndicator as (StrategicIndicator & { reportProgress?: number | null }) | undefined)
          ?.reportProgress !== undefined
      ) {
        normalizedIndicator.reportProgress = (
          storeIndicator as StrategicIndicator & { reportProgress?: number | null }
        ).reportProgress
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

      if (currentReportId !== undefined) {
        ;(
          normalizedIndicator as StrategicIndicator & { currentReportId?: number | null }
        ).currentReportId = currentReportId
      } else if (
        (storeIndicator as (StrategicIndicator & { currentReportId?: number | null }) | undefined)
          ?.currentReportId !== undefined
      ) {
        ;(
          normalizedIndicator as StrategicIndicator & { currentReportId?: number | null }
        ).currentReportId = (
          storeIndicator as StrategicIndicator & { currentReportId?: number | null }
        ).currentReportId
      }

      const targetOrgName = getPlanIndicatorText(source, 'targetOrgName', 'target_org_name')
      if (targetOrgName) {
        normalizedIndicator.targetOrgName = targetOrgName
      }

      const ownerOrgName = getPlanIndicatorText(source, 'ownerOrgName', 'owner_org_name')
      if (ownerOrgName) {
        normalizedIndicator.ownerOrgName = ownerOrgName
      }

      return normalizedIndicator
    })

    // 视角过滤：门禁可按线注入（学院多线逐线判定）；缺省=既有单计划口径
    // canViewReceivedPlanContent（= filterIndicatorsForCurrentViewer 的原行为）
    const viewerRole = isStrategicDept.value
      ? 'strategic_dept'
      : isSecondaryCollege.value
        ? 'secondary_college'
        : 'functional_dept'
    const canViewGate = options.canViewGate ?? canViewReceivedPlanContent.value
    return filterIndicatorsForViewerRole(
      mappedIndicators,
      viewerRole,
      currentViewingOrgId.value,
      canViewGate
    )
  }

  // ============================================================================
  // 2026-11-18（学院×多线填报修复）：候选计划的「逐线快照 + 多线聚合行集」。
  // 根因：原 selectedCollegePlan 在 collegePlanCandidates 里 find 只取第一条线 →
  // 多归口线（多个 FUNC_TO_COLLEGE plan）时填报页行集/归属部门下拉只剩第一条线
  // （2026-11-18 复现报告 B1/B2）。修复口径：
  // - 行集基座 = 全部可见线子指标合并（每线沿用既有可见性口径
  //   canViewReceivedPlanContentByStatus(线状态, false)，非 DISTRIBUTED 线不贡献行）；
  // - 单线计划上下文（selectedCollegePlan → currentUserPlan → currentPlanDetails，
  //   详情/摘要/工作流/提交撤回链）保留，升级为「按所选归属部门绑定所在线」
  //   ——见下方 selectedCollegePlan（行级归口透传）。
  // 本区块声明顺序约束：必须位于 collegePlanCandidates / currentViewingOrgId 之后，
  // 且早于 selectedCollegePlan（其 getter 会读 collegePlanLineRowsets，
  // 经 watch(currentUserPlanId, {immediate}) 在 setup 期同步求值——TDZ 约束与
  // 上方 2026-11-13 收口注释同款）。
  // ============================================================================
  const collegePlanLineSnapshots = computed(() =>
    buildCollegePlanLineSnapshots(
      collegePlanCandidates.value as CollegePlanLineSource[],
      collegePlanDetailsMap.value as Record<string, CollegePlanLineSource | undefined>
    )
  )

  // 逐线行集：可见线各自映射（线内过滤用本线「已可见」门禁），不可见线不贡献行
  const collegePlanLineRowsets = computed<Array<{ planId: string; rows: StrategicIndicator[] }>>(
    () => {
      if (!isSecondaryCollege.value) {
        return []
      }
      return collegePlanCandidates.value.map(plan => {
        const planId = String(plan.id)
        const snapshot = collegePlanLineSnapshots.value.find(line => line.planId === planId)
        if (!snapshot?.visible) {
          return { planId, rows: [] as StrategicIndicator[] }
        }
        const detail = collegePlanDetailsMap.value[planId] || plan
        return { planId, rows: mapPlanSourceIndicators(detail as Plan, { canViewGate: true }) }
      })
    }
  )

  // 学院多线聚合行集：全部可见线子指标合并（id 去重、按线先后顺序；
  // 展示排序由消费方 compareCollegeIndicatorRows 统一收口）
  const collegeAggregatedIndicators = computed<StrategicIndicator[]>(() =>
    mergeCollegeLineRows(collegePlanLineRowsets.value.map(line => line.rows))
  )

  // 多线可见性汇总：任意一条线可见 / 任意一条可见线有可展示内容
  const collegeHasAnyVisibleLine = computed(() =>
    collegePlanLineSnapshots.value.some(line => line.visible)
  )
  const collegeHasVisibleLineContent = computed(() =>
    collegePlanLineSnapshots.value.some(line => line.visible && line.hasIndicatorContent)
  )

  /**
   * 2026-10-29 定案：二级学院「全部导出」按职能部门分组。
   * 2026-11-13 口径变更：分组与行匹配由 ownerDept（来源部门）改为 functionalDeptName
   * （父级核心指标反查的归属部门），与填报页选项同口径；部门→计划的下发状态判定
   * 按 plan 源部门已对不上归属部门名，统一走「找不到计划时保留 store 行」的历史兼容路径。
   * - 只导出当前学院可见、当前年度、归属部门命中的指标；
   * - 每个部门内部沿用学院页同一套排序（父指标 sortOrder → 自身 sortOrder → id）；
   * - 空部门直接过滤掉，不生成空 Excel。
   */
  const buildCollegeExportRowsByOwnerDept = (
    departments: string[] = availableOwnerDepts.value
  ): Array<{ department: string; rows: StrategicIndicator[] }> => {
    if (!isSecondaryCollege.value) {
      return []
    }

    const currentYear = timeContext.currentYear
    const realYear = timeContext.realCurrentYear
    const targetOrgId = currentViewingOrgId.value
    if (targetOrgId === null) {
      return []
    }

    const selected = new Set(departments.map(dept => String(dept ?? '').trim()).filter(Boolean))
    // 不依赖「当前选中的 plan」状态：全部导出要覆盖多个归属部门。
    const visibleIndicators = strategicStore.indicators.filter(
      indicator =>
        resolveIndicatorYear(indicator, realYear) === currentYear &&
        getIndicatorTargetOrgId(indicator) === targetOrgId
    )

    return availableOwnerDepts.value
      .filter(dept => selected.size === 0 || selected.has(dept))
      .map(department => {
        const plan = collegePlanCandidates.value.find(candidate => {
          const detail = collegePlanDetailsMap.value[String(candidate.id)] || candidate
          return resolveCollegePlanSourceDept(detail as Plan) === department
        })
        const planDetail = plan ? collegePlanDetailsMap.value[String(plan.id)] || plan : null
        // 未下发（非 DISTRIBUTED）的来源部门不导出，与填报页「已下发才可见」一致；
        // 找不到计划时保留 store 行，兼容历史数据。
        if (planDetail && !canViewReceivedPlanContentByStatus(planDetail.status, false)) {
          return { department, rows: [] }
        }
        return {
          department,
          rows: visibleIndicators
            .filter(
              indicator =>
                indicator.responsibleDept === effectiveViewingDept.value &&
                getRowFunctionalDeptName(indicator) === department
            )
            .sort(compareCollegeIndicatorRows)
        }
      })
      .filter(group => group.rows.length > 0)
  }

  const selectedCollegePlan = computed<Plan | null>(() => {
    if (!isSecondaryCollege.value) {
      return null
    }

    // 2026-11-18（学院×多线）：选中「归属部门」→ 行级归口反查绑定所在线的计划。
    // 原实现按 plan 源部门（resolveCollegePlanSourceDept）匹配选中值——11-13 归属部门
    // 口径变更后选中值是「父级核心指标的归口部门」，与 plan 源部门对不上，多线时
    // find 恒落到第一条候选线（11-18 复现报告根因之一）。现改为按行集行级归口
    //（父级反查）反查选中部门所在线，单线计划上下文（详情/摘要/工作流/提交撤回）
    // 跟随所选归口切换。
    const selectedSourceDept = filterOwnerDept.value.trim()
    if (selectedSourceDept) {
      const matchedPlanId = resolveCollegeLinePlanIdByFunctionalDept(
        collegePlanLineRowsets.value,
        selectedSourceDept,
        row => getRowFunctionalDeptName(row as { parentIndicatorId?: string | number | null })
      )
      const matchedPlan = matchedPlanId
        ? collegePlanCandidates.value.find(plan => String(plan.id) === matchedPlanId)
        : null
      if (matchedPlan) {
        return matchedPlan
      }
      // 归口绑定暂解析不到（父级 map 未加载完/选中项失效）→ 不在此处空转，
      // 落到下方既有兜底（第一条候选线），计划上下文不闪空
    }

    const matchedPlan = collegePlanCandidates.value.find(plan => {
      const cachedPlan = collegePlanDetailsMap.value[String(plan.id)]
      const sourceDept = resolveCollegePlanSourceDept((cachedPlan || plan) as Plan)

      if (!selectedSourceDept) {
        return Boolean(sourceDept) || collegePlanCandidates.value.length === 1
      }

      return sourceDept === selectedSourceDept
    })

    return matchedPlan || collegePlanCandidates.value[0] || null
  })

  /**
   * 2026-10-27 用户定案：月度填报的起算月 = 「计划下发给该组织的那个月」。
   * 例如 2 月下发到某学院的计划，该学院从 2 月开始填报，不会被要求补 1 月。
   *
   * 取值来源：计划详情里的 dispatchMonth（后端按计划审批实例完成时刻所在月计算）。
   * 学院视角取「下发给本学院的那个计划」，职能部门视角取当前计划。
   */
  const currentDispatchMonth = computed(() => {
    const dispatchMonth = (plan: Plan | null | undefined): string => {
      const raw = String(plan?.dispatchMonth || '').trim()
      return /^\d{6}$/.test(raw) ? raw : ''
    }

    if (isSecondaryCollege.value) {
      // 2026-11-18（学院×多线）：下发月按线区分——选中归属部门时 selectedCollegePlan
      // 已按行级归口绑定该线，取该线计划的下发月；未选归口时取全部可见线中
      // **最早**的下发月（resolveCollegeAggregateDispatchMonth，全不可得 → 空串走原降级）
      const collegePlan = selectedCollegePlan.value
      const cached = collegePlan
        ? (collegePlanDetailsMap.value[String(collegePlan.id)] as Plan | undefined)
        : undefined
      const selectedLineMonth = dispatchMonth(cached) || dispatchMonth(collegePlan)
      if (selectedLineMonth) {
        return selectedLineMonth
      }
      return resolveCollegeAggregateDispatchMonth(
        collegePlanLineSnapshots.value.filter(line => line.visible).map(line => line.dispatchMonth)
      )
    }

    const fallback = dispatchMonth(currentPlanDetails.value as Plan | null)
    return fallback
  })

  // 初始化归属部门筛选（2026-11-13 口径变更：不再自动选中第一个——
  // 一键提交必须先选归属部门，进入页面默认「未选择」状态，由用户主动选择）
  const initOwnerDeptFilter = () => {
    // 归属部门必须显式选择：选项异步加载完成后保持未选态，
    // 一键提交/一键撤回按钮按「未选部门」置灰提示「请先选择归属部门」
  }

  // 重置筛选条件
  const resetFilters = () => {
    filterType2.value = ''
    filterType1.value = ''
    // 学院重置时清空归属部门选择（回到未选态，2026-11-13 口径）
    filterOwnerDept.value = ''
  }

  // 职能部门列表（从数据库动态获取）
  const functionalDepartments = computed(() => orgStore.getAllFunctionalDepartmentNames())

  /**
   * 2026-10-27 用户定案：用「最近一轮已上报通过」的审核进度回显到列表行。
   * 行数据里 manualAlertSeverity 为空（从未手动设置）时，用审批人最近一轮
   * 的鉴定结果补位——同一个指标的审核进度不会因为开了新一月填报而归零。
   */
  async function hydrateAppraisalLevelsFromLastApprovedRound(): Promise<void> {
    const planId = getCurrentPlanId()
    const reportOrgId = Number(currentViewingOrgId.value ?? NaN)
    if (
      !Number.isFinite(planId) ||
      planId <= 0 ||
      !Number.isFinite(reportOrgId) ||
      reportOrgId <= 0
    ) {
      return
    }
    try {
      const levels = await indicatorFillApi.getLatestApprovedAppraisalLevels(planId, reportOrgId)
      const entries = Object.entries(levels)
      if (entries.length === 0) {
        return
      }
      const threeTier = ['AHEAD', 'NORMAL', 'DELAYED']
      const normalized = entries
        .map(([indicatorId, level]) => {
          const upper = String(level || '')
            .trim()
            .toUpperCase()
          const normalizedLevel = threeTier.includes(upper)
            ? (upper as 'AHEAD' | 'NORMAL' | 'DELAYED')
            : null
          return [indicatorId, normalizedLevel] as const
        })
        .filter(([, level]) => level !== null)
      strategicStore.indicators.forEach(indicator => {
        const match = normalized.find(
          ([indicatorId]) => String(indicator.id) === String(indicatorId)
        )
        if (match && (indicator.manualAlertSeverity ?? null) === null) {
          indicator.manualAlertSeverity = match[1]
        }
      })
    } catch (error) {
      logger.warn('[IndicatorListView] 回显最近一轮审核进度失败:', error)
    }
  }

  async function loadCollegePlanDetails(options: { force?: boolean } = {}): Promise<void> {
    if (!isSecondaryCollege.value || collegePlanCandidates.value.length === 0) {
      collegePlanDetailsMap.value = {}
      return
    }

    if (collegePlanDetailsLoading.value) {
      return
    }

    // 2026-11-18（学院×多线）：加载**全部候选线**的计划详情——原先只加载选中的
    // 第一条线，其它线的行集映射/下发月/状态快照无详情可用。逐线覆盖缓存写入，
    // 单线失败只跳过该线（不中断其它线）。非 force 时已缓存的线跳过。
    const targets = options.force
      ? [...collegePlanCandidates.value]
      : collegePlanCandidates.value.filter(plan => !collegePlanDetailsMap.value[String(plan.id)])
    if (targets.length === 0) {
      return
    }

    collegePlanDetailsLoading.value = true
    try {
      for (const targetPlan of targets) {
        if (!targetPlan?.id) {
          continue
        }
        try {
          const detailedPlan =
            (await planStore.loadPlanDetails(targetPlan.id, {
              force: options.force,
              background: true
            })) || targetPlan

          collegePlanDetailsMap.value = {
            ...collegePlanDetailsMap.value,
            [String(targetPlan.id)]: detailedPlan as Plan
          }
        } catch (error) {
          logger.warn('[IndicatorListView] 加载学院计划详情失败:', {
            planId: targetPlan.id,
            error
          })
        }
      }
    } finally {
      collegePlanDetailsLoading.value = false
    }
  }

  function filterIndicatorsForCurrentViewer(list: StrategicIndicator[]): StrategicIndicator[] {
    const viewerRole = isStrategicDept.value
      ? 'strategic_dept'
      : isSecondaryCollege.value
        ? 'secondary_college'
        : 'functional_dept'

    // 2026-11-18（学院×多线）：学院门禁=任意候选线可见（多线聚合口径——
    // 选中线未下发不应滤没其它已下发线的行）；其它视角维持单计划门禁（零变化）
    return filterIndicatorsForViewerRole(
      list,
      viewerRole,
      currentViewingOrgId.value,
      isSecondaryCollege.value ? collegeHasAnyVisibleLine.value : canViewReceivedPlanContent.value
    )
  }

  const resolvePlanYear = (plan: any): number | null => {
    const explicitYear = plan?.cycle?.year ?? plan?.year
    if (explicitYear != null && explicitYear !== '') {
      return Number(explicitYear)
    }

    // 2026-12-08 需求7：通用兜底替代原硬编码（4/90→2026、7→2025），
    // cycles/list 映射优先，接口未覆盖时再走历史硬编码 / 4 位年份形态。
    return timeContext.resolveCycleYearWithFallback(plan?.cycleId)
  }

  // 获取当前用户对应的 Plan（包含指标数据）
  const currentUserPlan = computed(() => {
    if (isSecondaryCollege.value) {
      const selectedPlan = selectedCollegePlan.value
      if (!selectedPlan) {
        return null
      }

      return collegePlanDetailsMap.value[String(selectedPlan.id)] || selectedPlan
    }

    // 获取当前用户所在的部门
    const userDept = effectiveViewingDept.value || authStore.userDepartment || ''
    const viewingOrgId = currentViewingOrgId.value
    if (!userDept && viewingOrgId === null) {
      return null
    }

    // 优先按目标组织 ID 匹配，兼容“战略发展部创建、目标部门接收”的计划。
    // 名称匹配只作为兜底，避免 targetOrgName 缺失或格式不一致时误判“未找到计划”。
    return (
      planStore.plans.find((p: any) => {
        const targetOrgName = p.targetOrgName || ''
        const targetOrgId = Number(p.targetOrgId ?? p.orgId ?? NaN)
        const cycleYear = resolvePlanYear(p)
        const matchesOrgId =
          viewingOrgId !== null && Number.isFinite(targetOrgId) && targetOrgId === viewingOrgId
        const matchesOrgName = Boolean(userDept) && targetOrgName === userDept
        return cycleYear === timeContext.currentYear && (matchesOrgId || matchesOrgName)
      }) || null
    )
  })

  // 当前用户 Plan ID
  const currentUserPlanId = computed(() => {
    return currentUserPlan.value?.id
  })

  // 存储当前 Plan 的详情（包含指标数据）
  const currentPlanDetails = ref<any>(null)
  const currentPlanWorkflowDetail = ref<WorkflowInstanceDetailResponse | null>(null)
  const approvalStatusPopoverLoading = ref(false)
  const approvalWorkflowPreview = ref<WorkflowDefinitionPreviewResponse | null>(null)
  const currentPlanReportSummary = ref<{
    id: number
    content?: string | null
    summary?: string | null
    workflowInstanceId?: number | null
    currentTaskId?: number | null
    workflowStatus?: string | null
    currentStepName?: string | null
    canWithdraw?: boolean
    status?: string | null
    indicatorDetails?: Array<{
      indicatorId?: number | string | null
      progress?: number | string | null
      comment?: string | null
      attachments?: Attachment[] | null
    }> | null
  } | null>(null)
  // 2026-10-31：补齐欠声明字段（接口 PlanReportSimpleResponse 实际返回这些字段，
  // 此前只声明 id 导致 currentApprovalStatusMeta 读 workflowStatus/currentStepName 时
  // 出现 TS2339 基线噪音），声明与 PlanReportSimpleResponse 的可选字段保持同形。
  const latestPlanReportSummary = ref<{
    id: number
    status?: string | null
    workflowStatus?: string | null
    currentStepName?: string | null
  } | null>(null)
  // 填报入口锁定状态：基于「最早未填报月」的报告状态（null = 月份数据不可得，降级为当前月口径）
  const planReportEntryLockState = ref<PlanReportEntryLockState | null>(null)
  // 2026-10-27：该组织在该计划下的上报审批汇总（是否已有走完的一轮 → 「已上报」）
  const reportApprovalSummaryState = ref<{ status: string | null; approved: boolean } | null>(null)

  const pendingPlanReportUiState = ref<null | 'submitted' | 'withdrawn'>(readPlanReportUiState())

  const SUBMITTED_FALLBACK_STATUSES = ['DRAFT', 'WITHDRAWN', 'CANCELLED', 'REJECTED', 'RETURNED']
  const WITHDRAWN_FALLBACK_STATUSES = ['SUBMITTED', 'IN_REVIEW', 'PENDING']

  const currentPlanReportUiStatus = computed(() => {
    const reportBusinessStatus = String(currentPlanReportSummary.value?.status || '')
      .trim()
      .toUpperCase()
    const rawStatus = String(
      currentPlanWorkflowDetail.value?.status ||
        currentPlanReportSummary.value?.workflowStatus ||
        currentPlanReportSummary.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()

    if (
      pendingPlanReportUiState.value === 'submitted' &&
      (!rawStatus || SUBMITTED_FALLBACK_STATUSES.includes(rawStatus))
    ) {
      return 'SUBMITTED'
    }

    if (
      pendingPlanReportUiState.value === 'withdrawn' &&
      (!rawStatus || WITHDRAWN_FALLBACK_STATUSES.includes(rawStatus))
    ) {
      return 'DRAFT'
    }

    if (reportBusinessStatus === 'DRAFT') {
      return 'DRAFT'
    }

    // 2026-11-13（B-1 修复，用户全链回归实测）：驳回退回待重报——上报实例是活链
    // （rawStatus=IN_REVIEW，审批中心仍可查），但当前 pending 节点已回到「填报人提交」，
    // 业务上等同草稿：填报人要能直接修改并重新提交。此前 UiStatus 保持 IN_REVIEW →
    // currentPlanReportActionState 判 pending_withdrawable → 「一键提交」不渲染，
    // 填报人只能绕行「一键撤回」再重报（实测绕行可达但交互断裂）。
    // 判定收敛在 lib/reportSubmitGate.isReportReturnedToSubmitter（单测覆盖）。
    const returnedStepName = String(
      currentPlanWorkflowDetail.value?.currentStepName ||
        currentPlanReportSummary.value?.currentStepName ||
        ''
    )
    if (isReportReturnedToSubmitter(rawStatus, returnedStepName)) {
      return 'DRAFT'
    }

    return rawStatus
  })

  const isCurrentPlanReportInApproval = computed(() =>
    ['SUBMITTED', 'IN_REVIEW', 'PENDING'].includes(currentPlanReportUiStatus.value)
  )

  const currentPlanReportActionState = computed<
    'draft' | 'pending_withdrawable' | 'pending_locked' | 'approved'
  >(() => {
    if (!usePlanReportFlow.value) {
      return 'draft'
    }

    if (currentPlanReportUiStatus.value === 'APPROVED') {
      return 'approved'
    }

    if (isCurrentPlanReportInApproval.value) {
      return canWithdrawCurrentPlan.value ? 'pending_withdrawable' : 'pending_locked'
    }

    return 'draft'
  })

  const approvalWorkflowReportSummary = computed(() => {
    const currentWorkflowInstanceId = Number(
      currentPlanReportSummary.value?.workflowInstanceId ?? NaN
    )
    const currentStatus = currentPlanReportUiStatus.value

    if (
      currentPlanReportSummary.value?.id &&
      Number.isFinite(currentWorkflowInstanceId) &&
      currentWorkflowInstanceId > 0 &&
      currentStatus !== 'DRAFT'
    ) {
      return currentPlanReportSummary.value
    }

    return latestPlanReportSummary.value
  })

  const normalizedCurrentPlanReportStatus = computed(() => {
    return currentPlanReportUiStatus.value
  })

  // Plan 详情加载状态
  const isLoadingPlanDetails = ref(false)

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

  function getPlanIndicatorOptionalNumber(
    indicator: Record<string, unknown>,
    ...keys: string[]
  ): number | undefined {
    for (const key of keys) {
      const value = indicator[key]
      if (value === undefined || value === null || value === '') {
        continue
      }

      const numericValue = Number(value)
      if (Number.isFinite(numericValue)) {
        return numericValue
      }
    }

    return undefined
  }

  function getPlanIndicatorAttachments(indicator: Record<string, unknown>): string[] | undefined {
    const rawValue = indicator.pendingAttachments
    if (!Array.isArray(rawValue)) {
      return undefined
    }

    const attachments = rawValue
      .map(item => {
        if (typeof item === 'string') {
          return item.trim()
        }
        if (item && typeof item === 'object') {
          const record = item as Record<string, unknown>
          return (
            getPlanIndicatorText(
              record,
              'fileName',
              'originalName',
              'original_name',
              'name',
              'url',
              'publicUrl',
              'public_url',
              'objectKey',
              'object_key'
            ) || ''
          )
        }
        return ''
      })
      .filter(Boolean)

    return attachments
  }

  function resolveIndicatorType2(
    taskType: unknown,
    fallback: StrategicIndicator['type2'] = '其他'
  ): StrategicIndicator['type2'] {
    const normalized = String(taskType || '')
      .trim()
      .toUpperCase()
    if (normalized === 'BASIC') {
      return '基础性'
    }
    if (normalized === 'DEVELOPMENT') {
      return '发展性'
    }
    return fallback
  }

  // 监听 Plan ID 变化，自动加载 Plan 详情
  watch(
    [
      isSecondaryCollege,
      currentViewingOrgId,
      () => planStore.plans.length,
      () => timeContext.currentYear
    ],
    async () => {
      await loadCollegePlanDetails()
    },
    { immediate: true }
  )

  // （2026-11-13：归属部门选项/选中态的 watch 一并移至 hasCurrentUserPlan 声明之后的
  // 实现区——watch 注册即求值 source，放本处会在 setup 期触发 TDZ，见实现区注释。）

  watch(
    currentUserPlanId,
    async newPlanId => {
      if (newPlanId && (!currentPlanDetails.value || currentPlanDetails.value?.id !== newPlanId)) {
        // 加载 Plan 详情
        isLoadingPlanDetails.value = true
        const cachedCollegePlan =
          isSecondaryCollege.value && selectedCollegePlan.value
            ? collegePlanDetailsMap.value[String(selectedCollegePlan.value.id)]
            : null
        const plan =
          cachedCollegePlan && String(cachedCollegePlan.id) === String(newPlanId)
            ? cachedCollegePlan
            : await planStore.loadPlanDetails(newPlanId, { background: true })
        if (plan) {
          currentPlanDetails.value = plan
          if (isSecondaryCollege.value) {
            collegePlanDetailsMap.value = {
              ...collegePlanDetailsMap.value,
              [String(newPlanId)]: plan as Plan
            }
          }
        }
        await loadCurrentPlanReportSummary(newPlanId)
        await loadCurrentPlanWorkflowDetail(newPlanId)
        isLoadingPlanDetails.value = false
      } else if (!newPlanId) {
        currentPlanDetails.value = null
        currentPlanReportSummary.value = null
        currentPlanWorkflowDetail.value = null
        isLoadingPlanDetails.value = false
      }

      restartPlanApprovalPolling()
    },
    { immediate: true }
  )

  watch(
    [() => currentPlanDetails.value?.id, normalizedCurrentPlanStatus],
    async ([planId, status], [prevPlanId, prevStatus]) => {
      if (planId === prevPlanId && status === prevStatus) {
        return
      }

      await hydrateCurrentPlanWorkflowState()
    },
    { immediate: true }
  )

  watch(
    () => currentPlanDetails.value?.id,
    () => {
      restartPlanApprovalPolling()
    }
  )

  // 从当前 Plan 中提取指标列表（使用后端返回的指标数据）
  // 2026-11-18（学院×多线填报修复）：学院行集 = 全部可见线子指标合并
  //（collegeAggregatedIndicators：逐线 mapPlanSourceIndicators + 按线可见门禁）；
  // 上报摘要按线收口——摘要属于当前选中线的计划（selectedCollegePlan 已按所选归属
  // 部门绑定），明细按指标 id 键控合并只命中本线行，不再对合并结果套单线可见门禁
  //（可见性已在逐线映射时按各线状态判定）。映射逻辑抽至上方 mapPlanSourceIndicators
  //（学院逐线共用同一份标准化），职能部门/战略部维持单一 currentPlanDetails（零变化）。
  const currentPlanIndicators = computed(() => {
    if (isSecondaryCollege.value) {
      const aggregatedIndicators = collegeAggregatedIndicators.value

      if (
        Array.isArray(currentPlanReportSummary.value?.indicatorDetails) &&
        aggregatedIndicators.length > 0
      ) {
        const reportId = Number(currentPlanReportSummary.value?.id ?? NaN)
        const detailMap = new Map(
          currentPlanReportSummary.value.indicatorDetails.map(detail => [
            String(detail?.indicatorId ?? ''),
            detail
          ])
        )

        const mergedIndicators = aggregatedIndicators.map(indicator => {
          const detail = detailMap.get(String(indicator.id))
          if (!detail) {
            return indicator
          }

          // 行上参与摘要合并的扩展字段（pendingProgress/pendingRemark/pendingAttachments/
          // currentReportId）是运行时字段，StrategicIndicator 接口未声明——与基线噪音
          // 同源，这里集中断言一次（2026-11-18 学院多线合并体）
          const withPending = indicator as StrategicIndicator & {
            pendingProgress?: number | null
            pendingRemark?: string | null
            pendingAttachments?: string[]
            currentReportId?: number | null
            pendingAttachmentDetails?: Attachment[]
          }

          const detailProgress = Number(detail.progress)
          const nextProgress = Number.isFinite(detailProgress)
            ? detailProgress
            : withPending.pendingProgress
          const nextRemark =
            String(detail.comment || '').trim() || withPending.pendingRemark || null
          const nextAttachmentDetails = Array.isArray(detail.attachments) ? detail.attachments : []
          const nextAttachments =
            nextAttachmentDetails.length > 0
              ? nextAttachmentDetails
                  .map(attachment => attachment?.fileName || attachment?.url || '')
                  .filter(Boolean)
              : (withPending.pendingAttachments ?? [])

          return {
            ...withPending,
            currentReportId:
              Number.isFinite(reportId) && reportId > 0 ? reportId : withPending.currentReportId,
            reportProgress: nextProgress,
            pendingProgress: nextProgress,
            pendingRemark: nextRemark,
            pendingAttachments: nextAttachments,
            pendingAttachmentDetails:
              nextAttachmentDetails.length > 0
                ? nextAttachmentDetails
                : (withPending.pendingAttachmentDetails ?? [])
          }
        })

        return mergedIndicators
      }

      return aggregatedIndicators
    }

    return filterIndicatorsForCurrentViewer(
      mapPlanSourceIndicators(currentPlanDetails.value as Plan | null)
    )
  })
  // 判断当前是否存在可供当前页面展示的 Plan 数据
  // 职能部门/学院在计划进入下发或审批流程后，都应继续看到计划内容。
  // 2026-11-18（学院×多线）：学院口径=任意一条可见线有可展示内容（多线聚合——
  // 选中线无内容不应否定其它已下发线）；其它视角=当前计划（currentPlanDetails）有内容。
  const hasCurrentUserPlanData = computed(() => {
    if (isSecondaryCollege.value) {
      return collegeHasVisibleLineContent.value
    }

    const plan = currentPlanDetails.value
    if (!plan) {
      return false
    }

    if (Array.isArray(plan.indicators) && plan.indicators.length > 0) {
      return true
    }

    const indicatorCount = Number(plan.indicatorCount ?? plan.indicator_count ?? NaN)
    return Number.isFinite(indicatorCount) && indicatorCount > 0
  })

  const hasCurrentUserPlan = computed(() => {
    // 2026-11-18（学院×多线）：学院可见性已在逐线快照判定（仅 DISTRIBUTED 线可见），
    // 不再叠加单计划门禁 canViewReceivedPlanContent（选中线未下发会滤没其它线）
    if (isSecondaryCollege.value) {
      return hasCurrentUserPlanData.value
    }

    return hasCurrentUserPlanData.value && canViewReceivedPlanContent.value
  })

  // ============================================================================
  // 2026-11-13（学院上报按归口部门分批提交）：归属部门口径实现区
  // 本区块必须位于 hasCurrentUserPlan / currentPlanIndicators 声明之后——
  // watch 注册即求值 source（即使非 immediate），放在声明前会在 setup 期
  // 触发 collegeFunctionalDeptRows → hasCurrentUserPlan 的 TDZ（实际踩坑回滚记录）。
  // ============================================================================

  // 学院行集基座（归属部门选项聚合用）：与 pendingApprovalCount / indicators 同源——
  // 计划行优先，store 行兜底；仅按年份过滤（不按归属部门过滤，否则选中部门会把
  // 其他部门的选项滤没）。
  const collegeFunctionalDeptRows = computed<StrategicIndicator[]>(() => {
    if (!isSecondaryCollege.value) {
      return []
    }
    const planRows = hasCurrentUserPlan.value ? currentPlanIndicators.value : []
    // 2026-11-25（切换器视角泄漏修复）：无计划时 store 兜底行必须按当前视角学院收口
    // （targetOrgId == 视角学院），防止管理员切换视角后全量指标串入归口选项；
    // 直登学院行 targetOrgId==自身，过滤为 no-op。视角学院解析失败时按空处理，
    // 与 buildCollegeExportRowsByOwnerDept 的 null 口径一致。
    const viewingOrgId = currentViewingOrgId.value
    const base =
      planRows.length > 0
        ? planRows
        : viewingOrgId === null
          ? []
          : strategicStore.indicators.filter(i => getIndicatorTargetOrgId(i) === viewingOrgId)
    const realYear = timeContext.realCurrentYear
    const currentYear = timeContext.currentYear
    return base.filter(i => resolveIndicatorYear(i, realYear) === currentYear)
  })

  /**
   * 「归属部门」选项（2026-11-13 口径变更，原「来源部门」= plan 源部门/ownerDept 退役）：
   * 当前行集按父级核心指标反查出的归口职能部门集合——名称去重、按名称稳定排序，
   * 并携带归口组织 ID（父级 targetOrgId，一键提交/开草稿链路透传后端 functionalOrgId）。
   * 父级未加载完成时为空数组（UI v-if 自动隐藏；hydrateParentIndicators 拉完后自动出现）。
   */
  const availableFunctionalDeptOptions = computed<FunctionalDeptOption[]>(() => {
    if (!isSecondaryCollege.value || !effectiveViewingDept.value) {
      return []
    }
    return aggregateFunctionalDeptOptions(collegeFunctionalDeptRows.value, row =>
      resolveParentIndicator(row as { parentIndicatorId?: string | number | null })
    )
  })

  // 学院「归属部门」名称列表（选项的名称投影；保持既有消费方形状不变：
  // 下拉 v-model / 全部导出按部门名分组）
  const availableOwnerDepts = computed(() => {
    if (!isSecondaryCollege.value || !effectiveViewingDept.value) {
      return []
    }
    return availableFunctionalDeptOptions.value.map(option => option.name)
  })

  /** 当前选中的「归属部门」选项（名称 → 选项；未选/失效时 null；纯逻辑见 functionalDeptScope） */
  const selectedFunctionalDeptOption = computed<FunctionalDeptOption | null>(() => {
    if (!isSecondaryCollege.value) {
      return null
    }
    return resolveSelectedFunctionalDeptOption(
      availableFunctionalDeptOptions.value,
      filterOwnerDept.value
    )
  })

  /**
   * 当前提交上下文的归口组织 ID（2026-11-13）：学院页签选中归属部门后，
   * 摘要/开草稿/提交/撤回链路透传后端 functionalOrgId；未选或非学院=undefined（聚合口径）。
   * 纯逻辑见 functionalDeptScope.resolveFunctionalOrgIdForContext（2026-11-13 白屏修复：
   * 叉叉清空 → 选项 null → undefined，绝不抛）。
   */
  const currentFunctionalOrgId = computed<number | undefined>(() =>
    resolveFunctionalOrgIdForContext(selectedFunctionalDeptOption.value)
  )

  // 归属部门选项变化时的选中值同步（2026-11-13 口径变更）：
  // 选项消失/失效时清空选择回到「未选」态（不再自动改选第一个——
  // 一键提交必须先选归属部门，自动选中会让「未选禁用」门禁形同虚设）。
  // 非 immediate：选项异步加载期间保持未选态即可。
  watch(availableOwnerDepts, ownerDepts => {
    if (!isSecondaryCollege.value) {
      return
    }

    if (ownerDepts.length === 0) {
      filterOwnerDept.value = ''
      return
    }

    if (filterOwnerDept.value && !ownerDepts.includes(filterOwnerDept.value)) {
      filterOwnerDept.value = ''
    }
  })

  // 2026-11-13：选中归属部门变化 → 提交上下文按部门切换——
  // 重拉上报摘要 / 填报入口锁 / 审批状态章 / 草稿明细回显（全部带 functionalOrgId）。
  // 仅学院页签且 orgId 可解析时才有值；undefined（未选/非学院）→ 聚合口径，与旧行为一致。
  watch(currentFunctionalOrgId, () => {
    if (!usePlanReportFlow.value) {
      return
    }
    const planId = getCurrentPlanId()
    if (!planId) {
      return
    }
    void loadCurrentPlanReportSummary(planId)
    void refreshReportDetailOverlay()
  })

  /**
   * 2026-11-13（未来月放填报、拦提交）：一键提交目标月的响应式预取。
   *
   * <p>提交目标月（最早未提交草稿月）要异步调 getOpenDraftReportMonth 才知道——
   * 这里按与 handleSubmitAll 完全同参（planId + reportOrgId + functionalOrgId）
   * 预取存 ref，供 isSubmitTargetMonthInFuture 判「目标月晚于当前真实月份 →
   * 一键提交置灰（2026-11-15 改造：原 v-if 不渲染并入置灰引导）」。
   * 取不到（无草稿月/请求失败）→ 空串 = 不判未来月（保守放行，后端兜底拦截）。</p>
   */
  const submitTargetMonth = ref('')
  const refreshSubmitTargetMonth = async () => {
    if (!usePlanReportFlow.value) {
      submitTargetMonth.value = ''
      return
    }
    const planId = getCurrentPlanId()
    const reportOrgId = Number(currentViewingOrgId.value ?? NaN)
    if (
      !Number.isFinite(planId) ||
      planId <= 0 ||
      !Number.isFinite(reportOrgId) ||
      reportOrgId <= 0
    ) {
      submitTargetMonth.value = ''
      return
    }
    try {
      submitTargetMonth.value = await indicatorFillApi.getOpenDraftReportMonth(
        planId,
        reportOrgId,
        currentFunctionalOrgId.value
      )
    } catch (error) {
      logger.warn('[useIndicatorListView] 预取提交目标月失败:', error)
      submitTargetMonth.value = ''
    }
  }
  watch(
    () => [getCurrentPlanId(), currentViewingOrgId.value, currentFunctionalOrgId.value],
    () => {
      void refreshSubmitTargetMonth()
    },
    { immediate: true }
  )
  // 提交/撤回等动作后草稿月可能变化，与摘要刷新同批重取
  watch(currentPlanReportSummary, () => {
    void refreshSubmitTargetMonth()
  })

  const isSubmitTargetMonthInFuture = computed(() => {
    const target = String(submitTargetMonth.value || '').trim()
    if (!/^\d{6}$/.test(target)) {
      return false
    }
    const now = new Date()
    const current = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
    return Number(target) > Number(current)
  })

  const isIndicatorDataLoading = computed(() => {
    return strategicStore.loading || strategicStore.loadingState.indicators
  })

  // 判断是否正在加载初始数据
  const isInitialLoading = computed(() => {
    // Plan Store 正在加载
    if (planStore.loading) {
      return true
    }
    if (collegePlanDetailsLoading.value) {
      return true
    }
    // Plan 详情正在加载
    if (isLoadingPlanDetails.value) {
      return true
    }
    // 指标列表仍在加载时，不能提前显示表格空态
    if (isIndicatorDataLoading.value) {
      return true
    }
    // 如果有 currentUserPlanId，但还没有加载 currentPlanDetails
    if (currentUserPlanId.value && !currentPlanDetails.value) {
      return true
    }
    return false
  })

  // 判断是否应该显示"未找到 Plan"的警告
  // 只有在非加载状态、非战略发展部、且确实没有 Plan 时才显示
  const shouldShowPlanWarning = computed(() => {
    // 加载中不显示警告
    if (isInitialLoading.value) {
      return false
    }
    // 战略发展部不显示警告
    if (isStrategicDept.value) {
      return false
    }
    // 有可展示的 Plan 不显示警告
    if (hasCurrentUserPlan.value) {
      return false
    }
    // 没有已下发 Plan，或 Plan 未下发时显示警告
    return true
  })

  const planWarningMessage = computed(() => {
    const departmentName = effectiveViewingDept.value || authStore.userDepartment || '当前部门'

    if (hasCurrentUserPlanData.value && !canViewReceivedPlanContent.value) {
      // D12（2026-09-18 定案）：未下发时刷新无法解决，按真实原因提示
      return `当前部门（${departmentName}）的 ${timeContext.currentYear} 年度计划已创建，但战略发展部尚未下发，请等待下发后再填报。`
    }

    if (isSecondaryCollege.value) {
      return `当前部门（${departmentName}）暂未接收到 ${timeContext.currentYear} 年度的指标计划。请联系上级职能部门下发计划后再查看指标。`
    }

    return `当前部门（${departmentName}）暂未创建 ${timeContext.currentYear} 年度的战略计划。请联系战略发展部创建计划后再查看指标。`
  })

  // 表格引用和选中的指标
  const tableRef = ref<InstanceType<typeof ElTable>>()
  const selectedIndicators = ref<StrategicIndicator[]>([])
  const approvalDrawerVisible = ref(false)

  // 专门用于审批抽屉的指标列表
  // - 审批人（战略发展部）：只显示待审批的指标
  // - 填报人（职能部门/二级学院）：显示所有已提交的指标（待审批+已审批+已驳回）
  const approvalIndicators = computed(() => {
    let list =
      hasCurrentUserPlan.value && currentPlanIndicators.value.length > 0
        ? currentPlanIndicators.value.map(i => ({
            ...i,
            id: String(i.id)
          }))
        : strategicStore.indicators.map(i => ({
            ...i,
            id: String(i.id)
          }))

    // 按当前年份过滤
    const currentYear = timeContext.currentYear
    const realYear = timeContext.realCurrentYear
    list = list.filter(i => {
      const indicatorYear = resolveIndicatorYear(i, realYear)
      return indicatorYear === currentYear
    })

    // 根据当前角色过滤数据
    // 非战略部门只有在计划已下发（已下发状态）时才能看到指标
    if (!(hasCurrentUserPlan.value && currentPlanIndicators.value.length > 0)) {
      list = filterIndicatorsForCurrentViewer(list)
    }

    // 学院角色：按来源部门筛选（2026-11-05：筛选值与数据对不上时不过滤，避免整页滤空）
    if (isSecondaryCollege.value) {
      list = filterIndicatorsByOwnerDept(list)
    }

    // 审批人：返回待审批的指标 + 有历史记录的指标（确保历史记录能正常显示）
    // 填报人：返回所有有审批状态的指标（用于查看审批进度）
    // @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
    if (isStrategicDept.value) {
      return list.filter(
        i => isApprovalStatus(i, 'PENDING') || (i.statusAudit && i.statusAudit.length > 0)
      )
    } else {
      // 使用安全的状态获取，过滤掉 draft 和 none 状态
      return list.filter(i => {
        const safeStatus = getSafeApprovalStatus(i.progressApprovalStatus)
        return safeStatus !== 'NONE' && safeStatus !== 'DRAFT'
      })
    }
  })

  // 仅计算待审批的数量，用于按钮上的数字显示
  const _pendingApprovalCount = computed(() => {
    let list =
      hasCurrentUserPlan.value && currentPlanIndicators.value.length > 0
        ? currentPlanIndicators.value
        : strategicStore.indicators

    // 按当前年份过滤
    const currentYear = timeContext.currentYear
    const realYear = timeContext.realCurrentYear
    list = list.filter(i => {
      const indicatorYear = resolveIndicatorYear(i, realYear)
      return indicatorYear === currentYear
    })

    // 根据当前角色过滤数据
    // 非战略部门只有在计划已下发时才能看到指标
    if (!(hasCurrentUserPlan.value && currentPlanIndicators.value.length > 0)) {
      list = filterIndicatorsForCurrentViewer(list)
    }

    // 学院角色：按来源部门筛选（2026-11-05：筛选值与数据对不上时不过滤，避免整页滤空）
    if (isSecondaryCollege.value) {
      list = filterIndicatorsByOwnerDept(list)
    }

    // 只统计待审批状态的指标数量
    // @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
    return list.filter(i => isApprovalStatus(i, 'PENDING')).length
  })

  const pendingApprovalCount = computed(() => _pendingApprovalCount.value)

  const pagePlanWorkflowStatus = computed(() => {
    if (usePlanReportFlow.value) {
      return currentPlanReportUiStatus.value
    }

    return String(
      currentPlanWorkflowDetail.value?.status ||
        currentPlanReportSummary.value?.workflowStatus ||
        currentPlanDetails.value?.workflowStatus ||
        currentPlanDetails.value?.status ||
        ''
    )
      .trim()
      .toUpperCase()
  })

  const hasPagePlanWorkflowData = computed(() => {
    return Boolean(
      currentPlanWorkflowDetail.value &&
      (currentPlanWorkflowDetail.value.instanceId ||
        currentPlanWorkflowDetail.value.status ||
        currentPlanWorkflowDetail.value.currentTaskId ||
        currentPlanWorkflowDetail.value.currentStepName ||
        (Array.isArray(currentPlanWorkflowDetail.value.history) &&
          currentPlanWorkflowDetail.value.history.length > 0))
    )
  })

  const isPagePlanPendingApproval = computed(() => {
    return ['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(pagePlanWorkflowStatus.value)
  })

  const hasPagePlanApprovalPermission = computed(() => {
    if (!isPagePlanPendingApproval.value) {
      return false
    }

    const expectedApproverRoleCodes = resolveExpectedApproverRoleCodesForPage()
    if (expectedApproverRoleCodes.length > 0) {
      const hasExpectedRole = expectedApproverRoleCodes.some(roleCode =>
        currentUserRoleCodes.value.includes(roleCode)
      )
      if (!hasExpectedRole) {
        return false
      }
    }

    const expectedApproverOrgId = resolveExpectedApproverOrgIdForPage()
    if (
      Number.isFinite(currentUserOrgId.value) &&
      currentUserOrgId.value > 0 &&
      Number.isFinite(expectedApproverOrgId) &&
      (expectedApproverOrgId as number) > 0
    ) {
      return currentUserOrgId.value === expectedApproverOrgId
    }

    return true
  })

  const pagePlanWorkflowTasks = computed<WorkflowTaskResponse[]>(() => {
    return Array.isArray(currentPlanWorkflowDetail.value?.tasks)
      ? currentPlanWorkflowDetail.value.tasks
      : []
  })

  const currentPagePlanTaskId = computed(() => {
    const pendingTask = pagePlanWorkflowTasks.value.find(
      task =>
        String(task.status || '')
          .trim()
          .toUpperCase() === 'PENDING'
    )
    const pendingTaskId = Number(pendingTask?.taskId ?? 0)
    if (Number.isFinite(pendingTaskId) && pendingTaskId > 0) {
      return pendingTaskId
    }

    const rawTaskId = Number(
      currentPlanWorkflowDetail.value?.currentTaskId ??
        currentPlanReportSummary.value?.currentTaskId ??
        (usePlanReportFlow.value ? 0 : currentPlanDetails.value?.currentTaskId) ??
        0
    )
    return Number.isFinite(rawTaskId) && rawTaskId > 0 ? rawTaskId : 0
  })

  const currentPagePendingPlanTask = computed<WorkflowTaskResponse | null>(() => {
    const currentTaskId = String(currentPagePlanTaskId.value || '').trim()
    if (!currentTaskId) {
      return null
    }

    return (
      pagePlanWorkflowTasks.value.find(task => {
        const taskId = String(task.taskId || '').trim()
        const status = String(task.status || '')
          .trim()
          .toUpperCase()
        return taskId === currentTaskId && status === 'PENDING'
      }) || null
    )
  })

  function resolveExpectedApproverRoleCodesForPage(): string[] {
    const stepName = String(
      currentPlanWorkflowDetail.value?.currentStepName ||
        currentPlanReportSummary.value?.currentStepName ||
        currentPlanDetails.value?.currentStepName ||
        ''
    ).trim()

    if (!stepName) {
      return []
    }

    // 2026-10-31 修复：补上流程 4（学院上报链）的「学院审核人审批」「分管职能部门
    // 负责人审批」两节点（席位均为审核人，对照 audit_flow_def id=4 step 定义）——
    // 此前映射缺失导致角色校验返回 [] 被静默跳过，角标退化为纯组织相等判定，
    // 同学院填报人（仅 ROLE_REPORTER）被误亮。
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

  function resolveExpectedApproverOrgIdForPage(): number | null {
    const stepName = String(
      currentPlanWorkflowDetail.value?.currentStepName ||
        currentPlanReportSummary.value?.currentStepName ||
        currentPlanDetails.value?.currentStepName ||
        ''
    ).trim()
    const currentTaskId = String(currentPagePlanTaskId.value || '').trim()

    if (currentTaskId && Array.isArray(currentPlanWorkflowDetail.value?.tasks)) {
      const currentTask = currentPlanWorkflowDetail.value.tasks.find(
        task => String(task.taskId || '').trim() === currentTaskId
      )

      if (stepName.includes('职能部门终审')) {
        const sourceOrgId = Number(
          currentPlanWorkflowDetail.value?.sourceOrgId ?? currentPlanDetails.value?.sourceOrgId ?? 0
        )
        if (Number.isFinite(sourceOrgId) && sourceOrgId > 0) {
          return sourceOrgId
        }
      }

      const approverOrgId = Number(currentTask?.approverOrgId ?? 0)
      if (Number.isFinite(approverOrgId) && approverOrgId > 0) {
        return approverOrgId
      }
    }

    return null
  }

  // 2026-10-31 审批角标口径改「轮到我」（对齐任务页 2026-10-30 定案的同族缺陷修法）：
  // 优先采用 my-tasks 范式——复用 approvalStore.pendingApprovals（GET /workflows/my-tasks，
  // 后端只返回 assignee=当前登录人的 PENDING 任务，既有刷新链已维护，不新增请求），
  // 按 entityType/entityId 精确匹配当前链（上报链 PLAN_REPORT→上报单 id；传统链 PLAN→计划 id）：
  // 「当前链出现在我的待办」⇔「当前节点轮到本人处理」，天然排除同组织但不在名单内的填报人。
  // 当前链身份识别不了（摘要/计划 id 缺失）时返回 null，降级走既有「角色 + 组织」判定。
  const currentApprovalChainInMyTasks = computed<boolean | null>(() => {
    const chainKeys: Array<{ entityType: string; entityId: number }> = []
    const reportId = Number(approvalWorkflowReportSummary.value?.id ?? NaN)
    if (usePlanReportFlow.value && Number.isFinite(reportId) && reportId > 0) {
      chainKeys.push({ entityType: 'PLAN_REPORT', entityId: reportId })
    }
    const planId = Number(currentUserPlanId.value ?? currentPlanDetails.value?.id ?? NaN)
    if (!usePlanReportFlow.value && Number.isFinite(planId) && planId > 0) {
      chainKeys.push({ entityType: 'PLAN', entityId: planId })
    }
    if (chainKeys.length === 0) {
      return null
    }
    return approvalStore.pendingApprovals.some(approval => {
      if (
        String(approval.status || '')
          .trim()
          .toUpperCase() !== 'PENDING'
      ) {
        return false
      }
      const entityType = String(approval.entityType || '')
        .trim()
        .toUpperCase()
      const entityId = Number(approval.entityId ?? NaN)
      return chainKeys.some(key => key.entityType === entityType && key.entityId === entityId)
    })
  })

  // 首屏兜底：既有刷新链不在初载时拉 my-tasks（任务页同款处理），补一次幂等回填，
  // 避免首帧 pendingApprovals 为空导致角标信号缺失。
  void approvalStore.loadPendingApprovals()

  const canCurrentUserHandlePlanApprovalOnPage = computed(() => {
    if (
      !hasPagePlanWorkflowData.value ||
      !isPagePlanPendingApproval.value ||
      !currentPagePendingPlanTask.value
    ) {
      return false
    }

    // 「轮到我」主判定：my-tasks 命中即亮、未命中即灭（链身份可识别时一票定音）
    const chainInMyTasks = currentApprovalChainInMyTasks.value
    if (chainInMyTasks !== null) {
      return chainInMyTasks
    }

    // 降级（待办匹配键缺失时）：既有「角色 + 审批组织」判定（映射表已补全流程 4 节点）
    if (!hasPagePlanApprovalPermission.value) {
      return false
    }

    const expectedApproverOrgId = resolveExpectedApproverOrgIdForPage()
    if (
      Number.isFinite(currentUserOrgId.value) &&
      currentUserOrgId.value > 0 &&
      Number.isFinite(expectedApproverOrgId) &&
      (expectedApproverOrgId as number) > 0
    ) {
      return currentUserOrgId.value === expectedApproverOrgId
    }

    return false
  })

  const approvalBadgeCount = computed(() => (canCurrentUserHandlePlanApprovalOnPage.value ? 1 : 0))

  const approvalEntryButtonText = computed(() => {
    // 2026-10-31（角标口径「轮到我」配套，参考任务页二态）：轮到本人处理时用
    // 「处理审批」语义；其余场景保留既有状态文案（审批中/审批记录/查看审批/审批进度），
    // 按钮入口行为不变，不引入歧义。
    if (canCurrentUserHandlePlanApprovalOnPage.value) {
      return '处理审批'
    }
    if (usePlanReportFlow.value) {
      return isCurrentPlanReportInApproval.value ? '审批中' : '审批记录'
    }

    const status = normalizedCurrentPlanStatus.value
    if (status === 'PENDING') {
      return '审批中'
    }
    if (status === 'DISTRIBUTED') {
      return '查看审批'
    }
    return '审批进度'
  })

  const { routeApprovalEntityType, routeApprovalEntityId } = useApprovalRouteAutopen({
    supportedEntityTypes: ['PLAN', 'PLAN_REPORT', 'INDICATOR'] as const,
    onAutoOpen: async () => {
      await nextTick()
      const planId = Number(getCurrentPlanId() ?? NaN)
      if (Number.isFinite(planId) && planId > 0) {
        await loadCurrentPlanReportSummary(planId)
        await loadCurrentPlanWorkflowDetail(planId)
      }
      approvalDrawerVisible.value = true
    },
    onClearFailure: error => {
      logger.warn('[IndicatorListView] 清理审批自动打开参数失败:', error)
    }
  })

  const primaryApprovalWorkflowEntityType = computed<'PLAN' | 'PLAN_REPORT' | 'INDICATOR'>(() => {
    if (routeApprovalEntityType.value) {
      return routeApprovalEntityType.value
    }
    return approvalWorkflowReportSummary.value?.id ? 'PLAN_REPORT' : 'PLAN'
  })

  const primaryApprovalWorkflowEntityId = computed<number | string | undefined>(() => {
    return (
      routeApprovalEntityId.value ??
      approvalWorkflowReportSummary.value?.id ??
      currentPlanDetails.value?.id
    )
  })

  const secondaryApprovalWorkflowEntityType = computed<'PLAN' | 'PLAN_REPORT' | undefined>(() => {
    if (approvalWorkflowReportSummary.value?.id) {
      return 'PLAN'
    }

    return latestPlanReportSummary.value?.id ? 'PLAN_REPORT' : undefined
  })

  const secondaryApprovalWorkflowEntityId = computed<number | string | undefined>(() => {
    if (approvalWorkflowReportSummary.value?.id) {
      return currentUserPlanId.value
    }

    return latestPlanReportSummary.value?.id
  })

  const handleOpenApproval = async () => {
    const planId = Number(getCurrentPlanId() ?? NaN)
    if (Number.isFinite(planId) && planId > 0) {
      await loadCurrentPlanReportSummary(planId)
      await loadCurrentPlanWorkflowDetail(planId)
    }
    approvalDrawerVisible.value = true
  }

  const handleApprovalStatusPopoverShow = async () => {
    const planId = Number(getCurrentPlanId() ?? NaN)
    if (!Number.isFinite(planId) || planId <= 0) {
      return
    }

    approvalStatusPopoverLoading.value = true
    try {
      if (!currentPlanWorkflowDetail.value) {
        await loadCurrentPlanWorkflowDetail(planId)
      }

      if (!approvalWorkflowPreview.value) {
        try {
          const workflowCode = usePlanReportFlow.value
            ? PLAN_APPROVAL_WORKFLOW_CODE_COLLEGE
            : PLAN_APPROVAL_WORKFLOW_CODE_FUNCDEPT
          const response = await getWorkflowDefinitionPreviewByCode(workflowCode)
          if (response.success && response.data) {
            approvalWorkflowPreview.value = response.data
          }
        } catch (error) {
          logger.warn('[IndicatorListView] 加载流程状态候选审批人失败:', error)
        }
      }
    } finally {
      approvalStatusPopoverLoading.value = false
    }
  }

  interface TaskListItem {
    id: number
    title: string
    desc: string
    createTime: string
    cycle: string
  }

  function getPlanIndicatorIds(plan: unknown): number[] {
    if (!plan || typeof plan !== 'object') {
      return []
    }

    const candidate = (plan as { indicatorIds?: unknown }).indicatorIds
    if (!Array.isArray(candidate)) {
      return []
    }

    return candidate.map(id => Number(id)).filter(id => Number.isFinite(id))
  }

  // 从 Store 获取任务列表
  const taskList = computed<TaskListItem[]>(() =>
    strategicStore.tasks.map(task => {
      const item = task as unknown as Record<string, unknown>
      return {
        id: Number(item.id ?? 0),
        title: String(item.title ?? '暂无任务'),
        desc: String(item.desc ?? ''),
        createTime: String(item.createTime ?? ''),
        cycle: String(item.cycle ?? '')
      }
    })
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

  const reportDetailOverlay = ref<Record<string, any>>({})

  // 2026-10-07 裁决：等级制列数据回显——用「未提交草稿明细（优先）+ 当月报告摘要」
  // 覆盖自评进度/进度说明/附件，全部填报角色（职能部门+二级学院）生效。
  const applyReportDetailOverlay = (list: StrategicIndicator[]): StrategicIndicator[] => {
    if (
      !Array.isArray(currentPlanReportSummary.value?.indicatorDetails) &&
      Object.keys(reportDetailOverlay.value).length === 0
    ) {
      return list
    }
    const overlayMap: Record<string, any> = {}
    if (Array.isArray(currentPlanReportSummary.value?.indicatorDetails)) {
      ;(currentPlanReportSummary.value.indicatorDetails as any[]).forEach(detail => {
        if (detail?.indicatorId !== undefined && detail.indicatorId !== null) {
          overlayMap[String(detail.indicatorId)] = detail
        }
      })
    }
    Object.assign(overlayMap, reportDetailOverlay.value)
    return list.map(indicator => {
      const detail = overlayMap[String(indicator.id)]
      if (!detail) {
        return indicator
      }
      const detailProgress = Number(detail.progress)
      const nextProgress = Number.isFinite(detailProgress)
        ? detailProgress
        : indicator.pendingProgress
      const nextRemark =
        String(detail.description || detail.comment || '').trim() || indicator.pendingRemark || null
      const nextAttachments = Array.isArray(detail.attachments)
        ? detail.attachments
            .map(attachment => attachment?.fileName || attachment?.url || '')
            .filter(Boolean)
        : (indicator.pendingAttachments ?? [])
      return {
        ...indicator,
        selfRating: detail.selfRating || indicator.selfRating,
        pendingProgress: nextProgress,
        pendingRemark: nextRemark,
        pendingAttachments: nextAttachments,
        pendingAttachmentDetails: Array.isArray(detail.attachments) ? detail.attachments : []
      }
    })
  }

  // 从 Store 获取指标列表（带里程碑），按任务类型和战略任务分组排序，并应用筛选
  const indicators = computed(() => {
    // 初始化来源部门筛选
    initOwnerDeptFilter()

    // 优先使用当前 Plan 中的指标数据，但非战略角色必须满足“Plan 已下发”
    if (hasCurrentUserPlan.value && currentPlanIndicators.value.length > 0) {
      let list = currentPlanIndicators.value

      // 应用筛选条件
      if (filterType2.value) {
        list = list.filter(i => i.type2 === filterType2.value)
      }
      if (filterType1.value) {
        list = list.filter(i => i.type1 === filterType1.value)
      }
      // 学院角色：行集出口选择器（2026-11-18 用户定案：未选归属部门=行集为空，
      // 选中归口=只显示该线；与任务管理页「先选学院再选职能部门」口径同构）。
      // 归属部门下拉选项不受影响（collegeFunctionalDeptRows 仍聚合全部已下发归口）
      if (isSecondaryCollege.value) {
        list = selectCollegeFillRows(list, filterOwnerDept.value, row =>
          getRowFunctionalDeptName(row)
        )
      }

      // 2026-10-07：等级/说明/附件回显覆盖（草稿明细优先）
      list = applyReportDetailOverlay(list)

      // 排序
      // 2026-10-28 用户定案：学院端按「核心指标 → 子指标」同序规则排列，
      // 与学院管理视图/下发审批页逐行一致
      if (isSecondaryCollege.value) {
        return list.sort(compareCollegeIndicatorRows)
      }
      return list.sort((a, b) => {
        const type2A = a.type2 || ''
        const type2B = b.type2 || ''
        if (type2A !== type2B) {
          return type2A === '发展性' ? -1 : 1
        }
        // 2026-10-27 用户定案：组内按下发顺序（sort_order + id）对齐，
        // 与战略任务管理页/学院视图保持同一顺序
        const orderA = Number(a.sortOrder ?? 0) || 0
        const orderB = Number(b.sortOrder ?? 0) || 0
        if (orderA !== orderB) {
          return orderA - orderB
        }
        return Number(a.id) - Number(b.id)
      })
    }

    // 回退到使用 strategicStore.indicators（向后兼容）
    let list = strategicStore.indicators.map(i => ({
      ...i,
      id: String(i.id)
    }))

    if (
      isSecondaryCollege.value &&
      Array.isArray(currentPlanReportSummary.value?.indicatorDetails)
    ) {
      const reportId = Number(currentPlanReportSummary.value?.id ?? NaN)
      const reportStatus = String(currentPlanReportSummary.value?.status || '')
        .trim()
        .toUpperCase()
      const detailMap = new Map(
        currentPlanReportSummary.value.indicatorDetails.map(detail => [
          String(detail?.indicatorId ?? ''),
          detail
        ])
      )

      list = list.map(indicator => {
        const detail = detailMap.get(String(indicator.id))
        if (!detail) {
          return indicator
        }

        const detailProgress = Number(detail.progress)
        const nextProgress = Number.isFinite(detailProgress)
          ? detailProgress
          : indicator.pendingProgress
        const nextRemark = String(detail.comment || '').trim() || indicator.pendingRemark || null
        const nextAttachments = Array.isArray(detail.attachments)
          ? detail.attachments
              .map(attachment => attachment?.fileName || attachment?.url || '')
              .filter(Boolean)
          : (indicator.pendingAttachments ?? [])

        return {
          ...indicator,
          currentReportId:
            Number.isFinite(reportId) && reportId > 0 ? reportId : indicator.currentReportId,
          reportProgress: nextProgress,
          pendingProgress: nextProgress,
          pendingRemark: nextRemark,
          pendingAttachments: nextAttachments,
          pendingAttachmentDetails: Array.isArray(detail.attachments) ? detail.attachments : [],
          selfRating: detail.selfRating || indicator.selfRating,
          progressApprovalStatus:
            reportStatus === 'SUBMITTED' || reportStatus === 'IN_REVIEW'
              ? 'PENDING'
              : (indicator.progressApprovalStatus ?? 'DRAFT')
        }
      })
    }

    // 2026-10-07 裁决：等级/说明/附件回显覆盖（草稿明细优先）
    list = applyReportDetailOverlay(list)

    // 按当前年份过滤
    const currentYear = timeContext.currentYear
    const realYear = timeContext.realCurrentYear
    list = list.filter(i => {
      const indicatorYear = resolveIndicatorYear(i, realYear)
      return indicatorYear === currentYear
    })

    // 根据 Plan 筛选指标（优先级高于角色过滤）
    // 如果存在当前用户的 Plan，只显示该 Plan 包含的指标
    // 2026-11-18（学院×多线）：学院回退分支（计划详情未加载完成的瞬时态）不再按
    // 单线 planIndicatorIds 收窄——多线聚合口径下按组织+年份+角色过滤即可（详情加载
    // 完成后行集主分支恢复「全部可见线合并」），避免瞬时态只显示第一条线
    if (!isSecondaryCollege.value) {
      const plan = currentUserPlan.value
      const planIndicatorIds = getPlanIndicatorIds(plan)
      if (planIndicatorIds.length > 0) {
        list = list.filter(i => planIndicatorIds.includes(Number(i.id)))
      }
    }

    // 根据当前角色过滤数据
    // 如果不是战略发展部，只显示下发到当前部门（责任部门）的指标
    // 且仅在计划已下发后才可见
    list = filterIndicatorsForCurrentViewer(list)

    // 应用筛选条件
    if (filterType2.value) {
      list = list.filter(i => i.type2 === filterType2.value)
    }
    if (filterType1.value) {
      list = list.filter(i => i.type1 === filterType1.value)
    }
    // 学院角色：行集出口选择器（2026-11-18 用户定案：未选归属部门=行集为空，
    // 与主分支同口径——详情未加载的回退态同样先选归属部门才显示）
    if (isSecondaryCollege.value) {
      list = selectCollegeFillRows(list, filterOwnerDept.value, row =>
        getRowFunctionalDeptName(row)
      )
    }

    // 2026-10-28 用户定案：学院端按「核心指标 → 子指标」同序规则排列
    if (isSecondaryCollege.value) {
      return list.sort(compareCollegeIndicatorRows)
    }
    // 先按 type2（任务类型）排序，再按下发顺序对齐（与战略任务管理页一致）
    return list.sort((a, b) => {
      const type2A = a.type2 || ''
      const type2B = b.type2 || ''
      if (type2A !== type2B) {
        // 发展性排在前面
        return type2A === '发展性' ? -1 : 1
      }
      const orderA = Number(a.sortOrder ?? 0) || 0
      const orderB = Number(b.sortOrder ?? 0) || 0
      if (orderA !== orderB) {
        return orderA - orderB
      }
      return Number(a.id) - Number(b.id)
    })
  })

  // 2026-11-18（学院未选归口=行集置空，用户定案）：空态引导文案——
  // 学院页签未选归属部门时行集为空，空态块用本提示指路（与琥珀描边选择器、
  // 一键提交置灰 tooltip 同一引导范式）；非学院/已选归口返回空串（走既有文案）
  const collegeFillEmptyHint = computed(() => {
    if (!isSecondaryCollege.value) {
      return ''
    }
    return filterOwnerDept.value.trim() ? '' : '请先选择归属部门，再查看对应职能部门的指标'
  })

  // 2026-10-28：学院端「核心指标」列的父指标信息补全。
  // 监听行集合里的 parentIndicatorId，缺哪个拉哪个（接口带缓存，重复切换零开销）。
  // 2026-11-18（学院未选归口=行集置空）：水合源改用 collegeFunctionalDeptRows
  // （多线聚合行集，与归属部门下拉选项同源）——行集出口未选归口时为空，
  // 若仍以 indicators 为源会造成「不选→不水合→选项聚合不出→没法选」死锁。
  const hydrateParentIndicators = async () => {
    if (!isSecondaryCollege.value) {
      return
    }
    const pendingIds = new Set<string>()
    collegeFunctionalDeptRows.value.forEach(item => {
      const pid = String(
        (item as { parentIndicatorId?: string | number | null }).parentIndicatorId ?? ''
      ).trim()
      if (pid && !(pid in parentIndicatorMap.value)) {
        pendingIds.add(pid)
      }
    })
    if (pendingIds.size === 0) {
      return
    }
    // 2026-11-27（生产看板 500 根治）：此前是无上限并发拉取（`Promise.all(ids.map)`），
    // 指标 94 → 561 后单次要拉 50 个父指标详情，几十个并发请求打满 Hikari 连接池
    // → 后端 500 → 前端弹红色「服务器内部错误」。现改为分批限流（任一时刻在途 ≤ 6），
    // 批与批之间让出事件循环；单条失败仍只记 warn 并跳过（语义不变）。
    await fetchParentIndicatorCores([...pendingIds], {
      onResolved: (pid, core) => {
        parentIndicatorMap.value = {
          ...parentIndicatorMap.value,
          [pid]: core
        }
      },
      onError: (pid, parentError) => {
        // 父指标取不到只降级（核心指标列留空），不该弹全局错误提示
        markErrorHandled(parentError)
        logger.warn('[IndicatorListView] 父指标信息拉取失败:', { pid, parentError })
      }
    })
  }

  watch(
    () => [
      isSecondaryCollege.value,
      // 2026-11-18（学院未选归口=行集置空）：水合源=多线聚合行集（与下拉选项同源），
      // 不再跟行集出口走——未选归口时也要把全部可见线的父级归口拉齐
      collegeFunctionalDeptRows.value
        .map(i =>
          String((i as { parentIndicatorId?: string | number | null }).parentIndicatorId ?? '')
        )
        .join(',')
    ],
    () => {
      void hydrateParentIndicators()
    },
    { immediate: true }
  )

  const indicatorWorkflowCache = ref<Record<string, IndicatorWorkflowSnapshot | null>>({})
  const indicatorWorkflowLoadingMap = ref<Record<string, boolean>>({})

  const loadIndicatorWorkflowSnapshot = async (
    indicatorId: number | string,
    options: { force?: boolean } = {}
  ) => {
    const cacheKey = String(indicatorId)
    if (!options.force && cacheKey in indicatorWorkflowCache.value) {
      return indicatorWorkflowCache.value[cacheKey]
    }

    indicatorWorkflowLoadingMap.value = {
      ...indicatorWorkflowLoadingMap.value,
      [cacheKey]: true
    }

    try {
      const response = await indicatorFillApi.getIndicatorFillHistory(indicatorId)
      const fills = Array.isArray(response.data) ? response.data : []
      const snapshot = resolveLatestIndicatorWorkflowSnapshot(fills)
      indicatorWorkflowCache.value = {
        ...indicatorWorkflowCache.value,
        [cacheKey]: snapshot
      }
      return snapshot
    } catch (error) {
      logger.warn('[IndicatorListView] 加载指标工作流快照失败:', { indicatorId, error })
      indicatorWorkflowCache.value = {
        ...indicatorWorkflowCache.value,
        [cacheKey]: null
      }
      return null
    } finally {
      indicatorWorkflowLoadingMap.value = {
        ...indicatorWorkflowLoadingMap.value,
        [cacheKey]: false
      }
    }
  }

  const getIndicatorWorkflowSnapshot = (indicator: StrategicIndicator | null | undefined) => {
    if (!indicator?.id) {
      return null
    }
    return indicatorWorkflowCache.value[String(indicator.id)] ?? null
  }

  const isIndicatorWorkflowLoading = (indicator: StrategicIndicator | null | undefined) => {
    if (!indicator?.id) {
      return false
    }
    return Boolean(indicatorWorkflowLoadingMap.value[String(indicator.id)])
  }

  const canHandleIndicatorWorkflow = (indicator: StrategicIndicator | null | undefined) =>
    canCurrentUserHandleIndicatorWorkflow(
      getIndicatorWorkflowSnapshot(indicator),
      currentUserId.value,
      currentUserPermissionCodes.value
    )

  const getDisplayProgress = (indicator: StrategicIndicator): number => {
    const progress = Number(indicator.progress)
    return Number.isFinite(progress) ? progress : 0
  }

  const hasIndicatorReportIdentity = (indicator: StrategicIndicator): boolean => {
    const currentReportId = Number(
      (indicator as StrategicIndicator & { currentReportId?: number | null }).currentReportId ?? NaN
    )
    if (Number.isFinite(currentReportId) && currentReportId > 0) {
      return true
    }

    const reported = Number(
      (indicator as StrategicIndicator & { reportProgress?: number | null }).reportProgress ?? NaN
    )
    if (Number.isFinite(reported)) {
      return true
    }

    const approvalStatus = getSafeApprovalStatus(indicator.progressApprovalStatus)
    return approvalStatus !== 'NONE' && approvalStatus !== 'DRAFT'
  }

  const getDisplayedReportedProgress = (indicator: StrategicIndicator): number | null => {
    if (!hasIndicatorReportIdentity(indicator)) {
      return null
    }

    const latestReportProgress = Number(
      (indicator as StrategicIndicator & { reportProgress?: number | null }).reportProgress
    )
    if (Number.isFinite(latestReportProgress)) {
      return latestReportProgress
    }

    return null
  }

  const shouldShowReportedProgress = (indicator: StrategicIndicator): boolean => {
    const actualProgress = getDisplayProgress(indicator)
    const reportedProgress = getDisplayedReportedProgress(indicator)
    return reportedProgress !== null && reportedProgress !== actualProgress
  }

  watch(
    () => indicators.value.map(indicator => String(indicator.id)).join(','),
    ids => {
      if (!ids) {
        return
      }
      const indicatorsNeedingWorkflowSnapshot = indicators.value.filter(indicator => {
        const approvalStatus = getSafeApprovalStatus(indicator.progressApprovalStatus)
        if (approvalStatus !== 'NONE' && approvalStatus !== 'DRAFT') {
          return true
        }

        const currentReportId = Number(
          (indicator as StrategicIndicator & { currentReportId?: number | null }).currentReportId ??
            NaN
        )
        if (Number.isFinite(currentReportId) && currentReportId > 0) {
          return true
        }

        const reportedProgress = Number(
          (indicator as StrategicIndicator & { reportProgress?: number | null }).reportProgress ??
            NaN
        )
        return Number.isFinite(reportedProgress)
      })

      if (indicatorsNeedingWorkflowSnapshot.length === 0) {
        return
      }

      void Promise.all(
        indicatorsNeedingWorkflowSnapshot.map(indicator =>
          loadIndicatorWorkflowSnapshot(indicator.id)
        )
      )
    },
    { immediate: true }
  )

  // @requirement: Plan-centric status - 整体状态直接使用 Plan 的状态，而不是从单个指标计算
  // 一个 Plan 下的所有指标共享同一个状态
  const overallStatus = computed(() => {
    if (!isStrategicDept.value && !hasCurrentUserPlan.value) {
      return 'draft'
    }

    if (usePlanReportFlow.value) {
      return currentPlanReportActionState.value.startsWith('pending') ? 'pending' : 'draft'
    }

    const planStatus = currentPlanStatus.value
    if (!planStatus) {
      return 'draft'
    }
    // 将 Plan 状态转换为小写以统一处理
    const status = planStatus.toLowerCase()
    // Plan 状态: DRAFT -> draft, PENDING -> pending, ACTIVE -> active, REJECTED -> rejected, COMPLETED -> completed
    switch (status) {
      case 'active':
        return 'active'
      case 'pending':
        return 'pending'
      case 'rejected':
        return 'rejected'
      case 'completed':
      case 'archived':
        return 'completed'
      case 'draft':
      default:
        return 'draft'
    }
  })

  // D13-B（2026-09-19 定案）：章改「本月上报状态」，只描述本月上报单，四态：
  // 未填报 / 审批中 / 已审批 / 已驳回；不再混入计划下发状态
  const currentMonthlyReportStatusMeta = computed(() => {
    if (!usePlanReportFlow.value || !hasCurrentUserPlanData.value) {
      return { label: '未填报', type: 'info' as StatusTagType }
    }
    const uiStatus = currentPlanReportUiStatus.value
    if (uiStatus === 'APPROVED') {
      return { label: '已审批', type: 'success' as StatusTagType }
    }
    if (uiStatus === 'REJECTED') {
      return { label: '已回退', type: 'danger' as StatusTagType }
    }
    if (['SUBMITTED', 'IN_REVIEW', 'PENDING'].includes(uiStatus)) {
      return { label: '审批中', type: 'warning' as StatusTagType }
    }
    return { label: '未填报', type: 'info' as StatusTagType }
  })

  /**
   * 2026-10-26 用户定案（修订 10-19 口径）：状态章按「从下发月起逐月推进，
   * 封顶在当前自然月」展示——
   * - 未填到当前月 → 当前填报周期 = 该待填月（info，含历史欠账）
   * - 当前月已填报（草稿/审批中/已通过）→ 当前填报周期 = 当前自然月；当前月未结束不显示下一个月
   * - 当前月报告被驳回 → 「已回退」（保留 danger 提醒，需重报）
   * - 12 个月全部填完 → 「各月份已上报完毕」
   * 2026-10-30 用户定案：周期文案不再用「N月未填报/N月已填报」，统一为
   * 「当前填报周期：YYYY年M月」（ReportCycleTag 渲染，month 字段携带 YYYYMM）；
   * 「已回退 / 各月份已上报完毕 / 未填报」是状态而非周期，保留原 label 走旧 tag 渲染。
   * 2026-10-30 用户定案：绿色 = 当前周期审批链全部走完（APPROVED）；草稿/审批中/欠账一律灰色。
   */
  const monthlySequenceStatusMeta = computed<{
    label: string
    type: StatusTagType
    month?: string
  }>(() => {
    if (!usePlanReportFlow.value || !hasCurrentUserPlanData.value) {
      return { label: '未填报', type: 'info' as StatusTagType }
    }

    const lockState = planReportEntryLockState.value
    const earliest = String(lockState?.earliestUnfilledMonth || '').trim()

    // 12 个月全部有报告（earliest 为空串）
    if (lockState && earliest === '') {
      return { label: '各月份已上报完毕', type: 'success' as StatusTagType }
    }

    // 当前月报告被驳回 → 保留 danger 提醒（需重报）
    const targetStatus = String(lockState?.targetMonthReportStatus || '')
      .trim()
      .toUpperCase()
    if (targetStatus === 'REJECTED') {
      return { label: '已回退', type: 'danger' as StatusTagType }
    }

    // 显示月封顶在当前自然月：
    // - earliest ≤ 当前月（含历史欠账）→ 当前填报周期 = earliest
    // - earliest > 当前月 或 earliest 为空但计划年=当年 → 当前月已填报 → 周期封顶当前月
    //   （当前月未结束，不会跳到下一个月）
    // - 计划年为非当年（未来年/往年）→ 不做当前月封顶，按 earliest 原样
    const planYear = Number(timeContext.currentYear)
    const now = new Date()
    const isCurrentYear = planYear === now.getFullYear()
    const currentMonthValue = isCurrentYear
      ? Number(`${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`)
      : null

    const earliestNum = /^\d{6}$/.test(earliest) ? Number(earliest) : null

    if (currentMonthValue !== null && earliestNum !== null && earliestNum > currentMonthValue) {
      // 2026-10-30 用户定案：绿色只有一个含义 = 当前周期审批链全部走完（APPROVED）。
      // 当前月报告为草稿/审批中/未知状态时一律灰色（info），防止草稿即变绿。
      const isCurrentPeriodApproved = currentPlanReportUiStatus.value === 'APPROVED'
      return {
        label: '',
        type: (isCurrentPeriodApproved ? 'success' : 'info') as StatusTagType,
        month: String(currentMonthValue)
      }
    }

    // 有明确的待填月（≤ 当前月）→ 当前填报周期 = 该月
    if (/^\d{6}$/.test(earliest)) {
      return { label: '', type: 'info' as StatusTagType, month: earliest }
    }

    // 数据不可得时降级为旧口径
    return currentMonthlyReportStatusMeta.value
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

  const currentApprovalWorkflowStatus = computed(() => {
    return String(pagePlanWorkflowStatus.value || '')
      .trim()
      .toUpperCase()
  })

  const currentApprovalStepName = computed(() => {
    return String(
      currentPlanWorkflowDetail.value?.currentStepName ||
        currentPlanReportSummary.value?.currentStepName ||
        currentPlanDetails.value?.currentStepName ||
        ''
    ).trim()
  })

  const currentApprovalApproverName = computed(() => {
    return String(
      currentPlanWorkflowDetail.value?.currentApproverName ||
        currentPlanDetails.value?.currentApproverName ||
        ''
    ).trim()
  })

  const currentApprovalFlowName = computed(() => {
    return String(
      currentPlanWorkflowDetail.value?.flowName ||
        currentPlanWorkflowDetail.value?.definitionName ||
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
    const orgId = resolveExpectedApproverOrgIdForPage()
    const roleCodes = resolveExpectedApproverRoleCodesForPage()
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
      logger.warn('[IndicatorListView] 加载页面级审批候选人失败:', {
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
      resolveExpectedApproverOrgIdForPage(),
      resolveExpectedApproverRoleCodesForPage().join('|')
    ],
    () => {
      void loadCurrentApprovalRuntimeCandidateNames()
    },
    { immediate: true }
  )

  // 2026-11-17（e2e 缺陷②修复，症状 A）：上报「驳回退回待重报」红横幅判定。
  // 驳回后落点 = plan_report→DRAFT + audit_instance→WITHDRAWN（completed_at 为空的
  // 重报复活实例，report.audit_instance_id 保留指向它 → currentPlanWorkflowDetail
  // 经 workflowInstanceId / byBusiness('PLAN_REPORT') 加载到的就是该活链）。
  // 旧横幅逻辑只认「IN_REVIEW 且当前节点=填报人提交」的活链态，WITHDRAWN 活链
  // 落进「草稿」灰章——违背 2026-11-13 定案「驳回=退回填报人，退回态要可见」。
  // 数据流不动（DRAFT 可编辑可重报行为正常），只补状态提示层：横幅 + 状态章。
  // 纯函数 isReportReturnedChainAlive（lib/reportSubmitGate，与单测共用）收口判定。
  const hasReturnedReportChain = computed(() => {
    if (!usePlanReportFlow.value) {
      return false
    }
    return isReportReturnedChainAlive({
      reportStatus: currentPlanReportUiStatus.value,
      instanceStatus: currentPlanWorkflowDetail.value?.status,
      instanceEndTime: currentPlanWorkflowDetail.value?.endTime
    })
  })

  const currentApprovalStatusMeta = computed(() => {
    const workflowStatus = currentApprovalWorkflowStatus.value
    const stepName = currentApprovalStepName.value
    const approverName = currentApprovalApproverName.value
    const candidateNames = currentApprovalCandidateNames.value

    // 2026-11-17（e2e 缺陷②修复，症状 A）：WITHDRAWN 活链退回待重报 → 红章。
    // 排最前（最具体态）：此前的 IN_REVIEW+填报人提交 与 DRAFT 分支都不认 WITHDRAWN
    // 活链，驳回后会显示灰色「草稿」。文案对齐 2026-11-13 B-2 修复的既有词。
    if (hasReturnedReportChain.value) {
      return {
        label: '已回退待重报',
        type: 'danger' as const,
        description: '上报审批已退回，请完善填报后重新提交。'
      }
    }

    // 2026-10-27 用户定案：填报页的审批状态说的是「本部门上报审批」，只有两态——
    // 草稿（还没报）和已上报（上报审批已通过）。计划下发审批（已完成审批/审批中等）
    // 是下发链的状态，不占用这个章。
    if (usePlanReportFlow.value) {
      const reportSummary = approvalWorkflowReportSummary.value
      if (reportSummary?.id) {
        const reportWorkflowStatus = String(
          reportSummary.workflowStatus || reportSummary.status || ''
        )
          .trim()
          .toUpperCase()
        if (['APPROVED', 'COMPLETED', 'FINISHED', 'DISTRIBUTED'].includes(reportWorkflowStatus)) {
          return {
            label: '已上报',
            type: 'success' as const,
            description: '本部门上报审批已通过。'
          }
        }
        if (['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(reportWorkflowStatus)) {
          // 2026-11-13（B-2 修复，用户全链回归实测）：驳回退回待重报态——实例活链
          // （IN_REVIEW）但当前节点已回到「填报人提交」，此前显示「上报审批中 · 填报人提交」
          // 或「待填报人提交审批」误导（看似等待别人审批，实际是退回给我重报）。
          // 对齐异动退回红横幅口径：「已回退待重报」（danger）。
          const reportStepName = String(reportSummary.currentStepName || '').trim()
          if (reportStepName.includes('填报人提交')) {
            return {
              label: '已回退待重报',
              type: 'danger' as const,
              description: '上报审批已退回，请完善填报后重新提交。'
            }
          }
          // 2026-10-31 对齐战略任务管理页口径：上报链在途 → 「上报审批中 · 节点名」
          // （战略任务页同款拼接：上报审批中 · 分管校领导审批）。节点名只取上报链
          // 汇总的 currentStepName，不混用下发链节点；缺失时回退「审批中」。
          return {
            label: reportStepName ? `上报审批中 · ${reportStepName}` : '审批中',
            type: 'warning' as const,
            description: reportStepName ? `当前节点：${reportStepName}` : '本部门上报审批进行中。'
          }
        }
        if (['REJECTED', 'RETURNED'].includes(reportWorkflowStatus)) {
          return {
            label: '已回退',
            type: 'danger' as const,
            description: '本部门上报审批已回退，需重新上报。'
          }
        }
      }
      // 上报链还没有已提交的轮次 → 草稿
      if (currentPlanReportActionState.value === 'draft') {
        return {
          label: '草稿',
          type: 'info' as const,
          description: '本部门尚未提交上报审批。'
        }
      }
    }

    if (
      workflowStatus === 'APPROVED' ||
      workflowStatus === 'COMPLETED' ||
      workflowStatus === 'FINISHED' ||
      (!usePlanReportFlow.value && normalizedCurrentPlanStatus.value === 'DISTRIBUTED')
    ) {
      return {
        label: '已完成审批',
        type: 'success' as const,
        description: '当前计划审批流程已完成。'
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
        type: 'danger' as const,
        description: stepName ? `当前流程已在“${stepName}”环节退回。` : '当前计划审批流程已回退。'
      }
    }

    // 2026-11-13（B-2 修复，通用分支兜底）：上报链退回待重报——实例活链（IN_REVIEW）
    // 但当前节点已回到「填报人提交」（驳回/发起人撤回退回的唯一落点）。此时
    // formatPendingApprovalLabel 会显示「待填报人提交审批」误导（看似等待别人审批，
    // 实际是退回给我重报）。对齐异动退回红横幅口径改「已回退待重报」。
    // 覆盖 usePlanReportFlow 分支 summary 缺失（approvalWorkflowReportSummary 为空）的场景。
    if (
      usePlanReportFlow.value &&
      ['SUBMITTED', 'IN_REVIEW', 'PENDING'].includes(workflowStatus) &&
      String(stepName || '').includes('填报人提交')
    ) {
      return {
        label: '已回退待重报',
        type: 'danger' as const,
        description: '上报审批已退回，请完善填报后重新提交。'
      }
    }

    if (
      stepName ||
      approverName ||
      ['SUBMITTED', 'IN_REVIEW', 'PENDING'].includes(workflowStatus)
    ) {
      return {
        label: formatPendingApprovalLabel(stepName),
        type: 'warning' as const,
        description:
          candidateNames.length > 0
            ? `当前节点有 ${candidateNames.length} 位可审批人。`
            : stepName
              ? `当前节点：${stepName}`
              : '当前计划正在审批中。'
      }
    }

    if (hasPagePlanWorkflowData.value || approvalWorkflowReportSummary.value?.id) {
      // 2026-10-27 用户定案：填报页的审批状态说的是「本部门上报审批」的进度。
      // 上报已走完一轮 → 「已上报」（不是含糊的「查看流程」）。
      // 取该组织全部轮次的汇总结论：有一轮 APPROVED 即为「已上报」，
      // 不因当前存在同月的新草稿轮次（草稿优先是填报入口的语义）而误判。
      const approvalSummaryStatus = String(reportApprovalSummaryState.value?.status || '')
        .trim()
        .toUpperCase()
      // 2026-10-27：当前待提交轮次是草稿时，状态应描述「这一轮」而非历史那轮——
      // 页面上的「一键提交」指向的就是这份草稿，状态章不能还说「已上报」。
      if (approvalSummaryStatus === 'APPROVED') {
        return {
          label: '已上报',
          type: 'success' as const,
          description: '本部门上报审批已通过。'
        }
      }
      if (['REJECTED', 'RETURNED', 'WITHDRAWN', 'CANCELLED'].includes(approvalSummaryStatus)) {
        return {
          label: '已回退',
          type: 'danger' as const,
          description: '本部门上报审批已回退，需重新上报。'
        }
      }
      if (['PENDING', 'IN_REVIEW', 'SUBMITTED'].includes(approvalSummaryStatus)) {
        return {
          label: formatPendingApprovalLabel(currentApprovalStepName.value),
          type: 'warning' as const,
          description: '本部门上报审批进行中。'
        }
      }
      return {
        label: '查看流程',
        type: 'info' as const,
        description: '当前计划已有审批记录，可进入审批中心查看。'
      }
    }

    return {
      label: '未发起流程',
      type: 'info' as const,
      description: '当前计划还未发起审批流程。'
    }
  })

  const showPlanBatchActions = computed(() => {
    // 2026-11-18（学院未选归口=行集置空）：学院分支不再依赖行集出口的行数
    // （未选归口时 indicators 为空）——只要存在可见线内容就渲染批量操作区，
    // 让「一键提交/一键撤回」保持置灰+tooltip 的主动引导（复用 2026-11-15 范式）；
    // 提交按钮的「请先选择归属部门」置灰原因由 resolveReportSubmitLockReason 保证
    if (isStrategicDept.value || !isCurrentUserReporter.value) {
      return false
    }
    if (isSecondaryCollege.value) {
      return collegeHasVisibleLineContent.value && Boolean(currentUserPlanId.value)
    }
    return (
      canViewReceivedPlanContent.value &&
      Boolean(currentUserPlanId.value) &&
      indicators.value.length > 0
    )
  })

  // 2026-11-26（撤回窗口收窄，用户定调最初设计）：撤回窗口=「填报人提交之后 →
  // 第一个审批环节审核之前」。学院线第一审批环节=学院审核人审批，职能线=职能
  // 部门审批人审批（口径按链泛化，纯函数 isReportAtFirstApprovalStage 单一事实
  // 源，lib/__tests__ 锁定）。环节推进（任一审批人通过）后本判定为 false——撤回
  // 钮随之隐藏（状态签仍显示推进后的环节），与后端环节门（CancelWorkflowUseCase
  // 撤回 409）同口径兜底。
  const isReportAtFirstApprovalStageComputed = computed(() =>
    isReportAtFirstApprovalStage({
      isSecondaryCollege: isSecondaryCollege.value,
      currentStepName: currentApprovalStepName.value
    })
  )

  const showWithdrawAllButton = computed(() => {
    if (!showPlanBatchActions.value) {
      return false
    }
    if (!usePlanReportFlow.value) {
      return canWithdrawAny.value
    }
    // 2026-11-26（撤回窗口收窄，用户定调最初设计）：仅第一个审批环节（学院审核人/
    // 职能部门审批人）审核前渲染撤回钮。pending_locked（后端 canWithdraw 显式
    // false：环节已推进，或审批人曾通过后驳回回滚到第一环节的历史轮）不渲染——
    // 与提交钮互斥收口：草稿只留提交、第一环节可撤只留撤回、环节推进/历史轮
    // 双隐藏、已通过双隐藏；双隐藏时状态签仍如实显示当前环节
    return (
      currentPlanReportActionState.value === 'pending_withdrawable' &&
      isReportAtFirstApprovalStageComputed.value
    )
  })

  // 2026-11-18 用户拍板（外部反馈三问题·学院删列）：学院视角「战略任务」列也不显示
  // （此前已删核心指标列；子指标纯平铺，无分组列），职能部门/战略部视角照旧显示
  // （2026-10-07 裁决保留：/indicators 页面职能部门要看所属战略任务列）。
  const showStrategicTaskColumn = computed(() => !isSecondaryCollege.value)

  // 计算单元格合并信息
  const getSpanMethod = ({
    row,
    column: _column,
    rowIndex,
    columnIndex
  }: {
    row: any
    column: any
    rowIndex: number
    columnIndex: number
  }) => {
    const dataList = indicators.value

    if (!showStrategicTaskColumn.value) {
      return { rowspan: 1, colspan: 1 }
    }

    // 只有第 0 列需要合并：按任务名分组（第 0 列=「战略任务」列，仅职能部门/战略部视角渲染）。
    // 2026-11-18 用户拍板（学院删列）：学院视角无「战略任务」列（上方守卫直接返回不合并），
    // 子指标纯平铺；职能部门/战略部视角保持按 taskContent 合并第 0 列不变。
    if (columnIndex === 0) {
      const groupKeyOf = (item: any) => item?.taskContent || '未关联任务'
      const currentTask = groupKeyOf(row)

      // 计算当前任务在列表中的起始位置
      let startIndex = rowIndex
      while (startIndex > 0 && groupKeyOf(dataList[startIndex - 1]) === currentTask) {
        startIndex--
      }

      // 如果是该任务的第一行，计算合并行数
      if (startIndex === rowIndex) {
        let count = 1
        while (
          rowIndex + count < dataList.length &&
          groupKeyOf(dataList[rowIndex + count]) === currentTask
        ) {
          count++
        }
        return { rowspan: count, colspan: 1 }
      } else {
        // 不是第一行，隐藏该单元格
        return { rowspan: 0, colspan: 0 }
      }
    }
    return { rowspan: 1, colspan: 1 }
  }

  // 获取当前行所属的任务组
  const _getTaskGroup = (row: StrategicIndicator) => {
    const taskContent = row.taskContent || '未命名任务'
    const rows = indicators.value.filter(i => (i.taskContent || '未命名任务') === taskContent)
    return { taskContent, rows }
  }

  // 按任务组批量分解（战略发展部专用）
  const _handleBatchDistributeByTask = (group: {
    taskContent: string
    rows: StrategicIndicator[]
  }) => {
    const departments = ['教务处', '科研处', '人事处']
    const indicatorNames = group.rows.map(ind => ind.name).join('、')

    ElMessageBox.confirm(
      `确认将任务 "${group.taskContent}" 下的 ${group.rows.length} 个指标分解到各职能部门？\n\n${indicatorNames}\n\n目标部门：${departments.join('、')}`,
      '批量分解确认',
      {
        confirmButtonText: '确定分解',
        cancelButtonText: '取消',
        type: 'warning'
      }
    ).then(() => {
      ElMessage.success(`成功分解${group.rows.length}项指标到职能部门`)
    })
  }

  // 按任务组批量提交（职能部门/二级学院专用）
  const _handleBatchFillByTask = (group: { taskContent: string; rows: StrategicIndicator[] }) => {
    if (blockSuperadminWrite()) {
      return
    }
    // 找出所有待提交（draft）或已驳回（rejected）的指标
    // @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
    const pendingRows = group.rows.filter(r => isApprovalStatus(r, ['DRAFT', 'REJECTED']))

    if (pendingRows.length === 0) {
      ElMessage.warning('当前没有待提交的进度')
      return
    }

    const indicatorNames = pendingRows.map(ind => ind.name).join('、')

    ElMessageBox.prompt(
      `确认对任务 "${group.taskContent}" 下的 ${pendingRows.length} 个指标进行批量提交？\n\n指标列表：${indicatorNames}\n\n*提交备注（必填）：`,
      '批量提交确认',
      {
        confirmButtonText: '确定提交',
        cancelButtonText: '取消',
        inputPlaceholder: '请输入提交备注',
        inputType: 'textarea',
        inputValidator: value => {
          if (!value || !value.trim()) {
            return '请输入提交备注'
          }
          return true
        }
      }
    ).then(async ({ value: submitComment }) => {
      try {
        for (const row of pendingRows) {
          // 更新指标状态为待审批
          await strategicStore.updateIndicator(row.id.toString(), {
            progressApprovalStatus: 'PENDING'
          })

          // 添加审计日志
          strategicStore.addStatusAuditEntry(row.id.toString(), {
            operator: authStore.userName || 'unknown',
            operatorName: authStore.userName || '未知用户',
            operatorDept: authStore.userDepartment || '未知部门',
            action: 'submit',
            comment: submitComment || '批量提交进度填报',
            previousProgress: row.progress,
            newProgress: row.pendingProgress,
            previousStatus: row.progressApprovalStatus,
            newStatus: 'PENDING'
          })

          clearPersistedIndicatorDraft(row.id)
        }

        ElMessage.success(`成功提交${pendingRows.length}项指标进度`)
      } catch (error) {
        logger.error('Failed to submit indicators:', error)
        ElMessage.error('提交失败，请稍后重试')
      }
    })
  }

  // 按任务组批量撤回（职能部门/二级学院专用）
  const _handleBatchRevokeByTask = (group: { taskContent: string; rows: StrategicIndicator[] }) => {
    if (blockSuperadminWrite()) {
      return
    }
    // 找出所有待审批（pending）的指标
    // @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
    const pendingRows = group.rows.filter(r => isApprovalStatus(r, 'PENDING'))

    if (pendingRows.length === 0) {
      ElMessage.warning('该任务下没有待审批的指标')
      return
    }

    const indicatorNames = pendingRows.map(ind => ind.name).join('、')

    ElMessageBox.confirm(
      `确认撤回任务 "${group.taskContent}" 下的 ${pendingRows.length} 个待审批指标的进度审批？\n\n${indicatorNames}`,
      '批量撤回进度审批',
      {
        confirmButtonText: '确认撤回',
        cancelButtonText: '取消',
        type: 'warning'
      }
    ).then(() => {
      pendingRows.forEach(row => {
        // 撤回：将状态改回 none，并保留填报数据供修改
        // 或者改回 draft？用户说“撤回”，通常是回到可编辑状态。
        // 在这里我们改回 none，但保留 pendingProgress 等字段，这样“填报”按钮会显示这些值。
        // 实际上 updateIndicator 会合并对象。
        strategicStore.updateIndicator(row.id.toString(), {
          progressApprovalStatus: 'DRAFT'
        })

        // 添加审计日志
        strategicStore.addStatusAuditEntry(row.id.toString(), {
          operator: authStore.userName || 'unknown',
          operatorName: authStore.userName || '未知用户',
          operatorDept: authStore.userDepartment || '未知部门',
          action: 'revoke',
          comment: '批量撤回进度审批',
          previousStatus: 'pending',
          newStatus: 'draft'
        })
      })

      ElMessage.info(`已撤回${pendingRows.length}项指标提交`)
    })
  }

  // 全局批量提交（职能部门/二级学院专用）
  const _handleBatchSubmitAll = () => {
    if (blockSuperadminWrite()) {
      return
    }
    // 找出所有待提交（draft）或已驳回（rejected）的指标
    // @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
    const pendingRows = indicators.value.filter(r => isApprovalStatus(r, ['DRAFT', 'REJECTED']))

    if (pendingRows.length === 0) {
      ElMessage.warning('没有可提交的指标')
      return
    }

    const indicatorNames = pendingRows.map(ind => ind.name).join('、')

    ElMessageBox.prompt(
      `确认批量提交 ${pendingRows.length} 个指标的进度填报？\n\n指标列表：${indicatorNames}\n\n*提交备注（必填）：`,
      '批量提交确认',
      {
        confirmButtonText: '确定提交',
        cancelButtonText: '取消',
        inputPlaceholder: '请输入提交备注',
        inputType: 'textarea',
        inputValidator: value => {
          if (!value || !value.trim()) {
            return '请输入提交备注'
          }
          return true
        }
      }
    ).then(({ value: submitComment }) => {
      pendingRows.forEach(row => {
        // 提交：将状态改为 pending，并将 pendingProgress 等数据提交审批
        strategicStore.updateIndicator(row.id.toString(), {
          progressApprovalStatus: 'PENDING',
          progress: row.pendingProgress || row.progress || 0,
          progressComment: row.pendingProgressComment || row.progressComment || ''
        })

        // 添加审计日志
        strategicStore.addStatusAuditEntry(row.id.toString(), {
          operator: authStore.userName || 'unknown',
          operatorName: authStore.userName || '未知用户',
          operatorDept: authStore.userDepartment || '未知部门',
          action: 'submit',
          comment: submitComment || '批量提交进度填报',
          previousStatus: row.progressApprovalStatus,
          newStatus: 'PENDING',
          previousProgress: row.progress,
          newProgress: row.pendingProgress,
          progressComment: row.pendingProgressComment
        })

        clearPersistedIndicatorDraft(row.id)
      })

      ElMessage.success(`成功提交${pendingRows.length}项指标进度`)
    })
  }

  // 全局批量撤回（职能部门/二级学院专用）
  // 获取任务类型对应的颜色
  const getTaskTypeColor = (type2: string) => {
    return type2 === '发展性' ? '#409EFF' : '#67C23A'
  }

  // 按类别筛选指标
  const _developmentIndicators = computed(() => indicators.value.filter(i => i.type2 === '发展性'))
  const _basicIndicators = computed(() => indicators.value.filter(i => i.type2 === '基础性'))

  // 新增行数据
  const newRow = ref({
    taskContent: '',
    name: '',
    type1: '定性' as '定性' | '定量',
    type2: '基础性' as '发展性' | '基础性',
    weight: '',
    remark: ''
  })

  // 获取任务选项列表（从 Store 中的 tasks 获取）
  const taskOptions = computed(() =>
    strategicStore.tasks.map(t => ({
      value: t.title,
      label: t.title
    }))
  )

  // 任务下发相关状态
  const showAssignmentDialog = ref(false)
  const assignmentTarget = ref('')
  const assignmentMethod = ref<'self' | 'college'>('self')

  // 当前日期
  const currentDate = '2025年12月5日'

  // 编辑状态管理（任务详情）
  const editingField = ref<string | null>(null)
  const editingValue = ref('')

  // 指标列表编辑状态
  const editingIndicatorId = ref<number | null>(null)
  const editingIndicatorField = ref<string | null>(null)
  const editingIndicatorValue = ref<any>(null)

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

  // 指标双击编辑
  const handleIndicatorDblClick = (row: StrategicIndicator, field: string) => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!canEdit.value) {
      return
    }
    editingIndicatorId.value = row.id
    editingIndicatorField.value = field
    editingIndicatorValue.value = row[field as keyof StrategicIndicator]
  }

  // 保存指标编辑
  // 2026-10-07 实际回源广播：本视图的指标变更（增删/撤回/编辑）完成后通知
  // 任务页/下发页等并行视图定向刷新，其他视图不再依赖心跳或手动刷新。
  const broadcastIndicatorListMutation = () => {
    requestGlobalDataRefresh({
      source: 'indicator-list-mutation',
      silent: true,
      domains: ['indicator', 'plan']
    })
  }

  const saveIndicatorEdit = (row: StrategicIndicator, field: string) => {
    if (blockSuperadminWrite()) {
      cancelIndicatorEdit()
      return
    }
    if (editingIndicatorId.value === null) {
      return
    }

    if (editingIndicatorValue.value === null || editingIndicatorValue.value === undefined) {
      cancelIndicatorEdit()
      return
    }

    const updates: Partial<StrategicIndicator> = {}

    if (field === 'type1' || field === 'type2') {
      updates[field] = editingIndicatorValue.value
      if (field === 'type1') {
        updates.isQualitative = editingIndicatorValue.value === '定性'
      }
    } else {
      ;(updates as any)[field] = editingIndicatorValue.value
    }

    strategicStore.updateIndicator(row.id.toString(), updates)
    broadcastIndicatorListMutation()
    cancelIndicatorEdit()
  }

  // 取消指标编辑
  const cancelIndicatorEdit = () => {
    editingIndicatorId.value = null
    editingIndicatorField.value = null
    editingIndicatorValue.value = null
  }

  // 方法
  const addNewRow = () => {
    if (blockSuperadminWrite()) {
      return
    }
    isAddingOrEditing.value = true
  }

  // 在指定类别中添加新指标
  const _addIndicatorToCategory = (category: '发展性' | '基础性') => {
    newRow.value.type2 = category
    isAddingOrEditing.value = true
  }

  const cancelAdd = () => {
    isAddingOrEditing.value = false
    newRow.value = {
      taskContent: '',
      name: '',
      type1: '定性',
      type2: '基础性',
      weight: '',
      remark: ''
    }
  }

  const saveNewRow = () => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!newRow.value.taskContent) {
      ElMessage.warning('请先选择所属战略任务')
      return
    }
    if (!newRow.value.name) {
      ElMessage.warning('请输入指标名称')
      return
    }

    strategicStore.addIndicator({
      id: Date.now().toString(),
      name: newRow.value.name,
      isQualitative: newRow.value.type1 === '定性',
      type1: newRow.value.type1,
      type2: newRow.value.type2,
      progress: 0,
      createTime: currentDate,
      weight: Number(newRow.value.weight) || 0,
      remark: newRow.value.remark || '无备注',
      canWithdraw: true,
      targetValue: 100,
      unit: '%',
      responsibleDept: authStore.userDepartment || '未分配',
      responsiblePerson: '',
      status: 'active',
      isStrategic: true,
      taskContent: newRow.value.taskContent
    })
    ElMessage.success('指标添加成功')
    broadcastIndicatorListMutation()
    cancelAdd()
  }

  // ============================================================
  // 进度状态颜色计算函数
  // 当前填报按月度周期推进，不再依赖里程碑节点。
  // ============================================================
  const PROGRESS_WARNING_DAYS = 5 // 保留导出给旧调用方，月度周期判定不再使用该阈值

  type ProgressStatusType = 'delayed' | 'warning' | 'ahead' | 'normal'

  const getMonthlyExpectedProgress = (date = new Date()) => {
    const month = date.getMonth() + 1
    return Math.min(100, Math.round((month / 12) * 100))
  }

  /**
   * 获取指标进度状态
   * @param indicator 指标对象
   * @returns 'delayed' | 'warning' | 'ahead' | 'normal'
   *
   * 逻辑说明：
   * 1. delayed（红色）：低于当前月份理论进度 10 个百分点以上
   * 2. warning（黄色）：低于当前月份理论进度
   * 3. ahead（绿色）：高于当前月份理论进度
   * 4. normal（默认）：达到当前月份理论进度
   */
  const getIndicatorProgressStatus = (indicator: StrategicIndicator): ProgressStatusType => {
    const currentProgress = indicator.progress || 0
    const expectedProgress = getMonthlyExpectedProgress()

    if (currentProgress < expectedProgress - 10) {
      return 'delayed'
    }
    if (currentProgress < expectedProgress) {
      return 'warning'
    }
    if (currentProgress > expectedProgress) {
      return 'ahead'
    }

    return 'normal'
  }

  /**
   * 获取进度状态对应的CSS类名
   */
  const getProgressStatusClass = (indicator: StrategicIndicator): string => {
    const status = getIndicatorProgressStatus(indicator)
    const classMap: Record<ProgressStatusType, string> = {
      delayed: 'progress-delayed',
      warning: 'progress-warning',
      ahead: 'progress-ahead',
      normal: ''
    }
    return classMap[status]
  }

  const _selectDepartment = (dept: string) => {
    selectedDepartment.value = dept
  }

  const _selectTask = (index: number) => {
    currentTaskIndex.value = index
  }

  // 表格选择变化处理
  const handleSelectionChange = (selection: StrategicIndicator[]) => {
    selectedIndicators.value = selection
  }

  // 任务下发相关方法
  const _confirmAssignment = () => {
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
    }).then(() => {
      ElMessage.success(
        `成功下发${selectedIndicators.value.length}项指标到${assignmentTarget.value}`
      )
      showAssignmentDialog.value = false
      assignmentTarget.value = ''
      assignmentMethod.value = 'self'
    })
  }

  // 批量分解到职能部门（战略发展部专用）
  const _batchDistributeToDepartments = () => {
    if (blockSuperadminWrite()) {
      return
    }
    const departments = ['教务处', '科研处', '人事处']
    const indicatorNames = selectedIndicators.value.map(ind => ind.name).join('、')

    ElMessageBox.confirm(
      `确认将以下指标分解到各职能部门？\n\n${indicatorNames}\n\n目标部门：${departments.join('、')}`,
      '确认分解',
      {
        confirmButtonText: '确定分解',
        cancelButtonText: '取消',
        type: 'warning'
      }
    ).then(() => {
      ElMessage.success(`成功分解${selectedIndicators.value.length}项指标到职能部门`)
      tableRef.value?.clearSelection()
    })
  }

  // 详情抽屉状态
  const detailDrawerVisible = ref(false)
  const currentDetail = ref<StrategicIndicator | null>(null)
  // P3 上报记录分区：展开时懒加载历次填报（含被驳回）
  const reportHistoryOpen = ref<string[]>([])

  // 查看详情
  const handleViewDetail = (row: StrategicIndicator) => {
    currentDetail.value = row
    detailDrawerVisible.value = true
  }

  // 删除指标
  const handleDeleteIndicator = (row: StrategicIndicator) => {
    if (blockSuperadminWrite()) {
      return
    }
    ElMessageBox.confirm(`确定要删除指标 "${row.name}" 吗？删除后无法恢复。`, '删除确认', {
      confirmButtonText: '确定删除',
      cancelButtonText: '取消',
      type: 'warning'
    }).then(() => {
      strategicStore.deleteIndicator(row.id.toString())
      ElMessage.success('指标已删除')
      broadcastIndicatorListMutation()
    })
  }

  // ============================================================================
  // 指标生命周期撤回操作 (Indicator Lifecycle Withdrawal)
  // 操作字段: status (DISTRIBUTED -> DRAFT via approval workflow)
  // 用途: 撤回已下发的指标，使其回到草稿状态可重新编辑
  // @requirement 2.1, 2.2, 3.3, 3.4 - 分离审批操作和生命周期操作
  // ============================================================================

  /**
   * 撤回已下发的指标 (生命周期操作)
   * 操作指标的生命周期状态字段 (status)，不影响进度审批状态
   * 这是一个需要审批的操作：DISTRIBUTED -> PENDING_WITHDRAW_REVIEW -> DRAFT
   */
  const handleWithdrawIndicator = (row: StrategicIndicator) => {
    if (blockSuperadminWrite()) {
      return
    }
    ElMessageBox.confirm(
      `确定要撤回指标 "${row.name}" 的下发吗？撤回后可以重新编辑。`,
      '撤回指标下发',
      {
        confirmButtonText: '确定撤回',
        cancelButtonText: '取消',
        type: 'warning'
      }
    ).then(async () => {
      try {
        // 调用后端服务撤回指标生命周期状态
        await strategicStore.withdrawIndicator(row.id.toString())
        ElMessage.success('指标下发撤回成功')
        broadcastIndicatorListMutation()
      } catch (err) {
        ElMessage.error('指标下发撤回失败，请稍后重试')
      }
    })
  }

  // 表格滚动状态
  const _tableScrollRef = ref<HTMLElement | null>(null)
  const isTableScrolling = ref(false)

  const _handleTableScroll = (e: Event) => {
    const target = e.target as HTMLElement
    const scrollLeft = target.scrollLeft
    const scrollWidth = target.scrollWidth
    const clientWidth = target.clientWidth
    isTableScrolling.value = scrollLeft < scrollWidth - clientWidth - 2
  }

  // ================== 进度填报相关 ==================

  // 填报弹窗状态
  const reportDialogVisible = ref(false)
  const currentReportIndicator = ref<StrategicIndicator | null>(null)
  const isSavingReport = ref(false)
  const isUploadingReportFiles = ref(false)
  const reportUploadFiles = ref<ReportUploadFile[]>([])

  // B6 会议定案：归属月份锁定为「最早未填报月」，下拉仅渲染这一个选项。
  // 计算方式：当前计划(planId) + 当前组织(reportOrgId) 已上报月份集合中，
  // 当年 1~12 月里第一个不存在的月份。数据不可得时降级为当前月（仅一项可选）。
  const lockedReportMonth = ref('')

  // 2026-10-15 用户定案：归属月份由系统锁定（最早未填报月），填报界面不再提供选择——
  // 按月顺序依次填报、不可跳月（旧下拉在部分计划下展开为空，反而造成「No data」渲染异常
  // 与保存失败）。月份改在弹窗顶部作醒目提示，此处只产出纯月份文案，不带「填报」字样。
  const currentReportMonthLabel = computed(() => {
    const now = new Date()
    const fallback = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
    const value = lockedReportMonth.value || reportForm.value.reportMonth || fallback
    const year = value.slice(0, 4)
    const month = Number(value.slice(4, 6))
    return `${year} 年 ${month} 月`
  })

  async function resolveEarliestUnfilledReportMonth(
    indicatorId?: number | string
  ): Promise<string> {
    const planId = getCurrentPlanId()
    const reportOrgId = Number(currentViewingOrgId.value ?? NaN)
    if (
      !Number.isFinite(planId) ||
      planId <= 0 ||
      !Number.isFinite(reportOrgId) ||
      reportOrgId <= 0
    ) {
      return ''
    }

    // 2026-10-07 裁决修复：存在未提交 DRAFT 草稿报告时，必须锁定回草稿月份继续编辑——
    // 后端在草稿未提交前禁止新建其他月份报告（409），顺延到下月会让用户撞资源冲突。
    // 2026-11-13：草稿按 (月, 归口部门) 隔离——学院选中部门后按该部门找草稿/计月份。
    const functionalOrgIdForMonthLock = currentFunctionalOrgId.value
    const openDraftMonth = await indicatorFillApi.getOpenDraftReportMonth(
      planId,
      reportOrgId,
      functionalOrgIdForMonthLock
    )
    if (openDraftMonth) {
      return openDraftMonth
    }

    // 缺陷修复：优先按「指标级粒度」取该指标已填报月份集合，与后端防跳月校验对齐
    // （该指标在某月报告中已有明细记录才算已填）。否则同月第一个指标保存草稿后，
    // 第二个指标会被弹窗锁到下一个月，保存时触发后端 409。
    // 无指标上下文时降级为计划级（该月存在任意报告即算已填）。
    const numericIndicatorId = Number(indicatorId)
    const existingMonths =
      Number.isFinite(numericIndicatorId) && numericIndicatorId > 0
        ? await indicatorFillApi.getExistingReportMonthsForIndicator(
            planId,
            reportOrgId,
            numericIndicatorId,
            functionalOrgIdForMonthLock
          )
        : await indicatorFillApi.getExistingReportMonths(
            planId,
            reportOrgId,
            functionalOrgIdForMonthLock
          )

    // null = 已上报月份集合不可得（加载失败），交由调用方降级为当前月
    return (
      findEarliestUnfilledReportMonth(
        existingMonths,
        new Date().getFullYear(),
        currentDispatchMonth.value
      ) ?? ''
    )
  }

  const reportForm = ref({
    newProgress: 0,
    remark: '',
    selfRating: '',
    reportMonth: '',
    attachments: [] as string[]
  })

  const refreshReportDetailOverlay = async () => {
    const planId = getCurrentPlanId()
    const reportOrgId = Number(currentViewingOrgId.value ?? NaN)
    if (
      !Number.isFinite(planId) ||
      planId <= 0 ||
      !Number.isFinite(reportOrgId) ||
      reportOrgId <= 0
    ) {
      reportDetailOverlay.value = {}
      return
    }
    let draft: Awaited<ReturnType<typeof indicatorFillApi.getOpenDraftReport>>
    try {
      // 2026-11-13：学院选中归属部门后，等级/说明回显只看该部门的草稿
      draft = await indicatorFillApi.getOpenDraftReport(
        planId,
        reportOrgId,
        currentFunctionalOrgId.value
      )
    } catch (error) {
      // 2026-10-29 用户定案：拉取失败保留上一次的说明/等级回显，不把已有内容清空
      logger.warn('[IndicatorListView] 刷新填报明细覆盖层失败:', { planId, reportOrgId, error })
      return
    }
    const map: Record<string, any> = {}
    ;(draft?.indicatorDetails ?? []).forEach(detail => {
      if (detail?.indicatorId !== undefined && detail.indicatorId !== null) {
        map[String(detail.indicatorId)] = detail
      }
    })
    reportDetailOverlay.value = map
  }

  function resolveDialogAttachments(
    row: StrategicIndicator,
    persistedDraft?: PersistedIndicatorDraft | null
  ): DisplayAttachmentItem[] {
    const rawAttachments = (
      row as StrategicIndicator & {
        pendingAttachmentDetails?: Attachment[]
      }
    ).pendingAttachmentDetails

    if (Array.isArray(rawAttachments) && rawAttachments.length > 0) {
      return rawAttachments.map(attachment => ({
        name: attachment.fileName || '附件',
        url: attachment.url,
        attachmentId: Number(attachment.id)
      }))
    }

    if (
      Array.isArray(persistedDraft?.attachmentDetails) &&
      persistedDraft.attachmentDetails.length > 0
    ) {
      return persistedDraft.attachmentDetails.map((attachment, index) => ({
        name: attachment.fileName || `附件${index + 1}`,
        url: attachment.url,
        attachmentId: Number(attachment.id)
      }))
    }

    const attachmentUrls = row.pendingAttachments ?? persistedDraft?.attachments ?? []
    return attachmentUrls.map((url, index) => ({
      name: String(url).split('/').pop() || `附件${index + 1}`,
      url
    }))
  }

  const refreshReportIndicatorSnapshot = async (
    indicator: StrategicIndicator
  ): Promise<StrategicIndicator> => {
    try {
      const { indicatorApi } = await import('@/features/indicator/api')
      const response = await indicatorApi.getIndicatorById(String(indicator.id))
      const latest =
        response && typeof response === 'object' && 'data' in response ? response.data : response

      if (!latest || typeof latest !== 'object') {
        return indicator
      }

      const mergedIndicator = {
        ...indicator,
        ...(latest as Partial<StrategicIndicator>),
        reportProgress: (indicator as StrategicIndicator & { reportProgress?: number | null })
          .reportProgress,
        pendingProgress: indicator.pendingProgress,
        pendingRemark: indicator.pendingRemark,
        pendingAttachments: indicator.pendingAttachments,
        pendingAttachmentDetails: (
          indicator as StrategicIndicator & { pendingAttachmentDetails?: Attachment[] }
        ).pendingAttachmentDetails,
        currentReportId: (indicator as StrategicIndicator & { currentReportId?: number | null })
          .currentReportId
      } as StrategicIndicator

      currentReportIndicator.value = mergedIndicator
      return mergedIndicator
    } catch (error) {
      logger.warn('[IndicatorListView] 刷新填报弹窗指标快照失败，继续使用列表数据:', {
        indicatorId: indicator.id,
        error
      })
      return indicator
    }
  }

  // 打开填报弹窗
  const handleOpenReportDialog = async (row: StrategicIndicator) => {
    if (blockSuperadminWrite()) {
      return
    }
    // 2026-10-27 用户定案：本月已上报通过 → 本月锁定，不允许再编辑当月内容
    // （否则会开出新一轮草稿，状态章与「一键提交」随之混乱）。
    if (isCurrentPlanReportLocked.value) {
      ElMessage.warning('本月已上报，请于下月填报下月进度')
      return
    }
    const latestIndicator = await refreshReportIndicatorSnapshot(row)
    const persistedDraft = readPersistedIndicatorDraft(row.id)
    const reportedProgress = getDisplayedReportedProgress(row)
    const attachmentItems = resolveDialogAttachments(row, persistedDraft)
    const actualProgress = Number(latestIndicator.progress || 0)
    const preferredProgress =
      (reportedProgress !== null ? reportedProgress : null) ??
      row.pendingProgress ??
      persistedDraft?.progress ??
      latestIndicator.progress ??
      0
    // 归属月份锁定：该指标的最早未填报月（指标级粒度，与后端防跳月校验对齐；数据不可得时降级为当前月）
    // 2026-10-07：有未提交草稿时优先锁定草稿月，并刷新等级/说明回显覆盖层
    await refreshReportDetailOverlay()
    lockedReportMonth.value = await resolveEarliestUnfilledReportMonth(row.id)
    // 2026-10-20 修复：自评进度保存后重开弹窗显示为空——回显取刚刷新的草稿明细等级，
    // 无草稿明细时依次退回列表行（覆盖层已算）与服务端快照的已存等级
    const draftDetail = reportDetailOverlay.value[String(row.id)] as
      | { selfRating?: string | null }
      | undefined
    reportForm.value = {
      newProgress: Math.max(actualProgress, Number(preferredProgress) || 0),
      remark: row.pendingRemark ?? persistedDraft?.remark ?? '',
      selfRating: String(
        draftDetail?.selfRating || row.selfRating || latestIndicator.selfRating || ''
      ),
      reportMonth:
        lockedReportMonth.value ||
        String(new Date().getFullYear()) + String(new Date().getMonth() + 1).padStart(2, '0'),
      attachments: attachmentItems.map(item => item.url)
    }
    reportUploadFiles.value = attachmentItems.map((item, index) => ({
      name: item.name || `附件${index + 1}`,
      url: item.url,
      attachmentId: item.attachmentId,
      status: 'success',
      uid: `${row.id}-${index}-${item.url}`
    }))
    reportDialogVisible.value = true
  }

  // 关闭填报弹窗
  const closeReportDialog = () => {
    reportDialogVisible.value = false
    currentReportIndicator.value = null
    lockedReportMonth.value = ''
    reportForm.value = {
      newProgress: 0,
      remark: '',
      selfRating: '',
      reportMonth: '',
      attachments: []
    }
    reportUploadFiles.value = []
  }

  const syncReportAttachmentUrls = () => {
    reportForm.value.attachments = reportUploadFiles.value
      .map(file => file.url || file.name || '')
      .filter(Boolean)
  }

  const reportAttachmentObjectUrls = new Set<string>()

  const previewableAttachmentExtensions = new Set([
    'png',
    'jpg',
    'jpeg',
    'gif',
    'webp',
    'bmp',
    'svg',
    'pdf',
    'txt',
    'md',
    'json',
    'csv'
  ])

  const getAttachmentExtension = (name?: string, url?: string) => {
    const source = String(name || url || '')
      .trim()
      .toLowerCase()
    const cleanSource = source.split('?')[0]?.split('#')[0] || ''
    const matched = cleanSource.match(/\.([a-z0-9]+)$/)
    return matched?.[1] || ''
  }

  const openBlobInNewTab = (blob: Blob) => {
    const objectUrl = window.URL.createObjectURL(blob)
    reportAttachmentObjectUrls.add(objectUrl)
    window.open(objectUrl, '_blank', 'noopener,noreferrer')
  }

  const triggerBlobDownload = (blob: Blob, filename: string) => {
    const objectUrl = window.URL.createObjectURL(blob)
    reportAttachmentObjectUrls.add(objectUrl)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = filename || 'download'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const openLocalAttachmentFile = (file: ReportUploadFile) => {
    const rawFile = file.raw
    if (!(rawFile instanceof File)) {
      return false
    }

    const extension = getAttachmentExtension(file.name, rawFile.name)
    if (previewableAttachmentExtensions.has(extension)) {
      openBlobInNewTab(rawFile)
      return true
    }

    triggerBlobDownload(rawFile, file.name || rawFile.name || 'download')
    return true
  }

  const openRemoteAttachmentFile = async (file: ReportUploadFile) => {
    const targetUrl = String(file.url || '').trim()
    if (!targetUrl) {
      return false
    }

    const response = await apiClient.getAxiosInstance().get(targetUrl, {
      responseType: 'blob'
    })

    const blob = response.data instanceof Blob ? response.data : new Blob([response.data])
    const extension = getAttachmentExtension(file.name, targetUrl)
    if (previewableAttachmentExtensions.has(extension)) {
      openBlobInNewTab(blob)
      return true
    }

    triggerBlobDownload(blob, file.name || 'download')
    return true
  }

  const handleReportAttachmentOpen = async (file: ReportUploadFile) => {
    try {
      if (openLocalAttachmentFile(file)) {
        return
      }

      if (await openRemoteAttachmentFile(file)) {
        return
      }

      ElMessage.warning('当前附件暂时无法打开')
    } catch (error) {
      logger.error('[IndicatorListView] 打开附件失败:', error)
      ElMessage.error('打开附件失败，请稍后重试')
    }
  }

  /**
   * 2026-10-26 用户反馈：详情抽屉「相关上报资料」点击不能下载——
   * 此前仅双击触发（且预览类文件走新标签页，用户感知为"点不动"）。
   * 现在：单击 = 直接下载（走 /attachments/{id}/download 通道），
   * 双击 = 保留原预览行为。
   */
  const downloadDisplayAttachmentItem = async (item: DisplayAttachmentItem) => {
    const attachmentId = Number(item.attachmentId ?? 0)
    if (!Number.isFinite(attachmentId) || attachmentId <= 0) {
      // 无 attachmentId（如导入的历史记录只有 url）→ 回退到原打开逻辑
      await openDisplayAttachmentItem(item)
      return
    }
    try {
      await apiClient.download(`/attachments/${attachmentId}/download`, item.name || 'download')
    } catch (error) {
      logger.warn('[IndicatorListView] 附件下载失败:', error)
      ElMessage.error('附件下载失败，请稍后重试')
    }
  }

  const openDisplayAttachmentItem = async (item: DisplayAttachmentItem) => {
    try {
      const targetUrl = String(item.url || '').trim()
      if (!targetUrl) {
        ElMessage.warning('当前附件暂时无法打开')
        return
      }

      const response = await apiClient.getAxiosInstance().get(targetUrl, {
        responseType: 'blob'
      })

      const blob = response.data instanceof Blob ? response.data : new Blob([response.data])
      const extension = getAttachmentExtension(item.name, targetUrl)
      if (previewableAttachmentExtensions.has(extension)) {
        openBlobInNewTab(blob)
        return
      }

      triggerBlobDownload(blob, item.name || 'download')
    } catch (error) {
      logger.error('[IndicatorListView] 打开历史附件失败:', error)
      ElMessage.error('打开附件失败，请稍后重试')
    }
  }

  const resolveIndicatorAttachmentItems = (
    indicator:
      | (StrategicIndicator & {
          pendingAttachmentDetails?: Attachment[]
          pendingAttachments?: string[]
        })
      | null
  ): DisplayAttachmentItem[] => {
    if (!indicator) {
      return []
    }

    const rawAttachmentDetails = Array.isArray(indicator.pendingAttachmentDetails)
      ? indicator.pendingAttachmentDetails
      : []

    if (rawAttachmentDetails.length > 0) {
      return rawAttachmentDetails.map((attachment, index) => ({
        name: attachment.fileName || `附件${index + 1}`,
        url: attachment.url,
        attachmentId: Number(attachment.id)
      }))
    }

    const rawAttachments = Array.isArray(indicator.pendingAttachments)
      ? indicator.pendingAttachments
      : []
    return rawAttachments.map((url, index) => ({
      name: String(url).split('/').pop() || `附件${index + 1}`,
      url: String(url)
    }))
  }

  const currentDetailAttachmentItems = computed(() =>
    resolveIndicatorAttachmentItems(
      currentDetail.value as
        | (StrategicIndicator & {
            pendingAttachmentDetails?: Attachment[]
            pendingAttachments?: string[]
          })
        | null
    )
  )

  const handleInlineAttachmentRemove = (targetFile: UploadUserFile) => {
    reportUploadFiles.value = reportUploadFiles.value.filter(file => file.uid !== targetFile.uid)
    syncReportAttachmentUrls()
  }

  const handleReportFileChange: UploadProps['onChange'] = (_uploadFile, uploadFiles) => {
    reportUploadFiles.value = uploadFiles as ReportUploadFile[]
    syncReportAttachmentUrls()
  }

  const handleReportFileRemove: UploadProps['onRemove'] = (_uploadFile, uploadFiles) => {
    reportUploadFiles.value = uploadFiles as ReportUploadFile[]
    syncReportAttachmentUrls()
    return true
  }

  const beforeReportUpload: UploadProps['beforeUpload'] = file => {
    const isLt30M = file.size / 1024 / 1024 < 30
    if (!isLt30M) {
      // 2026-10-31：上传被拒属关键报错，不自动消失（手动关）
      showCriticalErrorNotice({
        title: '附件上传被拒',
        message: '附件大小不能超过 30MB',
        critical: true
      })
    }
    return isLt30M
  }

  /**
   * 安全解码 URL 编码的文件名（2026-10-29）。
   * multipart 传输中中文文件名可能被浏览器/代理 percent-encode，
   * 存库后展示为 %E7%AC%AC... 乱码。仅在文件名含 % 编码序列时尝试解码，
   * 解码失败（格式不合法）保持原值不变。
   */
  const safeDecodeFileName = (name: string): string => {
    if (!name.includes('%')) {
      return name
    }
    try {
      return decodeURIComponent(name)
    } catch {
      return name
    }
  }

  const normalizeUploadedAttachment = (
    payload: Record<string, unknown>,
    fallbackName: string,
    currentUserId: number
  ): Attachment => {
    const id = String(payload.id ?? '')
    const resolvedFileName = payload.fileName ?? payload.originalName ?? fallbackName
    // 2026-10-29 修复：中文文件名可能在 multipart 传输中被 URL 编码，
    // 存库/展示时会变成 %E7%AC%AC... 乱码。统一在此处安全解码，
    // 解码失败（不含 % 或格式异常）时保持原值不变。
    const fileName = safeDecodeFileName(String(resolvedFileName || '附件'))
    const url = String(payload.url ?? payload.publicUrl ?? fileName)
    const fileSize = Number(payload.fileSize ?? payload.sizeBytes ?? 0)
    const fileType = String(payload.fileType ?? payload.contentType ?? '')
    const uploadedBy = Number(payload.uploadedBy ?? currentUserId)
    const uploadedAt = String(payload.uploadedAt ?? '')

    return {
      id,
      fileName,
      fileSize: Number.isFinite(fileSize) ? fileSize : 0,
      fileType,
      url,
      uploadedBy: Number.isFinite(uploadedBy) ? uploadedBy : currentUserId,
      uploadedAt
    }
  }

  const uploadReportAttachments = async (): Promise<{
    attachmentIds: number[]
    attachmentUrls: string[]
    attachmentDetails: Attachment[]
  }> => {
    const currentUserId =
      Number(authStore.user?.id ?? (authStore.user as { userId?: number } | null)?.userId) || 0

    const attachmentIds: number[] = []
    const attachmentUrls: string[] = []
    const attachmentDetails: Attachment[] = []
    isUploadingReportFiles.value = true

    try {
      for (const file of reportUploadFiles.value) {
        if (file.attachmentId) {
          attachmentIds.push(file.attachmentId)
          attachmentUrls.push(file.url || file.name)
          attachmentDetails.push({
            id: String(file.attachmentId),
            fileName: file.name || '附件',
            fileSize: Number(file.size || 0),
            fileType: '',
            url: file.url || file.name || '',
            uploadedBy: currentUserId,
            uploadedAt: ''
          })
          continue
        }

        const rawFile = file.raw
        if (!(rawFile instanceof File)) {
          if (file.url) {
            attachmentUrls.push(file.url)
          }
          continue
        }

        file.status = 'uploading'

        let uploaded: Attachment
        try {
          const response = await apiService.upload<{
            code: number
            data: Record<string, unknown>
            message: string
          }>('/attachments/upload', rawFile, {
            uploadedBy: currentUserId
          })

          const rawUploaded =
            response &&
            typeof response === 'object' &&
            response.data &&
            typeof response.data === 'object'
              ? response.data
              : null

          if (!rawUploaded?.id) {
            throw new Error(response.message || '附件上传失败')
          }

          uploaded = normalizeUploadedAttachment(
            rawUploaded,
            file.name || rawFile.name,
            currentUserId
          )
        } catch (error) {
          file.status = 'fail'
          throw new AttachmentUploadError('附件上传失败', error)
        }

        file.attachmentId = Number(uploaded.id)
        file.url = uploaded.url
        file.name = uploaded.fileName || file.name
        file.status = 'success'

        attachmentIds.push(Number(uploaded.id))
        attachmentUrls.push(uploaded.url || uploaded.fileName)
        attachmentDetails.push({
          id: String(uploaded.id),
          fileName: uploaded.fileName || file.name || '附件',
          fileSize: Number(uploaded.fileSize || 0),
          fileType: uploaded.fileType || '',
          url: uploaded.url || uploaded.fileName || '',
          uploadedBy: Number(uploaded.uploadedBy || currentUserId),
          uploadedAt: uploaded.uploadedAt || ''
        })
      }
    } finally {
      isUploadingReportFiles.value = false
    }

    reportForm.value.attachments = attachmentUrls
    return { attachmentIds, attachmentUrls, attachmentDetails }
  }

  const syncBackendReportedProgress = (
    indicatorId: number | string,
    payload: {
      progressApprovalStatus?: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'NONE'
      reportProgress: number
      pendingProgress?: number | null
      pendingRemark?: string | null
      selfRating?: string | null
      pendingAttachments?: string[]
      pendingAttachmentDetails?: Attachment[]
      currentReportId?: number | null
    }
  ) => {
    strategicStore.patchIndicator(String(indicatorId), payload)

    if (currentDetail.value && String(currentDetail.value.id) === String(indicatorId)) {
      currentDetail.value = {
        ...currentDetail.value,
        ...payload
      }
    }

    if (currentPlanDetails.value?.indicators?.length) {
      currentPlanDetails.value = {
        ...currentPlanDetails.value,
        indicators: currentPlanDetails.value.indicators.map((item: any) => {
          const itemId = String(item?.id ?? item?.indicatorId ?? '')
          if (itemId !== String(indicatorId)) {
            return item
          }

          return {
            ...item,
            ...(payload.progressApprovalStatus
              ? { progressApprovalStatus: payload.progressApprovalStatus }
              : {}),
            reportProgress: payload.reportProgress,
            pendingProgress: payload.pendingProgress,
            pendingRemark: payload.pendingRemark,
            selfRating: payload.selfRating ?? (item as { selfRating?: string }).selfRating,
            pendingAttachments: payload.pendingAttachments,
            pendingAttachmentDetails: payload.pendingAttachmentDetails,
            currentReportId: payload.currentReportId
          }
        })
      }
    }

    if (Array.isArray(currentPlanReportSummary.value?.indicatorDetails)) {
      currentPlanReportSummary.value = {
        ...currentPlanReportSummary.value,
        indicatorDetails: currentPlanReportSummary.value.indicatorDetails.map(detail => {
          const detailIndicatorId = String(detail?.indicatorId ?? '')
          if (detailIndicatorId !== String(indicatorId)) {
            return detail
          }

          return {
            ...detail,
            progress: payload.pendingProgress ?? payload.reportProgress,
            comment: payload.pendingRemark ?? '',
            selfRating: payload.selfRating ?? detail.selfRating,
            attachments: Array.isArray(payload.pendingAttachmentDetails)
              ? payload.pendingAttachmentDetails
              : []
          }
        })
      }
    }
  }

  // 2026-10-31（P3 锁文案被吞修复）：响应拦截器对 HTTP 409 等错误 reject 的是
  // 统一错误对象（{ message, code, ... } 普通对象），不是 Error 实例——
  // `error instanceof Error` 判否会让后端原文（如「当前月份已有报告正在审批中，
  // 请等待审批完成或先撤回」）被兜底文案吞掉。这里按优先级取 message：
  // details.message（拦截器统一格式）→ response.data.message（Axios 原始格式）
  // → message（Error / 普通对象通吃），后端有原文时永远优先透出。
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

  // 保存进度填报（设为待提交状态）
  const submitProgressReport = async () => {
    if (blockSuperadminWrite()) {
      return
    }
    if (!currentReportIndicator.value) {
      return
    }

    const indicator = await refreshReportIndicatorSnapshot(currentReportIndicator.value)

    // 2026-10-07 裁决：进度改为等级制（自评进度），不再采集百分比数值
    if (!reportForm.value.selfRating) {
      ElMessage.warning('请选择自评进度')
      return
    }

    // 验证：必须填写说明
    if (!reportForm.value.remark.trim()) {
      ElMessage.warning('请填写进度说明')
      return
    }

    try {
      isSavingReport.value = true
      const { indicatorFillApi } = await import('@/features/plan/api/planApi')
      // 弹窗归属月即目标填报月：与建草稿/保存使用同一个月（单一数据源）
      await indicatorFillApi.ensureEditable(indicator.id, reportForm.value.reportMonth || undefined)
      let attachmentIds: number[] = []
      let attachmentUrls: string[] = []
      let attachmentDetails: Attachment[] = []

      try {
        ;({ attachmentIds, attachmentUrls, attachmentDetails } = await uploadReportAttachments())
      } catch (error) {
        if (!(error instanceof AttachmentUploadError)) {
          throw error
        }

        // 2026-10-31：附件上传失败属关键报错，不自动消失（手动关）。
        // 后端拒绝原因（如文件类型不支持）原文随通知透出；markErrorHandled 标记
        // 原始拒绝对象（cause），响应拦截器的 3 秒兜底 toast 据此跳过，只弹这一条。
        markErrorHandled(error.cause)
        logger.warn('[IndicatorListView] 附件上传失败，已阻止保存:', error.cause ?? error)
        const causeMessage = (error.cause as { message?: unknown } | null | undefined)?.message
        const reasonText = typeof causeMessage === 'string' ? causeMessage.trim() : ''
        showCriticalErrorNotice({
          title: '附件上传失败',
          message: reasonText
            ? `附件上传失败，未保存本次填报。原因：${reasonText}`
            : '附件上传失败，未保存本次填报。请稍后重试，确认附件成功上传后再保存。',
          critical: true
        })
        return
      }

      const batchSourceIndicators =
        currentPlanIndicators.value.length > 0
          ? isSecondaryCollege.value
            ? // 2026-11-18（学院×多线）：草稿按 (月, 归口部门) 隔离——多线聚合行集必须
              // 先按所选归属部门收窄再批量保存，避免把其它归口线的行混进同一份草稿
              //（后端对混归口草稿有提交拦截）。未选部门=不过滤（聚合口径，与旧行为一致）
              filterIndicatorsByOwnerDept(currentPlanIndicators.value)
            : currentPlanIndicators.value
          : indicators.value

      const batchItems = batchSourceIndicators
        .map(item => {
          const itemId = String(item.id)
          const isCurrentIndicator = itemId === String(indicator.id)
          const reportProgress = isCurrentIndicator ? 0 : item.pendingProgress
          const reportRemark = isCurrentIndicator
            ? reportForm.value.remark
            : String(item.pendingRemark || '').trim()

          if (
            reportProgress === null ||
            reportProgress === undefined ||
            !Number.isFinite(Number(reportProgress))
          ) {
            return null
          }

          if (!isCurrentIndicator && !reportRemark && getDisplayedReportedProgress(item) === null) {
            return null
          }

          return {
            indicator_id: item.id,
            indicator_name: item.name,
            progress: Number(reportProgress),
            content: reportRemark,
            // 2026-10-30 修复（等级制批量保存必失败 + 已存自评进度被清空）：
            // 非当前条目的自评进度必须回填，否则后端按全量 upsert 保存时
            // （self_rating = EXCLUDED.self_rating）会把该条已存的等级覆盖成空。
            // 等级来源优先级：未提交草稿明细（reportDetailOverlay）→ 列表行自身字段。
            // 列表接口不返回 selfRating，故实际靠 overlay 提供；两者皆空时传 undefined，
            // 由后端判定「该报告轮次下是否已有等级制记录」来决定是否豁免百分比递增校验。
            selfRating: resolveSavedSelfRating(
              item,
              isCurrentIndicator,
              reportDetailOverlay.value[itemId] as { selfRating?: string | null } | undefined
            ),
            // 2026-10-28（Issue #91 P0-2）：非当前指标必须回填其已关联的附件 id。
            // 后端按全量 upsert 保存，空附件列表会 DELETE 该条全部附件关联——
            // 此前非当前条目一律传空，导致先前保存的附件关联被清空。
            attachment_ids: isCurrentIndicator ? attachmentIds : collectExistingAttachmentIds(item)
          }
        })
        .filter(Boolean)

      const savedFill = await planStore.saveIndicatorFill({
        indicator_id: indicator.id,
        // 2026-10-07 裁决：进度改等级制，不再采集百分比；后端字段保留置 0
        progress: 0,
        content: reportForm.value.remark,
        selfRating: reportForm.value.selfRating || undefined,
        reportMonth: reportForm.value.reportMonth || undefined,
        // 2026-11-13（学院上报按归口部门分批提交）：选中归属部门后保存填报带归口——
        // 草稿按 (月, 归口部门) 隔离，避免跨部门指标混进同一份草稿（提交时后端拦混归口）
        functionalOrgId: currentFunctionalOrgId.value,
        attachments: [],
        // Attachments are uploaded first and linked by attachment_ids in batch_items.
        // 2026-10-28（Issue #91 P1-1）：只有当前指标用表单里的自评进度，
        // 其余指标沿用各自已保存的值，避免整批被当前值覆盖。
        batch_items: batchItems.map(item => ({
          ...item,
          selfRating: resolveBatchSelfRating({
            isCurrentIndicator: String(item.indicator_id) === String(indicator.id),
            formSelfRating: reportForm.value.selfRating,
            itemSelfRating: item.selfRating
          })
        }))
      })

      persistIndicatorDraft(indicator.id, {
        progress: 0,
        remark: reportForm.value.remark,
        attachments: attachmentUrls,
        attachmentDetails
      })

      const savedReportId = Number(savedFill?.id ?? 0) || null
      for (const item of batchItems) {
        const matchedIndicator = batchSourceIndicators.find(
          candidate => String(candidate.id) === String(item.indicator_id)
        )
        syncBackendReportedProgress(item.indicator_id, {
          progressApprovalStatus: matchedIndicator?.progressApprovalStatus ?? 'DRAFT',
          reportProgress: Number(item.progress),
          pendingProgress: Number(item.progress),
          pendingRemark: item.content,
          selfRating: reportForm.value.selfRating || null,
          pendingAttachments:
            String(item.indicator_id) === String(indicator.id)
              ? attachmentUrls
              : (matchedIndicator?.pendingAttachments ?? []),
          pendingAttachmentDetails:
            String(item.indicator_id) === String(indicator.id)
              ? attachmentDetails
              : ((
                  matchedIndicator as StrategicIndicator & {
                    pendingAttachmentDetails?: Attachment[]
                  }
                )?.pendingAttachmentDetails ?? []),
          currentReportId: savedReportId
        })
      }

      ElMessage.success(
        attachmentUrls.length > 0
          ? '进度已保存，可在批量操作中提交'
          : '进度已保存（未关联附件），可在批量操作中提交'
      )
      // 2026-10-19：保存后的全量回源改用去抖合并（见 schedulePostSaveRefresh），
      // 行数据已由上方 syncBackendReportedProgress 本地补丁即时更新；
      // 广播保留，让任务页/下发页等并行视图定向刷新
      schedulePostSaveRefresh()
      broadcastIndicatorListMutation()
      closeReportDialog()
    } catch (error) {
      logger.error('[IndicatorListView] 保存进度填报失败:', error)
      // 2026-10-31（P3）：后端有原文（如审批锁 409 文案）时优先透出，不再吞成兜底文案
      ElMessage.error(getApiErrorMessage(error, '保存失败，请稍后重试'))
    } finally {
      isSavingReport.value = false
    }
  }

  const refreshIndicatorWorkflowContext = async (indicatorId: number | string) => {
    invalidateQueries([
      'indicator.list',
      'task.list',
      'plan.detail',
      'dashboard.overview',
      buildQueryKey('task', 'list', { year: timeContext.currentYear })
    ])
    await loadIndicatorWorkflowSnapshot(indicatorId, { force: true })
    await strategicStore.loadIndicatorsByYear(timeContext.currentYear)
    const planId = getCurrentPlanId()
    if (planId) {
      await refreshCurrentPlanDetails(planId)
    }
    await approvalStore.loadPendingApprovals()
  }

  const refreshIndicatorListAfterMutation = async () => {
    const planId = getCurrentPlanId()

    const tasks: Promise<any>[] = [
      // 2026-10-29 用户定案：本函数是「已有数据之后的回源刷新」（心跳/审批推送/保存后），
      // 必须带 background 静默加载——否则会翻转 strategicStore.loading，
      // 让 isInitialLoading 变 true，整张表被骨架屏顶掉，表现为页面每隔一段时间闪一下。
      strategicStore.loadIndicatorsByYear(timeContext.currentYear, {
        force: true,
        background: true
      }),
      approvalStore.loadPendingApprovals()
    ]

    if (planId) {
      tasks.push(refreshCurrentPlanDetails(planId))
    }

    // 触发全局查询失效（强制缓存更新）
    invalidateQueries([
      'indicator.list',
      'task.list',
      'task.scope',
      'plan.list',
      'plan.detail',
      'dashboard.overview',
      buildQueryKey('task', 'list', { year: timeContext.currentYear })
    ])

    await Promise.allSettled(tasks)

    // 使用内部刷新信号触发状态重算，避免污染地址栏 query。
    indicatorRefreshTick.value = Date.now()
  }

  // 2026-10-19 修复（填报保存延迟/显示滞后）：保存草稿后的三路全量刷新
  // （入口锁状态 / 列表回源 / 明细覆盖层）去抖合并为一次——此前每保存一个指标就
  // 发起一轮 6-8 个 force 请求，连续保存时多轮请求互相竞争，旧轮快照会覆盖刚写入的
  // 本地补丁（表现为"填完好几个，第一个才显示出来"）。合并后：本地补丁即时显示，
  // 服务端一致性由单轮去抖刷新兜底；忙时只补跑一次最新，不会堆积。
  let postSaveRefreshTimer: ReturnType<typeof setTimeout> | null = null
  let postSaveRefreshRunning = false
  let postSaveRefreshQueued = false

  const runPostSaveRefresh = async (): Promise<void> => {
    if (postSaveRefreshRunning) {
      postSaveRefreshQueued = true
      return
    }
    postSaveRefreshRunning = true
    try {
      await Promise.allSettled([
        refreshPlanReportEntryLockState(),
        refreshIndicatorListAfterMutation()
      ])
      await refreshReportDetailOverlay()
    } finally {
      postSaveRefreshRunning = false
      if (postSaveRefreshQueued) {
        postSaveRefreshQueued = false
        void runPostSaveRefresh()
      }
    }
  }

  const schedulePostSaveRefresh = (): void => {
    if (postSaveRefreshTimer !== null) {
      clearTimeout(postSaveRefreshTimer)
    }
    postSaveRefreshTimer = setTimeout(() => {
      postSaveRefreshTimer = null
      void runPostSaveRefresh()
    }, 800)
  }

  function applyLocalPlanReportSummary(
    report: (typeof currentPlanReportSummary.value extends infer T ? T : never) | null,
    target: 'submitted' | 'withdrawn'
  ): void {
    pendingPlanReportUiState.value = target
    writePlanReportUiState(target)

    if (!report) {
      return
    }

    const isDraftLikeStatus = (value: unknown): boolean => {
      const normalized = String(value || '')
        .trim()
        .toUpperCase()
      return !normalized || normalized === 'DRAFT'
    }

    const shouldForceSubmittedFallback = (value: unknown): boolean => {
      const normalized = String(value || '')
        .trim()
        .toUpperCase()
      return !normalized || SUBMITTED_FALLBACK_STATUSES.includes(normalized)
    }

    const shouldResetDraftStepContext =
      target === 'submitted' &&
      (shouldForceSubmittedFallback(report.status) ||
        shouldForceSubmittedFallback(report.workflowStatus))

    const nextSummary = {
      ...report,
      status:
        target === 'withdrawn'
          ? 'DRAFT'
          : shouldForceSubmittedFallback(report.status)
            ? 'SUBMITTED'
            : String(report.status || report.workflowStatus || 'SUBMITTED').toUpperCase(),
      workflowStatus:
        target === 'withdrawn'
          ? 'WITHDRAWN'
          : shouldForceSubmittedFallback(report.workflowStatus)
            ? 'SUBMITTED'
            : String(report.workflowStatus || report.status || 'SUBMITTED').toUpperCase(),
      canWithdraw: target === 'submitted' ? true : false,
      currentTaskId: shouldResetDraftStepContext ? null : (report.currentTaskId ?? null),
      currentStepName: shouldResetDraftStepContext ? null : (report.currentStepName ?? null),
      currentApproverName: shouldResetDraftStepContext
        ? null
        : ((report as { currentApproverName?: string | null }).currentApproverName ?? null)
    }

    currentPlanReportSummary.value = nextSummary
    latestPlanReportSummary.value = nextSummary?.id ? { id: Number(nextSummary.id) } : null
    // 提交/撤回后立即刷新入口锁定状态（最早未填月的报告状态已变化）
    void refreshPlanReportEntryLockState()
  }

  function applyLocalCurrentPlanDetailsPatch(
    patch: Partial<NonNullable<typeof currentPlanDetails.value>>
  ): void {
    if (!currentPlanDetails.value) {
      return
    }

    currentPlanDetails.value = {
      ...currentPlanDetails.value,
      ...patch
    }
  }

  function delay(ms: number): Promise<void> {
    return new Promise(resolve => {
      window.setTimeout(resolve, ms)
    })
  }

  async function settleCurrentPlanReportState(target: 'submitted' | 'withdrawn'): Promise<void> {
    if (!usePlanReportFlow.value) {
      await refreshIndicatorListAfterMutation()
      return
    }

    // 轮询反而会导致刚变更的最新状态被缓存（或者因为后端的秒级延迟）产生的 DRAFT 状态重新覆盖掉，
    // 进而造成循环 36 秒的灾难性卡顿。
    logger.info(`[IndicatorListView] 采用乐观 UI 直接结算 ${target} 状态`)

    // 释放一个短暂的延迟避免太冲的重绘
    await delay(100)

    // 对于职能部门线，如果不用严格审核工作流，状态在前面就已经被 applyLocalPlanReportSummary 修复好了
    // 对于战略任务线，我们发起一次标准的后台刷新即可
    if (!usePlanReportFlow.value) {
      await refreshIndicatorListAfterMutation()
    } else {
      // 短暂延迟后发起一次默默更新（不锁死 UI）来同步最新的真实数据，万一有后续变化能默默被 Vue 监听到。
      // 但是去掉了 await 阻挡。
      refreshIndicatorListAfterMutation().catch(e => {
        logger.error('Background refresh failed after optimistic update', e)
      })
    }

    // PlanReport 路径中，旧的 workflowDetail 会短暂保留提交前节点，
    // 导致页面底部状态继续显示“草稿/待填报人提交审批”直到后台刷新返回。
    // 先清掉这份旧详情，让 UI 立即回退到刚刚写入的本地摘要状态。
    currentPlanWorkflowDetail.value = null

    if (target === 'withdrawn') {
      currentPlanWorkflowDetail.value = null
    }

    // 2026-10-07 广播提交/撤回：审批人的铃铛与待办、任务页/下发页实时同步
    notifyApprovalStateRefresh({ source: 'indicator-list-report-settle' })
  }
  const handleApproveIndicatorWorkflow = async (row: StrategicIndicator) => {
    const snapshot = getIndicatorWorkflowSnapshot(row)
    if (!snapshot?.currentTaskId) {
      ElMessage.warning('当前指标没有可审批的工作流任务')
      return
    }
    if (!canHandleIndicatorWorkflow(row)) {
      ElMessage.warning('当前审批节点不是你，或当前账号缺少报告审批权限')
      return
    }

    try {
      const { value } = await ElMessageBox.prompt('请输入审批意见（可选）', '审批通过', {
        confirmButtonText: '确认通过',
        cancelButtonText: '取消',
        inputType: 'textarea'
      })
      await approveTask(String(snapshot.currentTaskId), {
        comment: value || '审批通过'
      })
      ElMessage.success('审批通过成功')
      await refreshIndicatorWorkflowContext(row.id)
      // 2026-10-07 广播审批判定：铃铛/任务页/下发页/看板实时同步，不依赖心跳
      notifyApprovalStateRefresh({ source: 'indicator-list-workflow-verdict' })
    } catch {
      // user cancelled
    }
  }

  const handleRejectIndicatorWorkflow = async (row: StrategicIndicator) => {
    const snapshot = getIndicatorWorkflowSnapshot(row)
    if (!snapshot?.currentTaskId) {
      ElMessage.warning('当前指标没有可审批的工作流任务')
      return
    }
    if (!canHandleIndicatorWorkflow(row)) {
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
      await rejectTask(String(snapshot.currentTaskId), {
        reason: String(value).trim()
      })
      ElMessage.success('审批驳回成功')
      await refreshIndicatorWorkflowContext(row.id)
      // 2026-10-07 广播审批判定：铃铛/任务页/下发页/看板实时同步，不依赖心跳
      notifyApprovalStateRefresh({ source: 'indicator-list-workflow-verdict' })
    } catch {
      // user cancelled
    }
  }

  // 检查指标是否已有真实填报内容
  // 业务要求：按钮文案只根据当前轮次的 pendingProgress 判断。
  // 2026-10-24 用户定案：自评进度与进度说明是必填项，缺任一即视为未完成填报——
  // 按钮维持「填报」态，一键提交闸门拦截（与后端提交守卫同口径）。
  const hasReportContent = (row: StrategicIndicator): boolean => {
    const withReport = row as StrategicIndicator & {
      selfRating?: string | null
      pendingRemark?: string | null
    }
    const hasRating = Boolean(String(withReport.selfRating || '').trim())
    const hasRemark = Boolean(String(withReport.pendingRemark || '').trim())
    return (
      row.pendingProgress !== undefined && row.pendingProgress !== null && hasRating && hasRemark
    )
  }

  // 2026-10-30 用户定案（门禁前移到提交时，自评口径）：审核进度（评定等级）归审批人，
  // 填报人提交前必须完成的是全部指标的「自评进度」。缺自评的行按名称点名拦截，
  // 不弹收集说明的框、不发起请求（与后端提交门禁 BusinessConflictException 同口径）。
  const missingSelfRatingRows = computed(() =>
    indicators.value.filter(
      row => !String((row as { selfRating?: string | null }).selfRating || '').trim()
    )
  )
  // 2026-10-24：缺自评进度/进度说明的条数（一键提交提示用）
  const missingSelfRatingCount = computed(() => missingSelfRatingRows.value.length)
  const missingRemarkCount = computed(
    () =>
      indicators.value.filter(
        row => !String((row as { pendingRemark?: string | null }).pendingRemark || '').trim()
      ).length
  )

  // 宽松判定：本轮回有过填报动作（pendingProgress 有值即可，不要求自评/说明齐全）——
  // 仅用于「一键提交」按钮的可见性；完整性与缺口提示走 hasReportContent + handleSubmitAll 拦截
  const hasReportDraftTrace = (row: StrategicIndicator): boolean => {
    return row.pendingProgress !== undefined && row.pendingProgress !== null
  }

  // 检查所有指标是否都已填报
  const allIndicatorsFilled = computed(() => {
    if (indicators.value.length === 0) {
      return false
    }
    return indicators.value.every(row => hasReportContent(row))
  })

  // 检查是否所有指标都已提交（待审批状态）
  // @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
  const allIndicatorsSubmitted = computed(() => {
    if (indicators.value.length === 0) {
      return false
    }
    return indicators.value.every(row => isApprovalStatus(row, 'PENDING'))
  })

  const canWithdrawCurrentPlan = computed(() => {
    if (usePlanReportFlow.value) {
      if (!isCurrentUserReporter.value) {
        return false
      }

      // 2026-11-13（学院上报按归口部门分批提交）：一键撤回撤的是「所选归属部门的报告」，
      // 未选部门时无撤回上下文（与一键提交同口径：必须先选归属部门）
      if (isSecondaryCollege.value && !selectedFunctionalDeptOption.value) {
        return false
      }

      // 2026-11-26（撤回窗口收窄，用户定调最初设计）：仅第一个审批环节（学院审核人/
      // 职能部门审批人）审核前可撤——乐观分支由原「终审/校领导/院长/战略发展部」
      // 黑名单换成第一环节白名单（isReportAtFirstApprovalStage，按链泛化）。后端
      // canWithdraw（=canRequesterWithdraw）是环节门权威：显式 false（环节已推进/
      // 有审批人通过过，含驳回回滚到第一环节的历史轮）时乐观分支不放行，防「钮可
      // 见、点了 409」的前后端口径分裂
      const withdrawFlagExplicitlyDenied =
        currentPlanReportSummary.value?.canWithdraw === false ||
        currentPlanWorkflowDetail.value?.canWithdraw === false
      if (
        pendingPlanReportUiState.value === 'submitted' &&
        isReportAtFirstApprovalStageComputed.value &&
        !withdrawFlagExplicitlyDenied
      ) {
        return true
      }

      if (typeof currentPlanReportSummary.value?.canWithdraw === 'boolean') {
        return currentPlanReportSummary.value.canWithdraw
      }

      if (typeof currentPlanWorkflowDetail.value?.canWithdraw === 'boolean') {
        return currentPlanWorkflowDetail.value.canWithdraw
      }

      // 2026-11-26（撤回窗口收窄，用户定调最初设计）：后端 canWithdraw 标记缺失时
      // 的兜底也收窄到第一环节白名单——无环节信息时不再凭 UiStatus 乐观放行
      return (
        ['SUBMITTED', 'PENDING'].includes(currentPlanReportUiStatus.value) &&
        isReportAtFirstApprovalStageComputed.value
      )
    }

    const planStatus = normalizedCurrentPlanStatus.value
    return (
      planStatus === 'PENDING' &&
      isCurrentUserReporter.value &&
      (Boolean(currentPlanDetails.value?.canWithdraw) || true) // 传统 plan 也采用乐观推测
    )
  })

  /**
   * 计算属性：判断是否存在任何可供撤回的指标。
   * 只有当至少有一个指标的状态是 'PENDING' (待审批) 时，才允许撤回。
   *
   * @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
   */
  const canWithdrawAny = computed(() => {
    return canWithdrawCurrentPlan.value
  })

  // 2026-10-24 用户定案（互斥锁②）：异动审批在途时锁定上报提交——
  // 同一学院链上「上报审批」与「异动审批」二选一。信号与任务页同源（mutation-approvals）。
  const mutationInFlightForCurrentDept = ref(false)

  const loadMutationInFlightSignal = async () => {
    try {
      // 2026-10-29 修复：异动在途锁必须与「当前查看部门」对齐，而非登录者自身 org。
      // 全局部门切换器（AppLayout.viewingDept）下，填报页显示 A 部门却用登录者 B 部门的
      // org 去查异动，会把 B 部门的在途异动误报成 A 部门「存在进行中异动」（假阳性拦截）。
      // 此前直读 localStorage.currentUser.orgId，与全页用的 authStore/currentViewingOrgId 不同源。
      const orgId = Number(currentViewingOrgId.value ?? NaN)
      if (!Number.isFinite(orgId) || orgId <= 0) {
        mutationInFlightForCurrentDept.value = false
        return
      }
      const { mutationApi } = await import('@/features/indicator/api/mutationApi')
      const response = await mutationApi.approvals(orgId)
      const items = Array.isArray(response.data) ? response.data : []
      mutationInFlightForCurrentDept.value = items.some(
        item => String(item.status || '').toUpperCase() === 'IN_REVIEW'
      )
    } catch (error) {
      // 信号失败不阻塞填报：后端 submit 守卫兜底
      mutationInFlightForCurrentDept.value = false
    }
  }

  // 2026-10-29 修复：切换「查看部门」时同步刷新异动在途信号，
  // 避免停留在上一部门的判定结果（旧逻辑只在 onMounted 取一次登录者 org）。
  watch(currentViewingOrgId, () => {
    void loadMutationInFlightSignal()
  })

  // 2026-10-31「灰而可点」重构（用户拍板：异动锁并入置灰判定；点击弹原因的既有行为保留，
  // 同今天落地的下发页 distributionSubmitGate 范式）：置灰原因收敛到共享纯函数
  // resolveReportSubmitLockReason（lib/reportSubmitGate.ts），置灰判定 / 悬停
  // el-tooltip / 点击 gate toast 三处共用同一份条件与优先级。
  // 条件清单与优先级（第一条命中即用）：只读 → 空列表 → 未选归属部门（2026-11-13）→
  // 未来月（2026-11-15）→ 非草稿态（2026-11-15）→ 本部门异动锁 → 自评缺口。
  // 2026-11-15（用户拍板「提交按钮隐藏改主动引导」）：原三条件（草稿态/归属部门/未来月）
  // 的 v-if 不渲染并入本原因链——按钮在批量操作区内始终渲染，不满足时原生 disabled +
  // el-tooltip 说明缺什么（与一键撤回同款结构）；文案优先级 部门 > 未来月 > 草稿。
  // 注意：本 computed 体内读取 mutationInFlightForCurrentDept（声明在上方），依赖
  // computed 惰性求值，与既有 TDZ 收口口径一致——不得把本 computed 的求值提前到
  // 该 const 声明之前（如用作 watch 的 source）。
  const submitAllButtonDisabledReason = computed(() =>
    resolveReportSubmitLockReason({
      isReadOnly: timeContext.isReadOnly,
      hasIndicators: indicators.value.length > 0,
      // 2026-11-13（学院上报按归口部门分批提交）：一键提交必须先选归属部门；
      // 非学院页签恒视为已选（undefined），门禁不生效
      functionalDeptSelected:
        !isSecondaryCollege.value || Boolean(selectedFunctionalDeptOption.value),
      // 2026-11-15（原显隐三条件并入置灰引导）：未来月 / 非草稿态——
      // 目标月=一键提交实际提交的「最早未提交草稿月」（getOpenDraftReportMonth 链），
      // 取不到时不判未来月（保守放行旧行为）；服务端提交门禁照旧兜底
      usePlanReportFlow: usePlanReportFlow.value,
      isPlanReportDraftState: currentPlanReportActionState.value === 'draft',
      isFutureMonth: isSubmitTargetMonthInFuture.value,
      mutationInFlight: mutationInFlightForCurrentDept.value,
      missingSelfRatingCount: missingSelfRatingCount.value
    })
  )
  const submitAllDisabledTitle = computed(
    () => submitAllButtonDisabledReason.value || '提交前会校验每条指标的自评进度与进度说明'
  )

  // 2026-11-13 用户定案（编辑/发起两级校验语义 + 「已上报月份放开行级编辑」）：
  // 填报入口**不再锁定**——填报是本地草稿，随时可编辑/保存（含已上报归档月份，
  // 保存可开新一轮）；右上角权重合计只做实时展示；真正的限制拦截在提交侧：
  // 一键提交置灰门禁（草稿态 + 未来月 + 归属部门，2026-11-15 起按钮始终渲染）
  // 与后端同口径校验。
  // 历史快照只读仍由 timeContext.isReadOnly 独立把关（与本锁无关）。
  // 旧「报告在审/已批准锁定填报入口」口径整体废弃（原 10-26/10-27/10-31 定案），
  // 含「全年已填 → 锁」分支（本地草稿删除后应可随时重填，不再因已填月份集合判锁）。
  const isCurrentPlanReportLocked = computed(() => {
    if (!usePlanReportFlow.value) {
      return false
    }
    return false
  })

  /**
   * 计算属性：为撤回按钮提供动态的提示信息。
   */
  const withdrawTooltip = computed(() => {
    if (timeContext.isReadOnly) {
      return '当前时间窗口为只读，无法操作。'
    }
    if (canWithdrawAny.value) {
      return '' // 如果可以撤回，则没有提示
    }
    if (!isCurrentUserReporter.value) {
      return '当前登录身份不是填报人，不能撤回'
    }
    // 2026-11-13：撤回的是「所选归属部门的报告」，未选部门先选（与一键提交同口径）
    if (isSecondaryCollege.value && !selectedFunctionalDeptOption.value) {
      return '请先选择归属部门'
    }
    if (usePlanReportFlow.value && currentPlanReportActionState.value === 'pending_locked') {
      return '当前流程已进入下一审批节点，填报人不能再撤回'
    }
    return '当前审批进度不支持撤回' // 如果不可撤回，提供原因
  })

  // 获取未填报的指标数量
  const unfilledIndicatorsCount = computed(() => {
    return indicators.value.filter(row => !hasReportContent(row)).length
  })

  // 2026-10-31「灰而可点」点击门禁（同 useIndicatorDistributeView.handleDistributionSubmitGate
  // 范式）：按钮改 is-disabled 样式类后点击不再被原生 disabled 吞掉，统一进本 gate——
  // 有锁定原因 → 当场 toast 第一条命中原因；无原因 → 走原 handleSubmitAll
  // （其内部守卫全保留作双保险：空列表/异动锁/重复提交/自评缺口/后端门禁）。
  const handleSubmitAllGate = () => {
    if (blockSuperadminWrite()) {
      return
    }
    const reason = submitAllButtonDisabledReason.value
    if (reason) {
      ElMessage.warning(reason)
      return
    }
    handleSubmitAll()
  }

  // 一键提交所有指标（职能部门/二级学院专用）
  const handleSubmitAll = () => {
    if (indicators.value.length === 0) {
      ElMessage.warning('没有可提交的指标')
      return
    }

    // 2026-11-13（学院上报按归口部门分批提交）：一键提交必须先选归属部门——
    // 报告按 (月, 归口部门) 隔离、后端按报告归口派审批席位，未选部门无提交上下文。
    // （按钮置灰 + 悬停 title 已有同口径提示，此处点击守卫作双保险）
    if (isSecondaryCollege.value && !selectedFunctionalDeptOption.value) {
      ElMessage.warning('请先选择归属部门')
      return
    }

    // 2026-10-24 用户定案（互斥锁②）：异动审批在途时不能提交上报——
    // 两者对同一学院链二选一，避免异动改动的内容被上报审批固化
    if (mutationInFlightForCurrentDept.value) {
      ElMessage.warning(
        '当前部门存在进行中的异动审批，暂不能提交上报；请等异动审批结束或撤回后再操作'
      )
      return
    }

    const planId = getCurrentPlanId()
    if (!planId) {
      ElMessage.warning('当前部门还没有可提交审批的计划')
      return
    }

    if (
      !isSecondaryCollege.value &&
      !['DRAFT', 'DISTRIBUTED', null].includes(normalizedCurrentPlanStatus.value)
    ) {
      ElMessage.warning('当前计划正在审批中，不能重复提交')
      return
    }

    // 2026-10-30 用户定案（门禁前移到提交时，自评口径）：先从已加载行校验自评进度——
    // 存在未填自评的行时不弹收集提交说明的框、直接按指标名点名拦截、不发起请求
    // （与后端提交门禁 BusinessConflictException 同口径：报名不报 ID、超 3 项列前 3 个 + 等 N 项）。
    if (missingSelfRatingCount.value > 0) {
      ElMessage.warning(
        buildSelfRatingGateMessage(
          missingSelfRatingRows.value.map(row => ({
            name:
              (row as StrategicIndicator & { indicator_desc?: string }).indicator_desc || row.name
          }))
        )
      )
      return
    }

    // 检查是否所有指标都已填报（2026-10-24：自评进度与进度说明必须全部有值）
    if (!allIndicatorsFilled.value) {
      const parts: string[] = []
      if (missingSelfRatingCount.value > 0) {
        parts.push(`${missingSelfRatingCount.value} 个指标未选择自评进度`)
      }
      if (missingRemarkCount.value > 0) {
        parts.push(`${missingRemarkCount.value} 个指标未填写进度说明`)
      }
      const detail = parts.length > 0 ? `（${parts.join('、')}）` : ''
      ElMessage.warning(
        `还有 ${unfilledIndicatorsCount.value} 个指标未完成填报${detail}，请逐条填报后再一键提交`
      )
      return
    }

    // 2026-11-13：学院提交上下文=所选归属部门（报告按部门分批提交）
    const selectedFunctionalDeptName = selectedFunctionalDeptOption.value?.name || ''
    const functionalOrgIdForSubmit = currentFunctionalOrgId.value
    ElMessageBox.prompt(
      `确认提交${
        selectedFunctionalDeptName
          ? `归属部门「${selectedFunctionalDeptName}」的`
          : '当前计划下的全部'
      } ${indicators.value.length} 个指标吗？\n\n注意：该操作会发起本次上报审批，提交后将无法修改，需等待上级部门审批。\n\n*提交备注（必填）：`,
      '一键提交确认',
      {
        confirmButtonText: '确定提交',
        cancelButtonText: '取消',
        inputPlaceholder: '请输入提交备注',
        inputType: 'textarea',
        inputValidator: value => {
          if (!value || !value.trim()) {
            return '请输入提交备注'
          }
          return true
        }
      }
    )
      .then(async ({ value: submitComment }) => {
        const loading = ElLoading.service({
          lock: true,
          text: '正在提交并同步审批状态，请稍候...',
          background: 'rgba(255, 255, 255, 0.7)'
        })

        try {
          if (usePlanReportFlow.value) {
            applyLocalPlanReportSummary(currentPlanReportSummary.value, 'submitted')
          }

          let updatedReportSummary:
            | (typeof currentPlanReportSummary.value extends infer T ? T : never)
            | null = null
          if (usePlanReportFlow.value) {
            const reportOrgId = Number(currentViewingOrgId.value ?? NaN)
            if (!Number.isFinite(reportOrgId) || reportOrgId <= 0) {
              ElMessage.warning('无法识别当前组织，不能提交上报')
              // 2026-10-07：提交失败回滚乐观状态，清除「已提交」UI 态残留
              pendingPlanReportUiState.value = null
              writePlanReportUiState(null)
              return
            }
            // 2026-10-07 裁决（逐月补签）：按「最早未提交草稿月」提交，
            // 不能默认当月——补签历史月份时按当月找草稿会 404。
            // 2026-11-13：草稿按 (月, 归口部门) 隔离——查找草稿/提交摘要都带所选部门
            // functionalOrgId，保证提交上下文的报告只含该部门指标（混归口后端会拦）。
            const draftMonth = await indicatorFillApi.getOpenDraftReportMonth(
              planId,
              reportOrgId,
              functionalOrgIdForSubmit
            )
            // 2026-10-31（P4 重报说明透传）：弹窗强制收集的提交备注不再丢弃，
            // 以 body JSON 字段 comment 随上报提交传给后端（驳回-重报闭环的审批意见来源）。
            updatedReportSummary = await indicatorFillApi.submitCurrentMonthPlanReport(
              planId,
              reportOrgId,
              draftMonth ?? undefined,
              submitComment,
              functionalOrgIdForSubmit
            )
          } else {
            await planStore.submitPlanForApproval(planId, {
              workflowCode: resolvePlanApprovalWorkflowCode()
            })
          }

          if (updatedReportSummary) {
            applyLocalPlanReportSummary(updatedReportSummary, 'submitted')
          }

          if (!usePlanReportFlow.value) {
            applyLocalCurrentPlanDetailsPatch({
              status: 'PENDING',
              workflowStatus: 'IN_REVIEW',
              canWithdraw: true
            })
          }

          // 修复：无论采用的是哪种 Flow，提交操作的最终目标态都是 submitted
          await settleCurrentPlanReportState('submitted')

          // 仅战略部流程需要清除工作流详情（等待后端异步同步）
          // PlanReport 路径（职能部门/二级学院）refresh 后已有最新数据，不需要清除
          if (!usePlanReportFlow.value) {
            currentPlanWorkflowDetail.value = null
          }
          ElMessage.success('已提交上报审批')
        } catch (error) {
          // 2026-10-07：提交失败回滚乐观「已提交」状态并清除 UI 态残留，
          // 避免刷新后仍显示「审批中」的假象
          pendingPlanReportUiState.value = null
          writePlanReportUiState(null)
          logger.error('[IndicatorListView] Failed to submit plan approval:', error)
          // 2026-10-31（P3）：后端有原文（如审批锁 409 文案）时优先透出，
          // 拦截器拒绝的统一错误对象不是 Error 实例，instanceof 判断会吞掉原文
          ElMessage.error(getApiErrorMessage(error, '提交失败，请稍微重试'))
        } finally {
          loading.close()
        }
      })
      .catch(() => {
        // 处理取消操作，不做任何响应
      })
  }

  // ============================================================================
  // 进度审批撤回操作 (Progress Approval Withdrawal)
  // 操作字段: progressApprovalStatus (PENDING -> DRAFT)
  // 用途: 撤回已提交的进度审批，允许重新编辑填报内容
  // @requirement 2.1, 2.2, 3.3, 3.4 - 分离审批操作和生命周期操作
  // ============================================================================

  /**
   * 一键撤回所有已提交的指标进度审批
   * 仅操作 progressApprovalStatus 字段，不影响指标生命周期状态
   * @requirement 2.6 - 使用安全的状态检查，处理无效枚举值
   */
  const handleWithdrawAllProgressApprovals = () => {
    if (blockSuperadminWrite()) {
      return
    }
    // 二次校验：确保有可撤回的指标
    if (!canWithdrawAny.value) {
      ElMessage.warning(withdrawTooltip.value)
      return
    }

    // 2026-11-13（学院上报按归口部门分批提交）：一键撤回撤的是「所选归属部门的报告」，
    // 未选部门时无撤回上下文（与一键提交同口径；按钮置灰已有提示，此处双保险）
    if (isSecondaryCollege.value && !selectedFunctionalDeptOption.value) {
      ElMessage.warning('请先选择归属部门')
      return
    }

    const planId = getCurrentPlanId()
    if (!planId) {
      ElMessage.warning('当前计划不存在，无法撤回')
      return
    }

    ElMessageBox.confirm(
      '确认撤回当前上报审批吗？\n\n撤回后本次上报会回到草稿状态，可继续编辑后再提交。',
      '一键撤回上报审批',
      {
        confirmButtonText: '确定撤回',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
      .then(async () => {
        const loading = ElLoading.service({
          lock: true,
          text: '正在撤回并重置审批状态，请稍候...',
          background: 'rgba(255, 255, 255, 0.7)'
        })

        try {
          if (usePlanReportFlow.value) {
            applyLocalPlanReportSummary(currentPlanReportSummary.value, 'withdrawn')
          }

          let updatedReportSummary:
            | (typeof currentPlanReportSummary.value extends infer T ? T : never)
            | null = null
          if (usePlanReportFlow.value) {
            const reportOrgId = Number(currentViewingOrgId.value ?? NaN)
            if (!Number.isFinite(reportOrgId) || reportOrgId <= 0) {
              ElMessage.warning('无法识别当前组织，不能撤回上报')
              return
            }
            updatedReportSummary = await indicatorFillApi.withdrawCurrentMonthPlanReport(
              planId,
              reportOrgId,
              undefined,
              currentFunctionalOrgId.value
            )
          } else {
            await planStore.withdrawPlan(planId)
          }

          if (updatedReportSummary) {
            applyLocalPlanReportSummary(updatedReportSummary, 'withdrawn')
          }

          if (!usePlanReportFlow.value) {
            applyLocalCurrentPlanDetailsPatch({
              status: 'DRAFT',
              workflowStatus: 'WITHDRAWN',
              canWithdraw: false,
              currentTaskId: undefined,
              currentStepName: undefined,
              currentApproverId: undefined,
              currentApproverName: undefined
            })
          }

          await settleCurrentPlanReportState('withdrawn')
          ElMessage.success('已撤回当前上报审批')
        } catch (error) {
          logger.error('[IndicatorListView] Failed to withdraw plan approval:', error)
          ElMessage.error(error instanceof Error ? error.message : '撤回失败，请稍微重试')
        } finally {
          loading.close()
        }
      })
      .catch(() => {
        // 用户取消，无操作
      })
  }

  // ============================================================================
  // 状态显示辅助函数
  // @requirement 2.9, 3.1, 3.2 - 清晰分离生命周期状态和审批状态
  // ============================================================================

  /**
   * 战略部"撤回下发"按钮展示条件
   * @requirement: Plan-centric status - 使用 Plan 状态判断
   * 仅在 Plan 处于已下发态时显示，避免草稿/待填报数据出现错误操作
   */
  const canWithdrawDistribution = (_row: StrategicIndicator): boolean => {
    // @requirement: Plan-centric - 检查 Plan 是否为已下发状态
    return isPlanDistributed.value
  }

  const currentDetailId = computed(() => currentDetail.value?.id ?? null)

  // ==================== 2026-11-25（指标填报导入式上报） ====================

  /**
   * 是否可用「导入式上报」：填报人席位，且不是战略发展部（战略部是下发方，不填报）。
   *
   * <p>2026-11-25（标准模板 04/05/06）：从「仅二级学院」放宽到「二级学院 + 职能部门」——
   * 职能部门填报人也有导入式上报（04：职能部门 → 战略发展部）。
   * 审核人仍然只审不填（口径与 {@code showPlanBatchActions} 一致）。
   */
  const canUseReportFillImport = computed(
    () => !isStrategicDept.value && isCurrentUserReporter.value
  )

  /**
   * 导入用的考核周期 id（定位「学院 × 归口」的已下发计划线）。
   */
  const reportFillCycleId = computed<number | null>(() => {
    const plan = currentUserPlan.value as { cycleId?: number | string | null } | null
    const cycleId = Number(plan?.cycleId)
    return Number.isFinite(cycleId) && cycleId > 0 ? cycleId : null
  })

  /**
   * 导入用的归属月份（yyyyMM）——取当前填报周期（模板不含月份列）。
   */
  const reportFillMonth = computed<string>(() => monthlySequenceStatusMeta.value.month ?? '')

  /**
   * 导入弹窗顶部摘要用的考核周期名称（如「2026年度战略目标考核」）。
   *
   * <p>优先取当前计划上的 cycleName；缺省时按 cycleId 在时间上下文 store 的 cycles 里匹配；
   * 仍取不到时回退「{currentYear}年度」。
   */
  const reportFillCycleName = computed<string>(() => {
    const plan = currentUserPlan.value as { cycleName?: string } | null
    const fromPlan = String(plan?.cycleName ?? '').trim()
    if (fromPlan) {
      return fromPlan
    }
    const cycleId = reportFillCycleId.value
    const matched =
      cycleId == null
        ? undefined
        : timeContext.cycles.find(cycle => Number(cycle.cycleId) === cycleId)
    const fromStore = String(matched?.cycleName ?? '').trim()
    return fromStore || `${timeContext.currentYear}年度`
  })

  /**
   * 导入用的学院名称（写入模板「学院」列）。
   *
   * <p>放在本层而不是组件层——组件层的顶层 computed 会直接访问解构出来的字段，
   * 页面壳测试用 mock 替换了本 composable 的返回值（缺字段即 undefined），
   * 组件层访问会抛「Cannot read properties of undefined」。放这里则缺字段时组件拿到 undefined，
   * 由组件侧兜底成「当前学院」。
   */
  const reportFillCollegeName = computed<string>(
    () => effectiveViewingDept.value || authStore.userDepartment || ''
  )

  /**
   * 2026-11-26（填报导入模板动态行）：三场景模板数据行的<b>真实行集</b>（按变体取用）。
   *
   * <p>下载的填报导入模板（04/05/06）数据行从静态示例行换成「当前视角真实已下发子指标」，
   * 子指标名称/权重与页面表格显示同源（{@code indicator.name} / {@code indicator.weight}）：
   * <ul>
   *   <li><b>04（func）</b>：本部门已下发指标逐行（上报目标恒为战略发展部）。</li>
   *   <li><b>05（college-single）</b>：当前所选「归属部门」那条归口线的已下发子指标——
   *       未选归口为空数组（模板回退静态示例行兜底；导入按钮本身也要求先选归属部门）。</li>
   *   <li><b>06（college-all）</b>：全部归口线的已下发子指标（按归口分组、保持线的先后顺序）。</li>
   * </ul>
   *
   * <p>放在本层而不是组件层（与 {@link reportFillCollegeName} 同理由）：组件层的顶层
   * computed 会直接访问解构字段，页面壳测试的 mock 缺字段时会在 setup 期抛
   * 「Cannot read properties of undefined」；本层闭包引用的都是模块内声明。
   */
  const reportFillTemplateRowsByVariant = computed<
    Record<ReportFillTemplateVariant, ReportFillDynamicTemplateRow[]>
  >(() => {
    const toTemplateRow = (
      row: StrategicIndicator,
      targetDept: string | null
    ): ReportFillDynamicTemplateRow => ({
      targetDept,
      name: String(row.name ?? '').trim(),
      weight: row.weight ?? null
    })

    // 04（职能部门）：本部门已下发指标逐行（filterIndicatorsForCurrentViewer 后的
    // 当前计划行，未套类型筛选——模板行不受页面筛选器影响）
    const funcRows = isSecondaryCollege.value
      ? []
      : currentPlanIndicators.value.map(row => toTemplateRow(row, '战略发展部'))

    if (isSecondaryCollege.value) {
      // 学院行集基座（已按年份收口，与归属部门下拉选项同源）
      const baseRows = collegeFunctionalDeptRows.value
      // 05（学院单归口）：当前所选归属部门那条线（页面表格显示的同源行）
      const selectedDept = filterOwnerDept.value.trim()
      const singleRows = selectedDept
        ? baseRows
            .filter(row => getRowFunctionalDeptName(row) === selectedDept)
            .map(row => toTemplateRow(row, selectedDept))
        : []

      // 06（学院多归口批量）：全部归口线子指标，按归口分组排布——
      // 以归口名首次出现顺序稳定分组（Map 保序），父级未解析出归口的行聚到尾部空名组
      const groups = new Map<string, ReportFillDynamicTemplateRow[]>()
      baseRows.forEach(row => {
        const deptName = getRowFunctionalDeptName(row)
        const key = deptName ?? ''
        const bucket = groups.get(key)
        if (bucket) {
          bucket.push(toTemplateRow(row, deptName))
        } else {
          groups.set(key, [toTemplateRow(row, deptName)])
        }
      })

      return {
        func: funcRows,
        'college-single': singleRows,
        'college-all': Array.from(groups.values()).flat()
      }
    }

    return {
      func: funcRows,
      'college-single': [],
      'college-all': []
    }
  })

  return {
    // 2026-12-09：超级管理员组织只读查看者（写按钮置灰 + tooltip）
    superadminReadOnly,
    superadminReadOnlyTip,
    DEFAULT_APPROVAL_STATUS,
    PLAN_APPROVAL_POLL_INTERVAL_MS,
    PLAN_APPROVAL_WORKFLOW_CODE_COLLEGE,
    PLAN_APPROVAL_WORKFLOW_CODE_FUNCDEPT,
    PLAN_DISPATCH_WORKFLOW_CODE_FUNCDEPT,
    PLAN_REPORT_UI_STATE_KEY,
    PROGRESS_WARNING_DAYS,
    _addIndicatorToCategory,
    _basicIndicators,
    _batchDistributeToDepartments,
    _confirmAssignment,
    _currentTask,
    _developmentIndicators,
    _getTaskGroup,
    _handleBatchDistributeByTask,
    _handleBatchFillByTask,
    _handleBatchRevokeByTask,
    _handleBatchSubmitAll,
    _handleDoubleClick,
    _handleTableScroll,
    _pendingApprovalCount,
    _saveEdit,
    _selectDepartment,
    _selectTask,
    _tableScrollRef,
    addNewRow,
    allIndicatorsFilled,
    allIndicatorsSubmitted,
    applyLocalCurrentPlanDetailsPatch,
    applyLocalPlanReportSummary,
    approvalBadgeCount,
    approvalDrawerVisible,
    approvalEntryButtonText,
    approvalIndicators,
    approvalStatusPopoverLoading,
    approvalStore,
    approvalWorkflowPreview,
    approvalWorkflowReportSummary,
    assignmentMethod,
    assignmentTarget,
    authStore,
    availableOwnerDepts,
    beforeReportUpload,
    buildCollegeExportRowsByOwnerDept,
    canCurrentUserHandlePlanApprovalOnPage,
    canEdit,
    canHandleIndicatorWorkflow,
    canUseReportFillImport,
    canViewReceivedPlanContent,
    canWithdrawAny,
    canWithdrawCurrentPlan,
    canWithdrawDistribution,
    cancelAdd,
    cancelEdit,
    cancelIndicatorEdit,
    clearCurrentPlanReportDerivedState,
    clearPersistedIndicatorDraft,
    closeReportDialog,
    collegePlanCandidates,
    collegePlanDetailsLoading,
    collegePlanDetailsMap,
    // 2026-11-18（学院未选归口=行集置空）：空态引导文案
    collegeFillEmptyHint,
    currentApprovalApproverName,
    currentApprovalCandidateNames,
    currentApprovalFlowName,
    currentApprovalStatusMeta,
    // 2026-11-17（e2e 缺陷②修复）：驳回退回待重报（WITHDRAWN 活链）红横幅判定
    hasReturnedReportChain,
    currentApprovalStepName,
    currentApprovalStepPreview,
    currentApprovalWorkflowStatus,
    currentDate,
    currentDetail,
    reportHistoryOpen,
    currentDetailId,
    currentDetailAttachmentItems,
    currentDraftOwnerKey,
    currentPagePendingPlanTask,
    currentPagePlanTaskId,
    currentPlanDetails,
    currentPlanIndicators,
    currentPlanReportActionState,
    currentPlanReportSummary,
    currentPlanReportUiStatus,
    currentPlanStatus,
    currentMonthlyReportStatusMeta,
    monthlySequenceStatusMeta,
    currentPlanWorkflowDetail,
    currentReportIndicator,
    currentTaskIndex,
    currentUserId,
    currentUserOrgId,
    currentUserPermissionCodes,
    currentUserPlan,
    currentUserPlanId,
    currentUserRoleCodes,
    currentViewingOrgId,
    delay,
    detailDrawerVisible,
    editingField,
    editingIndicatorField,
    editingIndicatorId,
    editingIndicatorValue,
    editingValue,
    effectiveViewingDept,
    effectiveViewingRole,
    filterIndicatorsForCurrentViewer,
    // 2026-11-13（学院上报按归口部门分批提交）：归属部门口径的选项/选中态/归口 orgId
    availableFunctionalDeptOptions,
    selectedFunctionalDeptOption,
    currentFunctionalOrgId,
    getRowFunctionalDeptName,
    filterOwnerDept,
    filterType1,
    filterType2,
    formatDetailDate,
    functionalDepartments,
    getAttachmentExtension,
    getCurrentPlanId,
    getDisplayProgress,
    getDisplayedReportedProgress,
    getIndicatorDraftStorageKey,
    getIndicatorProgressStatus,
    getIndicatorWorkflowSnapshot,
    getPlanIndicatorAttachments,
    getPlanIndicatorIds,
    getPlanIndicatorNumber,
    getPlanIndicatorOptionalNumber,
    getPlanIndicatorText,
    getProgressStatusClass,
    getSafeApprovalStatus,
    getSpanMethod,
    getTaskTypeColor,
    handleApprovalStatusPopoverShow,
    handleApproveIndicatorWorkflow,
    handleDeleteIndicator,
    handleIndicatorDblClick,
    handleInlineAttachmentRemove,
    handleOpenApproval,
    handleOpenReportDialog,
    handleRejectIndicatorWorkflow,
    handleReportAttachmentOpen,
    handleReportFileChange,
    handleReportFileRemove,
    handleSelectionChange,
    handleSubmitAll,
    handleSubmitAllGate,
    handleViewDetail,
    handleWithdrawAllProgressApprovals,
    handleWithdrawIndicator,
    hasCurrentUserPlan,
    hasCurrentUserPlanData,
    hasIndicatorReportIdentity,
    hasPagePlanApprovalPermission,
    hasPagePlanWorkflowData,
    hasReportContent,
    hydrateCurrentPlanWorkflowState,
    hydratingPlanDetail,
    indicatorRefreshTick,
    indicatorWorkflowCache,
    indicatorWorkflowLoadingMap,
    indicators,
    initOwnerDeptFilter,
    isAddingOrEditing,
    isApprovalStatus,
    isCurrentPlanReportInApproval,
    isCurrentPlanReportLocked,
    isCurrentUserReporter,
    isFunctionalDept,
    isIndicatorDataLoading,
    isIndicatorWorkflowLoading,
    isInitialLoading,
    isLoadingPlanDetails,
    isPagePlanPendingApproval,
    isPlanDistributed,
    isPlanDraft,
    isSavingReport,
    isSecondaryCollege,
    isStrategicDept,
    isTableScrolling,
    isUploadingReportFiles,
    latestPlanReportSummary,
    loadCollegePlanDetails,
    loadCurrentPlanReportSummary,
    loadCurrentPlanWorkflowDetail,
    loadIndicatorWorkflowSnapshot,
    missingSelfRatingCount,
    missingSelfRatingRows,
    newRow,
    normalizePreviewCandidateDisplayName,
    normalizedCurrentPlanReportStatus,
    normalizedCurrentPlanStatus,
    normalizedCurrentPlanWorkflowStatus,
    openBlobInNewTab,
    downloadDisplayAttachmentItem,
    openDisplayAttachmentItem,
    openLocalAttachmentFile,
    openRemoteAttachmentFile,
    orgStore,
    overallStatus,
    pagePlanWorkflowStatus,
    pagePlanWorkflowTasks,
    pendingApprovalCount,
    pendingPlanReportUiState,
    persistIndicatorDraft,
    planStore,
    planWarningMessage,
    pollCurrentPlanApprovalState,
    previewableAttachmentExtensions,
    primaryApprovalWorkflowEntityId,
    primaryApprovalWorkflowEntityType,
    readPersistedIndicatorDraft,
    readPlanReportUiState,
    refreshCurrentPlanDetails,
    refreshIndicatorListAfterMutation,
    refreshIndicatorWorkflowContext,
    refreshReportIndicatorSnapshot,
    reportAttachmentObjectUrls,
    reportDialogVisible,
    reportForm,
    currentReportMonthLabel,
    reportUploadFiles,
    resetFilters,
    resolveDialogAttachments,
    resolveExpectedApproverOrgIdForPage,
    resolveExpectedApproverRoleCodesForPage,
    resolveIndicatorAttachmentItems,
    resolveIndicatorType2,
    resolvePlanApprovalWorkflowCode,
    reportFillCollegeName,
    reportFillCycleId,
    reportFillCycleName,
    reportFillMonth,
    reportFillTemplateRowsByVariant,
    resolvePlanYear,
    restartPlanApprovalPolling,
    saveIndicatorEdit,
    saveNewRow,
    secondaryApprovalWorkflowEntityId,
    secondaryApprovalWorkflowEntityType,
    selectedCollegePlan,
    selectedDepartment,
    selectedIndicators,
    settleCurrentPlanReportState,
    shouldShowDetailLifecycleTag,
    shouldShowDetailResponsibleDept,
    shouldShowPlanWarning,
    shouldShowReportedProgress,
    showAssignmentDialog,
    showOwnerDeptDetail,
    showPlanBatchActions,
    showStrategicTaskColumn,
    parentIndicatorMap,
    resolveParentIndicator,
    showWithdrawAllButton,
    strategicStore,
    submitAllButtonDisabledReason,
    submitAllDisabledTitle,
    submitProgressReport,
    syncBackendReportedProgress,
    syncReportAttachmentUrls,
    tableRef,
    taskList,
    taskOptions,
    timeContext,
    triggerBlobDownload,
    unfilledIndicatorsCount,
    uploadReportAttachments,
    usePlanReportFlow,
    vFocus,
    withdrawTooltip,
    writePlanReportUiState
  }
}
