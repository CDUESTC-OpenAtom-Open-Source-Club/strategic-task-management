<template>
  <div class="login-page">
    <!-- 背景层 - 轮换风景图 -->
    <div class="bg-layer">
      <transition-group name="bg-fade">
        <div
          v-for="(img, index) in bgImages"
          v-show="currentBgIndex === index"
          :key="img.id"
          class="bg-image"
          :style="{ background: img.background }"
        ></div>
      </transition-group>
      <div class="bg-overlay"></div>
    </div>

    <!-- 主内容区 -->
    <div class="login-wrapper">
      <!-- 左侧：学校信息展示区 -->
      <div class="info-panel">
        <div class="school-brand">
          <div class="school-emblem">
            <img
              class="emblem-img"
              src="/sism-logo-header-white.png"
              alt="电子科技大学成都学院徽标"
            />
          </div>
          <div class="school-text">
            <h1 class="school-name">战略指标管理系统</h1>
            <p class="school-name-en">Strategic Indicator Management System</p>
          </div>
        </div>

        <div class="info-content">
          <div class="info-stats">
            <div class="stat-item">
              <div class="stat-value">{{ currentTime }}</div>
              <div class="stat-label">当前时间</div>
            </div>
            <div class="stat-divider"></div>
            <div class="stat-item">
              <div class="stat-value">{{ currentDate }}</div>
              <div class="stat-label">{{ currentWeekday }}</div>
            </div>
          </div>

          <div class="info-notice">
            <div class="notice-header">
              <span class="notice-icon">📢</span>
              <span class="notice-title">系统公告</span>
            </div>
            <ul class="notice-list">
              <li v-for="announcement in loginAnnouncements" :key="announcement.id">
                {{ announcement.title }}
              </li>
            </ul>
          </div>

          <div class="info-links">
            <a href="#" class="info-link">使用手册</a>
            <span class="link-divider">|</span>
            <a href="#" class="info-link">常见问题</a>
            <span class="link-divider">|</span>
            <a href="#" class="info-link">技术支持</a>
          </div>
        </div>
      </div>

      <!-- 右侧：登录表单区 -->
      <div class="login-panel">
        <div class="login-card">
          <div class="login-header">
            <h2 class="login-title">用户登录</h2>
            <p class="login-subtitle">User Login</p>
          </div>

          <el-alert
            v-if="dingTalkBanner"
            type="warning"
            :closable="false"
            show-icon
            class="dingtalk-alert"
          >
            <template #default>
              <div class="dingtalk-alert-body">
                <span>{{ dingTalkBanner }}</span>
                <!-- 钉钉内用户没有本系统密码：免登失败时给扫码兜底入口 -->
                <el-button
                  v-if="qrAvailable"
                  link
                  type="primary"
                  data-testid="dingtalk-banner-switch-qr"
                  class="dingtalk-alert-switch"
                  @click="handleDingTalkQrJump"
                >
                  改用扫码登录
                </el-button>
              </div>
            </template>
          </el-alert>

          <LoginForm
            ref="loginFormRef"
            :loading="loading"
            :error-message="errorMessage"
            @submit="handleSubmit"
            @forgot-password="handleForgotPassword"
          >
            <!-- 钉钉扫码登录入口（整页跳钉钉授权页）：放在「记住账号 / 忘记密码？」同一行 -->
            <template #options-append>
              <el-button
                v-if="qrAvailable"
                link
                type="primary"
                data-testid="switch-to-qr-login"
                @click="handleDingTalkQrJump"
              >
                使用钉钉扫码登录
              </el-button>
              <!-- 学校统一身份认证（Casdoor）入口：后端 enabled 时显示 -->
              <el-button
                v-if="ssoAvailable"
                link
                type="primary"
                data-testid="casdoor-login"
                @click="handleCasdoorJump"
              >
                统一身份认证登录
              </el-button>
            </template>
          </LoginForm>

          <div class="login-footer">
            <div class="footer-status">
              <span class="status-indicator" :class="{ online: systemOnline }"></span>
              <span>{{ systemOnline ? '系统运行正常' : '系统维护中' }}</span>
            </div>
          </div>
        </div>

        <div class="copyright">
          <p>© 2024-{{ new Date().getFullYear() }} 战略发展部 版权所有</p>
          <p class="app-version">{{ APP_VERSION_LABEL }}</p>
          <p>
            <a
              href="https://beian.miit.gov.cn/"
              target="_blank"
              rel="noopener noreferrer"
              class="icp-link"
            >
              蜀ICP备2025177084号
            </a>
          </p>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '@/features/auth/model/store'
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
  isDingTalkContainer,
  probeDingTalkQrStatus,
  startDingTalkQrLogin,
  validateDingTalkQrState
} from '@/features/auth/lib/dingtalk'
import LoginForm from './LoginForm.vue'
import { resolveLoginCallback } from '@/features/auth/lib/loginCallback'
import { announcementApi } from '@/features/admin/api/announcementApi'
import { APP_VERSION_LABEL } from '@/shared/config/app-version'

