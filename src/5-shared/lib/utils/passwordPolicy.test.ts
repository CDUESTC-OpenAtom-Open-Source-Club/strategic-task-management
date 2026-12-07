/**
 * 密码策略校验（passwordPolicy）单元测试
 *
 * SISM 批次3a 统一口径：8-20 位，且大写字母 / 小写字母 / 数字 / 特殊字符至少三类。
 */

import { describe, expect, it } from 'vitest'
import {
  PASSWORD_POLICY_HINT,
  checkPasswordCategories,
  countPasswordCategories,
  isPasswordLengthValid,
  validatePasswordPolicy
} from './passwordPolicy'

describe('validatePasswordPolicy 密码策略校验', () => {
  it('三类及以上字符、长度合规 → 通过', () => {
    expect(validatePasswordPolicy('Abcdefgh1').valid).toBe(true)
    expect(validatePasswordPolicy('Abcdefg!').valid).toBe(true)
    expect(validatePasswordPolicy('abcdefgh1!').valid).toBe(true)
  })

  it('四类字符全命中 → 通过', () => {
    const result = validatePasswordPolicy('Abcdef1!')
    expect(result.valid).toBe(true)
    expect(result.categories).toBe(4)
    expect(result.error).toBeUndefined()
  })

  it('只有两类字符（字母 + 数字）→ 拒绝，提示需三类', () => {
    const result = validatePasswordPolicy('abcdefgh1')
    expect(result.valid).toBe(false)
    expect(result.error).toContain('三类')
    expect(result.categories).toBe(2)
  })

  it('只有两类字符（大小写字母）→ 拒绝', () => {
    const result = validatePasswordPolicy('Abcdefgh')
    expect(result.valid).toBe(false)
    expect(result.categories).toBe(2)
  })

  it('长度不足 8 位 → 拒绝并提示长度要求（即使四类齐全）', () => {
    const result = validatePasswordPolicy('Ab1!cde')
    expect(result.valid).toBe(false)
    expect(result.error).toContain('8-20')
  })

  it('长度超过 20 位 → 拒绝', () => {
    const result = validatePasswordPolicy('Abcdefghij1!@@@@@@@@@@@')
    expect(result.valid).toBe(false)
    expect(result.error).toContain('8-20')
  })

  it('边界：8 位与 20 位合法密码均通过', () => {
    expect(validatePasswordPolicy('Abcdef1!').valid).toBe(true) // 8 位
    expect(validatePasswordPolicy(`${'a'.repeat(17)}B1!`).valid).toBe(true) // 20 位
  })

  it('空密码 → 拒绝', () => {
    expect(validatePasswordPolicy('').valid).toBe(false)
  })

  it('提示文案与校验口径一致（三类字符）', () => {
    expect(PASSWORD_POLICY_HINT).toContain('8-20 位')
    expect(PASSWORD_POLICY_HINT).toContain('三类')
  })
})

describe('checkPasswordCategories / countPasswordCategories', () => {
  it('逐项给出四类字符的命中情况', () => {
    const checks = checkPasswordCategories('Ab1!')
    expect(checks.map(item => item.met)).toEqual([true, true, true, true])
    expect(checks.map(item => item.label)).toEqual(['大写字母', '小写字母', '数字', '特殊字符'])
  })

  it('计数与命中项一致', () => {
    expect(countPasswordCategories('abcdefgh')).toBe(1)
    expect(countPasswordCategories('Abcdefgh')).toBe(2)
    expect(countPasswordCategories('Abcdefg1')).toBe(3)
    expect(countPasswordCategories('')).toBe(0)
  })
})

describe('isPasswordLengthValid', () => {
  it('8-20 位合法，7 / 21 位非法', () => {
    expect(isPasswordLengthValid('a'.repeat(8))).toBe(true)
    expect(isPasswordLengthValid('a'.repeat(20))).toBe(true)
    expect(isPasswordLengthValid('a'.repeat(7))).toBe(false)
    expect(isPasswordLengthValid('a'.repeat(21))).toBe(false)
  })
})
