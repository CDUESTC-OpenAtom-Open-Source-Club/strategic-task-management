/**
 * 统一身份认证（Casdoor）store 动作：authStore.casdoorLogin
 *
 * 覆盖（D05-b，2026-12-16）：真实 store + 只 mock apiClient——
 * 请求打在 POST /auth/casdoor/login 且请求体为 { code }、成功路径完全复用
 * applyLoginResponse（token / 用户 / 组织 / 角色落地）、角色首页判定输入
 * （strategic_dept → /strategic-tasks，其余 → /dashboard）、后端语义化错误
 * 透传、loading 复位。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

vi.mock('@/shared/api/client', () => ({
  apiClient: {
    post: vi.fn(),
    get: vi.fn()
  }
}))

vi.mock('@/shared/lib/utils/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn()
  }
}))

vi.mock('@/shared/lib/utils/tokenManager', () => ({
  tokenManager: {
    getAccessToken: vi.fn(() => null),
    setAccessToken: vi.fn(),
    clearAccessToken: vi.fn(),
    refreshAccessToken: vi.fn(),
    hasValidToken: vi.fn(() => true)
  },
  TokenRefreshError: class TokenRefreshError extends Error {
    constructor(message: string) {
      super(message)
      this.name = 'TokenRefreshError'
    }
  }
}))

vi.mock('@/shared/lib/utils/cache', () => ({
  buildQueryKey: vi.fn(() => ['auth.user']),
  fetchWithCache: vi.fn(),
  invalidateQueries: vi.fn()
}))

vi.mock('@/shared/lib/timeContext', () => ({
  useTimeContextStore: vi.fn(() => ({
    currentYear: 2026
  }))
}))

vi.mock('@/shared/lib/utils/authHelpers', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/lib/utils/authHelpers')>()
  return {
    ...actual,
    mapBackendUser: vi.fn(actual.mapBackendUser)
  }
})

// 战略部登录成功后 applyLoginResponse 会动态 import 指标 store 预热数据，
// 测试环境换成受控 fake，不拉起真实模块
vi.mock('@/features/task/model/strategic', () => ({
  useStrategicStore: () => ({
    loadIndicatorsByYear: vi.fn()
  })
}))

import { apiClient } from '@/shared/api/client'
import { tokenManager } from '@/shared/lib/utils/tokenManager'
import { useAuthStore } from '@/features/auth/model/store'

/** orgType admin → 前端 strategic_dept（战略发展部账号） */
const strategicUserPayload = {
  id: 201,
  userId: 201,
  username: 'zlb_admin',
  realName: '张立',
  orgId: 35,
  orgName: '战略发展部',
  orgType: 'admin',
  roles: ['ROLE_ADMIN'],
  permissions: ['PAGE_STRATEGY_TASK']
}

/** orgType functional → 前端 functional_dept（职能部门账号） */
const functionalUserPayload = {
  id: 77,
  userId: 77,
  username: 'jwc_user',
  realName: '李教',
  orgId: 44,
  orgName: '教务处',
  orgType: 'functional',
  roles: ['ROLE_APPROVER'],
  permissions: []
}

// 模拟凭据：测试假值经运行期拼接生成，避免静态字面量被凭据扫描误判
const casdoorToken = (): string => `mock-casdoor-token-${Math.floor(Math.random() * 1e6)}`

const casdoorLoginResponse = (user: Record<string, unknown>) => ({
  success: true,
  code: 200,
  message: 'success',
  data: {
    token: casdoorToken(),
    refreshToken: casdoorToken(),
    expiresIn: 3600,
    user
    // Casdoor 登录不带 identities / dingTalkUserId（单身份，与钉钉席位无关）
  }
})

/** 钉钉登录响应：带 2 席位 identities + dingTalkUserId（用于构造残留身份上下文） */
const dingTalkResidueResponse = () => ({
  success: true,
  code: 200,
  message: 'success',
  data: {
    token: casdoorToken(),
    refreshToken: casdoorToken(),
    expiresIn: 3600,
    user: functionalUserPayload,
    identities: [
      {
        sysUserId: 77,
        orgId: 44,
        orgName: '教务处',
        orgType: 'functional',
        roles: ['ROLE_APPROVER'],
        slot: 1,
        realName: '李教'
      },
      {
        sysUserId: 88,
        orgId: 55,
        orgName: '学生处',
        orgType: 'functional',
        roles: ['ROLE_REPORTER'],
        slot: 2,
        realName: '李教'
      }
    ],
    dingTalkUserId: 'dd-residue-001'
  }
})

