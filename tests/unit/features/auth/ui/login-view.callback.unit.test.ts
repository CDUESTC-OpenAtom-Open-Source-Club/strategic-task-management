/**
 * LoginView 页面级回跳分流测试（2026-12-16 D04/D05/D06）
 *
 * 覆盖：Casdoor 正常回调 / state 不匹配、钉钉 authCode 与 code 回跳（断言
 * Casdoor 不再抢先消费）、两者都未启用的普通登录页、入口显隐口径
 * （enabled && configured）、Casdoor 失败后不刷新即可重试。
 *
 * 分层：loginCallback（分流纯函数）走真实实现；casdoor.ts / dingtalk.ts /
 * store / 路由 / ElMessage 为受控 mock——分流接线与页面恢复行为在本层锁定，
 * 换码与落地细节分别在 lib 与 store 用例里覆盖。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'

const routerPush = vi.hoisted(() => vi.fn())

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush })
}))

const elMessage = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn()
}))

vi.mock('element-plus', async importOriginal => {
  const actual = await importOriginal<typeof import('element-plus')>()
  return { ...actual, ElMessage: elMessage }
})

const authStoreMock = vi.hoisted(() => ({
  login: vi.fn(),
  casdoorLogin: vi.fn(),
  userRole: 'functional_dept' as string | null,
  userDepartment: '教务处'
}))

vi.mock('@/features/auth/model/store', () => ({
  useAuthStore: () => authStoreMock
}))

vi.mock('@/features/auth/lib/casdoor', async () => {
  const { ref } = await import('vue')
  return {
    casdoorAvailable: ref(false),
    consumeCasdoorCallback: vi.fn(() => null),
    validateCasdoorState: vi.fn(() => true),
    completeCasdoorLogin: vi.fn(async () => ({ success: false })),
    fetchCasdoorStatus: vi.fn(async () => null),
    startCasdoorLogin: vi.fn(async () => '')
  }
})

vi.mock('@/features/auth/lib/dingtalk', async () => {
  const { ref } = await import('vue')
  return {
    dingTalkLoginError: ref<string | null>(null),
    dingTalkQrPhase: ref<'idle'>('idle'),
    dingTalkQrError: ref(''),
    dingTalkQrAuthUrl: ref(''),
    dingTalkQrAvailable: ref(false),
    isDingTalkContainer: vi.fn(() => false),
    consumeDingTalkQrCallback: vi.fn(() => null),
    validateDingTalkQrState: vi.fn(() => true),
    completeDingTalkQrLogin: vi.fn(async () => ({ success: false })),
    probeDingTalkQrStatus: vi.fn(async () => false),
    startDingTalkQrLogin: vi.fn(async () => false)
  }
})

vi.mock('@/features/admin/api/announcementApi', () => ({
  announcementApi: {
    listPublic: vi.fn(async () => ({ content: [] }))
  }
}))

import LoginView from '@/features/auth/ui/LoginView.vue'
import {
  casdoorAvailable,
  completeCasdoorLogin,
  consumeCasdoorCallback,
  fetchCasdoorStatus,
  startCasdoorLogin,
  validateCasdoorState
} from '@/features/auth/lib/casdoor'
import {
  completeDingTalkQrLogin,
  consumeDingTalkQrCallback,
  dingTalkLoginError,
  dingTalkQrAuthUrl,
  dingTalkQrAvailable,
  dingTalkQrError,
  probeDingTalkQrStatus,
  startDingTalkQrLogin,
  validateDingTalkQrState,
  isDingTalkContainer
} from '@/features/auth/lib/dingtalk'
import { DINGTALK_QR_STATE_STORAGE_KEY } from '@/features/auth/lib/loginCallback'

// jsdom 不加载图片资源：Stub 让 preloadImages 立即完成，onMounted 才能走到分流逻辑
class StubImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private _src = ''
  set src(value: string) {
    this._src = value
    Promise.resolve().then(() => this.onload?.())
  }
  get src(): string {
    return this._src
  }
}
vi.stubGlobal('Image', StubImage)

// LoginForm 换成带插槽的受控 stub：options-append 插槽里的两个入口按钮需要真实渲染
const LoginFormStub = defineComponent({
  name: 'LoginFormStub',
  methods: {
    resetErrorCount() {},
    incrementErrorCount() {}
  },
  template: '<div class="login-form-stub"><slot name="options-append" /></div>'
})

const statusEnabled = {
  enabled: true,
  configured: true,
  clientId: 'cas-client-1',
  redirectUri: 'https://sism.example.com/login',
  host: 'https://cas.cduestc.cn'
}

const statusDisabled = {
  enabled: false,
  configured: false,
  clientId: '',
  redirectUri: '',
  host: ''
}

const flushBoot = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}

const mountLogin = async (): Promise<VueWrapper> => {
  const wrapper = mount(LoginView, {
    global: {
      stubs: {
        LoginForm: LoginFormStub,
        'el-alert': { template: '<div class="el-alert-stub"><slot name="title" /><slot /></div>' }
      }
    }
  })
  await flushBoot()
  return wrapper
}

describe('LoginView 登录回跳分流（D04）与失败恢复（D05）', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    window.history.replaceState(null, '', '/login')
    sessionStorage.clear()
    casdoorAvailable.value = false
    dingTalkQrAvailable.value = false
    dingTalkQrAuthUrl.value = ''
    dingTalkQrError.value = ''
    dingTalkLoginError.value = null
    authStoreMock.userRole = 'functional_dept'
    authStoreMock.userDepartment = '教务处'
    vi.mocked(fetchCasdoorStatus).mockResolvedValue(null)
    vi.mocked(startCasdoorLogin).mockResolvedValue('')
    vi.mocked(startDingTalkQrLogin).mockResolvedValue(false)
    vi.mocked(probeDingTalkQrStatus).mockResolvedValue(false)
    vi.mocked(consumeCasdoorCallback).mockReturnValue(null)
    vi.mocked(consumeDingTalkQrCallback).mockReturnValue(null)
    vi.mocked(validateCasdoorState).mockReturnValue(true)
    vi.mocked(validateDingTalkQrState).mockReturnValue(true)
    vi.mocked(completeCasdoorLogin).mockResolvedValue({ success: false })
    vi.mocked(completeDingTalkQrLogin).mockResolvedValue({ success: false })
    vi.mocked(isDingTalkContainer).mockReturnValue(false)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    window.history.replaceState(null, '', '/login')
  })

  it('Casdoor 正常回调：消费 code 换码成功，非战略部落 /dashboard，钉钉通道不被触碰', async () => {
    window.history.replaceState(null, '', '/login?code=c-1&state=casdoor_s1')
    vi.mocked(consumeCasdoorCallback).mockReturnValue({ code: 'c-1', state: 'casdoor_s1' })
    vi.mocked(completeCasdoorLogin).mockResolvedValue({ success: true })

    wrapper = await mountLogin()
    await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith('/dashboard'))

    expect(consumeCasdoorCallback).toHaveBeenCalledTimes(1)
    expect(validateCasdoorState).toHaveBeenCalledWith('casdoor_s1')
    expect(completeCasdoorLogin).toHaveBeenCalledTimes(1)
    expect(completeCasdoorLogin).toHaveBeenCalledWith('c-1')
    expect(elMessage.success).toHaveBeenCalledWith('欢迎回来，教务处')
    // 成功路径不初始化入口（与旧行为一致，即将跳走）
    expect(fetchCasdoorStatus).not.toHaveBeenCalled()
    expect(startDingTalkQrLogin).not.toHaveBeenCalled()
    // 钉钉回跳消费与换码完全没被碰
    expect(consumeDingTalkQrCallback).not.toHaveBeenCalled()
    expect(completeDingTalkQrLogin).not.toHaveBeenCalled()
  })

  it('Casdoor 正常回调（战略部）：落 /strategic-tasks', async () => {
    window.history.replaceState(null, '', '/login?code=c-2&state=casdoor_s2')
    vi.mocked(consumeCasdoorCallback).mockReturnValue({ code: 'c-2', state: 'casdoor_s2' })
    vi.mocked(completeCasdoorLogin).mockResolvedValue({ success: true })
    authStoreMock.userRole = 'strategic_dept'
    authStoreMock.userDepartment = '战略发展部'

    wrapper = await mountLogin()
    await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith('/strategic-tasks'))

    expect(completeCasdoorLogin).toHaveBeenCalledWith('c-2')
    expect(elMessage.success).toHaveBeenCalledWith('欢迎回来，战略发展部')
  })

  it('Casdoor state 不匹配：保留错误提示、不换码，其余入口初始化继续（失败可重试）', async () => {
    window.history.replaceState(null, '', '/login?code=c-3&state=casdoor_bad')
    vi.mocked(consumeCasdoorCallback).mockReturnValue({ code: 'c-3', state: 'casdoor_bad' })
    vi.mocked(validateCasdoorState).mockReturnValue(false)
    vi.mocked(fetchCasdoorStatus).mockResolvedValue(statusEnabled)
    vi.mocked(startDingTalkQrLogin).mockImplementation(async () => {
      dingTalkQrAvailable.value = true
      return true
    })

    wrapper = await mountLogin()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="casdoor-login"]').exists()).toBe(true)
    )

    expect(completeCasdoorLogin).not.toHaveBeenCalled()
    expect(routerPush).not.toHaveBeenCalled()
    expect(elMessage.error).toHaveBeenCalledWith('统一身份认证失败：回调校验未通过，请重新登录')
    // D05：初始化继续走完——账号密码 + 两个第三方入口都在，无需刷新即可重试
    expect(wrapper.find('.login-form-stub').exists()).toBe(true)
    expect(wrapper.find('[data-testid="switch-to-qr-login"]').exists()).toBe(true)
    expect(fetchCasdoorStatus).toHaveBeenCalledTimes(1)
    expect(startDingTalkQrLogin).toHaveBeenCalledTimes(1)
  })

  it('Casdoor 换码失败（未绑定）：透传后端文案，入口照常探活恢复', async () => {
    window.history.replaceState(null, '', '/login?code=c-4&state=casdoor_s4')
    vi.mocked(consumeCasdoorCallback).mockReturnValue({ code: 'c-4', state: 'casdoor_s4' })
    vi.mocked(completeCasdoorLogin).mockResolvedValue({
      success: false,
      error: '该统一身份账号未绑定系统账号'
    })
    vi.mocked(fetchCasdoorStatus).mockResolvedValue(statusEnabled)

    wrapper = await mountLogin()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="casdoor-login"]').exists()).toBe(true)
    )

    expect(completeCasdoorLogin).toHaveBeenCalledTimes(1)
    expect(routerPush).not.toHaveBeenCalled()
    expect(elMessage.error).toHaveBeenCalledWith('该统一身份账号未绑定系统账号')
    expect(wrapper.find('.login-form-stub').exists()).toBe(true)
  })

  it('钉钉 authCode 回调：钉钉消费换码一次，Casdoor 通道不被触碰，入口探活继续', async () => {
    window.history.replaceState(null, '', '/login?authCode=da-1&state=qr_s1')
    sessionStorage.setItem(DINGTALK_QR_STATE_STORAGE_KEY, 'qr_s1')
    vi.mocked(consumeDingTalkQrCallback).mockReturnValue({ authCode: 'da-1', state: 'qr_s1' })
    vi.mocked(completeDingTalkQrLogin).mockResolvedValue({ success: true })

    wrapper = await mountLogin()
    await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith('/dashboard'))

    expect(consumeDingTalkQrCallback).toHaveBeenCalledTimes(1)
    expect(validateDingTalkQrState).toHaveBeenCalledWith('qr_s1')
    expect(completeDingTalkQrLogin).toHaveBeenCalledTimes(1)
    expect(completeDingTalkQrLogin).toHaveBeenCalledWith('da-1')
    // Casdoor 没有抢先消费（分流前不清参数）
    expect(consumeCasdoorCallback).not.toHaveBeenCalled()
    expect(completeCasdoorLogin).not.toHaveBeenCalled()
    // 钉钉回跳路径不 start 出新二维码（避免冲掉校验 state），只探活
    expect(startDingTalkQrLogin).not.toHaveBeenCalled()
    expect(probeDingTalkQrStatus).toHaveBeenCalledTimes(1)
    // Casdoor 入口可见性照常探活
    expect(fetchCasdoorStatus).toHaveBeenCalledTimes(1)
  })

  it('钉钉 code 回调：Casdoor 没有抢先消费，钉钉换码被调一次、Casdoor 换码没被调', async () => {
    window.history.replaceState(null, '', '/login?code=dc-1&state=qr_s2')
    sessionStorage.setItem(DINGTALK_QR_STATE_STORAGE_KEY, 'qr_s2')
    vi.mocked(consumeDingTalkQrCallback).mockReturnValue({ authCode: 'dc-1', state: 'qr_s2' })
    vi.mocked(completeDingTalkQrLogin).mockResolvedValue({ success: true })

    wrapper = await mountLogin()
    await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith('/dashboard'))

    expect(consumeCasdoorCallback).not.toHaveBeenCalled()
    expect(completeCasdoorLogin).not.toHaveBeenCalled()
    expect(consumeDingTalkQrCallback).toHaveBeenCalledTimes(1)
    expect(completeDingTalkQrLogin).toHaveBeenCalledTimes(1)
    expect(completeDingTalkQrLogin).toHaveBeenCalledWith('dc-1')
  })

  it('两者都未启用：普通登录页，账号密码可用，两个第三方入口都隐藏', async () => {
    vi.mocked(fetchCasdoorStatus).mockResolvedValue(statusDisabled)
    vi.mocked(startDingTalkQrLogin).mockResolvedValue(false)

    wrapper = await mountLogin()
    await vi.waitFor(() => expect(fetchCasdoorStatus).toHaveBeenCalledTimes(1))

    expect(wrapper.find('.login-form-stub').exists()).toBe(true)
    expect(wrapper.find('[data-testid="casdoor-login"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="switch-to-qr-login"]').exists()).toBe(false)
    expect(consumeCasdoorCallback).not.toHaveBeenCalled()
    expect(completeCasdoorLogin).not.toHaveBeenCalled()
    expect(consumeDingTalkQrCallback).not.toHaveBeenCalled()
    expect(completeDingTalkQrLogin).not.toHaveBeenCalled()
    expect(routerPush).not.toHaveBeenCalled()
  })

  it('Casdoor status 接口失败（真实实现吞错返回 null）：入口隐藏，账号密码可用（D05-c 口径）', async () => {
    vi.mocked(fetchCasdoorStatus).mockResolvedValue(null)

    wrapper = await mountLogin()
    await flushBoot()

    expect(casdoorAvailable.value).toBe(false)
    expect(wrapper.find('[data-testid="casdoor-login"]').exists()).toBe(false)
    expect(wrapper.find('.login-form-stub').exists()).toBe(true)
  })

  it('Casdoor 与钉钉同时启用：两个入口同时显示', async () => {
    vi.mocked(fetchCasdoorStatus).mockResolvedValue(statusEnabled)
    vi.mocked(startDingTalkQrLogin).mockImplementation(async () => {
      dingTalkQrAvailable.value = true
      return true
    })

    wrapper = await mountLogin()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="casdoor-login"]').exists()).toBe(true)
    )

    expect(wrapper.find('[data-testid="switch-to-qr-login"]').exists()).toBe(true)
    expect(casdoorAvailable.value).toBe(true)
  })

  it('Casdoor 失败后不刷新即可重试：入口与表单都在，点击入口重新发起授权', async () => {
    window.history.replaceState(null, '', '/login?code=c-5&state=casdoor_s5')
    vi.mocked(consumeCasdoorCallback).mockReturnValue({ code: 'c-5', state: 'casdoor_s5' })
    vi.mocked(completeCasdoorLogin).mockResolvedValue({
      success: false,
      error: '统一身份认证登录失败，请重试'
    })
    vi.mocked(fetchCasdoorStatus).mockResolvedValue(statusEnabled)
    vi.mocked(startDingTalkQrLogin).mockImplementation(async () => {
      dingTalkQrAvailable.value = true
      return true
    })
    vi.mocked(startCasdoorLogin).mockResolvedValue(
      'https://cas.cduestc.cn/login/oauth/authorize?client_id=cas-client-1'
    )

    wrapper = await mountLogin()
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="casdoor-login"]').exists()).toBe(true)
    )

    // 失败提示保留 + 三条登录路径都可用
    expect(elMessage.error).toHaveBeenCalledWith('统一身份认证登录失败，请重试')
    expect(wrapper.find('.login-form-stub').exists()).toBe(true)
    expect(wrapper.find('[data-testid="switch-to-qr-login"]').exists()).toBe(true)

    // 不刷新页面，直接点统一身份认证入口重新发起
    await wrapper.find('[data-testid="casdoor-login"]').trigger('click')
    expect(startCasdoorLogin).toHaveBeenCalledTimes(1)
  })
})
