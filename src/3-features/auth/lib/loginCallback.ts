/**
 * 登录回跳分流（2026-12-16 D04）：先判归属、再各自消费
 *
 * 背景：统一身份认证（Casdoor）与钉钉扫码的回跳都落在 /login，且授权码参数名
 * 存在交叠（Casdoor 带 code/state，钉钉整页跳转带 authCode/state、旧通道兼容
 * code/state）。旧实现 consumeCasdoorCallback 见 code 就清参数，钉钉的 code
 * 回跳会被 Casdoor 抢先清掉。本模块用纯函数先判归属，页面再按归属调用对应
 * 通道自己的消费函数（清理参数 / 换码都只在归属确认后发生）。
 *
 * 纯函数约束：只读入参，不改 URL、不清参数、不发请求——无法归属的回跳
 * （如过期重放、伪造参数）保持原样，等用户重新发起。
 */

/** Casdoor 授权 state 的固定前缀（generateStateToken 生成时带上） */
export const CASDOOR_STATE_PREFIX = 'casdoor_'

/** Casdoor 回程 state 校验的 sessionStorage 键（整页跳走再跳回，内存态丢失） */
export const CASDOOR_STATE_STORAGE_KEY = 'sism.casdoor.state'

/** 钉钉扫码整页跳转通道回程 state 校验的 sessionStorage 键（同上） */
export const DINGTALK_QR_STATE_STORAGE_KEY = 'sism.dingtalk.qr.state'

/** 回跳归属：null = 不是任何通道的回跳（含有授权码但无法归属的情况） */
export type LoginCallbackOwner = 'casdoor' | 'dingtalk' | null

/** 读取 sessionStorage 的函数（注入以便纯函数测试） */
export type SessionStorageReader = (key: string) => string | null

/**
 * 判定 /login 上的回跳属于哪条登录通道：
 *
 * - state 带 casdoor_ 前缀 → casdoor（归属按前缀判定；state 与 sessionStorage
 *   保存值是否一致由 Casdoor 消费方校验，校验失败保留提示、不换码、可重试）
 * - 有 authCode 或 code 且 sessionStorage 里存在钉钉授权记录（发起扫码时持久化
 *   的 qr state）→ dingtalk（state 一致性同样由钉钉消费方校验）
 * - 没有授权码（干净进入登录页）→ null
 * - 有授权码但无法归属（无前缀且无钉钉授权记录）→ null：不清参数、不换码
 */
export const resolveLoginCallback = (
  searchParams: URLSearchParams,
  readStoredState: SessionStorageReader
): LoginCallbackOwner => {
  const authCode = searchParams.get('authCode') || ''
  const code = searchParams.get('code') || ''
  const state = searchParams.get('state') || ''

  // 没有授权码：不是任何通道的回跳
  if (!authCode && !code) {
    return null
  }

  // casdoor_ 前缀是 Casdoor 授权 state 独有的，钉钉 qr_ 前缀不会撞上
  if (state.startsWith(CASDOOR_STATE_PREFIX)) {
    return 'casdoor'
  }

  // 钉钉整页跳转通道：跳走前会在 sessionStorage 留下 qr state 记录，
  // 无记录的回跳无法归属（可能是过期重放），不清参数、不换码
  if (readStoredState(DINGTALK_QR_STATE_STORAGE_KEY)) {
    return 'dingtalk'
  }

  // 有授权码但无法归属
  return null
}
