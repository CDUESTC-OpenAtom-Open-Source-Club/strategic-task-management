import { apiClient as api } from '@/shared/api/client'
import type { LoginCredentials, LoginResponse } from '@/entities/user/model/types'
import type { User } from '@/shared/types'
import type {
  ApiResponse,
  LoginRequest,
  SwitchIdentityRequest,
  SwitchIdentityResponse
} from './types'

export interface UpdateContactInfoRequest {
  email?: string | null
  phone?: string | null
}

export interface PasswordResetSendRequest {
  email: string
}

export interface PasswordResetVerifyRequest {
  email: string
  code: string
}

export interface PasswordResetConfirmRequest {
  email: string
  code: string
  newPassword: string
}

/**
 * 强制改密请求（SISM 批次3a：身份鉴别与会话加固）
 * POST /api/v1/auth/force-change-password
 */
export interface ForceChangePasswordRequest {
  /** 登录响应下发的改密专用令牌（scope=password-change）：body 传递（后端 DTO 契约） */
  changePasswordToken: string
  oldPassword: string
  newPassword: string
  confirmPassword: string
}

/**
 * Authentication API endpoints
 */
export const authApi = {
  /**
   * User login
   * POST /api/auth/login
   *
   * @param credentials - Username and password
   * @returns Login response with token and user info
   */
  async login(credentials: LoginCredentials | LoginRequest): Promise<ApiResponse<LoginResponse>> {
    return api.post('/auth/login', credentials)
  },

  /**
   * User logout
   * POST /api/auth/logout
   *
   * Invalidates the current access token
   */
  async logout(): Promise<ApiResponse<void>> {
    return api.post('/auth/logout')
  },

  /**
   * Refresh access token
   * POST /api/v1/auth/refresh
   *
   * @param refreshToken - Refresh token
   * @returns New access token
   */
  async refreshToken(
    refreshToken: string
  ): Promise<
    ApiResponse<{ accessToken: string; refreshToken: string; expiresIn: number; tokenType: string }>
  > {
    return api.post('/auth/refresh', { refreshToken })
  },

  /**
   * 切换身份：换到同一钉钉账号绑定的另一个部门席位
   * POST /api/v1/auth/dingtalk/switch
   *
   * 响应与登录响应同构，含目标身份的新 token 和 identities。
   * 失败：目标身份不属于当前钉钉账号 → IDENTITY_NOT_ALLOWED；目标账号停用 → 拒绝。
   *
   * @param payload 当前钉钉用户 ID + 目标系统账号 ID
   */
  async switchIdentity(
    payload: SwitchIdentityRequest
  ): Promise<ApiResponse<SwitchIdentityResponse>> {
    return api.post('/auth/dingtalk/switch', payload satisfies SwitchIdentityRequest)
  },

  /**
   * Get current user info
   * GET /api/v1/auth/me
   *
   * @returns Current user information
   */
  async getCurrentUser(): Promise<ApiResponse<User>> {
    return api.get('/auth/me')
  },

  /**
   * User registration
   * POST /api/auth/register
   *
   * @param userData - User registration data
   * @returns Registration response
   */
  async register(userData: {
    username: string
    password: string
    realName: string
    email: string
    phone?: string
    orgId: number
  }): Promise<ApiResponse<{ userId: number; status: string }>> {
    return api.post('/auth/register', userData)
  },

  async updateContactInfo(data: UpdateContactInfoRequest): Promise<ApiResponse<User>> {
    return api.put('/auth/users/me/contact', data)
  },

  async sendResetCode(email: string): Promise<ApiResponse<{ message: string; expiresIn: number }>> {
    return api.post('/auth/password-reset/send', { email } satisfies PasswordResetSendRequest)
  },

  async verifyResetCode(
    email: string,
    code: string
  ): Promise<ApiResponse<{ valid: boolean; message: string }>> {
    return api.post('/auth/password-reset/verify', {
      email,
      code
    } satisfies PasswordResetVerifyRequest)
  },

  async confirmResetPassword(
    email: string,
    code: string,
    newPassword: string
  ): Promise<ApiResponse<{ message: string }>> {
    return api.post('/auth/password-reset/confirm', {
      email,
      code,
      newPassword
    } satisfies PasswordResetConfirmRequest)
  },

  /**
   * 强制改密（SISM 批次3a：首次登录 / 密码被重置后的强制改密）
   * POST /api/v1/auth/force-change-password
   *
   * 改密专用令牌走 body（后端 DTO 契约 ForceChangePasswordRequest.changePasswordToken）。
   * 不放 Authorization 头：该令牌 scope=password-change，业务 JWT 过滤器会拒绝该 scope，
   * 头传了也过不了网关语义；端点在公开白名单内，服务端用 body 令牌自行强校验
   * （scope/签名/黑名单/版本）。成功响应与登录响应同构：正常 token + 用户信息。
   */
  async forceChangePassword(payload: ForceChangePasswordRequest): Promise<Record<string, unknown>> {
    const instance = api.getAxiosInstance()
    const response = await instance.post('/auth/force-change-password', payload)
    // 响应拦截器已剥掉 axios 外壳并归一化为 { success, code, data, message }
    return response as unknown as Record<string, unknown>
  }
}

export default authApi
