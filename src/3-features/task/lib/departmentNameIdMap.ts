/**
 * 部门名 → orgId 映射（纯函数，实现与单测共用）。
 *
 * <p>2026-12-10 缺陷修复背景：学院页签「请选择职能部门」下拉按
 * orgId + 归一化名称双校验白名单过滤，orgId 来自 resolveDepartmentIdByName。
 * 旧实现只用组织原始名作 key，而查询侧传入的是 normalizeDepartmentName 归一化后的
 * 规范名——org 41 在组织库里的名字是「党委学工部 | 学生工作处」（带空格、带「|」），
 * 归一化结果与原始名不一致，key 查不中返回 null，该部门被白名单过滤掉。</p>
 *
 * <p>本模块把「同一个组织的所有可识别写法」统一映射到同一个 orgId：
 * 原始名、按「|」拆出的每个别名（trim 后）。拆分在此直接进行，不依赖
 * normalizeDepartmentName，避免调用方与别名映射表形成循环依赖。</p>
 */

export interface DepartmentNameIdSource {
  id: string | number
  name: string
}

/** 构建「部门名/别名 → orgId」映射 */
export const buildDepartmentNameIdMap = (
  departments: readonly DepartmentNameIdSource[]
): Map<string, number> => {
  const map = new Map<string, number>()
  for (const dept of departments) {
    const orgId = Number(dept.id)
    if (!Number.isFinite(orgId)) {
      continue
    }
    const canonical = String(dept.name ?? '').trim()
    if (!canonical) {
      continue
    }

    map.set(canonical, orgId)
    canonical
      .split('|')
      .map(part => part.trim())
      .filter(Boolean)
      .forEach(part => {
        map.set(part, orgId)
      })
  }
  return map
}