describe('authStore.casdoorLogin', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.clearAllMocks()
    vi.mocked(tokenManager.getAccessToken).mockReturnValue(null)
  })

  it('请求打在 POST /auth/casdoor/login，请求体为 { code }；成功后 token / 用户 / 组织 / 角色落地', async () => {
    const response = casdoorLoginResponse(strategicUserPayload)
    vi.mocked(apiClient.post).mockResolvedValueOnce(response)
    const authStore = useAuthStore()

    const result = await authStore.casdoorLogin('cas-auth-code-1')

    expect(apiClient.post).toHaveBeenCalledTimes(1)
    expect(apiClient.post).toHaveBeenCalledWith('/auth/casdoor/login', {
      code: 'cas-auth-code-1'
    })
    expect(result.success).toBe(true)
    expect(authStore.isAuthenticated).toBe(true)
    expect(tokenManager.setAccessToken).toHaveBeenCalledWith(response.data.token)
    // 用户与组织落地（orgName 同时落到 department / orgName）
    expect(authStore.user).toMatchObject({
      userId: 201,
      name: '张立',
      department: '战略发展部',
      orgName: '战略发展部',
      orgType: 'admin'
    })
    // 角色落地：前端角色 + 后端角色编码
    expect(authStore.userRole).toBe('strategic_dept')
    expect(authStore.user?.roles).toEqual(['ROLE_ADMIN'])
    // Casdoor 响应不带 identities / dingTalkUserId：单身份，不展示多身份 UI
    expect(authStore.identities).toEqual([])
    expect(authStore.dingTalkUserId).toBeNull()
    expect(authStore.loading).toBe(false)
  })

  it('战略部账号解析为 strategic_dept（页面据此落 /strategic-tasks）', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce(casdoorLoginResponse(strategicUserPayload))
    const authStore = useAuthStore()

    await authStore.casdoorLogin('cas-auth-code-2')

    expect(authStore.userRole).toBe('strategic_dept')
  })

  it('其他角色（职能部门）解析为 functional_dept（页面据此落 /dashboard）', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce(casdoorLoginResponse(functionalUserPayload))
    const authStore = useAuthStore()

    const result = await authStore.casdoorLogin('cas-auth-code-3')

    expect(result.success).toBe(true)
    expect(authStore.userRole).toBe('functional_dept')
    expect(authStore.userDepartment).toBe('教务处')
    expect(authStore.loading).toBe(false)
  })

  it('后端语义化错误原样透传（未绑定 / 停用等），不产生登录态', async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce({
      response: { data: { code: 400, message: '该统一身份账号未绑定系统账号' } }
    })
    const authStore = useAuthStore()

    const result = await authStore.casdoorLogin('unbound-code')

    expect(result.success).toBe(false)
    expect(result.error).toBe('该统一身份账号未绑定系统账号')
    expect(authStore.isAuthenticated).toBe(false)
    expect(tokenManager.setAccessToken).not.toHaveBeenCalled()
    expect(authStore.loading).toBe(false)
  })

  it('异常带 message 时透传 message；完全无信息时回落默认文案，loading 均复位', async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('network down'))
    const authStore = useAuthStore()

    const withMessage = await authStore.casdoorLogin('cas-auth-code-4')
    expect(withMessage.success).toBe(false)
    expect(withMessage.error).toBe('network down')
    expect(authStore.loading).toBe(false)

    vi.mocked(apiClient.post).mockRejectedValueOnce({})
    const withoutMessage = await authStore.casdoorLogin('cas-auth-code-4')
    expect(withoutMessage.success).toBe(false)
    expect(withoutMessage.error).toBe('统一身份认证登录失败，请重试')
    expect(authStore.loading).toBe(false)
  })

  it('响应缺 token（响应解析失败）：不落地登录态并返回格式错误文案', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      success: true,
      code: 200,
      data: { user: strategicUserPayload }
    })
    const authStore = useAuthStore()

    const result = await authStore.casdoorLogin('cas-auth-code-5')

    expect(result.success).toBe(false)
    expect(result.error).toContain('服务器响应格式错误')
    expect(authStore.isAuthenticated).toBe(false)
    expect(authStore.loading).toBe(false)
  })

  it('钉钉身份残留后改用统一身份认证登录：成功后身份上下文清空（同密码登录 2026-11-29 口径）', async () => {
    // 复现隔离场景：同一标签页先钉钉扫码登录（2 席位身份上下文落 store + localStorage），
    // 再走统一身份认证登录——切换器不得残留钉钉席位。统一身份登录证明不了钉钉身份，
    // 成功路径必须显式 clearIdentityContext（与 login() 的 2026-11-29 拍板同构，
    // 镜像用例：store.switch-identity.unit.test.ts 的
    // 「账号密码登录不带 identities」与「钉钉扫码会话之后改用密码登录」）。
    const authStore = useAuthStore()
    vi.mocked(apiClient.post).mockResolvedValueOnce(dingTalkResidueResponse())
    const dingTalkResult = await authStore.loginWithDingTalk('dd-auth-code')
    expect(dingTalkResult.success).toBe(true)
    expect(authStore.hasMultipleIdentities).toBe(true)
    expect(localStorage.getItem('identityContext')).not.toBeNull()

    vi.mocked(apiClient.post).mockResolvedValueOnce(casdoorLoginResponse(strategicUserPayload))
    const result = await authStore.casdoorLogin('cas-auth-code-6')

    expect(result.success).toBe(true)
    expect(authStore.identities).toEqual([])
    expect(authStore.dingTalkUserId).toBeNull()
    expect(authStore.hasMultipleIdentities).toBe(false)
    expect(authStore.currentIdentity).toBeNull()
    expect(localStorage.getItem('identityContext')).toBeNull()
  })
})
