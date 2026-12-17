/**
 * 背景图预加载（2026-12-17 真机缺陷修复）
 *
 * 背景：登录页用外网 Unsplash 图片做背景轮换，旧实现只挂 onload/onerror 回调、
 * 不设超时。外网图片在慢网/内网环境（如学校 VPN）可能永远不回调，onMounted
 * 里 await 预加载就被永久挂起，时钟、公告、第三方登录入口探活全部阻塞。
 * 本模块给每张图加超时兜底：onload / onerror / 超时三者先到即 resolve，
 * 绝不 reject——预加载只是优化，任何失败都不应影响登录页核心流程。
 *
 * 纯函数约束：不读全局状态；图片构造函数可注入（createImage），便于测试。
 */

/** 默认单张图等待上限（ms）：超过即视为不可用，放行后续初始化 */
export const DEFAULT_PRELOAD_TIMEOUT_MS = 4000

/** 预加载用的图片元素最小接口（注入 fake 时只需实现这些成员） */
export interface PreloadImageLike {
  src: string
  // 与 HTMLImageElement 的 onload/onerror 签名兼容（真实元素回调带 Event 参数）
  onload: ((event: Event) => void) | null
  onerror: ((event: Event) => void) | null
}

export interface PreloadImagesOptions {
  /** 单张图的等待上限，默认 DEFAULT_PRELOAD_TIMEOUT_MS */
  timeoutMs?: number
  /** 图片元素构造函数，默认 () => new Image()（注入便于测试） */
  createImage?: () => PreloadImageLike
}

/** 单张图：onload / onerror / 超时先到即 settle，并清理定时器 */
const preloadOne = (
  url: string,
  timeoutMs: number,
  createImage: () => PreloadImageLike
): Promise<void> =>
  new Promise<void>(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const settle = (): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve()
    }

    try {
      const image = createImage()
      image.onload = settle
      image.onerror = settle
      // 定时器先于 src 赋值挂上：即使 fake 在 src setter 里同步回调 onload，
      // settle 也能清掉它，不留悬挂定时器
      timer = setTimeout(settle, timeoutMs)
      image.src = url
    } catch {
      // 创建图片元素本身失败（极端环境）同样放行
      settle()
    }
  })

/**
 * 预加载一批图片地址：全部 onload / onerror / 超时后 resolve，绝不 reject。
 * 空数组立即完成。
 */
export const preloadImages = async (
  urls: string[],
  options: PreloadImagesOptions = {}
): Promise<void> => {
  if (urls.length === 0) {
    return
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_PRELOAD_TIMEOUT_MS
  const createImage = options.createImage ?? ((): PreloadImageLike => new Image())
  await Promise.all(urls.map(url => preloadOne(url, timeoutMs, createImage)))
}
