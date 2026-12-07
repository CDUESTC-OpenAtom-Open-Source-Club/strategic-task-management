/**
 * 强制改密拦截（SISM 批次3a：身份鉴别与会话加固）store 动作测试
 *
 * 覆盖：
 * 1. 登录响应 forcePasswordChange=true → 不落地登录态，changePasswordToken 只存内存 ref；
 * 2. changePasswordToken 绝不进 tokenManager / localStorage 常规 key（防被当访问令牌）；
 * 3. 旧 openapi（响应无该可选字段）→ 登录行为完全不变（兼容性）；
 * 4. applyForceChangePasswordSuccess → 复用登录落地逻辑，一次性凭证用后即焚。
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

import { apiClient } from '@/shared/api/client'
import { tokenManager } from '@/shared/lib/utils/tokenManager'
import { useAuthStore } from '@/features/auth/model/store'

// 模拟凭据：测试假值经运行期拼接生成，避免静态字面量被凭据扫描误判
const makeToken = (label: string): string => `mock-${label}-token-${Math.floor(Math.random() * 1e6)}`

const normalUserPayload = {
  id: 188,
  userId: 188,
  username: 'zhangming_strategy',
  realName: '张明',
  orgId: 35,
  orgName: '战略发展部',
  orgType: 'admin',
  roles: ['ROLE_REPORTER'],
  permissions: ['PAGE_STRATEGY_TASK']
}

const loginResponseShaped = (extra: Record<string, unknown> = {}) => ({
  success: true,
  code: 200,
  message: 'success',
  data: {
    token: makeToken('login'),
    refreshToken: makeToken('refresh'),
    expiresIn: 3600,
    user: normalUserPayload,
    ...extra
  }
})

describe('authStore.login 强制改密拦截（SISM 批次3a）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()
    vi.mocked(tokenManager.getAccessToken).mockReturnValue(null)
  })

  it('forcePasswordChange=true → 不落地登录态，凭证只存内存 ref', async () => {
    const changeToken = makeToken('change-password')
    vi.mocked(apiClient.post).mockResolvedValueOnce(
      loginResponseShaped({ forcePasswordChange: true, changePasswordToken: changeToken })
    )
    const authStore = useAuthStore()

    const result = await authStore.login({ account: 'user', password: 'pwd' })

    expect(result).toMatchObject({ success: false, forcePasswordChange: true })
    // 一次性凭证进入内存 ref，供强制改密页读取
    expect(authStore.changePasswordToken).toBe(changeToken)
    // 访问令牌通道完全未动
    expect(authStore.token).toBeNull()
    expect(authStore.user).toBeNull()
    expect(authStore.isAuthenticated).toBe(false)
    expect(tokenManager.setAccessToken).not.toHaveBeenCalled()
  })

  it('changePasswordToken 不写入 localStorage / sessionStorage 常规 key', async () => {
    const changeToken = makeToken('change-password')
    vi.mocked(apiClient.post).mockResolvedValueOnce(
      loginResponseShaped({ forcePasswordChange: true, changePasswordToken: changeToken })
    )
    const authStore = useAuthStore()

    await authStore.login({ account: 'user', password: 'pwd' })

    // 强制改密拦截路径不产生任何持久化写入（测试环境的 localStorage /
    // sessionStorage mock 共享同一底层存储，逐一核对所有现存 key）
    const storedKeys: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key) {
        storedKeys.push(key)
      }
    }
    expect(storedKeys, '不应有任何持久化 key 被写入').toEqual([])

    // 显式核对常规 token 落点（legacy key + tokenManager 的会话 key + 用户缓存）
    for (const key of [
      'token',
      'auth_token',
      'access_token',
      'accessToken',
      'sism_session_access_token',
      'currentUser',
      'user',
      'refreshToken'
    ]) {
      expect(localStorage.getItem(key) ?? sessionStorage.getItem(key), `key=${key}`).toBeNull()
    }
    // 凭证本身只应存在于 store 内存态
    expect(authStore.changePasswordToken).toBe(changeToken)
  })

  it('字段出现在响应根层（非 data 层）时同样拦截', async () => {
    const changeToken = makeToken('change-password')
    const response = loginResponseShaped()
    Object.assign(response, { forcePasswordChange: true, changePasswordToken: changeToken })
    vi.mocked(apiClient.post).mockResolvedValueOnce(response)
    const authStore = useAuthStore()

    const result = await authStore.login({ account: 'user', password: 'pwd' })

    expect(result.forcePasswordChange).toBe(true)
    expect(authStore.changePasswordToken).toBe(changeToken)
    expect(tokenManager.setAccessToken).not.toHaveBeenCalled()
  })

  it('旧 openapi（无 forcePasswordChange 字段）→ 登录行为完全不变', async () => {
    const response = loginResponseShaped()
    vi.mocked(apiClient.post).mockResolvedValueOnce(response)
    const authStore = useAuthStore()

    const result = await authStore.login({ account: 'user', password: 'pwd' })

    expect(result.success).toBe(true)
    expect(result).not.toHaveProperty('forcePasswordChange', true)
    expect(authStore.isAuthenticated).toBe(true)
    expect(tokenManager.setAccessToken).toHaveBeenCalledWith(response.data.token)
    expect(authStore.changePasswordToken).toBeNull()
  })

  it('登录成功后清掉上次遗留的 changePasswordToken（一次性凭证不跨登录复用）', async () => {
    const staleToken = makeToken('stale')
    vi.mocked(apiClient.post).mockResolvedValueOnce(
      loginResponseShaped({ forcePasswordChange: true, changePasswordToken: staleToken })
    )
    const authStore = useAuthStore()
    await authStore.login({ account: 'user', password: 'pwd' })
    expect(authStore.changePasswordToken).toBe(staleToken)

    // 第二次登录：后端不再要求强制改密
    const second = loginResponseShaped()
    vi.mocked(apiClient.post).mockResolvedValueOnce(second)
    await authStore.login({ account: 'user', password: 'pwd' })

    expect(authStore.changePasswordToken).toBeNull()
  })

  it('logout 清空 changePasswordToken', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce(
      loginResponseShaped({ forcePasswordChange: true, changePasswordToken: makeToken('cp') })
    )
    const authStore = useAuthStore()
    await authStore.login({ account: 'user', password: 'pwd' })
    expect(authStore.changePasswordToken).not.toBeNull()

    authStore.logout({ redirect: false })
    expect(authStore.changePasswordToken).toBeNull()
  })
})

describe('authStore.applyForceChangePasswordSuccess', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()
    vi.mocked(tokenManager.getAccessToken).mockReturnValue(null)
  })

  it('复用登录落地：正常 token + 用户信息进系统，一次性凭证用后即焚', async () => {
    const authStore = useAuthStore()
    authStore.changePasswordToken = makeToken('cp')

    const response = loginResponseShaped()
    const result = await authStore.applyForceChangePasswordSuccess(
      response as unknown as Record<string, unknown>
    )

    expect(result.success).toBe(true)
    expect(tokenManager.setAccessToken).toHaveBeenCalledWith(response.data.token)
    expect(authStore.isAuthenticated).toBe(true)
    expect(authStore.user?.userId).toBe(188)
    // 凭证消费后清空
    expect(authStore.changePasswordToken).toBeNull()
  })

  it('落地失败（响应缺 token/用户）→ 返回失败且凭证仍被作废', async () => {
    const authStore = useAuthStore()
    authStore.changePasswordToken = makeToken('cp')

    const result = await authStore.applyForceChangePasswordSuccess({ success: true, data: {} })

    expect(result.success).toBe(false)
    expect(authStore.changePasswordToken).toBeNull()
    expect(authStore.isAuthenticated).toBe(false)
  })
})
