/**
 * 部门切换器视角部门持久化（2026-12-14 跨路由保持修复）
 *
 * 缺陷：viewingDept 是 AppLayout 挂载期的内存 ref（初值 ''），整壳重挂
 * （刷新 / 直链 / 切身份遮罩）后选择即丢——切换器弹回战略发展部，
 * /distribution 的学院列表回全量（2026-12-10 归口收口修复因视角丢失而失效）。
 *
 * 修法：按 userId+role(+orgId) 隔离持久化到 localStorage，整壳重挂后恢复；
 * 键口径与 useStrategicTaskView 的 selected-department 持久化一致（退出登录
 * 不做显式清理，靠 userId 隔离）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'

vi.mock('vue-router', () => ({
  useRouter: () => undefined
}))

import { useAuthStore } from '@/features/auth/model/store'
import { useOrganizationStore } from '@/features/organization/model/store'
import { useDepartmentSwitcher } from '../useDepartmentSwitcher'
import type { User } from '@/shared/types'

const makeStrategicUser = (userId: number): User =>
  ({
    userId,
    username: `strategic_${userId}`,
    name: '战略发展部负责人',
    role: 'strategic_dept',
    orgId: 35,
    orgType: 'admin',
    department: '战略发展部'
  }) as User

const makeCollegeUser = (userId: number): User =>
  ({
    userId,
    username: `college_${userId}`,
    name: '学院用户',
    role: 'secondary_college',
    orgId: 60,
    orgType: 'college',
    department: '计算机学院'
  }) as User

/**
 * 超管只读查看者（feidong 类账号：orgType=admin 且 orgId≠35）。
 * resolveEffectiveLoginRole 按 orgType=admin 归一为战略部语义——切换器可见，
 * 持久化同样适用（isStrategicLogin 不看 orgId 是否 35）。
 */
const makeSuperadminViewer = (userId: number): User =>
  ({
    userId,
    username: `viewer_${userId}`,
    name: '超级管理员',
    role: 'strategic_dept',
    orgId: 1,
    orgType: 'admin',
    department: '超级管理员'
  }) as User

const seedDepartments = () => {
  const orgStore = useOrganizationStore()
  orgStore.departments = [
    { id: '35', name: '战略发展部', type: 'strategic_dept', sortOrder: 1 },
    { id: '36', name: '人力资源部', type: 'functional_dept', sortOrder: 2 },
    { id: '60', name: '计算机学院', type: 'secondary_college', sortOrder: 3 }
  ]
  orgStore.loaded = true
  return orgStore
}

const storageKeyFor = (userId: number, role: string, orgId: number) =>
  `strategic-task-management:viewing-department:${userId}:${role}:${orgId}`

describe('useDepartmentSwitcher 视角部门持久化', () => {
  let pinia: Pinia

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
  })

  it('选择职能部门后写入 localStorage（键按 userId+role+orgId 隔离），并同步 viewingAs', async () => {
    seedDepartments()
    const authStore = useAuthStore()
    authStore.user = makeStrategicUser(101)

    const { viewingDept } = useDepartmentSwitcher()
    await nextTick()
    expect(viewingDept.value).toBe('战略发展部')

    viewingDept.value = '人力资源部'
    await nextTick()

    expect(localStorage.getItem(storageKeyFor(101, 'strategic_dept', 35))).toBe('人力资源部')
    expect(authStore.viewingAsRole).toBe('functional_dept')
    expect(authStore.viewingAsDepartment).toBe('人力资源部')
  })

  it('整壳重挂后（新 composable 实例）从 localStorage 恢复选择，跨路由保持', async () => {
    seedDepartments()
    const authStore = useAuthStore()
    authStore.user = makeStrategicUser(101)
    localStorage.setItem(storageKeyFor(101, 'strategic_dept', 35), '人力资源部')

    // 模拟刷新 / 直链后的全新挂载：同一 Pinia，全新 composable。
    // store 就绪时恢复在挂载当拍同步完成（immediate watch），无需等待
    const first = useDepartmentSwitcher()
    expect(first.viewingDept.value).toBe('人力资源部')
    await nextTick()

    expect(first.viewingDept.value).toBe('人力资源部')
    expect(first.viewingRole.value).toBe('functional_dept')
    expect(authStore.viewingAsRole).toBe('functional_dept')
    expect(authStore.viewingAsDepartment).toBe('人力资源部')
  })

  it('不同账号不读别人的键（userId 隔离），回退默认视角', async () => {
    seedDepartments()
    localStorage.setItem(storageKeyFor(101, 'strategic_dept', 35), '人力资源部')

    const authStore = useAuthStore()
    authStore.user = makeStrategicUser(202)

    const { viewingDept } = useDepartmentSwitcher()
    await nextTick()

    expect(viewingDept.value).toBe('战略发展部')
    expect(authStore.viewingAsDepartment).toBeNull()
  })

  it('持久化值已不在部门选项（部门改名/删除）时回退默认并清掉旧键', async () => {
    seedDepartments()
    const authStore = useAuthStore()
    authStore.user = makeStrategicUser(101)
    const staleKey = storageKeyFor(101, 'strategic_dept', 35)
    localStorage.setItem(staleKey, '已撤销的部门')

    const { viewingDept } = useDepartmentSwitcher()
    await nextTick()

    expect(viewingDept.value).toBe('战略发展部')
    expect(localStorage.getItem(staleKey)).toBeNull()
  })

  it('切回战略发展部后持久化值同步回默认（重挂后不再停留在其他部门视角）', async () => {
    seedDepartments()
    const authStore = useAuthStore()
    authStore.user = makeStrategicUser(101)
    localStorage.setItem(storageKeyFor(101, 'strategic_dept', 35), '人力资源部')

    const first = useDepartmentSwitcher()
    await nextTick()
    expect(first.viewingDept.value).toBe('人力资源部')

    first.viewingDept.value = '战略发展部'
    await nextTick()

    expect(authStore.viewingAsRole).toBeNull()
    // 总览是默认视角，不落键：重挂后走默认初始化，两边殊途同归
    expect(localStorage.getItem(storageKeyFor(101, 'strategic_dept', 35))).toBeNull()
  })

  it('非战略部登录账号不持久化（切换器仅战略部可见）', async () => {
    seedDepartments()
    const authStore = useAuthStore()
    authStore.user = makeCollegeUser(301)

    const { viewingDept } = useDepartmentSwitcher()
    await nextTick()

    expect(viewingDept.value).toBe('计算机学院')
    expect(localStorage.getItem(storageKeyFor(301, 'secondary_college', 60))).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('超管只读查看者（orgType=admin 且 orgId≠35）同样恢复持久化选择', async () => {
    seedDepartments()
    const authStore = useAuthStore()
    authStore.user = makeSuperadminViewer(777)
    localStorage.setItem(storageKeyFor(777, 'strategic_dept', 1), '人力资源部')

    const { viewingDept, viewingRole } = useDepartmentSwitcher()
    await nextTick()

    expect(viewingDept.value).toBe('人力资源部')
    expect(viewingRole.value).toBe('functional_dept')
    expect(authStore.viewingAsDepartment).toBe('人力资源部')
  })
})
