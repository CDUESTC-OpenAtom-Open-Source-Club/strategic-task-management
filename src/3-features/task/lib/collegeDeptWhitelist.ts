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
 * 把「|」分隔的部门名拆成别名集合（各段 trim、去空）。
 *
 * <p>2026-12-10 缺陷修复：组织库里 org 41 的真实名称是「党委学工部 | 学生工作处」
 * （「|」两侧带空格），白名单条目写的是「党委学工部|学生工作处」。此前只对白名单侧
 * 拆别名、对传入名做整串精确比较，空格差异导致整串不等、别名也不等 → 该部门被
 * 白名单拦掉。现两侧都拆别名、按别名集合比较，不再受空格与书写形态影响。</p>
 */
const splitDeptAliases = (name: string): string[] =>
  String(name ?? '')
    .split('|')
    .map(part => part.trim())
    .filter(Boolean)

/**
 * 判断「组织 ID + 归一化部门名」是否命中学院页签下拉白名单。
 *
 * <p>双校验：orgId 与白名单条目一致 <b>且</b> 名称与该条目的别名集合有交集。
 * orgId 解析失败（null/NaN）一律不放行。</p>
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
  const incomingAliases = splitDeptAliases(normalized)
  return COLLEGE_DEPT_DROPDOWN_WHITELIST.some(entry => {
    if (entry.orgId !== numericOrgId) {
      return false
    }
    const entryAliases = splitDeptAliases(entry.name)
    // 整串命中（无「|」的单名部门）或任一别名命中都放行
    return normalized === entry.name || entryAliases.some(part => incomingAliases.includes(part))
  })
}