const router = useRouter()
const authStore = useAuthStore()

// 钉钉容器内免登失败时的提示（该场景下用户无法走账号密码登录）
const dingTalkBanner = computed(() => {
  if (!isDingTalkContainer()) {
    return ''
  }
  return dingTalkLoginError.value || ''
})

// ==================== 钉钉扫码登录（2026-11-29 定稿：整页跳钉钉授权页） ====================
// 用户拍板：不搞中间卡片/内嵌二维码——点「使用钉钉扫码登录」直接整页跳转钉钉授权页，
// 扫码确认后钉钉回跳本页（URL 带 authCode/state），boot 消费换码完成登录。

const qrAvailable = computed(() => dingTalkQrAvailable.value)

/**
 * 点「使用钉钉扫码登录」：直接整页跳转钉钉授权页（扫码确认后自动回跳本页完成登录）。
 * 授权参数未就绪（status 探活未完成）时兜底再拉一次；仍无参数则表单报错。
 */
const handleDingTalkQrJump = async (): Promise<void> => {
  await startDingTalkQrLogin()
  if (dingTalkQrAuthUrl.value) {
    window.location.href = dingTalkQrAuthUrl.value
    return
  }
  errorMessage.value = '钉钉扫码登录暂不可用，请稍后重试或使用账号密码登录'
  ElMessage.error(errorMessage.value)
}

// ==================== 学校统一身份认证（Casdoor，2026-12-15 接入） ====================
// 与钉钉扫码同构：点入口整页跳学校 Casdoor 授权页，授权后回跳本页
// （URL 带 code/state），boot 消费换码完成登录。state 前缀 casdoor_，
// 用于与钉钉回跳（authCode）区分，避免两套回跳消费互相误伤。

const ssoAvailable = computed(() => casdoorAvailable.value)

/** 点「统一身份认证登录」：探活 + 拼授权 URL 整页跳转；失败表单报错 */
const handleCasdoorJump = async (): Promise<void> => {
  const authorizeUrl = await startCasdoorLogin()
  if (authorizeUrl) {
    window.location.href = authorizeUrl
    return
  }
  errorMessage.value = '统一身份认证暂不可用，请稍后重试或使用账号密码登录'
  ElMessage.error(errorMessage.value)
}

/**
 * 页面挂载：消费统一身份认证回跳（resolveLoginCallback 已判定归属 Casdoor 才调用）。
 * 返回 true 表示登录成功（即将跳转）；state 校验失败或换码失败只保留错误提示并
 * 返回 false，调用方继续完成其余初始化（D05 失败恢复：无需刷新即可重试）。
 */
