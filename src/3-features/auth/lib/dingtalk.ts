/**
 * DingTalk H5 容器免登 (钉钉微应用内自动登录)
 *
 * 职责:
 * - 检测当前页面是否运行在钉钉内置浏览器中
 * - 通过官方 dingtalk-jsapi SDK 申请免登码
 * - 编排"免登码 → 后端换 SISM 登录态"的静默登录流程
 *
 * 设计约束:
 * - SDK 通过 npm 打包进应用（dingtalk-jsapi），不依赖 CDN 脚本加载
 * - 只在钉钉容器内且后端启用钉钉集成时才工作，其余环境一律跳过
 * - 每次页面加载只尝试一次，结果在会话内缓存，避免路由守卫反复触发
 */

import { ref } from 'vue'
import dd from 'dingtalk-jsapi'
import { apiClient as api } from '@/shared/api/client'
import { logger } from '@/shared/lib/utils/logger'
import { DINGTALK_QR_STATE_STORAGE_KEY } from './loginCallback'

const AUTH_CODE_TIMEOUT_MS = 10000

export interface DingTalkAutoLoginResult {
  ok: boolean
  /** 未进入免登流程（非钉钉容器/集成未启用），不算错误 */
  skipped?: boolean
  error?: string
}

/** 最近一次免登失败的原因，供登录页展示（钉钉用户没有本系统密码，无法走账号登录） */
export const dingTalkLoginError = ref<string | null>(null)

export const isDingTalkContainer = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false
  }
  return /DingTalk/i.test(navigator.userAgent)
}

interface DingTalkStatus {
  enabled: boolean
  configured: boolean
  corpId: string
  /** 扫码登录可用（后端 enabled + 凭证 + corpId 齐备），2026-11 新增，旧后端不带时为 false */
  qrLoginEnabled: boolean
  /** 后端下发的扫码回调地址，可能为空串（前端用当前页面地址兜底） */
  qrRedirectUri: string
  /** 应用 appKey（OAuth2 client_id，公开信息），后端下发；旧后端不带时为空串 */
  clientId: string
}

export type { DingTalkStatus }

export const fetchDingTalkStatus = async (): Promise<DingTalkStatus | null> => {
  try {
    const response = (await api.get('/auth/dingtalk/status')) as Record<string, unknown>
    const data = (
      response && typeof response === 'object' && 'data' in response ? response.data : response
    ) as Record<string, unknown> | null
    if (!data || typeof data !== 'object') {
      return null
    }
    return {
      enabled: data.enabled === true,
      configured: data.configured === true,
      corpId: typeof data.corpId === 'string' ? data.corpId.trim() : '',
      qrLoginEnabled: data.qrLoginEnabled === true,
      qrRedirectUri: typeof data.qrRedirectUri === 'string' ? data.qrRedirectUri.trim() : '',
      clientId: typeof data.clientId === 'string' ? data.clientId.trim() : ''
    }
  } catch (error) {
    logger.warn('[DingTalk] 无法获取钉钉集成状态:', error)
    return null
  }
}

/** 钉钉容器就绪（dd.ready），requestAuthCode 必须在 ready 回调后调用 */
const whenDingTalkReady = (): Promise<void> => {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('钉钉容器就绪超时'))
    }, AUTH_CODE_TIMEOUT_MS)
    dd.ready(() => {
      window.clearTimeout(timer)
      resolve()
    })
    dd.error((err: unknown) => {
      window.clearTimeout(timer)
      reject(new Error(`钉钉容器异常: ${JSON.stringify(err)}`))
    })
  })
}

const requestDingTalkAuthCode = async (corpId: string): Promise<string> => {
  await whenDingTalkReady()
  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('获取钉钉免登码超时'))
    }, AUTH_CODE_TIMEOUT_MS)

    dd.runtime.permission.requestAuthCode({
      corpId,
      onSuccess: result => {
        window.clearTimeout(timer)
        resolve(result.code)
      },
      onFail: err => {
        window.clearTimeout(timer)
        reject(new Error(`获取钉钉免登码失败: ${JSON.stringify(err)}`))
      }
    })
  })
}

