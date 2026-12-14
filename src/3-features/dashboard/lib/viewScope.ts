/**
 * 看板视角收口（2026-12-14 部门切换器视角数据源接入）。
 *
 * 缺陷：战略部账号（zlb_admin）通过部门切换器切到「商学院」视角后，看板数据源
 * （任务完成简报 / 学院指标完成情况 / 分院排名 / 滞后清单 / 指标承接汇总 / 指标异动）
 * 仍按登录账号向 后端请求——后端 DashboardScopeResolver 只认登录组织（战略部/admin →
 * 全量），于是学院视角看到的是全校 344 项，而商学院填报人直登是 54 项。
 *
 * 修法（纯前端收口，后端零改动）：战略部登录 + 切换器视角落在其它部门时，
 * 前端把各数据源按视角部门过滤到「该部门账号直登会看到的口径」。后端各端点
 * 对学院/职能角色的分流语义（DashboardSummaryController 2026-11-27 角色分流）即本模块
 * 的复刻目标：
 * - college-levels / college-levels-trend：学院视角只保留本院行；职能部门视角只保留
 *   「本部门有下发关联」的学院（plan.functional_org_id=本部门，即归口=本部门的学院线）；
 * - delayed-indicators：学院视角只保留责任单位=本院的行；职能部门视角保留本部门行 +
 *   归口关联学院的学院线行（orgId 语义=责任单位=指标 target 组织）；
 * - appraisal-summary：学院视角的 departments=本院各归口部门分组——全量响应无法重组
 *   该分组（全量 departments 是部门自身口径），改由 indicator-levels(orgId=本院)
 *   按归口部门聚合（该接口支持 orgId 且战略部可查任意组织）；
 * - 指标异动（indicators/mutations/in-progress）：按行 target_org_id（指标责任单位）收口。
 *
 * 两种既有模式零变化：
 * - 战略部总览（视角 = 战略发展部）：恒全量（现状保持）；
 * - 职能部门 / 学院账号直登：后端已按登录组织分流，前端不再过滤（口径不变）。
 */
import type {
  DashboardCollegeLevelStat,
  DashboardCollegeLevelsMonth,
  DashboardDelayedIndicatorItem,
  DashboardIndicatorLevelItem
} from '@/features/dashboard/api/dashboardApi'
import {
  resolveTaskSourceDept,
  type ParentIndicatorCore
} from '@/features/indicator/model/parentIndicatorCore'
import { resolveIndicatorYear } from '@/shared/lib/utils/indicatorYear'

/** 参与视角匹配的组织引用（orgStore 的 id 是 string，归一成 number | null） */
export interface DashboardOrgRef {
  /** 组织 ID（orgStore 查不到时为 null，仅按名称匹配） */
  id: number | null
  /** 组织名称（orgStore 原始名） */
  name: string
}

/**
 * 看板数据视角。
 *
 * - full：战略部总览（视角=战略发展部）或非战略部登录（后端已按登录组织分流）；
 * - college：战略部登录 + 视角=某学院 → 数据收口到本院；
 * - functional：战略部登录 + 视角=某职能部门 → 数据收口到本部门 + 归口关联学院。
 */
export type DashboardViewScope =
  | { kind: 'full' }
  | { kind: 'college'; org: DashboardOrgRef }
  | { kind: 'functional'; org: DashboardOrgRef; linkedColleges: DashboardOrgRef[] }

export interface ResolveDashboardViewScopeParams {
  /** 登录身份是否战略部（组织维度归一口径，resolveEffectiveLoginRole） */
  isStrategicLogin: boolean
  /** 切换器当前视角部门（useDashboardView 的 viewingDept prop）；空串=默认总览 */
  viewingDept: string
  /** 战略发展部名称（orgStore.getStrategicDeptName()） */
  strategicDeptName: string
  /** 部门名 → 组织 ID（orgStore 的 departments，id 为 string） */
  resolveOrgId: (deptName: string) => number | null
  /** 部门名是否为二级学院（orgStore.colleges 名单） */
  isCollegeName: (deptName: string) => boolean
}

/** 单个组织 id 的归一解析（非正数/NaN → null） */
const normalizeOrgId = (raw: unknown): number | null => {
  const id = Number(raw)
  return Number.isFinite(id) && id > 0 ? id : null
}

/**
 * 解析看板数据视角（纯函数）。
 *
 * 非战略部登录恒 full——职能部门/学院账号由后端按登录组织分流，前端不再过滤
 * （2026-12-14 边界定案：他们的看板口径不变）。战略部登录视角=战略发展部或空值
 * 同样 full（现状保持）。
 */