const bootCasdoorLogin = async (): Promise<boolean> => {
  const callback = consumeCasdoorCallback()
  if (!callback) {
    return false
  }
  if (!validateCasdoorState(callback.state)) {
    errorMessage.value = '统一身份认证失败：回调校验未通过，请重新登录'
    ElMessage.error(errorMessage.value)
    return false
  }
  const result = await completeCasdoorLogin(callback.code)
  if (result.success) {
    finishLoginSuccess()
    return true
  }
  errorMessage.value = result.error || '统一身份认证登录失败，请重试'
  ElMessage.error(errorMessage.value)
  return false
}

/** 登录成功统一落地：表单/扫码两条路径共用（跳转按角色，与旧逻辑一致） */
const finishLoginSuccess = (): void => {
  loginFormRef.value?.resetErrorCount()
  errorMessage.value = ''
  ElMessage.success(`欢迎回来，${authStore.userDepartment}`)
  const defaultRoute = authStore.userRole === 'strategic_dept' ? '/strategic-tasks' : '/dashboard'
  router.push(defaultRoute)
}

/**
 * 页面挂载：消费已确认归属钉钉的扫码回跳（resolveLoginCallback 判定后调用）。
 * 干净进入 / 归属不明的回跳不进这里（消费函数兼容 authCode/code，会误清参数），
 * 由 initThirdPartyEntries 走探活出码。本函数自己绝不 start 出新 state——
 * 探活用 probe（不碰 state 存储），避免把「跳转前保存的校验值」冲掉。
 */
const bootDingTalkQrLogin = async (): Promise<void> => {
  const callback = consumeDingTalkQrCallback()
  if (!callback) {
    // 分流判了钉钉但回跳参数已被清（如消费后手动刷新）：按干净进入处理
    await startDingTalkQrLogin()
    return
  }
  // 探活不碰 state：只为恢复「使用钉钉扫码登录」链接的可见性
  await probeDingTalkQrStatus()
  if (!validateDingTalkQrState(callback.state)) {
    errorMessage.value = '扫码登录失败：回调校验未通过，请重新点击「使用钉钉扫码登录」'
    ElMessage.error(errorMessage.value)
    return
  }
  const result = await completeDingTalkQrLogin(callback.authCode)
  if (result.success) {
    finishLoginSuccess()
  } else {
    errorMessage.value = result.error || dingTalkQrError.value || '扫码登录失败，请重试'
    ElMessage.error(errorMessage.value)
  }
}

/**
 * 统一身份认证入口可见性探活：enabled && configured 才显示，
 * status 失败或关闭时隐藏且账号密码可用（静默失败，不阻塞首屏）。
 */
const probeCasdoorEntry = async (): Promise<void> => {
  const status = await fetchCasdoorStatus()
  casdoorAvailable.value = Boolean(status?.enabled && status?.configured)
}

/**
 * 第三方登录入口初始化（干净进入 / Casdoor 回跳消费失败后的恢复路径共用）：
 * 钉钉扫码探活出码 + 统一身份认证入口探活，均静默失败（入口保持隐藏，账号密码可用）。
 */
const initThirdPartyEntries = async (): Promise<void> => {
  void startDingTalkQrLogin()
  await probeCasdoorEntry()
}

// Background rotation
interface BgImage {
  id: number
  background: string
  label?: string
}

const bgImages = ref<BgImage[]>([])
const currentBgIndex = ref(0)
let bgInterval: ReturnType<typeof setInterval> | null = null
const loginAnnouncements = ref<
  Array<{
    id: number
    title: string
  }>
>([
  { id: 1, title: '2025年度战略指标填报工作已启动' },
  { id: 2, title: '请各部门于12月15日前完成数据提交' },
  { id: 3, title: '系统维护时间：每周日 02:00-06:00' }
])

