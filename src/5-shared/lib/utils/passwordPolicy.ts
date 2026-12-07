/**
 * 密码策略（SISM 批次3a：身份鉴别与会话加固）
 *
 * 统一口径：密码长度 8-20 位，且至少包含大写字母、小写字母、数字、特殊字符中的三类。
 * 强制改密页（ForceChangePassword）、个人设置改密（ChangePassword）、重置密码页
 * （ForgotPassword）共用同一校验逻辑与提示文案，避免三处文案漂移。
 */

export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 20
/** 至少命中的字符类别数（大写字母 / 小写字母 / 数字 / 特殊字符） */
export const PASSWORD_MIN_CATEGORIES = 3

/** 面向用户的策略提示文案（与 validatePasswordPolicy 的校验口径一致） */
export const PASSWORD_POLICY_HINT = '密码长度 8-20 位，至少包含大写字母、小写字母、数字、特殊字符中的三类'

const UPPERCASE_PATTERN = /[A-Z]/
const LOWERCASE_PATTERN = /[a-z]/
const DIGIT_PATTERN = /[0-9]/
/** 特殊字符：除字母与数字外的可见字符（空格不计入类别） */
const SPECIAL_PATTERN = /[^A-Za-z0-9\s]/

export type PasswordCategoryKey = 'uppercase' | 'lowercase' | 'digit' | 'special'

const CATEGORY_LABELS: Record<PasswordCategoryKey, string> = {
  uppercase: '大写字母',
  lowercase: '小写字母',
  digit: '数字',
  special: '特殊字符'
}

export interface PasswordCategoryCheck {
  key: PasswordCategoryKey
  label: string
  /** 当前密码是否包含该类别字符 */
  met: boolean
}

export interface PasswordPolicyResult {
  valid: boolean
  /** 命中的字符类别数（0-4） */
  categories: number
  /** 不通过时的面向用户错误文案；通过时为 undefined */
  error?: string
}

/** 逐项检查四类字符的命中情况（供表单 checklist 展示） */
export function checkPasswordCategories(password: string): PasswordCategoryCheck[] {
  return [
    { key: 'uppercase', label: CATEGORY_LABELS.uppercase, met: UPPERCASE_PATTERN.test(password) },
    { key: 'lowercase', label: CATEGORY_LABELS.lowercase, met: LOWERCASE_PATTERN.test(password) },
    { key: 'digit', label: CATEGORY_LABELS.digit, met: DIGIT_PATTERN.test(password) },
    { key: 'special', label: CATEGORY_LABELS.special, met: SPECIAL_PATTERN.test(password) }
  ]
}

/** 统计命中的字符类别数 */
export function countPasswordCategories(password: string): number {
  return checkPasswordCategories(password).filter(item => item.met).length
}

/** 密码长度是否在 8-20 位区间内 */
export function isPasswordLengthValid(password: string): boolean {
  return password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH
}

/**
 * 完整密码策略校验：
 * 1. 长度 8-20 位；
 * 2. 大写字母 / 小写字母 / 数字 / 特殊字符至少命中三类。
 */
export function validatePasswordPolicy(password: string): PasswordPolicyResult {
  const categories = countPasswordCategories(password)

  if (!isPasswordLengthValid(password)) {
    return {
      valid: false,
      categories,
      error: `密码长度需为 ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 位`
    }
  }

  if (categories < PASSWORD_MIN_CATEGORIES) {
    return {
      valid: false,
      categories,
      error: `密码强度不足：至少包含${CATEGORY_LABELS.uppercase}、${CATEGORY_LABELS.lowercase}、${CATEGORY_LABELS.digit}、${CATEGORY_LABELS.special}中的三类`
    }
  }

  return { valid: true, categories }
}
