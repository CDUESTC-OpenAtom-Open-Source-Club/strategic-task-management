import { describe, expect, it } from 'vitest'
import { COLLEGE_DEPT_DROPDOWN_WHITELIST, isCollegeDeptWhitelisted } from '../collegeDeptWhitelist'

/**
 * 2026-12-08 需求3：学院页签「请选择职能部门」下拉白名单（orgId + 名称双校验）。
 * 白名单固定 7 个职能部门（40/41/44/45/47/48/65），其余职能部门不再进下拉。
 */
describe('collegeDeptWhitelist 学院页签职能部门下拉白名单', () => {
  it('白名单固定 7 条，orgId 与名称与需求逐条一致', () => {
    expect(COLLEGE_DEPT_DROPDOWN_WHITELIST).toHaveLength(7)
    expect(COLLEGE_DEPT_DROPDOWN_WHITELIST).toEqual([
      { orgId: 40, name: '人力资源部' },
      { orgId: 41, name: '党委学工部|学生工作处' },
      { orgId: 44, name: '教务处' },
      { orgId: 45, name: '科技处' },
      { orgId: 47, name: '招生工作处' },
      { orgId: 48, name: '就业创业指导中心' },
      { orgId: 65, name: '产教合作部' }
    ])
  })

  it('orgId + 名称都命中才放行', () => {
    expect(isCollegeDeptWhitelisted(44, '教务处')).toBe(true)
    expect(isCollegeDeptWhitelisted(40, '人力资源部')).toBe(true)
    expect(isCollegeDeptWhitelisted(65, '产教合作部')).toBe(true)
  })

  it('orgId 在白名单但名称不匹配 → 拦截（双校验防串名）', () => {
    expect(isCollegeDeptWhitelisted(44, '科技处')).toBe(false)
    expect(isCollegeDeptWhitelisted(45, '教务处')).toBe(false)
  })

  it('名称命中但 orgId 不在白名单 → 拦截（其余 14 个职能部门不进下拉）', () => {
    expect(isCollegeDeptWhitelisted(36, '纪委办公室 | 监察处')).toBe(false)
    expect(isCollegeDeptWhitelisted(null, '教务处')).toBe(false)
    expect(isCollegeDeptWhitelisted(undefined, '教务处')).toBe(false)
    expect(isCollegeDeptWhitelisted(NaN, '教务处')).toBe(false)
  })

  it('org 41 别名（党委学工部 / 学生工作处）任一命中都放行', () => {
    expect(isCollegeDeptWhitelisted(41, '党委学工部|学生工作处')).toBe(true)
    expect(isCollegeDeptWhitelisted(41, '党委学工部')).toBe(true)
    expect(isCollegeDeptWhitelisted(41, '学生工作处')).toBe(true)
  })

  it('org 41 组织库真实形态「党委学工部 | 学生工作处」（「|」两侧带空格）放行', () => {
    expect(isCollegeDeptWhitelisted(41, '党委学工部 | 学生工作处')).toBe(true)
    expect(isCollegeDeptWhitelisted(41, '  党委学工部 | 学生工作处  ')).toBe(true)
  })

  it('org 41 名称不匹配时仍拦截（双校验不放水）', () => {
    expect(isCollegeDeptWhitelisted(41, '党委宣传部 | 宣传策划部')).toBe(false)
    expect(isCollegeDeptWhitelisted(41, '教务处')).toBe(false)
  })

  it('空名/空白串一律拦截', () => {
    expect(isCollegeDeptWhitelisted(44, '')).toBe(false)
    expect(isCollegeDeptWhitelisted(44, '   ')).toBe(false)
  })
})
