/**
 * 行任务类别（发展性/基础性）解析核心单测（2026-12-14 「基础性」判定修复）。
 *
 * 缺陷背景：/distribution 的 resolveIndicatorTaskType 此前只读行 type2 → 父级 type2，
 * 但后端库表已移除 indicators.type2 列，行级任务类别真实来源是后端逐行富化的
 * taskType（sys_task.task_type）与当前计划的任务类型映射表——缺 type2 的行被误判
 * 「非基础性」，基础性权重合计漏计。
 *
 * 解析优先级：①行级 taskType → ②映射表命中值 → ③行 type2 → ④父级 type2。
 * ①②（任务表来源）归一化 BASIC/DEVELOPMENT 为中文；③④保持原样（存量值不漂移）。
 */
import { describe, expect, it } from 'vitest'
import { normalizeTaskTypeToCategory, resolveIndicatorTaskTypeCore } from '../indicatorTaskType'

describe('normalizeTaskTypeToCategory（英文任务类型 → 中文类别）', () => {
  it('BASIC → 基础性 / DEVELOPMENT → 发展性（大小写与首尾空白归一化）', () => {
    expect(normalizeTaskTypeToCategory('BASIC')).toBe('基础性')
    expect(normalizeTaskTypeToCategory('basic')).toBe('基础性')
    expect(normalizeTaskTypeToCategory(' Basic ')).toBe('基础性')
    expect(normalizeTaskTypeToCategory('DEVELOPMENT')).toBe('发展性')
    expect(normalizeTaskTypeToCategory('development')).toBe('发展性')
  })

  it('中文与未知值不归一化（返回空串，交给来源回退）', () => {
    expect(normalizeTaskTypeToCategory('基础性')).toBe('')
    expect(normalizeTaskTypeToCategory('发展性')).toBe('')
    expect(normalizeTaskTypeToCategory('')).toBe('')
    expect(normalizeTaskTypeToCategory(null)).toBe('')
    expect(normalizeTaskTypeToCategory(undefined)).toBe('')
    expect(normalizeTaskTypeToCategory('OTHER')).toBe('')
  })
})

describe('resolveIndicatorTaskTypeCore（行任务类别解析核心）', () => {
  it('①行级 taskType=BASIC → 基础性（后端 /indicators 逐行富化来源）', () => {
    expect(
      resolveIndicatorTaskTypeCore({ rowTaskType: 'BASIC', rowType2: '', parentType2: '' })
    ).toBe('基础性')
  })

  it('①行级 taskType=DEVELOPMENT → 发展性（不再落到 type2 缺省误判）', () => {
    expect(
      resolveIndicatorTaskTypeCore({ rowTaskType: 'DEVELOPMENT', rowType2: '', parentType2: '' })
    ).toBe('发展性')
  })

  it('①优先于②映射表：行级 taskType 命中时不看映射表', () => {
    expect(
      resolveIndicatorTaskTypeCore({
        rowTaskType: 'DEVELOPMENT',
        mappedTaskType: 'BASIC',
        rowType2: '',
        parentType2: ''
      })
    ).toBe('发展性')
  })

  it('②行级缺失时读映射表命中值（当前计划 sys_task.task_type）', () => {
    expect(
      resolveIndicatorTaskTypeCore({ mappedTaskType: 'BASIC', rowType2: '', parentType2: '' })
    ).toBe('基础性')
    expect(
      resolveIndicatorTaskTypeCore({
        rowTaskType: '',
        mappedTaskType: 'DEVELOPMENT',
        rowType2: '',
        parentType2: ''
      })
    ).toBe('发展性')
  })

  it('②映射表中文值原样透传（构建自任务列表时可能已是中文）', () => {
    expect(
      resolveIndicatorTaskTypeCore({ mappedTaskType: '基础性', rowType2: '', parentType2: '' })
    ).toBe('基础性')
  })

  it('①②皆空时读③行 type2（既有口径零变化）', () => {
    expect(
      resolveIndicatorTaskTypeCore({ rowTaskType: '', mappedTaskType: '', rowType2: '基础性' })
    ).toBe('基础性')
  })

  it('③行 type2 存量值（如「基础指标」）原样返回，不在此处做别名映射（职能部门权重口径不漂移）', () => {
    expect(
      resolveIndicatorTaskTypeCore({ rowTaskType: '', mappedTaskType: '', rowType2: '基础指标' })
    ).toBe('基础指标')
    expect(
      resolveIndicatorTaskTypeCore({
        rowTaskType: '',
        mappedTaskType: '',
        rowType2: '其他',
        parentType2: '基础性'
      })
    ).toBe('其他')
  })

  it('③为空时读④父级 type2 兜底（既有口径零变化）', () => {
    expect(
      resolveIndicatorTaskTypeCore({
        rowTaskType: '',
        mappedTaskType: '',
        rowType2: '',
        parentType2: '发展性'
      })
    ).toBe('发展性')
  })

  it('全部来源为空 → 空串（调用方按「非基础性」处理，与原行为一致）', () => {
    expect(
      resolveIndicatorTaskTypeCore({ rowTaskType: '', mappedTaskType: '', rowType2: undefined })
    ).toBe('')
  })

  it('①②脏值（非 BASIC/DEVELOPMENT/中文类别）不阻断后续来源回退', () => {
    expect(
      resolveIndicatorTaskTypeCore({
        rowTaskType: 'UNKNOWN',
        mappedTaskType: '  ',
        rowType2: '基础性'
      })
    ).toBe('基础性')
  })
})
