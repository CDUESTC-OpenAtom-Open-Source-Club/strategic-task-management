<template>
  <div class="force-change-password-page">
    <div class="force-change-password-card">
      <div class="header">
        <h1>修改登录密码</h1>
        <p>为保障账号安全，首次登录需先修改密码，修改成功后自动进入系统</p>
      </div>

      <!-- 防绕过：无一次性改密凭证（直接输 URL / 凭证已被消费）→ 只能返回登录页 -->
      <template v-if="!hasChangeToken">
        <el-alert
          type="warning"
          :closable="false"
          show-icon
          title="登录状态已失效"
          description="未获取到密码修改凭证，请返回登录页重新登录。"
          class="status-alert"
        />
        <div class="footer-links">
          <el-button type="primary" data-testid="force-change-back-login" @click="router.push('/login')">
            返回登录
          </el-button>
        </div>
      </template>

      <el-form
        v-else
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        data-testid="force-change-form"
        @submit.prevent
      >
        <el-form-item label="原密码" prop="oldPassword">
          <el-input
            v-model="form.oldPassword"
            type="password"
            show-password
            placeholder="请输入原密码"
            data-testid="force-change-old-password"
          />
        </el-form-item>

        <el-form-item label="新密码" prop="newPassword">
          <el-input
            v-model="form.newPassword"
            type="password"
            show-password
            placeholder="请输入新密码"
            data-testid="force-change-new-password"
            @focus="passwordGuideVisible = true"
            @blur="handlePasswordBlur"
            @input="checkPasswordStrength"
          />
          <transition name="guide-fade">
            <div v-if="showPasswordGuide" class="password-guide" data-testid="force-change-policy">
              <div class="guide-bars">
                <div
                  v-for="barIndex in 3"
                  :key="barIndex"
                  class="guide-bar"
                  :class="barIndex <= activeBarCount ? passwordStrength.class : ''"
                />
              </div>
              <div class="guide-meta">
                <span class="guide-strength" :class="passwordStrength.class">
                  {{ passwordStrength.text || '待检测' }}
                </span>
                <ul class="guide-checklist">
                  <li class="guide-item" :class="{ met: hasValidLength }">
                    <span class="guide-dot" />8-20 位
                  </li>
                  <li
                    v-for="category in categoryChecks"
                    :key="category.key"
                    class="guide-item"
                    :class="{ met: category.met }"
                  >
                    <span class="guide-dot" />{{ category.label }}
                  </li>
                </ul>
              </div>
              <p class="guide-note">{{ passwordPolicyHint }}</p>
            </div>
          </transition>
        </el-form-item>

        <el-form-item label="确认新密码" prop="confirmPassword">
          <el-input
            v-model="form.confirmPassword"
            type="password"
            show-password
            placeholder="请再次输入新密码"
            data-testid="force-change-confirm-password"
          />
        </el-form-item>

        <div class="actions">
          <el-button link @click="handleBackToLogin">返回登录</el-button>
          <el-button
            type="primary"
            :loading="loading"
            data-testid="force-change-submit"
            @click="handleSubmit"
          >
            确认修改并进入系统
          </el-button>
        </div>
      </el-form>

      <!-- 页面级错误：策略拦截 / 接口失败 / 落地失败（凭证已作废时仍在「返回登录」态上方展示） -->
      <el-alert
        v-if="pageError"
        type="error"
        :closable="false"
        show-icon
        class="status-alert"
        :title="pageError"
        data-testid="force-change-error"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { useAuthStore } from '@/features/auth/model/store'
import { authApi } from '@/features/auth/api/auth'
import { markErrorHandled } from '@/shared/lib/utils/errorToast'
import { logger } from '@/shared/lib/utils/logger'
import {
  PASSWORD_POLICY_HINT,
  checkPasswordCategories,
  isPasswordLengthValid,
  validatePasswordPolicy
} from '@/shared/lib/utils/passwordPolicy'
import type { ZXCVBNResult } from 'zxcvbn'

const router = useRouter()
const authStore = useAuthStore()

const formRef = ref<FormInstance>()
const loading = ref(false)
const pageError = ref('')
const passwordGuideVisible = ref(false)

