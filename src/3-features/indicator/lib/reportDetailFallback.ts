/**
 * 上报明细「历史轮次回退」选轮核心（2026-12-14 辅助路径收口抽出，纯函数）。
 *
 * 缺陷：/distribution 学院视图的三列（自评进度/进度说明/上报资料）只覆盖
 * 「当轮」plan_report 的 indicatorDetails——学院当轮未填报时整列「—」（另一测试方
 * 实测）。用户明确口径：视图层用「有明细数据的最近轮次」兜底——当轮未填报的指标行
 * 显示最近历史轮次的进度说明/自评，不显示整列「—」（例：指标当轮 report 无明细、
 * 历史某轮 APPROVED 有明细 → 显示历史明细）。
 *
 * 选轮口径：
 * - 只取该上报组织（reportOrgId 精确等值）且未软删的报告；
 * - 排除 DRAFT（未提交草稿内容不外泄，2026-10-27 用户定案同款）与当轮报告本体
 *   （excludeReportIds——当轮明细已由主覆盖层处理，缺口才轮到历史兜底）；
 * - 轮次排序用「提交时间」（submittedAt，缺省 createdAt）降序——与
 *   resolveReportRoundTimestamp 同口径（updatedAt 是"任何修改"语义，不作轮次依据）；
 * - 逐指标取「有该指标明细的最近一轮」：先到的轮次（更新）占位，后到（更旧）不覆盖。
 */
export interface HistoricalReportLike {
  id?: unknown
  reportOrgId?: unknown
  reportMonth?: unknown
  status?: unknown
  isDeleted?: unknown
  submittedAt?: unknown
  createdAt?: unknown
  indicatorDetails?: Array<Record<string, unknown>> | null
}

/** 轮次时间戳（提交时间优先，创建时间兜底）——与 planApi.resolveReportRoundTimestamp 同口径 */
const resolveRoundTimestamp = (report: HistoricalReportLike): number =>
  new Date(String(report.submittedAt || report.createdAt || '') || 0).getTime() || 0

const isDraftStatus = (report: HistoricalReportLike): boolean =>
  String(report.status || '')
    .trim()
    .toUpperCase() === 'DRAFT'

export function pickLatestHistoricalReportDetails(params: {
  reports: ReadonlyArray<HistoricalReportLike>
  reportOrgId: number | string
  /** 当轮报告 id（当轮明细已由主覆盖层处理，不参与历史兜底） */
  excludeReportIds?: ReadonlyArray<unknown>
}): Map<string, Record<string, unknown>> {
  const result = new Map<string, Record<string, unknown>>()
  const targetOrgId = Number(params.reportOrgId)
  if (!Number.isFinite(targetOrgId)) {
    return result
  }

  const excludedIds = new Set(
    (params.excludeReportIds ?? []).map(id => String(id ?? '')).filter(Boolean)
  )

  const historicalRounds = params.reports
    .filter(report => {
      if (Number(report.reportOrgId) !== targetOrgId) {
        return false
      }
      if (report.isDeleted === true) {
        return false
      }
      if (isDraftStatus(report)) {
        return false
      }
      return !excludedIds.has(String(report.id ?? ''))
    })
    .sort((a, b) => resolveRoundTimestamp(b) - resolveRoundTimestamp(a))

  historicalRounds.forEach(report => {
    const details = Array.isArray(report.indicatorDetails) ? report.indicatorDetails : []
    details.forEach(detail => {
      if (!detail || typeof detail !== 'object') {
        return
      }
      const indicatorId = detail.indicatorId
      if (indicatorId === undefined || indicatorId === null) {
        return
      }
      const key = String(indicatorId)
      if (!result.has(key)) {
        result.set(key, detail)
      }
    })
  })

  return result
}