let autoLoginPromise: Promise<DingTalkAutoLoginResult> | null = null

const performAutoLogin = async (): Promise<DingTalkAutoLoginResult> => {
  if (!isDingTalkContainer()) {
    return { ok: false, skipped: true }
  }

  const status = await fetchDingTalkStatus()
  if (!status || !status.enabled || !status.corpId) {
    logger.debug('[DingTalk] 钉钉集成未启用，跳过免登')
    return { ok: false, skipped: true }
  }

  const authCode = await requestDingTalkAuthCode(status.corpId)
  const { useAuthStore } = await import('@/features/auth/model/store')
  const authStore = useAuthStore()
  const result = await authStore.loginWithDingTalk(authCode)
  if (result.success) {
    logger.debug('[DingTalk] 免登成功:', authStore.userRole)
    return { ok: true }
  }
  return { ok: false, error: result.error }
}

/**
 * 钉钉容器内静默免登。结果在整个页面会话内缓存：
 * 免登失败（如账号未绑定）在同一会话内不会反复请求。
 */
export const tryDingTalkAutoLogin = (): Promise<DingTalkAutoLoginResult> => {
  if (!autoLoginPromise) {
    autoLoginPromise = performAutoLogin().catch(error => {
      const message = (error as { message?: string }).message || '钉钉免登失败，请重新进入应用'
      logger.warn('[DingTalk] 免登流程异常:', message)
      return { ok: false, error: message }
    })

    autoLoginPromise.then(result => {
      if (result.ok) {
        dingTalkLoginError.value = null
      } else if (result.error) {
        dingTalkLoginError.value = result.error
      }
    })
  }
  return autoLoginPromise
}

// ==================== 扫码登录（真实钉钉二维码） ====================

/**
 * 钉钉扫码登录状态机（真实二维码，DTFrameLogin 内嵌 + 整页跳转双通道）。
 *
 * 阶段流转：
 * idle → starting → waiting（二维码就绪，等待手机扫码）
 *      → success（后端换码成功，登录态落地）
 *      → failed（脚本加载失败 / 换码失败 / 未绑定 / 集成异常）
 * waiting --超时--> expired（二维码过期，可刷新重开）
 *
 * 说明：
 * - 二维码由钉钉官方 DTFrameLogin 组件渲染（iframe 内嵌，login.dingtalk.com 域），
 *   扫码确认后组件回调带回 { authCode, state }，校验 state 后走真实的
 *   POST /auth/dingtalk/qr-login 换码。
 * - 「已扫码待确认」中间态在 DTFrameLogin 下无对应事件（确认后才有 success 回调），跳过。
 * - 整页跳转通道：SDK 加载失败时降级为跳转钉钉授权页，钉钉回跳 redirect_uri
 *   带 authCode/state，登录页 onMounted 消费（consumeDingTalkQrCallback + state 校验）。
 * - 不伪造任何登录态；success 只能由后端真实返回产生。
 */

/** 二维码有效期（毫秒）。钉钉官方授权码 5 分钟过期，对齐官方口径 */
const QR_TTL_MS = 300_000

/** 扫码登录授权页（钉钉新版 OAuth2 扫码） */
const DINGTALK_QR_AUTHORIZE_URL = 'https://login.dingtalk.com/oauth2/auth'

export type DingTalkQrPhase =
  | 'idle'
  | 'starting'
  | 'waiting'
  | 'scanned'
  | 'success'
  | 'failed'
  | 'expired'

/** 扫码区块当前阶段，登录页据此渲染 */
export const dingTalkQrPhase = ref<DingTalkQrPhase>('idle')
/** 最近一次扫码失败的原因（后端 message 或本地描述） */
export const dingTalkQrError = ref('')
/** 构造好的整页授权跳转 URL（SDK 加载失败时的降级通道；内嵌模式不使用） */
export const dingTalkQrAuthUrl = ref('')
/** 本次二维码的 state 参数（CSRF 防护），刷新即变化 */
export const dingTalkQrState = ref('')
/** 当前二维码的过期时刻（epoch ms）；0 表示未开始计时 */
export const dingTalkQrExpiresAt = ref(0)
/** 扫码登录是否可用（后端 enabled && configured，复用 status 接口） */
export const dingTalkQrAvailable = ref(false)
/** 扫码登录 client_id（应用 appKey，后端 status 下发） */
export const dingTalkQrClientId = ref('')
/** 扫码回调地址（后端 status 下发，空则前端用当前页面地址兜底） */
export const dingTalkQrRedirectUri = ref('')

