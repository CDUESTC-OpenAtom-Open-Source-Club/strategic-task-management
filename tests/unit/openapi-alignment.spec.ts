import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execSync } from 'node:child_process'

const repoRoot = join(__dirname, '..', '..')
const frontendRoot = join(repoRoot, 'src')
const openApiPath = join(repoRoot, '..', 'sism-backend', 'openapi.json')

// CI 会把后端基线 checkout 到 ../sism-backend；本地仓库目录名可能不同。
// 基线缺失时跳过对齐校验（CI 上基线始终存在，不会掩盖真实路径漂移）。
const openApiBaselineAvailable = existsSync(openApiPath)

const compatibilityWhitelist = [
  { method: 'post', path: '/api/v1/auth/refresh' },
  { method: 'get', path: '/api/v1/actuator/health' },
  { method: 'post', path: '/api/v1/critical-endpoint' },
  { method: 'post', path: '/api/v1/tasks/{id}/activate' },
  { method: 'post', path: '/api/v1/tasks/{id}/cancel' },
  { method: 'post', path: '/api/v1/indicators/distribute' },
  { method: 'post', path: '/api/v1/indicators/distribute/batch' },
  { method: 'get', path: '/api/v1/auth/permissions' },
  { method: 'get', path: '/api/v1/workflows/instances/entity/{id}/{id}/list' },
  { method: 'post', path: '/api/v1/indicators/{id}/reminders' },
  { method: 'post', path: '/api/v1/indicators/{id}/mutation' },
  { method: 'get', path: '/api/v1/indicators/{id}/mutation-history' },
  { method: 'get', path: '/api/v1/tasks/{id}/mutation-history' },
  { method: 'get', path: '/api/v1/indicators/mutations/in-progress' },
  { method: 'post', path: '/api/v1/indicators/reminders/statuses' },
  { method: 'put', path: '/api/v1/auth/users/me/contact' },
  { method: 'post', path: '/api/v1/auth/password-reset/send' },
  { method: 'post', path: '/api/v1/auth/password-reset/verify' },
  { method: 'post', path: '/api/v1/auth/password-reset/confirm' },
  { method: 'put', path: '/api/v1/alerts/indicator/{id}/manual-level' },
  { method: 'post', path: '/api/v1/indicators/{id}/mutation-for-create' },
  { method: 'post', path: '/api/v1/indicators/mutations/batch' },
  // 2026-10-31 数据看板新口径（后端并行开发中，契约已钉死；openapi 基线落地前先挂白名单）
  { method: 'get', path: '/api/v1/dashboard/college-levels' },
  { method: 'get', path: '/api/v1/dashboard/college-levels-trend' },
  // 2026-11-17 滞后任务清单（前端在用但评审发现漏挂白名单；后端 openapi 基线
  // 已随集成树重新生成覆盖本条，挂白名单兜底 CI checkout 旧基线的场景）
  { method: 'get', path: '/api/v1/dashboard/delayed-indicators' },
  // 2026-11-18 部门分布图改吃审核鉴定汇总（后端 appraisal-summary 已合入 develop，
  // 此处兜底 CI checkout 的 openapi 基线尚未覆盖本条的场景）
  { method: 'get', path: '/api/v1/dashboard/appraisal-summary' },
  // 2026-11-27 下钻明细面板 / 下钻趋势的行级鉴定明细（后端 openapi 基线尚未覆盖，
  // 兜底 CI checkout 旧基线的场景）
  { method: 'get', path: '/api/v1/dashboard/indicator-levels' },
  // 2026-11-28 多身份切换（后端并行开发中，契约已钉死；openapi 基线落地前先挂白名单）
  { method: 'post', path: '/api/v1/auth/dingtalk/switch' },
  // 2026-11-29 钉钉扫码登录（后端 develop 已有、main 的 openapi 基线未合并；
  // 兜底 CI checkout 旧基线的场景，与 switch 同因）
  { method: 'post', path: '/api/v1/auth/dingtalk/qr-login' },
  // 2026-12-15 学校统一身份认证 Casdoor（后端 PR #150 已开发、openapi 基线合并前
  // 先挂白名单兜底 CI checkout 旧基线的场景，与钉钉扫码同因）
  { method: 'post', path: '/api/v1/auth/casdoor/login' },
  { method: 'get', path: '/api/v1/auth/casdoor/status' }
] as const