/** 是否持有一次性改密凭证（仅内存 ref，刷新页面后需重新登录获取） */
const hasChangeToken = computed(() => Boolean(authStore.changePasswordToken))

const form = reactive({
  oldPassword: '',
  newPassword: '',
  confirmPassword: ''
})

const validateOldPassword = (_rule: unknown, value: string, callback: (error?: Error) => void) => {
  if (!value) {
    callback(new Error('请输入原密码'))
    return
  }
  callback()
}

const validateNewPassword = (_rule: unknown, value: string, callback: (error?: Error) => void) => {
  if (!value) {
    callback(new Error('请输入新密码'))
    return
  }
  const result = validatePasswordPolicy(value)
  if (!result.valid) {
    callback(new Error(result.error || passwordPolicyHint))
    return
  }
  callback()
}

const validateConfirmPassword = (
  _rule: unknown,
  value: string,
  callback: (error?: Error) => void
) => {
  if (!value) {
    callback(new Error('请再次输入新密码'))
    return
  }
  if (value !== form.newPassword) {
    callback(new Error('两次输入的密码不一致'))
    return
  }
  callback()
}

const rules: FormRules = {
  oldPassword: [{ validator: validateOldPassword, trigger: 'blur' }],
  newPassword: [{ validator: validateNewPassword, trigger: 'blur' }],
  confirmPassword: [{ validator: validateConfirmPassword, trigger: 'blur' }]
}

const passwordPolicyHint = PASSWORD_POLICY_HINT

// ============ 密码强度提示（与个人设置改密 / 重置密码页同款交互） ============

const passwordStrength = ref({
  class: '',
  text: '',
  score: 0
})

let zxcvbnEvaluator: ((password: string, userInputs?: string[]) => ZXCVBNResult) | null = null
let strengthCheckToken = 0

const categoryChecks = computed(() => checkPasswordCategories(form.newPassword))
const hasValidLength = computed(() => isPasswordLengthValid(form.newPassword))

const activeBarCount = computed(() => {
  if (passwordStrength.value.score <= 0) return 0
  if (passwordStrength.value.score === 1) return 1
  if (passwordStrength.value.score === 2) return 2
  return 3
})

const showPasswordGuide = computed(
  () => passwordGuideVisible.value || form.newPassword.length > 0 || form.confirmPassword.length > 0
)

const loadZxcvbn = async () => {
  if (zxcvbnEvaluator) {
    return zxcvbnEvaluator
  }
  const module = await import('zxcvbn')
  zxcvbnEvaluator = module.default
  return zxcvbnEvaluator
}

const applyStrengthState = (score: number) => {
  if (score <= 1) {
    passwordStrength.value = { class: 'weak', text: '弱', score }
    return
  }
  if (score <= 3) {
    passwordStrength.value = { class: 'medium', text: '中等', score }
    return
  }
  passwordStrength.value = { class: 'strong', text: '强', score }
}

const checkPasswordStrength = async (password: string) => {
  passwordGuideVisible.value = true
  const currentToken = ++strengthCheckToken

  if (!password) {
    passwordStrength.value = { class: '', text: '', score: 0 }
    return
  }

  try {
    const evaluate = await loadZxcvbn()
    const result = evaluate(password)
    if (currentToken !== strengthCheckToken) return
    applyStrengthState(result.score)
  } catch {
    // zxcvbn 加载失败时按「长度合规 + 命中类别数」降级打分
    const score =
      (isPasswordLengthValid(password) ? 1 : 0) +
      checkPasswordCategories(password).filter(item => item.met).length
    if (currentToken !== strengthCheckToken) return
    applyStrengthState(score)
  }
}

const handlePasswordBlur = () => {
  window.setTimeout(() => {
    if (!form.newPassword && !form.confirmPassword) {
      passwordGuideVisible.value = false
    }
  }, 120)
}

// ============ 提交 ============

const extractErrorMessage = (error: unknown): string => {
  const record = error as { message?: unknown; response?: { data?: { message?: unknown } } } | null
  const serverMessage = record?.response?.data?.message
  if (typeof serverMessage === 'string' && serverMessage.trim()) {
    return serverMessage.trim()
  }
  const rawMessage = typeof record?.message === 'string' ? record.message.trim() : ''
  if (rawMessage && !/^Request failed with status code \d+$/.test(rawMessage)) {
    return rawMessage
  }
  return '密码修改失败，请稍后重试'
}