export function resolveDashboardViewScope(
  params: ResolveDashboardViewScopeParams
): DashboardViewScope {
  if (!params.isStrategicLogin) {
    return { kind: 'full' }
  }
  const dept = String(params.viewingDept ?? '').trim()
  const strategic = String(params.strategicDeptName ?? '').trim()
  if (!dept || !strategic || dept === strategic) {
    return { kind: 'full' }
  }
  const org: DashboardOrgRef = { id: params.resolveOrgId(dept), name: dept }
  if (params.isCollegeName(dept)) {
    return { kind: 'college', org }
  }
  return { kind: 'functional', org, linkedColleges: [] }
}

/**
 * 收集职能部门视角的「归口关联学院」集合（对应后端 findLinkedCollegeIds）：
 * 学院线指标（responsibleDept 为学院）的归口部门（resolveTaskSourceDept，与
 * 「任务来源分布」饼图同键）== 视角部门时，该学院与本部门有下发关联。
 * 只收学院行——本部门自有指标（responsibleDept=职能部门/战略部）不进集合
 * （后端 SQL 只查学院组织的线，2026-12-14 真机验证修正）。
 *
 * @param indicators 当年指标全集（战略部登录为全量；年份过滤在函数内完成）
 */
export function collectLinkedColleges(params: {
  indicators: ReadonlyArray<Record<string, unknown>>
  parentIndicatorMap: Record<string, ParentIndicatorCore | undefined>
  currentYear: number
  realYear: number
  ownerDeptName: string
  /** 部门名是否为二级学院（orgStore.colleges 名单） */
  isCollegeName: (deptName: string) => boolean
  /** 学院名 → 组织 ID（orgStore.colleges） */
  resolveCollegeOrgId: (collegeName: string) => number | null
}): DashboardOrgRef[] {
  const owner = String(params.ownerDeptName ?? '').trim()
  if (!owner) {
    return []
  }
  const byName = new Map<string, DashboardOrgRef>()
  params.indicators.forEach(indicator => {
    const row = indicator as {
      responsibleDept?: unknown
      ownerDept?: string | null
      parentIndicatorId?: string | number | null
      year?: number | string | null
    }
    // 与 resolveIndicatorYear 同语义（行宽松承载，year 仅认 number 形态）
    const year = resolveIndicatorYear(
      { year: typeof row.year === 'number' ? row.year : null },
      params.realYear
    )
    if (year !== params.currentYear) {
      return
    }
    const source = String(
      resolveTaskSourceDept(
        { ownerDept: row.ownerDept, parentIndicatorId: row.parentIndicatorId },
        params.parentIndicatorMap
      ) ?? ''
    ).trim()
    if (source !== owner) {
      return
    }
    const rawDept = row.responsibleDept
    const deptValues: string[] = Array.isArray(rawDept)
      ? rawDept.map(item => String(item ?? '').trim())
      : [String(rawDept ?? '').trim()]
    deptValues.forEach(dept => {
      // 只收学院行：本部门自有指标 / 战略部行不构成「归口关联学院」
      if (!dept || byName.has(dept) || !params.isCollegeName(dept)) {
        return
      }
      byName.set(dept, { id: params.resolveCollegeOrgId(dept), name: dept })
    })
  })
  return Array.from(byName.values())
}

/** 行级数据与单个组织的匹配（id 优先，名称兜底——组织改名/别名场景） */
const matchesOrgRow = (org: DashboardOrgRef, row: { orgId: number; orgName: string }): boolean => {
  if (org.id !== null && Number(row.orgId) === org.id) {
    return true
  }
  return String(row.orgName ?? '').trim() === org.name
}

/** 职能部门视角：行命中本部门或任一归口关联学院 */
const matchesFunctionalRow = (
  scope: Extract<DashboardViewScope, { kind: 'functional' }>,
  row: { orgId: number; orgName: string }
): boolean => {
  if (matchesOrgRow(scope.org, row)) {
    return true
  }
  return scope.linkedColleges.some(linked => matchesOrgRow(linked, row))
}

/**
 * 学院等级行按视角收口（college-levels）。
 * 学院视角 → 本院行；职能部门视角 → 归口关联学院行；全量原样。
 */
export function filterCollegeLevelsForScope(
  colleges: DashboardCollegeLevelStat[],
  scope: DashboardViewScope
): DashboardCollegeLevelStat[] {
  if (scope.kind === 'full') {
    return colleges
  }
  if (scope.kind === 'college') {
    return colleges.filter(row => matchesOrgRow(scope.org, row))
  }
  return colleges.filter(row => matchesFunctionalRow(scope, row))
}

/**
 * 学院等级月度趋势按视角收口（college-levels-trend）：逐月过滤学院行，月份全量保留
 * （与后端职能部门/学院视角行为一致：月份固定 1-12，学院集合收口）。
 */
