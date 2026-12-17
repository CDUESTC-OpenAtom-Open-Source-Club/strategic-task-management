/**
 * Unit Tests for 登录回跳分流（resolveLoginCallback）
 *
 * Tests for features/auth/lib/loginCallback.ts：
 * Casdoor 与钉钉扫码的回跳都落在 /login 且授权码参数名交叠（authCode/code），
 * 分流必须先判归属，消费函数只在归属确认后清理参数、发起换码。
 */

import { describe, it, expect } from 'vitest'
import {
  CASDOOR_STATE_STORAGE_KEY,
  DINGTALK_QR_STATE_STORAGE_KEY,
  resolveLoginCallback
} from '@/features/auth/lib/loginCallback'

/** 受控 sessionStorage 读取器：测试里直接给映射表，不依赖全局存储状态 */
const readerOf = (store: Record<string, string>) => (key: string) => store[key] ?? null

const paramsOf = (query: string) => new URLSearchParams(query)

describe('resolveLoginCallback', () => {
  it('没有授权码（干净进入登录页）：返回 null', () => {
    expect(resolveLoginCallback(paramsOf(''), readerOf({}))).toBeNull()
    // 带了无关参数也不是回跳
    expect(resolveLoginCallback(paramsOf('foo=1&state=casdoor_x'), readerOf({}))).toBeNull()
  })

  it('code + state 带 casdoor_ 前缀：归属 casdoor', () => {
    const owner = resolveLoginCallback(
      paramsOf('code=abc&state=casdoor_xyz'),
      readerOf({ [CASDOOR_STATE_STORAGE_KEY]: 'casdoor_xyz' })
    )
    expect(owner).toBe('casdoor')
  })

  it('casdoor_ 前缀 state 与 sessionStorage 不一致仍归属 casdoor：一致性由消费方校验（校验失败不换码、保留提示可重试）', () => {
    // D05 口径：前缀归属后，校验失败要能走到「保留错误提示 + 其余入口初始化」分支
    const owner = resolveLoginCallback(
      paramsOf('code=abc&state=casdoor_stale'),
      readerOf({ [CASDOOR_STATE_STORAGE_KEY]: 'casdoor_other' })
    )
    expect(owner).toBe('casdoor')

    // sessionStorage 里没有记录（新标签页粘贴旧回跳 URL）同样归属 casdoor
    expect(resolveLoginCallback(paramsOf('code=abc&state=casdoor_stale'), readerOf({}))).toBe(
      'casdoor'
    )
  })

  it('authCode + 钉钉授权记录（sessionStorage 有 qr state）：归属 dingtalk', () => {
    const owner = resolveLoginCallback(
      paramsOf('authCode=da1&state=qr_x'),
      readerOf({ [DINGTALK_QR_STATE_STORAGE_KEY]: 'qr_x' })
    )
    expect(owner).toBe('dingtalk')
  })

  it('兼容 code 参数名的钉钉回跳：存在钉钉授权记录时归属 dingtalk', () => {
    const owner = resolveLoginCallback(
      paramsOf('code=dc1&state=qr_x'),
      readerOf({ [DINGTALK_QR_STATE_STORAGE_KEY]: 'qr_x' })
    )
    expect(owner).toBe('dingtalk')
  })

  it('casdoor_ 前缀优先：即使钉钉授权记录也在，casdoor 回跳不被判给钉钉', () => {
    const owner = resolveLoginCallback(
      paramsOf('code=abc&state=casdoor_xyz'),
      readerOf({
        [CASDOOR_STATE_STORAGE_KEY]: 'casdoor_xyz',
        [DINGTALK_QR_STATE_STORAGE_KEY]: 'qr_x'
      })
    )
    expect(owner).toBe('casdoor')
  })

  it('有授权码但无法归属（无 casdoor_ 前缀且无钉钉授权记录）：返回 null，调用方不清参数、不换码', () => {
    expect(resolveLoginCallback(paramsOf('code=abc&state=qr_x'), readerOf({}))).toBeNull()
    expect(resolveLoginCallback(paramsOf('authCode=da1&state=qr_x'), readerOf({}))).toBeNull()
    // state 是随机串、两条记录都缺
    expect(resolveLoginCallback(paramsOf('code=abc&state=random_state'), readerOf({}))).toBeNull()
    // 只有钉钉记录但有 authCode 的「钉钉记录 + 其他 state」仍按钉钉消费方校验兜底
    expect(
      resolveLoginCallback(
        paramsOf('authCode=da1&state=tampered'),
        readerOf({ [DINGTALK_QR_STATE_STORAGE_KEY]: 'qr_x' })
      )
    ).toBe('dingtalk')
  })
})