/** 生成随机的 state 参数（CSRF 防护；Math.random 对防重放足够使用） */
const generateStateToken = (): string => {
  const random = Math.random().toString(36).slice(2)
  return `qr_${Date.now().toString(36)}_${random}`
}

const persistQrState = (state: string): void => {
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.setItem(DINGTALK_QR_STATE_STORAGE_KEY, state)
  }
}

/**
 * 校验回跳 state 与发起授权时保存的一致（CSRF 防护）。
 * 整页跳转通道必校验；内嵌通道由组件直接比对内存态。
 */
export const validateDingTalkQrState = (state: string): boolean => {
  if (!state || typeof sessionStorage === 'undefined') {
    return false
  }
  return sessionStorage.getItem(DINGTALK_QR_STATE_STORAGE_KEY) === state
}

/**
 * 构造钉钉新版扫码登录授权 URL（整页跳转通道 / 展示用）。
 *
 * 参数名以钉钉新版 OAuth2 扫码为准：
 *   client_id      应用 appKey（即后台的 AppKey，不是 corpId）
 *   redirect_uri   授权后回跳地址，必须与钉钉后台「登录与分享 → 回调域名」登记完全一致
 *   response_type  固定 code
 *   scope          openid（拿到用户身份授权码）
 *   state          原样回带的随机串，回调时校验防 CSRF
 *   prompt         consent（强制展示扫码确认页，即手机端二次确认）
 */
export interface DingTalkQrAuthUrlOptions {
  clientId: string
  corpId?: string
  redirectUri: string
  state: string
}

export const buildDingTalkQrAuthUrl = (options: DingTalkQrAuthUrlOptions): string => {
  const clientId = options.clientId || options.corpId || ''
  if (!clientId || !options.redirectUri) {
    return ''
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: options.redirectUri,
    response_type: 'code',
    scope: 'openid',
    state: options.state,
    prompt: 'consent'
  })
  return `${DINGTALK_QR_AUTHORIZE_URL}?${params.toString()}`
}

/** 扫码回调地址：优先后端下发，缺省用当前页面 origin + /login */
const resolveQrRedirectUri = (status: DingTalkStatus | null): string => {
  if (status?.qrRedirectUri) {
    return status.qrRedirectUri
  }
  if (typeof window === 'undefined') {
    return ''
  }
  return `${window.location.origin}/login`
}

// ==================== 扫码登录（整页跳转模式） ====================
// 2026-11-29 定稿：弃用 DTFrameLogin 内嵌 iframe（用户真实环境下偶发渲染失败/
// 秒变失败态；干净环境 6/6 稳定，判定为第三方 iframe 受浏览器扩展、第三方 Cookie
// 拦截、系统代理影响），改为顶层导航去 login.dingtalk.com/oauth2/auth 授权页，
// 扫码确认后回跳 redirect_uri，由 consumeDingTalkQrCallback 消费。
// 历史包袱已清理：曾首选的 `dingtalk/h5-dingtalk-login/0.1.0/DTFrameLogin.js`
// 是死链（404 XML），备份 `dingding/.../0.21.0/ddlogin.js` 及其参数构造函数一并移除。

/**
 * 刷新（或首次生成）一张二维码：重置 state 与过期时间，回到等待扫码。
 * 纯本地操作，不打后端；二维码本体重绘由组件监听 state 变化触发。
 */
export const refreshDingTalkQr = (): void => {
  dingTalkQrState.value = generateStateToken()
  persistQrState(dingTalkQrState.value)
  dingTalkQrExpiresAt.value = Date.now() + QR_TTL_MS
  dingTalkQrError.value = ''
  dingTalkQrPhase.value = 'waiting'
  dingTalkQrAuthUrl.value = buildDingTalkQrAuthUrl({
    clientId: dingTalkQrClientId.value,
    redirectUri: dingTalkQrRedirectUri.value,
    state: dingTalkQrState.value
  })
}