const defaultBgImages: BgImage[] = [
  {
    id: 1,
    background:
      'url(https://images.unsplash.com/photo-1562774053-701939374585?w=1920&q=80) center/cover no-repeat',
    label: 'Campus Building'
  },
  {
    id: 2,
    background:
      'url(https://images.unsplash.com/photo-1524995997946-a1c2e315a42f?w=1920&q=80) center/cover no-repeat',
    label: 'University Library'
  },
  {
    id: 3,
    background:
      'url(https://images.unsplash.com/photo-1541339907198-e08756dedf3f?w=1920&q=80) center/cover no-repeat',
    label: 'Graduation Ceremony'
  },
  {
    id: 4,
    background:
      'url(https://images.unsplash.com/photo-1498243691581-b145c3f54a5a?w=1920&q=80) center/cover no-repeat',
    label: 'Historic Hall'
  },
  {
    id: 5,
    background:
      'url(https://images.unsplash.com/photo-1571260899304-425eee4c7efc?w=1920&q=80) center/cover no-repeat',
    label: 'Evening Campus'
  }
]

// Preload background images and wait for completion
const preloadImages = (): Promise<void[]> => {
  const tasks = defaultBgImages.map(
    img =>
      new Promise<void>(resolve => {
        const match = img.background.match(/url\((.*?)\)/)
        if (!match) {
          resolve()
          return
        }
        const imgEl = new Image()
        imgEl.onload = () => resolve()
        imgEl.onerror = () => resolve()
        imgEl.src = match[1]
      })
  )
  return Promise.all(tasks)
}

const startBgRotation = () => {
  bgInterval = setInterval(() => {
    currentBgIndex.value = (currentBgIndex.value + 1) % bgImages.value.length
  }, 8000)
}

// Time display
const currentTime = ref('')
const currentDate = ref('')
const currentWeekday = ref('')
let timeInterval: ReturnType<typeof setInterval> | null = null

const updateTime = () => {
  const now = new Date()
  currentTime.value = now.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
  currentDate.value = now.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  currentWeekday.value = now.toLocaleDateString('zh-CN', { weekday: 'long' })
}

// System status
const systemOnline = ref(true)

// Login state
const loading = ref(false)
const errorMessage = ref('')
const loginFormRef = ref<InstanceType<typeof LoginForm> | null>(null)

interface LoginResultLike {
  success?: boolean
  error?: string
  shouldCountAttempt?: boolean
  isLocked?: boolean
  code?: number
}

function normalizeLoginError(
  payload: LoginResultLike | null | undefined,
  credentials: { account: string; password: string }
): { message: string; shouldCountAttempt: boolean } {
  const account = String(credentials.account || '').trim()
  const password = String(credentials.password || '')
  const rawMessage = String(payload?.error || '').trim()
  const code = Number(payload?.code ?? NaN)

  if (!account) {
    return { message: '请输入账号', shouldCountAttempt: false }
  }

  if (!password) {
    return { message: '请输入密码', shouldCountAttempt: false }
  }

  if (rawMessage.includes('账号已被禁用')) {
    return { message: '当前账号已被禁用，请联系管理员处理。', shouldCountAttempt: false }
  }

  if (
    rawMessage.includes('登录失败次数过多') ||
    rawMessage.includes('账户已被临时锁定') ||
    rawMessage.includes('账户已锁定') ||
    payload?.isLocked
  ) {
    return { message: '登录失败次数过多，请稍后再试或联系管理员。', shouldCountAttempt: false }
  }

  if (
    rawMessage.includes('用户名或密码错误') ||
    rawMessage.includes('账号或密码错误') ||
    rawMessage.includes('请求参数不合法') ||
    code === 2001 ||
    code === 1001
  ) {
    return { message: '账号或密码不正确，请重新输入。', shouldCountAttempt: true }
  }

  if (rawMessage.includes('参数验证失败')) {
    return { message: '请输入正确的账号和密码后再登录。', shouldCountAttempt: false }
  }

  if (
    rawMessage.includes('网络') ||
    rawMessage.includes('超时') ||
    rawMessage.includes('服务器') ||
    rawMessage.includes('请求失败')
  ) {
    return { message: '登录失败，请检查网络或稍后重试。', shouldCountAttempt: false }
  }

  return {
    message: rawMessage || '登录失败，请检查账号和密码后重试。',
    shouldCountAttempt: Boolean(payload?.shouldCountAttempt)
  }
}

