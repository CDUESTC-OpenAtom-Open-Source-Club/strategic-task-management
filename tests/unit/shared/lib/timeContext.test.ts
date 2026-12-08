import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { cacheManager } from '@/shared/lib/utils/cache'
import {
  filterSelectableYears,
  resolveCycleIdYear,
  useTimeContextStore
} from '@/shared/lib/timeContext'

const apiClientMock = vi.hoisted(() => ({
  get: vi.fn()
}))

vi.mock('@/shared/api/client', () => ({
  apiClient: apiClientMock
}))

/**
 * 认知 store 只取 user.role 做年份门禁（2026-12-08 需求7），
 * 这里用最小替身替代完整 auth store；每个用例新建 pinia 实例，
 * 角色在首个 computed 求值前设置，避免跨用例串味。
 */
const authMock = vi.hoisted(() => ({ role: null as string | null }))

vi.mock('@/features/auth/model/store', () => ({
  useAuthStore: () => ({
    get user() {
      return authMock.role === null ? null : { role: authMock.role }
    }
  })
}))

describe('filterSelectableYears 年份选择器角色过滤（需求7）', () => {
  it('战略部保留全量（含未来年，用于下一年度规划）', () => {
    expect(filterSelectableYears([2027, 2026, 2025], true, 2026)).toEqual([2027, 2026, 2025])
  })

  it('非战略部去掉未来年，历史年与当前年保留', () => {
    expect(filterSelectableYears([2027, 2026, 2025], false, 2026)).toEqual([2026, 2025])
  })

  it('空列表原样返回，不改写输入数组', () => {
    const years: number[] = []
    expect(filterSelectableYears(years, false, 2026)).toEqual([])
    const input = [2027, 2026]
    const result = filterSelectableYears(input, true, 2026)
    expect(result).toEqual([2027, 2026])
    expect(result).not.toBe(input)
  })
})

describe('resolveCycleIdYear cycleId→年份解析（需求7）', () => {
  it('cycles/list 映射优先于历史硬编码', () => {
    const cycleYearMap = new Map<number, number>([[90, 2027]])
    expect(resolveCycleIdYear(90, cycleYearMap)).toBe(2027)
  })

  it('接口未覆盖时走历史硬编码兜底（4/90→2026、7→2025）', () => {
    const empty = new Map<number, number>()
    expect(resolveCycleIdYear(4, empty)).toBe(2026)
    expect(resolveCycleIdYear(90, empty)).toBe(2026)
    expect(resolveCycleIdYear(7, empty)).toBe(2025)
  })

  it('cycleId 本身是 4 位年份形态时直接作为年份', () => {
    const empty = new Map<number, number>()
    expect(resolveCycleIdYear(2029, empty)).toBe(2029)
    expect(resolveCycleIdYear(2000, empty)).toBe(2000)
  })

  it('非法输入一律 null（0/负数/非数字/越界三位数）', () => {
    const empty = new Map<number, number>()
    expect(resolveCycleIdYear(0, empty)).toBeNull()
    expect(resolveCycleIdYear(-4, empty)).toBeNull()
    expect(resolveCycleIdYear(NaN, empty)).toBeNull()
    expect(resolveCycleIdYear(null, empty)).toBeNull()
    expect(resolveCycleIdYear(undefined, empty)).toBeNull()
    expect(resolveCycleIdYear('abc', empty)).toBeNull()
    expect(resolveCycleIdYear(203, empty)).toBeNull()
  })
})

describe('useTimeContextStore 未来年角色门禁（2026-12-08 需求7）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    cacheManager.clear()
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()
    apiClientMock.get.mockResolvedValue({
      success: true,
      data: [
        { cycleId: 4, year: 2026 },
        { cycleId: 7, year: 2025 },
        { cycleId: 91, year: 2027 }
      ]
    })
  })

  it('非战略部：选择器过滤未来年，落到未来年按只读处理', async () => {
    authMock.role = 'college_admin'
    const store = useTimeContextStore()
    await store.initialize()

    expect(store.availableYears).toEqual([2026, 2025])

    store.setYear(2027)
    expect(store.isReadOnly).toBe(true)

    store.setYear(2025)
    expect(store.isReadOnly).toBe(true)

    store.setYear(2026)
    expect(store.isReadOnly).toBe(false)
  })

  it('战略部：未来年保留在选择器且可编辑（下一年度规划）', async () => {
    authMock.role = 'strategic_dept'
    const store = useTimeContextStore()
    await store.initialize()

    expect(store.availableYears).toEqual([2027, 2026, 2025])
    expect(store.getYearStatus(2027)).toBe('future')

    store.setYear(2027)
    expect(store.isReadOnly).toBe(false)
    expect(store.isHistoricalMode).toBe(false)
  })

  it('历史年对战略部同样只读，当前年可编辑', async () => {
    authMock.role = 'strategic_dept'
    const store = useTimeContextStore()
    await store.initialize()

    store.setYear(2025)
    expect(store.isReadOnly).toBe(true)
    expect(store.isHistoricalMode).toBe(true)

    store.setYear(2026)
    expect(store.isReadOnly).toBe(false)
    expect(store.isCurrentYear).toBe(true)
  })
})
