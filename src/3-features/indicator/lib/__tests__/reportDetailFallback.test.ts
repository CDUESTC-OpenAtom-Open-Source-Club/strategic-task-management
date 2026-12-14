/**
 * 上报明细「历史轮次回退」选轮核心单测（2026-12-14 明细历史回退修复）。
 *
 * 缺陷背景：/distribution 学院视图三列（自评进度/进度说明/上报资料）只覆盖当轮
 * plan_report 的 indicatorDetails，学院当轮未填报时整列「—」。用户明确口径：当轮
 * 未填报的指标行显示「有明细数据的最近历史轮次」的明细，不显示整列「—」。
 *
 * 锁住选轮口径：
 * ① 逐指标取「有该指标明细的最近一轮」（submittedAt 降序，先到占位）；
 * ② 排除当轮报告本体（excludeReportIds）、未提交草稿（DRAFT）、软删报告、他组织报告；
 * ③ submittedAt 缺失时按 createdAt 排序（与 planApi.resolveReportRoundTimestamp 同口径）。
 */
import { describe, expect, it } from 'vitest'
import {
  pickLatestHistoricalReportDetails,
  type HistoricalReportLike
} from '../reportDetailFallback'

const buildReport = (overrides: Partial<HistoricalReportLike>): HistoricalReportLike => ({
  id: 1,
  reportOrgId: 601,
  reportMonth: '202611',
  status: 'APPROVED',
  isDeleted: false,
  submittedAt: '2026-11-20T10:00:00Z',
  createdAt: '2026-11-18T10:00:00Z',
  indicatorDetails: [],
  ...overrides
})

describe('pickLatestHistoricalReportDetails（明细历史回退选轮）', () => {
  it('逐指标取「有明细的最近一轮」：新轮次占位，旧轮次不覆盖', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 1,
          reportMonth: '202610',
          submittedAt: '2026-10-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '十月说明', selfRating: 'NORMAL' }]
        }),
        buildReport({
          id: 2,
          reportMonth: '202611',
          submittedAt: '2026-11-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '十一月说明', selfRating: 'AHEAD' }]
        })
      ],
      reportOrgId: 601
    })
    expect(details.get('201')).toMatchObject({ description: '十一月说明' })
  })

  it('同指标跨轮互补：新轮缺某指标明细时由更早轮次兜底（逐指标最近可用轮）', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 1,
          submittedAt: '2026-10-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 202, description: '十月说明' }]
        }),
        buildReport({
          id: 2,
          submittedAt: '2026-11-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '十一月说明' }]
        })
      ],
      reportOrgId: 601
    })
    expect(details.get('201')).toMatchObject({ description: '十一月说明' })
    expect(details.get('202')).toMatchObject({ description: '十月说明' })
  })

  it('排除当轮报告本体（excludeReportIds）：当轮缺口只由历史轮次兜底', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 99,
          submittedAt: '2026-12-01T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '当轮说明' }]
        }),
        buildReport({
          id: 1,
          submittedAt: '2026-11-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '历史说明' }]
        })
      ],
      reportOrgId: 601,
      excludeReportIds: [99]
    })
    expect(details.get('201')).toMatchObject({ description: '历史说明' })
  })

  it('排除未提交草稿（DRAFT）：草稿内容不外泄（2026-10-27 定案同款）', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 1,
          status: 'DRAFT',
          reportMonth: '202611',
          submittedAt: null,
          createdAt: '2026-11-25T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '未提交草稿说明' }]
        }),
        buildReport({
          id: 2,
          reportMonth: '202610',
          submittedAt: '2026-10-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '历史通过说明' }]
        })
      ],
      reportOrgId: 601
    })
    expect(details.get('201')).toMatchObject({ description: '历史通过说明' })
  })

  it('排除软删报告（isDeleted）与他组织报告（reportOrgId 不等值）', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 1,
          isDeleted: true,
          submittedAt: '2026-12-01T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '软删说明' }]
        }),
        buildReport({
          id: 2,
          reportOrgId: 602,
          submittedAt: '2026-11-30T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '他组织说明' }]
        }),
        buildReport({
          id: 3,
          submittedAt: '2026-11-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '有效说明' }]
        })
      ],
      reportOrgId: 601
    })
    expect(details.get('201')).toMatchObject({ description: '有效说明' })
  })

  it('submittedAt 缺失时按 createdAt 排序（轮次时间语义与 planApi 同口径）', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 1,
          reportMonth: '202610',
          submittedAt: null,
          createdAt: '2026-10-18T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '十月说明' }]
        }),
        buildReport({
          id: 2,
          reportMonth: '202611',
          submittedAt: null,
          createdAt: '2026-11-18T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '十一月说明' }]
        })
      ],
      reportOrgId: 601
    })
    expect(details.get('201')).toMatchObject({ description: '十一月说明' })
  })

  it('indicatorDetails 非数组 / 明细缺 indicatorId 的条目跳过，不产生键', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 1,
          indicatorDetails: [
            { description: '无指标ID' },
            null as unknown as Record<string, unknown>
          ]
        }),
        buildReport({
          id: 2,
          indicatorDetails: undefined
        })
      ],
      reportOrgId: 601
    })
    expect(details.size).toBe(0)
  })

  it('空报告列表 / reportOrgId 非法 → 空 Map（不抛错）', () => {
    expect(pickLatestHistoricalReportDetails({ reports: [], reportOrgId: 601 }).size).toBe(0)
    expect(
      pickLatestHistoricalReportDetails({
        reports: [buildReport({})],
        reportOrgId: Number.NaN
      }).size
    ).toBe(0)
  })

  it('历史轮次为 REJECTED/WITHDRAWN（已提交过）仍参与兜底', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 1,
          status: 'REJECTED',
          submittedAt: '2026-11-20T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '被退回轮次说明' }]
        })
      ],
      reportOrgId: 601
    })
    expect(details.get('201')).toMatchObject({ description: '被退回轮次说明' })
  })

  it('当轮 APPROVED 有明细、当轮另有一轮新草稿：排除当轮本体后取 APPROVED 轮，草稿被状态闸挡住', () => {
    const details = pickLatestHistoricalReportDetails({
      reports: [
        buildReport({
          id: 100,
          reportMonth: '202612',
          status: 'DRAFT',
          submittedAt: null,
          createdAt: '2026-12-10T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '当轮草稿说明' }]
        }),
        buildReport({
          id: 99,
          reportMonth: '202612',
          status: 'APPROVED',
          submittedAt: '2026-12-05T10:00:00Z',
          indicatorDetails: [{ indicatorId: 201, description: '当轮已通过说明' }]
        })
      ],
      reportOrgId: 601,
      excludeReportIds: [99]
    })
    expect(details.get('201')).toBeUndefined()
  })
})