/**
 * 启动扫码登录：查集成状态决定区块可用性，可用则取授权参数并生成首张二维码。
 * status 接口失败按不可用处理，登录页保持原样（不显示扫码区块）。
 */
/**
 * 探活钉钉集成并回填可用性 / 授权参数（clientId、redirectUri）。
 * **不刷新 state**——回跳消费路径专用（2026-11-29 踩坑：回跳时若走 start 的 refresh
 * 会覆盖跳转前持久化的 state，导致回调校验必然失败）。
 */
export const probeDingTalkQrStatus = async (): Promise<boolean> => {
  const status = await fetchDingTalkStatus()
  // 可见性口径：enabled && configured 即显示（与免登一致）；qrLoginEnabled 是
  // 强开关，需要下线扫码链路时后端可用它关死
  if (!status || !status.enabled || !status.configured) {
    dingTalkQrAvailable.value = false
    return false
  }
  dingTalkQrAvailable.value = true
  // client_id 从后端下发取（status.clientId）；旧后端不带时回退 corpId（同值口径，
  // 该企业内 appKey 与 corpId 一致的场景仍可用），再不行扫码参数构建返回空、UI 报错
  dingTalkQrClientId.value = status.clientId || status.corpId
  dingTalkQrRedirectUri.value = resolveQrRedirectUri(status)
  return true
}

/**
 * 启动扫码登录（干净进入登录页时）：探活 + 生成首个授权参数（含持久化 state）。
 * status 接口失败按不可用处理，登录页保持原样（不显示扫码区块）。
 */
export const startDingTalkQrLogin = async (): Promise<boolean> => {
  dingTalkQrPhase.value = 'starting'
  const ok = await probeDingTalkQrStatus()
  if (!ok) {
    dingTalkQrPhase.value = 'idle'
    return false
  }
  refreshDingTalkQr()
  return true
}

/**
 * 扫码完成：拿授权码调后端换登录态。成功走 store 的 applyLoginResponse
 * （token / identities 全部落地），失败置 failed 并保留后端语义化错误。
 */
export const completeDingTalkQrLogin = async (
  authCode: string
): Promise<{ success: boolean; error?: string }> => {
  if (!authCode) {
    dingTalkQrPhase.value = 'failed'
    dingTalkQrError.value = '未取到扫码授权码，请重新扫码'
    return { success: false, error: dingTalkQrError.value }
  }
  const { useAuthStore } = await import('@/features/auth/model/store')
  const authStore = useAuthStore()
  const result = await authStore.dingTalkQrLogin(authCode)
  if (result.success) {
    dingTalkQrPhase.value = 'success'
    dingTalkQrError.value = ''
    return { success: true }
  }
  dingTalkQrPhase.value = 'failed'
  dingTalkQrError.value = result.error || '扫码登录失败，请刷新二维码重试'
  return result
}

/**
 * 消费扫码回跳（整页跳转通道）：钉钉授权后会跳回 redirect_uri?authCode=..&state=..，
 * 登录页挂载时调用；取到授权码并把回跳参数从地址栏清掉。state 由调用方校验。
 * 只能对 resolveLoginCallback 分流确认归属钉钉的回跳调用（D04）：本函数兼容
 * authCode 与 code 两种参数名，Casdoor 回跳（code/casdoor_ state）若未先分流
 * 会被这里误清掉。
 */
export const consumeDingTalkQrCallback = (): { authCode: string; state: string } | null => {
  if (typeof window === 'undefined') {
    return null
  }
  const search = new URLSearchParams(window.location.search)
  const authCode = search.get('authCode') || search.get('code') || ''
  const state = search.get('state') || ''
  if (!authCode) {
    return null
  }
  search.delete('authCode')
  search.delete('code')
  search.delete('state')
  const query = search.toString()
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + (query ? `?${query}` : '') + window.location.hash
  )
  return { authCode, state }
}
