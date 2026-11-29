/**
 * Unit Tests for DingTalk QR login (真实二维码)
 *
 * Tests for features/auth/lib/dingtalk.ts 扫码登录状态机：
 * 授权 URL 构造、可用性探活、刷新、state 持久化校验、换码落库、回跳消费、
 * DTFrameLogin 参数构造。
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

// completeDingTalkQrLogin 动态 import store；直接换成受控 fake，不拉起 pinia
const dingTalkQrLoginMock = vi.hoisted(() => vi.fn())

vi.mock('@/features/auth/model/store', () => ({
  useAuthStore: () => ({
    dingTalkQrLogin: dingTalkQrLoginMock
  })
}))

import { apiClient } from '@/shared/api/client'
import {
  buildDingTalkQrAuthUrl,
  completeDingTalkQrLogin,
  consumeDingTalkQrCallback,
  dingTalkQrAuthUrl,
  dingTalkQrAvailable,
  dingTalkQrClientId,
  dingTalkQrError,
  dingTalkQrExpiresAt,
  dingTalkQrPhase,
  dingTalkQrRedirectUri,
  dingTalkQrState,
  refreshDingTalkQr,
  startDingTalkQrLogin,
  validateDingTalkQrState
} from '@/features/auth/lib/dingtalk'

const statusEnabled = {
  data: {
    enabled: true,
    configured: true,
    corpId: 'ding123',
    qrLoginEnabled: true,
    qrRedirectUri: 'https://sism.example.com/login',
    clientId: 'ding-app-key'
  }
}

const statusDisabled = {
  data: {
    enabled: false,
    configured: false,
    corpId: '',
    qrLoginEnabled: false,
    qrRedirectUri: '',
    clientId: ''
  }
}

describe('buildDingTalkQrAuthUrl', () => {
  it('按钉钉新版 OAuth2 扫码参数拼 URL（client_id/redirect_uri/response_type/scope/state/prompt）', () => {
    const url = buildDingTalkQrAuthUrl({
      clientId: 'ding-app-key',
      redirectUri: 'https://sism.example.com/login',
      state: 'qr_state_1'
    })

    expect(url).toContain('https://login.dingtalk.com/oauth2/auth?')
    const params = new URL(url).searchParams
    expect(params.get('client_id')).toBe('ding-app-key')
    expect(params.get('redirect_uri')).toBe('https://sism.example.com/login')
    expect(params.get('response_type')).toBe('code')
    expect(params.get('scope')).toBe('openid')
    expect(params.get('state')).toBe('qr_state_1')
    expect(params.get('prompt')).toBe('consent')
  })

  it('clientId 缺省回退 corpId，两者都空返回空串', () => {
    const fromCorpId = buildDingTalkQrAuthUrl({
      clientId: '',
      corpId: 'ding123',
      redirectUri: 'https://sism.example.com/login',
      state: 's'
    })
    expect(new URL(fromCorpId).searchParams.get('client_id')).toBe('ding123')

    expect(
      buildDingTalkQrAuthUrl({ clientId: '', corpId: '', redirectUri: 'https://x', state: 's' })
    ).toBe('')
  })

  it('回调地址为空返回空串（无 redirect_uri 的授权 URL 无效）', () => {
    expect(buildDingTalkQrAuthUrl({ clientId: 'ding-app-key', redirectUri: '', state: 's' })).toBe(
      ''
    )
  })
})

describe('buildDingTalkQrAuthUrl：redirect_uri 编码契约', () => {
  // 2026-11-29：钉钉侧对 redirect_uri 未编码敏感（旧 DTFrameLogin 内嵌通道实测
  // 编码/未编码返回页面不同）；整页跳转通道由 URL 构造函数统一负责编码，锁死。
  it('redirect_uri 含保留字符时按 encodeURIComponent 编码进授权 URL', () => {
    const url = buildDingTalkQrAuthUrl({
      clientId: 'ding-app-key',
      redirectUri: 'http://localhost:3500/login',
      state: 'qr_x'
    })
    expect(url).toContain(`redirect_uri=${encodeURIComponent('http://localhost:3500/login')}`)
    expect(url).not.toContain('redirect_uri=http://localhost')
  })
})

describe('startDingTalkQrLogin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dingTalkQrPhase.value = 'idle'
    dingTalkQrState.value = ''
    dingTalkQrAvailable.value = false
    dingTalkQrClientId.value = ''
    dingTalkQrRedirectUri.value = ''
  })

  it('集成未启用：不可用，停在 idle 且不生成二维码', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(statusDisabled)

    const available = await startDingTalkQrLogin()

    expect(available).toBe(false)
    expect(dingTalkQrAvailable.value).toBe(false)
    expect(dingTalkQrPhase.value).toBe('idle')
    expect(dingTalkQrState.value).toBe('')
    expect(apiClient.get).toHaveBeenCalledWith('/auth/dingtalk/status')
  })

  it('集成启用：可用并进入等待扫码，clientId/回调地址/授权 URL 就绪', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(statusEnabled)

    const available = await startDingTalkQrLogin()
    await vi.waitFor(() => {
      expect(dingTalkQrAuthUrl.value).not.toBe('')
    })

    expect(available).toBe(true)
    expect(dingTalkQrAvailable.value).toBe(true)
    expect(dingTalkQrPhase.value).toBe('waiting')
    expect(dingTalkQrState.value).toMatch(/^qr_/)
    expect(dingTalkQrExpiresAt.value).toBeGreaterThan(Date.now())
    expect(dingTalkQrClientId.value).toBe('ding-app-key')
    expect(dingTalkQrRedirectUri.value).toBe('https://sism.example.com/login')
    const params = new URL(dingTalkQrAuthUrl.value).searchParams
    expect(params.get('client_id')).toBe('ding-app-key')
    expect(params.get('redirect_uri')).toBe('https://sism.example.com/login')
    expect(params.get('state')).toBe(dingTalkQrState.value)
  })

  it('旧后端不带 clientId：回退 corpId 作为 client_id', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { ...statusEnabled.data, clientId: '' }
    })

    await startDingTalkQrLogin()

    expect(dingTalkQrClientId.value).toBe('ding123')
  })

  it('状态接口异常：按不可用处理，不抛错', async () => {
    vi.mocked(apiClient.get).mockRejectedValue(new Error('network down'))

    const available = await startDingTalkQrLogin()

    expect(available).toBe(false)
    expect(dingTalkQrPhase.value).toBe('idle')
  })
})

describe('refreshDingTalkQr', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(apiClient.get).mockResolvedValue(statusEnabled)
  })

  it('刷新：state 换新、回到等待、错误清空、过期时间重置', async () => {
    await startDingTalkQrLogin()
    const firstState = dingTalkQrState.value
    dingTalkQrPhase.value = 'expired'
    dingTalkQrError.value = '二维码已过期'

    refreshDingTalkQr()

    expect(dingTalkQrPhase.value).toBe('waiting')
    expect(dingTalkQrState.value).not.toBe(firstState)
    expect(dingTalkQrError.value).toBe('')
    expect(dingTalkQrExpiresAt.value).toBeGreaterThan(Date.now())
  })

  it('刷新后授权 URL 同步换新 state（整页跳转降级通道随时可用）', async () => {
    await startDingTalkQrLogin()
    const firstState = dingTalkQrState.value

    refreshDingTalkQr()

    expect(new URL(dingTalkQrAuthUrl.value).searchParams.get('state')).toBe(dingTalkQrState.value)
    expect(dingTalkQrState.value).not.toBe(firstState)
  })

  it('刷新会把 state 持久化，validateDingTalkQrState 按持久值比对', async () => {
    await startDingTalkQrLogin()
    const persisted = dingTalkQrState.value

    expect(validateDingTalkQrState(persisted)).toBe(true)
    expect(validateDingTalkQrState(`${persisted}-tampered`)).toBe(false)
    expect(validateDingTalkQrState('')).toBe(false)
  })
})

describe('completeDingTalkQrLogin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dingTalkQrPhase.value = 'waiting'
    dingTalkQrError.value = ''
  })

  it('换码成功：进入 success 并清空错误', async () => {
    dingTalkQrLoginMock.mockResolvedValue({ success: true })

    const result = await completeDingTalkQrLogin('real-code')

    expect(result.success).toBe(true)
    expect(dingTalkQrLoginMock).toHaveBeenCalledWith('real-code')
    expect(dingTalkQrPhase.value).toBe('success')
    expect(dingTalkQrError.value).toBe('')
  })

  it('换码失败：进入 failed 并保留后端语义化错误', async () => {
    dingTalkQrLoginMock.mockResolvedValue({
      success: false,
      error: '扫码登录失败，请刷新二维码重试'
    })

    const result = await completeDingTalkQrLogin('expired-code')

    expect(result.success).toBe(false)
    expect(dingTalkQrPhase.value).toBe('failed')
    expect(dingTalkQrError.value).toBe('扫码登录失败，请刷新二维码重试')
  })

  it('授权码为空：直接失败，不请求后端', async () => {
    const result = await completeDingTalkQrLogin('')

    expect(result.success).toBe(false)
    expect(dingTalkQrLoginMock).not.toHaveBeenCalled()
    expect(dingTalkQrPhase.value).toBe('failed')
  })
})

describe('consumeDingTalkQrCallback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('URL 带 authCode+state：返回并清掉回跳参数', () => {
    window.history.replaceState(null, '', '/login?authCode=abc123&state=qr_x&keep=1')

    const callback = consumeDingTalkQrCallback()

    expect(callback).toEqual({ authCode: 'abc123', state: 'qr_x' })
    expect(window.location.search).toBe('?keep=1')
  })

  it('兼容 code 参数名', () => {
    window.history.replaceState(null, '', '/login?code=oauth-code&state=qr_y')

    expect(consumeDingTalkQrCallback()).toEqual({ authCode: 'oauth-code', state: 'qr_y' })
  })

  it('没有回跳参数：返回 null', () => {
    window.history.replaceState(null, '', '/login')

    expect(consumeDingTalkQrCallback()).toBeNull()
  })
})
