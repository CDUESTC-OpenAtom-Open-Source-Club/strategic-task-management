/**
 * 看板视角收口单测（2026-12-14 部门切换器视角数据源接入）。
 *
 * 锁住六条口径：
 * ① 战略部登录 + 切换器视角=其它学院 → college-levels / trend / delayed 只留本院行
 *   （简报 344 → 本院 54 的根修）；
 * ② 战略部登录 + 视角=职能部门 → 学院行集合=归口关联学院（findLinkedCollegeIds 同口径），
 *   滞后清单=本部门行 + 归口关联学院行；
 * ③ 战略部总览（视角=战略发展部/空）恒全量，现状保持；
 * ④ 非战略部登录恒 full（后端已按登录组织分流，前端不过滤——职能/学院直登口径不变）；
 * ⑤ 指标异动按 target_org_id 收口；取不到视角组织 ID 时宁空勿错；
 * ⑥ 学院视角「指标承接汇总」按归口部门聚合 indicator-levels 行（只算选中月、跳过空归口、
 *   无鉴定行不返回），与 appraisal-summary 学院分组口径对齐。
 */
import { describe, expect, it } from 'vitest'
import type {
  DashboardCollegeLevelStat,
  DashboardCollegeLevelsMonth,
  DashboardDelayedIndicatorItem,
  DashboardIndicatorLevelItem
} from '@/features/dashboard/api/dashboardApi'
import {
  collectLinkedColleges,
  dashboardViewScopeKey,
  filterCollegeLevelsForScope,
  filterCollegeTrendMonthsForScope,
  filterDelayedItemsForScope,
  filterMutationItemsForScope,
  resolveDashboardViewScope,
  summarizeCollegeIndicatorLevels
} from '../viewScope'

const strategicDeptName = '战略发展部'

const resolveOrgId = (deptName: string): number | null => {
  const table: Record<string, number> = {
    战略发展部: 35,
    商学院: 21,
    马克思主义学院: 22,
    党委办公室: 36,
    教务处: 37
  }
  return table[deptName] ?? null
}

const isCollegeName = (deptName: string): boolean => ['商学院', '马克思主义学院'].includes(deptName)

const collegeRow = (
  orgId: number,
  orgName: string,
  dispatched: number
): DashboardCollegeLevelStat => ({
  orgId,
  orgName,
  ahead: 1,
  normal: 2,
  delayed: 0,
  total: 3,
  dispatchedCount: dispatched,
  reported: true,
  monthState: 'APPROVED'
})

describe('resolveDashboardViewScope', () => {
  it('非战略部登录恒 full（职能/学院直登后端已分流，前端不过滤）', () => {
    expect(
      resolveDashboardViewScope({
        isStrategicLogin: false,
        viewingDept: '商学院',
        strategicDeptName,
        resolveOrgId,
        isCollegeName
      })
    ).toEqual({ kind: 'full' })
  })

  it('战略部登录 + 视角=战略发展部 → full（现状保持）', () => {
    expect(
      resolveDashboardViewScope({
        isStrategicLogin: true,
        viewingDept: strategicDeptName,
        strategicDeptName,
        resolveOrgId,
        isCollegeName
      })
    ).toEqual({ kind: 'full' })
  })

  it('战略部登录 + 视角为空 → full（默认总览）', () => {
    expect(
      resolveDashboardViewScope({
        isStrategicLogin: true,
        viewingDept: '',
        strategicDeptName,
        resolveOrgId,
        isCollegeName
      })
    ).toEqual({ kind: 'full' })
  })

  it('战略部登录 + 视角=学院 → college 视角（带组织 ID）', () => {
    const scope = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '商学院',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    expect(scope).toEqual({ kind: 'college', org: { id: 21, name: '商学院' } })
  })

  it('战略部登录 + 视角=职能部门 → functional 视角（初始无关联学院）', () => {
    const scope = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '教务处',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    expect(scope).toEqual({
      kind: 'functional',
      org: { id: 37, name: '教务处' },
      linkedColleges: []
    })
  })
})