// Handle login submit
const handleSubmit = async (credentials: { account: string; password: string }) => {
  loading.value = true
  errorMessage.value = ''

  try {
    const result = await authStore.login({
      account: credentials.account,
      password: credentials.password
    })

    if (result.success) {
      finishLoginSuccess()
    } else {
      const normalizedError = normalizeLoginError(result, credentials)
      if (normalizedError.shouldCountAttempt) {
        loginFormRef.value?.incrementErrorCount()
      }
      errorMessage.value = normalizedError.message
      ElMessage.error(normalizedError.message)
    }
  } catch (error: unknown) {
    const normalizedError = normalizeLoginError(
      {
        error: (error as { message?: string }).message || '登录失败，请检查网络连接'
      },
      credentials
    )
    if (normalizedError.shouldCountAttempt) {
      loginFormRef.value?.incrementErrorCount()
    }
    errorMessage.value = normalizedError.message
    ElMessage.error(normalizedError.message)
  } finally {
    loading.value = false
  }
}

const handleForgotPassword = () => {
  void router.push('/forgot-password')
}

const loadLoginAnnouncements = async () => {
  try {
    const page = await announcementApi.listPublic(0, 3)
    if (Array.isArray(page.content) && page.content.length > 0) {
      loginAnnouncements.value = page.content.map(item => ({
        id: item.id,
        title: item.title
      }))
    }
  } catch (error) {
    // keep fallback static announcements
  }
}

// Lifecycle
onMounted(async () => {
  bgImages.value = defaultBgImages
  await preloadImages() // 等待所有图片加载完成后再启动轮播
  await loadLoginAnnouncements()
  startBgRotation()
  updateTime()
  timeInterval = setInterval(updateTime, 1000)
  // 登录回跳分流（D04）：先用纯函数判归属（不动 URL），再由归属方消费自己的参数。
  // 旧实现 Casdoor 消费函数见 code 就清参数，钉钉的 code 回跳会被抢先清掉。
  // 均不阻塞首屏（接口失败时登录页保持原样）。
  void (async () => {
    const owner = resolveLoginCallback(new URLSearchParams(window.location.search), key =>
      sessionStorage.getItem(key)
    )
    if (owner === 'casdoor') {
      // D05 失败恢复：校验/换码失败只保留提示，继续初始化其余入口（无需刷新即可重试）
      const succeeded = await bootCasdoorLogin()
      if (!succeeded) {
        await initThirdPartyEntries()
      }
      return
    }
    if (owner === 'dingtalk') {
      // 钉钉回跳消费；入口可见性在 boot 内用 probe 恢复（不 start 出新二维码，
      // 避免冲掉跳转前保存的校验 state），Casdoor 入口照常探活
      await bootDingTalkQrLogin()
      await probeCasdoorEntry()
      return
    }
    await initThirdPartyEntries()
  })()
})

onUnmounted(() => {
  if (timeInterval) {
    clearInterval(timeInterval)
  }
  if (bgInterval) {
    clearInterval(bgInterval)
  }
})
</script>

<style scoped>
.dingtalk-alert {
  margin-bottom: 16px;
}

.dingtalk-alert-body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-sm);
  flex-wrap: wrap;
}

.dingtalk-alert-switch {
  flex-shrink: 0;
}

.login-page {
  min-height: 100vh;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family:
    -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial,
    'Microsoft YaHei', sans-serif;
  position: relative;
  overflow: hidden;
}

/* Background layer */
.bg-layer {
  position: absolute;
  inset: 0;
  z-index: 0;
}

.bg-image {
  position: absolute;
  inset: 0;
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  background-color: var(--color-primary-dark);
  transform: scale(1.05);
  transition: transform 10s ease-out;
}

