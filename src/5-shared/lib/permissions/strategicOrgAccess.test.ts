import { describe, expect, it } from 'vitest'
import { isSuperadminReadOnlyViewer, SUPERADMIN_READONLY_TIP } from './strategicOrgAccess'

describe('isSuperadminReadOnlyViewer', () => {
  it('超级管理员组织（orgType=admin 且 orgId !== 35）判定为只读', () => {
    expect(isSuperadminReadOnlyViewer('admin', 1)).toBe(true)
    expect(isSuperadminReadOnlyViewer('admin', 36)).toBe(true)
    expect(isSuperadminReadOnlyViewer('admin', 0)).toBe(true)
  })

  it('战略发展部组织（orgId=35）不判只读', () => {
    expect(isSuperadminReadOnlyViewer('admin', 35)).toBe(false)
    expect(isSuperadminReadOnlyViewer('admin', '35')).toBe(false)
  })

  it('orgType 大小写与空格形态按小写归一', () => {
    expect(isSuperadminReadOnlyViewer('ADMIN', 1)).toBe(true)
    expect(isSuperadminReadOnlyViewer('Admin', 1)).toBe(true)
  })

  it('非 admin 组织类型不判只读', () => {
    expect(isSuperadminReadOnlyViewer('functional', 36)).toBe(false)
    expect(isSuperadminReadOnlyViewer('academic', 50)).toBe(false)
    expect(isSuperadminReadOnlyViewer(null, 36)).toBe(false)
    expect(isSuperadminReadOnlyViewer(undefined, 36)).toBe(false)
    expect(isSuperadminReadOnlyViewer('', 36)).toBe(false)
  })

  it('orgType=admin 但 orgId 缺失时按非 35 处理（保守只读）', () => {
    expect(isSuperadminReadOnlyViewer('admin', null)).toBe(true)
    expect(isSuperadminReadOnlyViewer('admin', undefined)).toBe(true)
  })

  it('提示文案固定', () => {
    expect(SUPERADMIN_READONLY_TIP).toBe('超级管理员为只读视角，无法操作')
  })
})
