/**
 * 指标行「任务类别」（发展性/基础性）解析核心（2026-12-14 辅助路径收口抽出）。
 *
 * 缺陷：/distribution 的「基础性」判定（resolveIndicatorTaskType）此前只读行 type2 →
 * 父级 type2。但后端库表已移除 indicators.type2 列（2026-11-18 学院页签权重合计
 * 修复时的实测结论），/indicators 列表行的 type2 多为空或缺省『基础指标』——
 * 行级任务类别真实来源是后端逐行富化的 taskType（sys_task.task_type，BASIC/
 * DEVELOPMENT）与当前计划的 sys_task 任务类型映射。仍只读 type2 的行被误判成
 * 「非基础性」，基础性权重合计漏计（另一测试方实测：切换器视角下权重合计 500/100
 * 的构成里含误判行）。
 *
 * 解析优先级（与计划快照映射 currentDepartmentPlanIndicators 的既有顺序一致）：
 * ① 行级 taskType → ② 任务类型映射表命中值 → ③ 行 type2 → ④ 父级 type2 兜底。
 *
 * ①② 为后端任务表来源（BASIC/DEVELOPMENT），归一化为中文类别词；
 * ③④ 保持原样返回（历史口径逐字不变——type2 上的『基础指标』等存量值不在此处
 * 做别名映射，避免职能部门登录权重口径漂移）。
 */

/** 英文任务类型 → 中文类别（与 useIndicatorDistributeView.normalizeTaskTypeToCategory 同词表） */
export function normalizeTaskTypeToCategory(value: unknown): '发展性' | '基础性' | '' {
  const normalized = String(value || '')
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

/** 任务表来源（行级 taskType / 映射表命中值）：英文归一化为中文，中文原样，其余为空 */
const normalizeTaskTypeSource = (value: unknown): string => {
  const category = normalizeTaskTypeToCategory(value)
  if (category) {
    return category
  }
  const text = String(value ?? '').trim()
  return text === '发展性' || text === '基础性' ? text : ''
}

/** type2 来源：保持原样（trim），与既有 resolveIndicatorTaskType 行为逐字一致 */
const normalizeType2Source = (value: unknown): string => String(value ?? '').trim()

/**
 * 行任务类别解析核心（纯函数）。
 * 依优先级取第一个非空来源；全空返回 ''（调用方按「非基础性」处理，与原行为一致）。
 */
export function resolveIndicatorTaskTypeCore(params: {
  /** ① 行级 taskType（后端随 /indicators 列表逐行富化的运行时字段） */
  rowTaskType?: unknown
  /** ② 当前计划 sys_task 任务类型映射表按行 taskId 命中的值 */
  mappedTaskType?: unknown
  /** ③ 行 type2 */
  rowType2?: unknown
  /** ④ 父级核心指标 type2 兜底 */
  parentType2?: unknown
}): string {
  return (
    normalizeTaskTypeSource(params.rowTaskType) ||
    normalizeTaskTypeSource(params.mappedTaskType) ||
    normalizeType2Source(params.rowType2) ||
    normalizeType2Source(params.parentType2)
  )
}