export function filterCollegeTrendMonthsForScope(
  months: DashboardCollegeLevelsMonth[],
  scope: DashboardViewScope
): DashboardCollegeLevelsMonth[] {
  if (scope.kind === 'full') {
    return months
  }
  return months.map(month => ({
    ...month,
    colleges: filterCollegeLevelsForScope(month.colleges, scope)
  }))
}

/**
 * 滞后清单按视角收口（delayed-indicators，行 orgId 语义=责任单位）。
 * 学院视角 → 责任单位=本院；职能部门视角 → 本部门 + 归口关联学院行；全量原样。
 */
export function filterDelayedItemsForScope(
  items: DashboardDelayedIndicatorItem[],
  scope: DashboardViewScope
): DashboardDelayedIndicatorItem[] {
  if (scope.kind === 'full') {
    return items
  }
  if (scope.kind === 'college') {
    return items.filter(item => matchesOrgRow(scope.org, item))
  }
  return items.filter(item => matchesFunctionalRow(scope, item))
}

/**
 * 指标异动清单按视角收口（indicators/mutations/in-progress，行 target_org_id=指标责任单位）。
 * 学院/职能部门视角 → 责任单位=视角组织；全量原样。该接口对任何登录角色都不分流
 * （后端无 scope），职能部门/学院直登的现状（全量）不在本次收口范围——只有战略部
 * 切换器视角走本过滤。
 */
export function filterMutationItemsForScope<T extends { target_org_id: number }>(
  items: T[],
  scope: DashboardViewScope
): T[] {
  if (scope.kind === 'full') {
    return items
  }
  const orgId = scope.org.id
  if (orgId === null) {
    // 取不到视角组织 ID 时不猜：宁空勿错（与「收口到本院/本部门」的语义一致）
    return []
  }
  return items.filter(item => Number(item.target_org_id) === orgId)
}

/** 学院视角「指标承接汇总」行（按归口部门聚合） */
export interface CollegeIndicatorSummaryRow {
  /** 归口部门组织 ID（indicator-levels 行只带名称，聚合行 id 为 null） */
  orgId: number | null
  orgName: string
  ahead: number
  normal: number
  delayed: number
  /** 三档合计（与 appraisal-summary 部门行 total 同口径） */
  total: number
}

/**
 * 学院视角的「指标承接汇总」聚合：indicator-levels(orgId=本院) 行按归口部门
 * （functionalOrgName）分组，只统计选中月份（与 appraisal-summary 月度快照同口径——
 * 该接口只返回 APPROVED 月报行，等级 COALESCE(appraisal_level, self_rating) 已算好）。
 * 归口部门为空的行跳过（与后端「functionalOrgId 为空的学院行跳过」一致）；
 * 结果按部门名排序（与 appraisal-summary 部门行排序一致）。
 *
 * 局限（如实标注）：appraisal-summary 学院视角的 departments 还会返回审批中
 * （IN_REVIEW）的归口部门行（三档全 0），indicator-levels 只回 APPROVED 行——
 * 审批中的归口部门在承接汇总里不出现（而不是显示「暂无鉴定数据」行）。
 */
export function summarizeCollegeIndicatorLevels(
  items: DashboardIndicatorLevelItem[],
  month: number
): CollegeIndicatorSummaryRow[] {
  const byOrgName = new Map<string, CollegeIndicatorSummaryRow>()
  items.forEach(item => {
    if (Number(item.month) !== month) {
      return
    }
    const orgName = String(item.functionalOrgName ?? '').trim()
    if (!orgName) {
      return
    }
    const row = byOrgName.get(orgName) ?? {
      orgId: null,
      orgName,
      ahead: 0,
      normal: 0,
      delayed: 0,
      total: 0
    }
    if (item.level === 'AHEAD') {
      row.ahead += 1
    } else if (item.level === 'DELAYED') {
      row.delayed += 1
    } else if (item.level === 'NORMAL') {
      row.normal += 1
    }
    row.total = row.ahead + row.normal + row.delayed
    byOrgName.set(orgName, row)
  })
  // 与 appraisal-summary 部门行口径一致：APPROVED 月份无任何已鉴定指标的归口部门不返回
  return Array.from(byOrgName.values())
    .filter(row => row.total > 0)
    .sort((a, b) => a.orgName.localeCompare(b.orgName, 'zh-Hans-CN'))
}

/** 视角签名（watch 触发判定用：kind + 组织 ID/名称；不含关联学院的水合时序） */
export const dashboardViewScopeKey = (scope: DashboardViewScope): string => {
  if (scope.kind === 'full') {
    return 'full'
  }
  const orgKey = scope.org.id !== null ? `id:${scope.org.id}` : `name:${scope.org.name}`
  return `${scope.kind}@${orgKey}`
}