describe('collectLinkedColleges', () => {
  const resolveCollegeOrgId = (name: string): number | null =>
    name === '商学院' ? 21 : name === '马克思主义学院' ? 22 : null
  const isCollegeName = (name: string): boolean => ['商学院', '马克思主义学院'].includes(name)

  const indicator = (overrides: Record<string, unknown>): Record<string, unknown> => ({
    id: 1,
    responsibleDept: '商学院',
    ownerDept: '战略发展部',
    parentIndicatorId: '101',
    year: 2026,
    ...overrides
  })

  it('归口=视角部门的学院线指标进集合（与任务来源分布同键）', () => {
    const linked = collectLinkedColleges({
      indicators: [
        indicator({ id: 1, parentIndicatorId: '101' }),
        indicator({ id: 2, parentIndicatorId: '102', responsibleDept: '马克思主义学院' })
      ],
      parentIndicatorMap: {
        '101': { targetOrgName: '教务处' },
        '102': { targetOrgName: '教务处' }
      },
      currentYear: 2026,
      realYear: 2026,
      ownerDeptName: '教务处',
      isCollegeName,
      resolveCollegeOrgId
    })
    expect(linked).toEqual([
      { id: 21, name: '商学院' },
      { id: 22, name: '马克思主义学院' }
    ])
  })

  it('非当年指标与归口不符的指标不进集合', () => {
    const linked = collectLinkedColleges({
      indicators: [
        indicator({ id: 1, year: 2025 }),
        indicator({ id: 2, parentIndicatorId: '103' })
      ],
      parentIndicatorMap: {
        '103': { targetOrgName: '党委办公室' }
      },
      currentYear: 2026,
      realYear: 2026,
      ownerDeptName: '教务处',
      isCollegeName,
      resolveCollegeOrgId
    })
    expect(linked).toEqual([])
  })

  it('本部门自有指标（responsibleDept=职能部门/战略部）不进集合（2026-12-14 真机验证修正）', () => {
    // 本地实测：科技处自有指标 id=22（owner=科技处、responsibleDept=战略发展部）
    // 不构成归口关联学院——否则滞后清单会混入战略发展部/其它职能部门的行
    const linked = collectLinkedColleges({
      indicators: [
        indicator({
          id: 22,
          ownerDept: '科技处',
          parentIndicatorId: null,
          responsibleDept: '战略发展部'
        }),
        indicator({
          id: 29,
          ownerDept: '科技处',
          parentIndicatorId: null,
          responsibleDept: '商学院'
        })
      ],
      parentIndicatorMap: {},
      currentYear: 2026,
      realYear: 2026,
      ownerDeptName: '科技处',
      isCollegeName,
      resolveCollegeOrgId
    })
    expect(linked).toEqual([{ id: 21, name: '商学院' }])
  })
})

describe('filterCollegeLevelsForScope', () => {
  const rows = [
    collegeRow(21, '商学院', 54),
    collegeRow(22, '马克思主义学院', 51),
    collegeRow(36, '党委办公室', 8)
  ]

  it('full 视角原样返回（引用不变）', () => {
    expect(filterCollegeLevelsForScope(rows, { kind: 'full' })).toBe(rows)
  })

  it('学院视角只留本院行（id 匹配优先）', () => {
    const scope = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '商学院',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    expect(filterCollegeLevelsForScope(rows, scope)).toEqual([rows[0]])
  })

  it('职能部门视角只留归口关联学院行', () => {
    const scope: ReturnType<typeof resolveDashboardViewScope> = {
      kind: 'functional',
      org: { id: 37, name: '教务处' },
      linkedColleges: [
        { id: 21, name: '商学院' },
        { id: 22, name: '马克思主义学院' }
      ]
    }
    expect(filterCollegeLevelsForScope(rows, scope as never)).toEqual([rows[0], rows[1]])
  })
})

describe('filterCollegeTrendMonthsForScope', () => {
  it('逐月过滤学院行、月份全量保留', () => {
    const months: DashboardCollegeLevelsMonth[] = [
      { month: 1, colleges: [collegeRow(21, '商学院', 54), collegeRow(22, '马克思主义学院', 51)] },
      { month: 2, colleges: [collegeRow(22, '马克思主义学院', 51)] }
    ]
    const scope = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '商学院',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    const filtered = filterCollegeTrendMonthsForScope(months, scope)
    expect(filtered.map(month => month.month)).toEqual([1, 2])
    expect(filtered[0]?.colleges).toEqual([months[0]?.colleges[0]])
    expect(filtered[1]?.colleges).toEqual([])
  })
})