.bg-fade-enter-active,
.bg-fade-leave-active {
  transition: opacity 2s ease;
}

.bg-fade-enter-from,
.bg-fade-leave-to {
  opacity: 0;
}

.bg-overlay {
  position: absolute;
  inset: 0;
  background: linear-gradient(135deg, rgba(43, 109, 231, 0.85) 0%, rgba(64, 158, 255, 0.7) 100%);
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.03) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.03) 1px, transparent 1px);
  background-size: 40px 40px;
}

/* Main container */
.login-wrapper {
  position: relative;
  z-index: 10;
  display: flex;
  width: 100%;
  max-width: 1100px;
  /* 高度锁死（2026-11-29 用户拍板：弹窗太大、底下留空 → 向内容收紧）：
     724px = 钉钉扫码态的内容自然高度（它比账号密码态高，是外框的下限）。
     二维码不能再缩：钉钉二维码页有最小尺寸，实测 260 以下会裁切定位角。
     两种模式共用同一外框，内容在右侧面板内垂直居中（见 .login-card），
     密码态比扫码态矮的部分上下均分，不会在登录按钮下方堆成一整块留白。 */
  height: 724px;
  margin: var(--spacing-xl);
  background: var(--bg-white);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
}

/* Left info panel */
.info-panel {
  flex: 1;
  background: linear-gradient(180deg, var(--color-primary-dark) 0%, #1a4a8a 100%);
  padding: calc(var(--spacing-2xl) * 2) var(--spacing-2xl);
  display: flex;
  flex-direction: column;
  color: var(--bg-white);
  position: relative;
}

.info-panel::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 1px;
  background: linear-gradient(180deg, transparent, var(--color-warning), transparent);
}

/* School brand */
.school-brand {
  display: flex;
  align-items: center;
  gap: var(--spacing-lg);
  margin-bottom: calc(var(--spacing-2xl) * 2);
  padding-bottom: var(--spacing-2xl);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.school-emblem {
  width: 64px;
  height: 64px;
  flex-shrink: 0;
}

.emblem-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.school-text {
  flex: 1;
}

.school-name {
  font-size: 22px;
  font-weight: 700;
  margin: 0 0 var(--spacing-xs) 0;
  letter-spacing: 2px;
  color: var(--bg-white);
}

.school-name-en {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.6);
  margin: 0;
  letter-spacing: 1px;
  text-transform: uppercase;
}

/* Info content */
.info-content {
  flex: 1;
  display: flex;
  flex-direction: column;
}

.info-stats {
  display: flex;
  align-items: center;
  gap: var(--spacing-2xl);
  padding: var(--spacing-2xl);
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: var(--radius-md);
  margin-bottom: var(--spacing-2xl);
}

.stat-item {
  flex: 1;
  text-align: center;
}

.stat-value {
  font-size: 24px;
  font-weight: 600;
  color: var(--color-warning);
  font-family: 'Consolas', 'Monaco', monospace;
  letter-spacing: 1px;
}

.stat-label {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.6);
  margin-top: var(--spacing-xs);
}

.stat-divider {
  width: 1px;
  height: 40px;
  background: rgba(255, 255, 255, 0.2);
}

.info-notice {
  flex: 1;
  padding: var(--spacing-xl);
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-md);
  margin-bottom: var(--spacing-2xl);
}

.notice-header {
  display: flex;
  align-items: center;
  gap: var(--spacing-sm);
  margin-bottom: var(--spacing-lg);
  padding-bottom: var(--spacing-md);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.notice-icon {
  font-size: 16px;
}

.notice-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-warning);
}

.notice-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.notice-list li {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.8);
  padding: var(--spacing-sm) 0;
  padding-left: var(--spacing-lg);
  position: relative;
  line-height: 1.5;
}

.notice-list li::before {
  content: '•';
  position: absolute;
  left: 0;
  color: var(--color-warning);
}

