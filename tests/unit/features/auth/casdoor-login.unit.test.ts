/**
 * Unit Tests for Casdoor (学校统一身份认证) OAuth2 登录
 *
 * Tests for features/auth/lib/casdoor.ts：
 * 授权 URL 构造、可用性探活、state 持久化校验、回跳消费、换码落库。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'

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
    warn: vi.fn(),
    error: vi.fn()
  }
}))

// completeCasdoorLogin 动态 import store；直接换成受控 fake，不拉起 pinia
const casdoorLoginMock = vi.hoisted(() => vi.fn())

vi.mock('@/features/auth/model/store', () => ({
  useAuthStore: () => ({
    casdoorLogin: casdoorLoginMock
  })
}))

import { apiClient } from '@/shared/api/client'
import {
  buildCasdoorAuthorizeUrl,
  completeCasdoorLogin,
  consumeCasdoorCallback,
  casdoorAvailable,
  casdoorClientId,
  casdoorHost,
  casdoorRedirectUri,
  startCasdoorLogin,
  validateCasdoorState
} from '@/features/auth/lib/casdoor'

const statusEnabled = {
  data: {
    enabled: true,
    configured: true,
    clientId: 'cas-client-1',
    redirectUri: 'https://sism.example.com/login',
    host: 'https://cas.cduestc.cn'
  }
}

const statusDisabled = {
  data: {
    enabled: false,
    configured: false,
    clientId: '',
    redirectUri: '',
    host: 'https://cas.cduestc.cn'
  }
}

describe('casdoor lib', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    casdoorAvailable.value = false
    casdoorClientId.value = ''
    casdoorRedirectUri.value = ''
    casdoorHost.value = ''
  })

  describe('buildCasdoorAuthorizeUrl', () => {
    it('按手册拼授权 URL：scope 空格编码为 %20，state 原样回带', () => {
      const url = buildCasdoorAuthorizeUrl({
        host: 'https://cas.cduestc.cn',
        clientId: 'cas-client-1',
        redirectUri: 'https://sism.example.com/login',
        state: 'casdoor_abc'
      })
      expect(url).toBe(
        'https://cas.cduestc.cn/login/oauth/authorize' +
          '?client_id=cas-client-1' +
          '&redirect_uri=https%3A%2F%2Fsism.example.com%2Flogin' +
          '&response_type=code' +
          '&scope=openid%20profile%20email' +
          '&state=casdoor_abc'
      )
    })

    it('参数不全返回空串（入口不展示）', () => {
      expect(
        buildCasdoorAuthorizeUrl({ host: '', clientId: 'c', redirectUri: 'https://x', state: 's' })
      ).toBe('')
      expect(
        buildCasdoorAuthorizeUrl({
          host: 'https://h',
          clientId: '',
          redirectUri: 'https://x',
          state: 's'
        })
      ).toBe('')
    })
  })

  describe('startCasdoorLogin', () => {
    it('集成启用：探活回填授权参数并返回带 state 的授权 URL', async () => {
      vi.mocked(apiClient.get).mockResolvedValue(statusEnabled)

      const url = await startCasdoorLogin()

      expect(url).toContain('https://cas.cduestc.cn/login/oauth/authorize')
      expect(url).toContain('client_id=cas-client-1')
      expect(url).toContain('state=casdoor_')
      expect(casdoorAvailable.value).toBe(true)
      expect(casdoorClientId.value).toBe('cas-client-1')
      expect(casdoorRedirectUri.value).toBe('https://sism.example.com/login')
      expect(casdoorHost.value).toBe('https://cas.cduestc.cn')
      // state 已持久化，回程校验可用
      const state = url.split('state=')[1]
      expect(validateCasdoorState(decodeURIComponent(state))).toBe(true)
    })

    it('集成未启用：返回空串且入口不可见', async () => {
      vi.mocked(apiClient.get).mockResolvedValue(statusDisabled)

      const url = await startCasdoorLogin()

      expect(url).toBe('')
      expect(casdoorAvailable.value).toBe(false)
    })

    it('status 接口失败：按不可用处理，不抛错', async () => {
      vi.mocked(apiClient.get).mockRejectedValue(new Error('network down'))

      const url = await startCasdoorLogin()

      expect(url).toBe('')
      expect(casdoorAvailable.value).toBe(false)
    })
  })

  describe('validateCasdoorState', () => {
    it('未持久化过 state：校验失败', () => {
      expect(validateCasdoorState('casdoor_unknown')).toBe(false)
    })

    it('空 state：校验失败', () => {
      expect(validateCasdoorState('')).toBe(false)
    })
  })

  describe('consumeCasdoorCallback', () => {
    it('URL 带 code/state：取回并把参数从地址栏清掉', () => {
      window.history.replaceState(null, '', '/login?code=abc123&state=casdoor_xyz')

      const callback = consumeCasdoorCallback()

      expect(callback).toEqual({ code: 'abc123', state: 'casdoor_xyz' })
      expect(window.location.search).toBe('')
    })

    it('URL 无 code：返回 null（非统一身份回跳）', () => {
      window.history.replaceState(null, '', '/login')
      expect(consumeCasdoorCallback()).toBeNull()
    })
  })

  describe('completeCasdoorLogin', () => {
    it('空 code：直接失败，不打后端', async () => {
      const result = await completeCasdoorLogin('')
      expect(result.success).toBe(false)
      expect(apiClient.post).not.toHaveBeenCalled()
    })

    it('带 code：调 store 换登录态并透传结果（store 内部打后端，此处已 mock）', async () => {
      casdoorLoginMock.mockResolvedValue({ success: true })
      const ok = await completeCasdoorLogin('code-1')
      expect(ok.success).toBe(true)
      expect(casdoorLoginMock).toHaveBeenCalledWith('code-1')

      casdoorLoginMock.mockResolvedValue({ success: false, error: '该统一身份账号未绑定系统账号' })
      const bad = await completeCasdoorLogin('code-2')
      expect(bad.success).toBe(false)
      expect(bad.error).toContain('未绑定')
    })
  })
})
