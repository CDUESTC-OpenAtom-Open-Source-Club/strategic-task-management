import { describe, expect, it } from 'vitest'
import { buildDepartmentNameIdMap } from '../departmentNameIdMap'

/**
 * 2026-12-10 缺陷：学院页签职能部门下拉丢失「学生工作处」（org 41）。
 *
 * <p>组织库中 org 41 的名字是「党委学工部 | 学生工作处」（「|」两侧带空格）。
 * 旧 departmentNameIdMap 只用原始名作 key，而查询侧传入的是 normalizeDepartmentName
 * 归一化后的规范名，key 查不中返回 null，白名单 orgId+名称双校验失败，该部门被过滤。</p>
 */
describe('buildDepartmentNameIdMap 部门名/别名 → orgId', () => {
  const departments = [
    { id: '35', name: '战略发展部' },
    { id: '41', name: '党委学工部 | 学生工作处' },
    { id: '44', name: '教务处' }
  ]

  it('org 41 的整串原始名解析为 41', () => {
    const map = buildDepartmentNameIdMap(departments)
    expect(map.get('党委学工部 | 学生工作处')).toBe(41)
  })

  it('org 41 按「|」拆出的两个别名都解析为 41', () => {
    const map = buildDepartmentNameIdMap(departments)
    expect(map.get('党委学工部')).toBe(41)
    expect(map.get('学生工作处')).toBe(41)
  })

  it('无「|」的部门按原名解析', () => {
    const map = buildDepartmentNameIdMap(departments)
    expect(map.get('教务处')).toBe(44)
    expect(map.get('战略发展部')).toBe(35)
  })

  it('未知名称返回 undefined，orgId 非数字的脏数据不入表', () => {
    const map = buildDepartmentNameIdMap([
      ...departments,
      { id: 'not-a-number', name: '脏数据部门' },
      { id: '99', name: '   ' }
    ])
    expect(map.get('不存在的部门')).toBeUndefined()
    expect(map.has('脏数据部门')).toBe(false)
    expect(map.has('')).toBe(false)
  })

  it('空组织清单返回空表', () => {
    expect(buildDepartmentNameIdMap([]).size).toBe(0)
  })
})