const handleSubmit = async () => {
  if (!formRef.value || !hasChangeToken.value) {
    return
  }

  try {
    await formRef.value.validate()
  } catch {
    // 字段级错误已由 el-form-item 展示
    return
  }

  // 与 el-form 校验同口径的显式策略兜底（文案与策略提示一致）
  const policyResult = validatePasswordPolicy(form.newPassword)
  if (!policyResult.valid) {
    pageError.value = policyResult.error || passwordPolicyHint
    return
  }

  loading.value = true
  pageError.value = ''
  try {
    const response = await authApi.forceChangePassword({
      // 改密专用令牌走 body（后端 DTO 契约），不放 Authorization 头（scope 会被 JWT 过滤器拒）
      changePasswordToken: authStore.changePasswordToken as string,
      oldPassword: form.oldPassword,
      newPassword: form.newPassword,
      confirmPassword: form.confirmPassword
    })

    // 成功响应与登录响应同构，复用 store 的登录落地逻辑（token + 用户信息）
    const result = await authStore.applyForceChangePasswordSuccess(
      response as Record<string, unknown>
    )
    if (result.success) {
      ElMessage.success(`欢迎回来，${authStore.userDepartment}`)
      const defaultRoute =
        authStore.userRole === 'strategic_dept' ? '/strategic-tasks' : '/dashboard'
      await router.push(defaultRoute)
      return
    }

    // 改密已成功但自动落地失败（响应缺可用 token/用户信息）：凭证已作废，引导重新登录
    pageError.value = '密码已修改，但自动进入系统失败，请使用新密码重新登录'
  } catch (error) {
    // 拦截器已有兜底 toast，这里标记已处理，页面内展示后端原文
    markErrorHandled(error)
    logger.warn('[ForceChangePassword] 修改密码失败:', error)
    pageError.value = extractErrorMessage(error)
  } finally {
    loading.value = false
  }
}

const handleBackToLogin = () => {
  // 返回登录页时丢弃一次性凭证，避免残留
  authStore.logout({ redirect: false })
  void router.push('/login')
}

onBeforeUnmount(() => {
  strengthCheckToken += 1
})
</script>

<style scoped>
.force-change-password-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: linear-gradient(160deg, #f2f6fb 0%, #e4edf8 100%);
}

.force-change-password-card {
  width: min(100%, 520px);
  padding: 32px;
  border-radius: 20px;
  background: #fff;
  box-shadow: 0 24px 60px rgba(20, 46, 89, 0.12);
}

.header {
  margin-bottom: 24px;
}

.header h1 {
  margin: 0 0 8px;
  font-size: 28px;
}

.header p {
  margin: 0;
  color: #5f6b7a;
}

.status-alert {
  margin-bottom: 16px;
}

.actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
}

.password-guide {
  margin: 4px 0 0;
  padding: 14px 16px;
  border-radius: 14px;
  background: #f5f8fc;
  border: 1px solid #d9e4f1;
}

.guide-bars {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-bottom: 10px;
}

.guide-bar {
  height: 8px;
  border-radius: 999px;
  background: #d5deea;
}

.guide-bar.weak {
  background: #e45649;
}

.guide-bar.medium {
  background: #d9922e;
}

.guide-bar.strong {
  background: #2c9c5b;
}

.guide-meta {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}

.guide-strength {
  min-width: 36px;
  font-weight: 600;
}

.guide-strength.weak {
  color: #e45649;
}

.guide-strength.medium {
  color: #d9922e;
}

.guide-strength.strong {
  color: #2c9c5b;
}

.guide-checklist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
  color: #6a7480;
  font-size: 13px;
}

.guide-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.guide-item.met {
  color: #2c9c5b;
}

.guide-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.guide-note {
  margin: 10px 0 0;
  font-size: 12px;
  color: #94a3b8;
}

.guide-fade-enter-active,
.guide-fade-leave-active {
  transition: opacity 0.2s ease;
}

.guide-fade-enter-from,
.guide-fade-leave-to {
  opacity: 0;
}

.footer-links {
  margin-top: 8px;
  text-align: center;
}
</style>
