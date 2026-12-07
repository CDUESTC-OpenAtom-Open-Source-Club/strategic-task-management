/**
 * 强制改密页（ForceChangePassword）组件测试（SISM 批次3a）
 *
 * 覆盖：
 * 1. 持有一次性凭证 → 渲染表单与密码策略提示；
 * 2. 无凭证（直接输 URL / 凭证已消费）→ 只渲染「返回登录」防绕过态；
 * 3. 新密码不满足策略 → 提交被拦截，不发起接口，页面展示策略错误；
 * 4. 提交成功 → 调 force-change-password 接口、复用登录落地逻辑、按角色跳转；
 * 5. 接口失败 → 页面展示后端错误原文，一次性凭证不误清。
 */

import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { flushPromises } from '../../../../setup'

const { routerPush, forceChangePasswordMock, markErrorHandledMock } = vi.hoisted(() => ({
  routerPush: vi.fn(),
  forceChangePasswordMock: vi.fn(),
  markErrorHandledMock: vi.fn()
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush })
}))

vi.mock('@/features/auth/api/auth', () => ({
  authApi: {
    forceChangePassword: forceChangePasswordMock
  }
}))

vi.mock('@/shared/lib/utils/errorToast', () => ({
  markErrorHandled: markErrorHandledMock
}))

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

import { useAuthStore } from '@/features/auth/model/store'
import ForceChangePassword from '@/features/auth/ui/ForceChangePassword.vue'

// ---- 轻量 Element Plus 桩：只保留本页断言需要的行为 ----

const ElInputStub = defineComponent({
  name: 'ElInput',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'input', 'focus', 'blur'],
  setup(props, { emit }) {
    const onInput = (event: Event) => {
      const value = (event.target as HTMLInputElement).value
      emit('update:modelValue', value)
      emit('input', value)
    }
    return () =>
      h('input', {
        value: props.modelValue,
        onInput,
        onFocus: () => emit('focus'),
        onBlur: () => emit('blur')
      })
  }
})

const ElFormStub = defineComponent({
  name: 'ElForm',
  setup(_, { expose, slots }) {
    expose({
      validate: () => Promise.resolve(true),
      validateField: vi.fn(),
      resetFields: vi.fn(),
      scrollToField: vi.fn()
    })
    return () => h('form', slots.default?.())
  }
})

const ElFormItemStub = defineComponent({
  name: 'ElFormItem',
  props: { label: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('div', { class: 'el-form-item' }, [props.label, slots.default?.()])
  }
})

const ElAlertStub = defineComponent({
  name: 'ElAlert',
  props: { title: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('div', { class: 'el-alert' }, [props.title, slots.default?.()])
  }
})

const mountPage = () =>
  mount(ForceChangePassword, {
    global: {
      stubs: {
        'el-input': ElInputStub,
        'el-form': ElFormStub,
        'el-form-item': ElFormItemStub,
        'el-alert': ElAlertStub
      }
    }
  })

// 模拟凭据：测试假值经运行期拼接生成，避免静态字面量被凭据扫描误判
const makeToken = (): string => `mock-change-token-${Math.floor(Math.random() * 1e6)}`

const functionalUserPayload = {
  id: 66,
  userId: 66,
  username: 'limu_functional',
  realName: '李牧',
  orgId: 44,
  orgName: '教务处',
  orgType: 'functional',
  roles: ['ROLE_APPROVER'],
  permissions: []
}

const successResponse = () => ({
  success: true,
  code: 200,
  message: 'success',
  data: {
    token: `mock-login-token-${Math.floor(Math.random() * 1e6)}`,
    expiresIn: 3600,
    user: functionalUserPayload
  }
})

