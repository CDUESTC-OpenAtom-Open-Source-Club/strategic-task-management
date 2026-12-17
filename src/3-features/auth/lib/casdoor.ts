/**
 * 学校统一身份认证（Casdoor，cas.cduestc.cn）OAuth2 登录
 *
 * 职责（与 dingtalk.ts 扫码通道同构）:
 * - 探活后端集成开关（/auth/casdoor/status），决定登录页是否显示入口
 * - 构造学校 Casdoor 授权页跳转 URL（state 自生成 + sessionStorage 持久化防 CSRF）
 * - 消费回跳 code/state，交 store.casdoorLogin 换 SISM 登录态
 *
 * 设计约束:
 * - clientSecret 是后端机密，前端只拿 clientId（公开信息），永不接触 secret
 * - state 校验失败/无 code 时直接视为未走统一身份流程，不报错打断登录页
 */

import { ref } from 'vue'
import { apiClient as api } from '@/shared/api/client'
import { logger } from '@/shared/lib/utils/logger'
import { CASDOOR_STATE_PREFIX, CASDOOR_STATE_STORAGE_KEY } from './loginCallback'

export interface CasdoorStatus {
  enabled: boolean
  configured: boolean
  /** 应用 client_id（公开信息），后端 status 下发 */
  clientId: string
  /** 授权回调地址（后端 status 下发），须与 Casdoor 应用登记完全一致 */
  redirectUri: string
  /** 学校 Casdoor 服务基础地址 */
  host: string
}

export const casdoorError = ref('')
/** 统一身份登录入口是否显示（后端 enabled && configured） */
export const casdoorAvailable = ref(false)
/** 授权参数（后端 status 下发） */
export const casdoorClientId = ref('')
export const casdoorRedirectUri = ref('')
export const casdoorHost = ref('')

export const fetchCasdoorStatus = async (): Promise<CasdoorStatus | null> => {
  try {
    const response = (await api.get('/auth/casdoor/status')) as Record<string, unknown>
    const data = (
      response && typeof response === 'object' && 'data' in response ? response.data : response
    ) as Record<string, unknown> | null
    if (!data || typeof data !== 'object') {
      return null
    }
    return {
      enabled: data.enabled === true,
      configured: data.configured === true,
      clientId: typeof data.clientId === 'string' ? data.clientId.trim() : '',
      redirectUri: typeof data.redirectUri === 'string' ? data.redirectUri.trim() : '',
      host: typeof data.host === 'string' ? data.host.trim() : ''
    }
  } catch (error) {
    logger.warn('[Casdoor] 无法获取统一身份认证状态:', error)
    return null
  }
}

/** 生成随机的 state 参数（CSRF 防护；Math.random 对防重放足够使用） */
const generateStateToken = (): string => {
  const random = Math.random().toString(36).slice(2)
  return `${CASDOOR_STATE_PREFIX}${Date.now().toString(36)}_${random}`
}

const persistState = (state: string): void => {
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.setItem(CASDOOR_STATE_STORAGE_KEY, state)
  }
}

/**
 * 校验回跳 state 与发起授权时保存的一致（CSRF 防护）。
 * 手册：state 回调时原样返回；不匹配视为非法回跳。
 */
export const validateCasdoorState = (state: string): boolean => {
  if (!state || typeof sessionStorage === 'undefined') {
    return false
  }
  return sessionStorage.getItem(CASDOOR_STATE_STORAGE_KEY) === state
}

export interface CasdoorAuthorizeUrlOptions {
  host: string
  clientId: string
  redirectUri: string
  state: string
  /** scope 空格分隔；按手册以 %20 编码 */
  scope?: string
}

/** 构造学校 Casdoor 授权页 URL（整页跳转）。参数不全返回空串（入口不展示）。 */
export const buildCasdoorAuthorizeUrl = (options: CasdoorAuthorizeUrlOptions): string => {
  if (!options.host || !options.clientId || !options.redirectUri) {
    return ''
  }
  const scope = encodeURIComponent(options.scope || 'openid profile email')
  return (
    `${options.host}/login/oauth/authorize` +
    `?client_id=${encodeURIComponent(options.clientId)}` +
    `&redirect_uri=${encodeURIComponent(options.redirectUri)}` +
    `&response_type=code` +
    `&scope=${scope}` +
    `&state=${encodeURIComponent(options.state)}`
  )
}

/**
 * 启动统一身份认证登录：探活集成状态，可用则生成 state、持久化并返回授权 URL。
 * status 接口失败按不可用处理，返回空串（登录页不显示入口/不跳转）。
 */
export const startCasdoorLogin = async (): Promise<string> => {
  const status = await fetchCasdoorStatus()
  if (!status || !status.enabled || !status.configured) {
    casdoorAvailable.value = false
    return ''
  }
  casdoorAvailable.value = true
  casdoorClientId.value = status.clientId
  casdoorRedirectUri.value = status.redirectUri
  casdoorHost.value = status.host

  const state = generateStateToken()
  persistState(state)
  const url = buildCasdoorAuthorizeUrl({
    host: status.host,
    clientId: status.clientId,
    redirectUri: status.redirectUri,
    state
  })
  if (!url) {
    logger.warn('[Casdoor] 授权参数不全，无法跳转统一身份认证')
  }
  return url
}

/**
 * 消费授权回跳：Casdoor 会跳回 redirect_uri?code=..&state=..，
 * 登录页挂载时调用；取到授权码并把回跳参数从地址栏清掉。state 由调用方校验。
 * 只能对 resolveLoginCallback 分流确认归属 Casdoor 的回跳调用（D04）：
 * 钉钉回跳兼容 code 参数名，未分流先消费会把它误清掉。
 */
export const consumeCasdoorCallback = (): { code: string; state: string } | null => {
  if (typeof window === 'undefined') {
    return null
  }
  const search = new URLSearchParams(window.location.search)
  const code = search.get('code') || ''
  const state = search.get('state') || ''
  if (!code) {
    return null
  }
  search.delete('code')
  search.delete('state')
  const query = search.toString()
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + (query ? `?${query}` : '') + window.location.hash
  )
  return { code, state }
}

/**
 * 统一身份登录完成：拿授权码调后端换登录态。成功走 store 的 applyLoginResponse
 * （token / identities 全部落地），失败返回后端语义化错误。
 */
export const completeCasdoorLogin = async (
  code: string
): Promise<{ success: boolean; error?: string }> => {
  if (!code) {
    return { success: false, error: '未取到统一身份授权码' }
  }
  const { useAuthStore } = await import('@/features/auth/model/store')
  const authStore = useAuthStore()
  return authStore.casdoorLogin(code)
}
