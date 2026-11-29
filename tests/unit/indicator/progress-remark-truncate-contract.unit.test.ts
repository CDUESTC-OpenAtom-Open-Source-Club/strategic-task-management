/**
 * 「进度说明」列与名称列 100 字截断契约锁定（2026-11-28 用户拍板）。
 *
 * 口径：表格单元格内最多显示 100 字，超长截断加省略号；悬浮气泡展示全文，
 * 悬浮启用阈值与截断阈值统一为 PROGRESS_REMARK_MAX_LENGTH（=100）。
 * 详情弹窗、审批抽屉说明卡、上报记录弹窗、Excel 导出等全量展示位不受影响。
 * 2026-11-28 第二批：战略任务名/核心指标名/子指标名三类名称列与进度说明列同口径。
 *
 * 三大视图（战略任务管理 / 指标填报 / 指标下发）挂载成本高且仓库无挂载先例，
 * 本测试沿用 appraisal-inline-select-no-popup 的 grep 契约模式：直接断言
 * 4 处进度说明列 + 7 处名称列的源码写法，锁定阈值不再回落到旧的 50。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const projectRoot = join(__dirname, '..', '..', '..')
const srcRoot = join(projectRoot, 'src')

const readSource = (relativePath: string) => readFileSync(join(srcRoot, relativePath), 'utf8')

const strategicTaskView = () => readSource('3-features/task/ui/StrategicTaskView.vue')
const indicatorListView = () => readSource('3-features/indicator/ui/IndicatorListView.vue')
const indicatorDistributeView = () =>
  readSource('3-features/indicator/ui/IndicatorDistributeView.vue')

describe('进度说明 100 字截断契约（2026-11-28 用户拍板）', () => {
  it('常量定义为 100 且放在 formatters 的 truncateText 旁', () => {
    const formatters = readSource('5-shared/lib/utils/formatters.ts')
    expect(formatters).toContain('export const PROGRESS_REMARK_MAX_LENGTH = 100')
  })

  it('战略任务管理页两个 tab 的进度说明列均用统一阈值截断+悬浮', () => {
    const source = strategicTaskView()
    // 两个 tab 同款列：截断与悬浮阈值都用常量，不再出现旧的 50。
    // popper-class 总数 = 进度说明 2 处 + 名称列 3 处（见下方名称列契约的清点口径）
    expect(source).not.toContain("(row.pendingRemark || '').length <= 50")
    expect(source.split('popper-class="pending-remark-tooltip"').length - 1).toBe(5)
    expect(source).toContain(
      ':disabled="(row.pendingRemark || \'\').length <= PROGRESS_REMARK_MAX_LENGTH"'
    )
    expect(source).toContain("truncateText(row.pendingRemark || '', PROGRESS_REMARK_MAX_LENGTH)")
  })

  it('填报页进度说明列用统一阈值截断+悬浮（保留 pending-remark-text）', () => {
    const source = indicatorListView()
    expect(source).not.toContain("(row.pendingRemark || '').length <= 50")
    expect(source).toContain(
      ':disabled="(row.pendingRemark || \'\').length <= PROGRESS_REMARK_MAX_LENGTH"'
    )
    expect(source).toContain("truncateText(row.pendingRemark || '', PROGRESS_REMARK_MAX_LENGTH)")
    expect(source).toContain('class="pending-remark-text"')
    expect(source).toContain('popper-class="pending-remark-tooltip"')
  })

  it('下发页子行进度说明列用统一阈值截断+悬浮（父行「-」不动）', () => {
    const source = indicatorDistributeView()
    expect(source).not.toContain("(row.child?.pendingRemark || '').length <= 50")
    expect(source).toContain(
      ':disabled="\n                          (row.child?.pendingRemark || \'\').length <= PROGRESS_REMARK_MAX_LENGTH\n                        "'
    )
    expect(source).toContain(
      "truncateText(row.child?.pendingRemark || '', PROGRESS_REMARK_MAX_LENGTH)"
    )
    expect(source).toContain('popper-class="pending-remark-tooltip"')
  })

  it('气泡限宽样式 pending-remark-tooltip 已定义（max-width 480px）', () => {
    const expected = '.pending-remark-tooltip'
    expect(strategicTaskView()).toContain(expected)
    expect(indicatorListView()).toContain(expected)
    expect(readSource('3-features/indicator/ui/IndicatorDistributeView.global.css')).toContain(
      'max-width: 480px'
    )
  })
})

/**
 * 名称列 100 字截断契约（2026-11-28 用户拍板：战略任务/核心指标/子指标名称列与进度说明列同口径）。
 *
 * 清点口径（改造时逐一实测，7 处名称列展示文本全部落刀）：
 * - StrategicTaskView.vue：职能部门 tab「战略任务」(taskContent) +「核心指标」(name)
 *   + 二级学院 tab「子指标名称」(name) = 3 处；名称气泡与既有任务属性/指标类型 tooltip、
 *   FullTextPanel 右侧全文面板共存，故名称气泡 placement 用 bottom（上方已被属性 tooltip 占用）。
 * - IndicatorListView.vue：「战略任务」+「核心指标/子指标名称」（学院视角动态列名）= 2 处。
 * - IndicatorDistributeView.vue：「子指标名称」列 child 行 + new-child 行展示态 = 2 处
 *   （父行 indicator-only 是「暂无子指标」占位、无名称文本可截，且模型已不再生成该类型行）。
 * 名称列编辑分支（el-input 双击行内编辑）、保存中分支、el-tag 孤儿标记、异动徽章均不在截断范围。
 */