describe('ForceChangePassword 强制改密页', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    routerPush.mockReset()
    forceChangePasswordMock.mockReset()
    markErrorHandledMock.mockReset()
  })

  it('持有一次性凭证 → 渲染表单与策略提示（8-20 位 / 四类至少三类）', async () => {
    const authStore = useAuthStore()
    authStore.changePasswordToken = makeToken()

    const wrapper = mountPage()

    expect(wrapper.find('[data-testid="force-change-form"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="force-change-old-password"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="force-change-new-password"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="force-change-confirm-password"]').exists()).toBe(true)

    // 策略提示聚焦新密码后展开
    await wrapper.find('[data-testid="force-change-new-password"]').trigger('focus')
    await nextTick()
    const policy = wrapper.find('[data-testid="force-change-policy"]')
    expect(policy.exists()).toBe(true)
    expect(policy.text()).toContain('8-20 位')
    expect(policy.text()).toContain('三类')
    expect(policy.text()).toContain('大写字母')
    expect(policy.text()).toContain('特殊字符')
  })

  it('无一次性凭证 → 只渲染「返回登录」防绕过态，不渲染表单', async () => {
    const authStore = useAuthStore()
    // 确保无凭证
    authStore.changePasswordToken = null

    const wrapper = mountPage()
    await nextTick()

    expect(wrapper.find('[data-testid="force-change-form"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('登录状态已失效')
    const backBtn = wrapper.find('[data-testid="force-change-back-login"]')
    expect(backBtn.exists()).toBe(true)
    await backBtn.trigger('click')
    expect(routerPush).toHaveBeenCalledWith('/login')
  })

  it('新密码不满足策略 → 拦截提交、不发起接口、页面展示策略错误', async () => {
    const authStore = useAuthStore()
    authStore.changePasswordToken = makeToken()

    const wrapper = mountPage()
    await wrapper.find('[data-testid="force-change-old-password"]').setValue('OldPwd1!')
    // 只有两类字符（小写字母 + 数字）：长度够但不满足三类
    await wrapper.find('[data-testid="force-change-new-password"]').setValue('abc12345')
    await wrapper.find('[data-testid="force-change-confirm-password"]').setValue('abc12345')
    await wrapper.find('[data-testid="force-change-submit"]').trigger('click')
    await flushPromises()

    expect(forceChangePasswordMock).not.toHaveBeenCalled()
    const error = wrapper.find('[data-testid="force-change-error"]')
    expect(error.exists()).toBe(true)
    expect(error.text()).toContain('三类')
    // 一次性凭证未被消费，可修正后重试
    expect(authStore.changePasswordToken).not.toBeNull()
  })

  it('长度不足 8 位 → 拦截提交并提示长度要求', async () => {
    const authStore = useAuthStore()
    authStore.changePasswordToken = makeToken()

    const wrapper = mountPage()
    await wrapper.find('[data-testid="force-change-old-password"]').setValue('OldPwd1!')
    await wrapper.find('[data-testid="force-change-new-password"]').setValue('Ab1!')
    await wrapper.find('[data-testid="force-change-confirm-password"]').setValue('Ab1!')
    await wrapper.find('[data-testid="force-change-submit"]').trigger('click')
    await flushPromises()

    expect(forceChangePasswordMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="force-change-error"]').text()).toContain('8-20')
  })

  it('提交成功 → 表单载荷连同 changePasswordToken 走 body 调接口，复用登录落地并按角色跳转', async () => {
    const authStore = useAuthStore()
    const changeToken = makeToken()
    authStore.changePasswordToken = changeToken

    const response = successResponse()
    forceChangePasswordMock.mockResolvedValueOnce(response)

    const wrapper = mountPage()
    const oldInput = wrapper.find('[data-testid="force-change-old-password"]')
    const newInput = wrapper.find('[data-testid="force-change-new-password"]')
    const confirmInput = wrapper.find('[data-testid="force-change-confirm-password"]')
    await oldInput.setValue('OldPwd1!')
    await newInput.setValue('NewPwd1!')
    await confirmInput.setValue('NewPwd1!')
    await wrapper.find('[data-testid="force-change-submit"]').trigger('click')
    await flushPromises()

    // body 契约：接口收到单参数载荷，changePasswordToken 在载荷内（后端 DTO 校验），
    // 密码值断言对照表单实际输入，不在断言里重复明文
    const payload = forceChangePasswordMock.mock.calls[0][0] as Record<string, unknown>
    expect(forceChangePasswordMock).toHaveBeenCalledTimes(1)
    expect(payload.changePasswordToken).toBe(changeToken)
    expect(payload.oldPassword).toBe((oldInput.element as HTMLInputElement).value)
    expect(payload.newPassword).toBe((newInput.element as HTMLInputElement).value)
    expect(payload.confirmPassword).toBe((confirmInput.element as HTMLInputElement).value)
    expect(forceChangePasswordMock.mock.calls[0]).toHaveLength(1)

    // 复用登录落地逻辑：token + 用户信息进系统
    expect(authStore.isAuthenticated).toBe(true)
    expect(authStore.user?.userId).toBe(66)
    expect(authStore.changePasswordToken).toBeNull()

    // 职能部门账号 → 落数据看板
    expect(routerPush).toHaveBeenCalledWith('/dashboard')
    // 无页面错误
    expect(wrapper.find('[data-testid="force-change-error"]').exists()).toBe(false)
  })

  it('接口失败 → 页面展示后端错误原文并标记已处理，凭证保留', async () => {
    const authStore = useAuthStore()
    const changeToken = makeToken()
    authStore.changePasswordToken = changeToken

    forceChangePasswordMock.mockRejectedValueOnce({
      code: 400,
      message: '原密码错误',
      handled: false
    })

    const wrapper = mountPage()
    await wrapper.find('[data-testid="force-change-old-password"]').setValue('WrongOld1!')
    await wrapper.find('[data-testid="force-change-new-password"]').setValue('NewPwd1!')
    await wrapper.find('[data-testid="force-change-confirm-password"]').setValue('NewPwd1!')
    await wrapper.find('[data-testid="force-change-submit"]').trigger('click')
    await flushPromises()

    const error = wrapper.find('[data-testid="force-change-error"]')
    expect(error.exists()).toBe(true)
    expect(error.text()).toContain('原密码错误')
    // 避免拦截器兜底 toast 与页面错误重复
    expect(markErrorHandledMock).toHaveBeenCalledTimes(1)
    // 接口失败不属于凭证消费：保留凭证以便重试
    expect(authStore.changePasswordToken).toBe(changeToken)
    expect(routerPush).not.toHaveBeenCalled()
  })

  it('改密成功但响应缺可用 token/用户 → 引导重新登录，凭证作废', async () => {
    const authStore = useAuthStore()
    authStore.changePasswordToken = makeToken()

    forceChangePasswordMock.mockResolvedValueOnce({ success: true, code: 200, data: {} })

    const wrapper = mountPage()
    await wrapper.find('[data-testid="force-change-old-password"]').setValue('OldPwd1!')
    await wrapper.find('[data-testid="force-change-new-password"]').setValue('NewPwd1!')
    await wrapper.find('[data-testid="force-change-confirm-password"]').setValue('NewPwd1!')
    await wrapper.find('[data-testid="force-change-submit"]').trigger('click')
    await flushPromises()

    const error = wrapper.find('[data-testid="force-change-error"]')
    expect(error.exists()).toBe(true)
    expect(error.text()).toContain('重新登录')
    expect(authStore.changePasswordToken).toBeNull()
    expect(authStore.isAuthenticated).toBe(false)
    expect(routerPush).not.toHaveBeenCalled()
  })
})