function normalizePathLiteral(rawPath: string): string | null {
  if (!rawPath.startsWith('/')) {
    return null
  }

  const templatedPath = rawPath.replace(/\$\{[^}]+\}/g, '{id}')
  const pathWithoutQuery = templatedPath.replace(/\?.*$/, '')
  const withApiPrefix = pathWithoutQuery.startsWith('/api/v1')
    ? pathWithoutQuery
    : `/api/v1${pathWithoutQuery}`

  return withApiPrefix
}

function splitPathSegments(path: string): string[] {
  return path.split('/').filter(Boolean)
}

function matchesOpenApiPath(actualPath: string, specPath: string): boolean {
  const actualSegments = splitPathSegments(actualPath)
  const specSegments = splitPathSegments(specPath)

  if (actualSegments.length !== specSegments.length) {
    return false
  }

  return specSegments.every((segment, index) => {
    if (/^\{[^}]+\}$/.test(segment)) {
      return true
    }
    return segment === actualSegments[index]
  })
}

function isWhitelisted(method: string, path: string): boolean {
  return compatibilityWhitelist.some(
    item => item.method === method && matchesOpenApiPath(path, item.path)
  )
}

describe('OpenAPI alignment guard', () => {
  it('frontend config should use /api/v1 as base URL', () => {
    const configSource = readFileSync(join(frontendRoot, '5-shared', 'config', 'api.ts'), 'utf8')
    expect(configSource).toContain("'/api/v1'")
  })

  it('runtime source request paths should match OpenAPI or explicit compatibility whitelist', () => {
    // 2026-11-05 Windows 兼容修复：原来用单引号包裹 glob（-g '!**/*.md'）。
    // execSync 在 Windows 走 cmd.exe，cmd **不剥离单引号**，rg 会收到带引号的字面量
    // '!**/*.md' → 匹配不到任何文件 → rg 退出码 1 且无输出 → execSync 抛错，
    // 该用例在 Windows 上从来就没通过过（POSIX shell 会剥离单引号，故只在 Linux/macOS 有效）。
    // 改用双引号后 cmd 与 POSIX 都会剥离，两边都能跑。
    const files = execSync(
      'rg --files src -g "!**/*.md" -g "!**/*.test.*" -g "!**/*.spec.*" -g "!**/back.back"',
      { cwd: repoRoot }
    )
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean)

    const requestPattern =
      /\b(apiClient|api|axios|healthApi)\.(get|post|put|patch|delete)\s*(?:<[^>\n]+>)?\s*\(\s*([`'"])(.*?)\3/gs
    if (!openApiBaselineAvailable) {
      console.warn(`[openapi-alignment] baseline missing at ${openApiPath}; skipped`)
      return
    }
    const spec = JSON.parse(readFileSync(openApiPath, 'utf8')) as {
      paths?: Record<string, Record<string, unknown>>
    }
    const pathEntries = Object.entries(spec.paths ?? {})
    const violations: string[] = []

    for (const file of files) {
      const source = readFileSync(join(repoRoot, file), 'utf8')
      for (const match of source.matchAll(requestPattern)) {
        const method = match[2].toLowerCase()
        const rawPath = match[4]
        const normalizedPath = normalizePathLiteral(rawPath)

        if (!normalizedPath || isWhitelisted(method, normalizedPath)) {
          continue
        }

        const matched = pathEntries.some(
          ([specPath, methods]) => matchesOpenApiPath(normalizedPath, specPath) && method in methods
        )

        if (!matched) {
          violations.push(`${file}: ${method.toUpperCase()} ${normalizedPath}`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('OpenAPI baseline should expose core aligned paths', () => {
    if (!openApiBaselineAvailable) {
      console.warn(`[openapi-alignment] baseline missing at ${openApiPath}; skipped`)
      return
    }
    const spec = JSON.parse(readFileSync(openApiPath, 'utf8')) as {
      paths?: Record<string, unknown>
    }
    const paths = spec.paths ?? {}

    expect(paths['/api/v1/auth/users']).toBeDefined()
    expect(paths['/api/v1/profile/password']).toBeDefined()
    expect(paths['/api/v1/plans/{id}/publish']).toBeDefined()
    expect(paths['/api/v1/plans/{id}/archive']).toBeDefined()
  })
})
