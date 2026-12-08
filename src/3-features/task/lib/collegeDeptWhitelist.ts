/**
 * 学院页签「请选择职能部门」下拉白名单（2026-12-08 需求3，纯函数，实现与单测共用）。
 *
 * <p>需求口径：「战略任务指标总表 → 二级学院战略任务管理」页签右侧的职能部门下拉
 * 只保留以下 7 个职能部门，其余职能部门（纪委办、计财处等 14 个）不再出现。
 * 白名单按 <b>orgId + 名称双校验</b>：组织 ID 与归一化名称都命中同一白名单条目才放行，
 * 防止组织库改 ID 或改名后残留旧部门。</p>
 *
 * <p>名称侧按「|」拆别名比较：org 41 的组织名形态可能是「党委学工部|学生工作处」
 * 也可能拆为两个别名，两侧任一别名命中即视为同名。调用方传入的名称应为
 * normalizeDepartmentName 归一化后的规范名（与下拉项 dept 字段同源）。</p>
 */
export interface CollegeDeptWhitelistEntry {
  /** 组织 ID（org_store 表主键） */
  orgId: number
  /** 组织规范名（「|」为别名分隔符） */
  name: string
}

/** 学院页签职能部门下拉白名单（7 个 orgId：40/41/44/45/47/48/65） */
export const COLLEGE_DEPT_DROPDOWN_WHITELIST: readonly CollegeDeptWhitelistEntry[] = [
  { orgId: 40, name: '人力资源部' },
  { orgId: 41, name: '党委学工部|学生工作处' },
  { orgId: 44, name: '教务处' },
  { orgId: 45, name: '科技处' },
  { orgId: 47, name: '招生工作处' },
  { orgId: 48, name: '就业创业指导中心' },
  { orgId: 65, name: '产教合作部' }
]

/**
 * 判断「组织 ID + 归一化部门名」是否命中学院页签下拉白名单。
 *
 * <p>双校验：orgId 与白名单条目一致 <b>且</b> 名称与该条目的任一别名（按「|」拆分）
 * 精确相等。orgId 解析失败（null/NaN）一律不放行。</p>
 *
 * @param orgId 组织库解析出的组织 ID（resolveDepartmentIdByName 的结果，可空）
 * @param canonicalName normalizeDepartmentName 归一化后的部门规范名
 */
export const isCollegeDeptWhitelisted = (
  orgId: number | null | undefined,
  canonicalName: string
): boolean => {
  const normalized = String(canonicalName ?? '').trim()
  if (!normalized || !Number.isFinite(Number(orgId))) {
    return false
  }
  const numericOrgId = Number(orgId)
  return COLLEGE_DEPT_DROPDOWN_WHITELIST.some(entry => {
    if (entry.orgId !== numericOrgId) {
      return false
    }
    const aliases = entry.name
      .split('|')
      .map(part => part.trim())
      .filter(Boolean)
    // 整串命中（组织名本身就带「|」的形态）或任一别名命中都放行
    return normalized === entry.name || aliases.some(part => part === normalized)
  })
}