describe('filterDelayedItemsForScope', () => {
  const items: DashboardDelayedIndicatorItem[] = [
    {
      indicatorId: 11,
      indicatorName: '滞后A',
      orgId: 21,
      orgName: '商学院',
      ownerOrgName: '教务处',
      selfRating: 'DELAYED',
      appraisalLevel: 'DELAYED'
    },
    {
      indicatorId: 12,
      indicatorName: '滞后B',
      orgId: 37,
      orgName: '教务处',
      ownerOrgName: null,
      selfRating: 'DELAYED',
      appraisalLevel: null
    },
    {
      indicatorId: 13,
      indicatorName: '滞后C',
      orgId: 36,
      orgName: '党委办公室',
      ownerOrgName: null,
      selfRating: 'DELAYED',
      appraisalLevel: 'DELAYED'
    }
  ]

  it('学院视角只留责任单位=本院的行', () => {
    const scope = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '商学院',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    expect(filterDelayedItemsForScope(items, scope)).toEqual([items[0]])
  })

  it('职能部门视角留本部门行 + 归口关联学院行', () => {
    const scope: ReturnType<typeof resolveDashboardViewScope> = {
      kind: 'functional',
      org: { id: 37, name: '教务处' },
      linkedColleges: [{ id: 21, name: '商学院' }]
    }
    expect(filterDelayedItemsForScope(items, scope as never)).toEqual([items[0], items[1]])
  })
})

describe('filterMutationItemsForScope', () => {
  const items = [
    { id: 1, target_org_id: 21 },
    { id: 2, target_org_id: 37 },
    { id: 3, target_org_id: 36 }
  ]

  it('学院视角按 target_org_id 收口', () => {
    const scope = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '商学院',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    expect(filterMutationItemsForScope(items, scope)).toEqual([{ id: 1, target_org_id: 21 }])
  })

  it('取不到视角组织 ID 时宁空勿错', () => {
    const scope = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '未知部门',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    expect(filterMutationItemsForScope(items, scope)).toEqual([])
  })
})

describe('summarizeCollegeIndicatorLevels', () => {
  const row = (overrides: Partial<DashboardIndicatorLevelItem>): DashboardIndicatorLevelItem => ({
    indicatorId: 1,
    indicatorName: null,
    month: 11,
    selfRating: null,
    appraisalLevel: null,
    level: 'NORMAL',
    ...overrides
  })

  it('按归口部门聚合选中月份的三档计数，空归口与其它月份跳过', () => {
    const summary = summarizeCollegeIndicatorLevels(
      [
        row({ indicatorId: 1, month: 11, functionalOrgName: '教务处', level: 'AHEAD' }),
        row({ indicatorId: 2, month: 11, functionalOrgName: '教务处', level: 'NORMAL' }),
        row({ indicatorId: 3, month: 11, functionalOrgName: '党委办公室', level: 'DELAYED' }),
        row({ indicatorId: 4, month: 10, functionalOrgName: '教务处', level: 'AHEAD' }),
        row({ indicatorId: 5, month: 11, functionalOrgName: '', level: 'AHEAD' })
      ],
      11
    )
    expect(summary).toEqual([
      { orgId: null, orgName: '党委办公室', ahead: 0, normal: 0, delayed: 1, total: 1 },
      { orgId: null, orgName: '教务处', ahead: 1, normal: 1, delayed: 0, total: 2 }
    ])
  })

  it('当月无鉴定内容的归口部门不返回（与 appraisal-summary 部门行口径一致）', () => {
    const summary = summarizeCollegeIndicatorLevels(
      [row({ indicatorId: 1, month: 11, functionalOrgName: '教务处', level: null })],
      11
    )
    expect(summary).toEqual([])
  })
})

describe('dashboardViewScopeKey', () => {
  it('视角变化才换键；关联学院水合不换键', () => {
    const college = resolveDashboardViewScope({
      isStrategicLogin: true,
      viewingDept: '商学院',
      strategicDeptName,
      resolveOrgId,
      isCollegeName
    })
    const functionalA: ReturnType<typeof resolveDashboardViewScope> = {
      kind: 'functional',
      org: { id: 37, name: '教务处' },
      linkedColleges: []
    }
    const functionalB: ReturnType<typeof resolveDashboardViewScope> = {
      kind: 'functional',
      org: { id: 37, name: '教务处' },
      linkedColleges: [{ id: 21, name: '商学院' }]
    }
    expect(dashboardViewScopeKey(functionalA)).toBe(dashboardViewScopeKey(functionalB))
    expect(dashboardViewScopeKey(college)).not.toBe(dashboardViewScopeKey(functionalA))
    expect(dashboardViewScopeKey({ kind: 'full' })).toBe('full')
  })
})
