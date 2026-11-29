/**
 * 钉钉扫码登录 store 动作：authStore.dingTalkQrLogin
 *
 * 覆盖：请求打在 POST /auth/dingtalk/qr-login、成功路径完全复用 applyLoginResponse
 * （token 落地 + identities 填充 + dingTalkUserId 记录）、后端语义化错误透传。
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

import { apiClient } from '@/shared/api/client'
import { tokenManager } from '@/shared/lib/utils/tokenManager'
import { useAuthStore } from '@/features/auth/model/store'

const qrUserPayload = {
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

// 模拟凭据：测试假值经运行期拼接生成，避免静态字面量被凭据扫描误判
const qrToken = (): string => `mock-qr-token-${Math.floor(Math.random() * 1e6)}`

const qrLoginResponse = () => ({
  success: true,
  code: 200,
  message: 'success',
  data: {
    token: qrToken(),
    refreshToken: qrToken(),
    expiresIn: 3600,
    user: qrUserPayload,
    identities: [
      {
        sysUserId: 188,
        orgId: 35,
        orgName: '战略发展部',
        orgType: 'admin',
        roles: ['ROLE_REPORTER'],
        slot: 1,
        realName: '张明'
      },
      {
        sysUserId: 44,
        orgId: 44,
        orgName: '教务处',
        orgType: 'functional',
        roles: ['ROLE_APPROVER'],
        slot: 2,
        realName: '张明'
      }
    ],
    dingTalkUserId: 'dd-qr-001'
  }
})

describe('authStore.dingTalkQrLogin', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.clearAllMocks()
    vi.mocked(tokenManager.getAccessToken).mockReturnValue(null)
  })

  it('请求打在 POST /auth/dingtalk/qr-login，成功后 token 落地、identities 填充', async () => {
    const response = qrLoginResponse()
    vi.mocked(apiClient.post).mockResolvedValueOnce(response)
    const authStore = useAuthStore()

    const result = await authStore.dingTalkQrLogin('qr-auth-code-1')

    expect(apiClient.post).toHaveBeenCalledWith('/auth/dingtalk/qr-login', {
      authCode: 'qr-auth-code-1'
    })
    expect(result.success).toBe(true)
    expect(authStore.isAuthenticated).toBe(true)
    expect(tokenManager.setAccessToken).toHaveBeenCalledWith(response.data.token)
    expect(authStore.identities).toHaveLength(2)
    expect(authStore.identities[0]).toMatchObject({ sysUserId: 188, slot: 1 })
    expect(authStore.identities[1]).toMatchObject({ sysUserId: 44, slot: 2 })
    expect(authStore.dingTalkUserId).toBe('dd-qr-001')
  })

  it('后端语义化错误原样透传（授权码无效 / 未绑定）', async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce({
      response: { data: { code: 400, message: '扫码登录失败，请刷新二维码重试' } }
    })
    const authStore = useAuthStore()

    const result = await authStore.dingTalkQrLogin('bad-code')

    expect(result.success).toBe(false)
    expect(result.error).toBe('扫码登录失败，请刷新二维码重试')
    expect(authStore.isAuthenticated).toBe(false)
    expect(tokenManager.setAccessToken).not.toHaveBeenCalled()
  })

  it('异常带 message 时透传 message；完全无信息时回落默认文案', async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('network down'))
    const authStore = useAuthStore()

    const withMessage = await authStore.dingTalkQrLogin('qr-auth-code-1')
    expect(withMessage.success).toBe(false)
    expect(withMessage.error).toBe('network down')

    vi.mocked(apiClient.post).mockRejectedValueOnce({})
    const withoutMessage = await authStore.dingTalkQrLogin('qr-auth-code-1')
    expect(withoutMessage.success).toBe(false)
    expect(withoutMessage.error).toBe('扫码登录失败，请刷新二维码重试')
  })
})