describe('名称列 100 字截断契约（2026-11-28 用户拍板：与进度说明列同口径）', () => {
  // prettier 会对模板插值折行，统一压平空白后再比对
  const normalized = (source: string) => source.replace(/\s+/g, ' ')

  it('战略任务管理页 3 处名称列均截断+悬浮（气泡总数 5 = 进度说明 2 + 名称列 3）', () => {
    const source = strategicTaskView()
    expect(source.split('popper-class="pending-remark-tooltip"').length - 1).toBe(5)
    // 「核心指标」+「子指标名称」两列同款写法：:disabled 阈值 + 展示文本截断，各 2 处
    expect(source.split("(row.name || '').length <= PROGRESS_REMARK_MAX_LENGTH").length - 1).toBe(2)
    expect(
      source.split("truncateText(row.name || '', PROGRESS_REMARK_MAX_LENGTH)").length - 1
    ).toBe(2)
    // 「战略任务」列 1 处（prettier 折行，压平空白比对）
    const flat = normalized(source)
    expect(flat).toContain("(row.taskContent || '').length <= PROGRESS_REMARK_MAX_LENGTH")
    expect(flat).toContain(
      "truncateText( row.taskContent || '未关联任务', PROGRESS_REMARK_MAX_LENGTH )"
    )
    // 编辑分支不受影响：双击编辑的 el-input / 保存中分支保持原判
    expect(source.split("editingIndicatorField === 'taskContent'").length - 1).toBe(1)
    expect(source.split("editingIndicatorField === 'name'").length - 1).toBe(2)
  })

  it('填报页 2 处名称列均截断+悬浮（气泡总数 3 = 进度说明 1 + 名称列 2）', () => {
    const source = indicatorListView()
    expect(source.split('popper-class="pending-remark-tooltip"').length - 1).toBe(3)
    expect(source).toContain("(row.name || '').length <= PROGRESS_REMARK_MAX_LENGTH")
    expect(source).toContain("(row.taskContent || '').length <= PROGRESS_REMARK_MAX_LENGTH")
    expect(source).toContain("truncateText(row.name || '', PROGRESS_REMARK_MAX_LENGTH)")
    const flat = normalized(source)
    expect(flat).toContain(
      "truncateText( row.taskContent || '未关联任务', PROGRESS_REMARK_MAX_LENGTH )"
    )
    // 填报页名称列只读（2026-10-24 定案），不得出现名称字段的行内编辑分支
    expect(source).not.toContain("editingIndicatorField === 'name'")
    expect(source).not.toContain("editingIndicatorField === 'taskContent'")
  })

  it('下发页 2 处子指标名称行均截断+悬浮（child 行 + new-child 行，气泡总数 3）', () => {
    const source = indicatorDistributeView()
    // 进度说明 child 行 1 + 子指标名称 child 行 1 + new-child 行 1
    expect(source.split('popper-class="pending-remark-tooltip"').length - 1).toBe(3)
    expect(source).toContain("(row.child?.name || '').length <= PROGRESS_REMARK_MAX_LENGTH")
    expect(source).toContain("(row.child.name || '').length <= PROGRESS_REMARK_MAX_LENGTH")
    const flat = normalized(source)
    expect(flat).toContain(
      "truncateText( row.child?.name || '未命名', PROGRESS_REMARK_MAX_LENGTH )"
    )
    expect(flat).toContain(
      "truncateText( row.child.name || '点击输入名称', PROGRESS_REMARK_MAX_LENGTH )"
    )
    // 编辑分支不受影响：子指标名双击行内编辑保留
    expect(source.split("editingChildField === 'name'").length - 1).toBe(1)
  })
})