.notice-list li + li {
  border-top: 1px dashed rgba(255, 255, 255, 0.1);
}

.info-links {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-md);
  padding-top: var(--spacing-lg);
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}

.info-link {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.6);
  text-decoration: none;
  transition: color var(--transition-fast);
}

.info-link:hover {
  color: var(--color-warning);
}

.link-divider {
  color: rgba(255, 255, 255, 0.3);
  font-size: 12px;
}

/* Right login panel */
.login-panel {
  width: 420px;
  /* 上下内边距 48 → 24（2026-11-29 配合卡片收紧：给两种登录模式的内容腾出额度） */
  padding: 24px var(--spacing-2xl);
  display: flex;
  flex-direction: column;
  background: var(--bg-white);
}

.login-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  /* 2026-11-29：两种登录模式内容高度不同（钉钉二维码有最小尺寸，缩不下去），
     外框锁同一尺寸后，让内容整体垂直居中，高度差上下均分，
     而不是全堆在登录按钮下方成一整块留白。 */
  justify-content: center;
}

.login-header {
  text-align: center;
  /* 2026-11-29：40 → 28，配合卡片整体收紧 */
  margin-bottom: 28px;
}

.login-title {
  font-size: 24px;
  font-weight: 700;
  color: var(--color-primary-dark);
  margin: 0 0 var(--spacing-sm) 0;
  letter-spacing: 4px;
}

.login-subtitle {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0;
  text-transform: uppercase;
  letter-spacing: 2px;
}

.login-footer {
  /* 原为 margin-top: auto（把页脚推到底，高度差全变成表单下方的留白）；
     改为固定间距，配合 .login-card 的垂直居中 */
  margin-top: var(--spacing-xl);
  padding-top: var(--spacing-2xl);
  border-top: 1px solid var(--border-color);
}

.footer-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-sm);
  font-size: 12px;
  color: var(--text-secondary);
}

.status-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-danger);
}

.status-indicator.online {
  background: var(--color-success);
  box-shadow: 0 0 0 3px rgba(103, 194, 58, 0.2);
}

.copyright {
  text-align: center;
  margin-top: var(--spacing-2xl);
  padding-top: var(--spacing-lg);
  border-top: 1px solid var(--border-color);
}

.copyright p {
  margin: 0;
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1.8;
}

.copyright .icp-link {
  color: var(--text-secondary);
  text-decoration: none;
  transition: color var(--transition-fast);
}

.copyright .icp-link:hover {
  color: var(--color-primary);
}

.copyright .app-version {
  font-weight: 600;
  letter-spacing: 0.5px;
  color: var(--text-secondary);
}

/* Responsive */
@media (max-width: 900px) {
  .login-wrapper {
    flex-direction: column;
    max-width: 480px;
    /* 移动端上下堆叠布局，解除桌面端的高度锁死 */
    height: auto;
    min-height: auto;
  }

  .info-panel {
    padding: var(--spacing-2xl);
  }

  .info-panel::after {
    display: none;
  }

  .school-brand {
    margin-bottom: var(--spacing-2xl);
    padding-bottom: var(--spacing-lg);
  }

  .info-stats {
    margin-bottom: var(--spacing-xl);
    padding: var(--spacing-lg);
  }

  .info-notice {
    display: none;
  }

  .login-panel {
    width: 100%;
    padding: var(--spacing-2xl);
  }

  .login-header {
    margin-bottom: var(--spacing-2xl);
  }
}

@media (max-width: 480px) {
  .login-wrapper {
    margin: 0;
    border-radius: 0;
    height: auto;
    min-height: 100vh;
  }

  .school-emblem {
    width: 48px;
    height: 48px;
  }

  .school-name {
    font-size: 18px;
  }

  .stat-value {
    font-size: 18px;
  }

  .login-title {
    font-size: 20px;
    letter-spacing: 2px;
  }
}
</style>
