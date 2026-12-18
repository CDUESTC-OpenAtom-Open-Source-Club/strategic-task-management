/**
 * preloadImages 背景图预加载超时兜底测试（2026-12-17 真机缺陷）
 *
 * 缺陷背景：旧实现只挂 onload/onerror 回调、无超时，慢网/内网访问外网图片
 * 永远不回调，onMounted 被永久挂起，登录页时钟、公告、第三方登录入口探活
 * 全部阻塞。用例锁定：onload / onerror / 超时三者先到即 resolve、绝不 reject、
 * 定时器不泄漏、createImage 可注入。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  DEFAULT_PRELOAD_TIMEOUT_MS,
  preloadImages,
  type PreloadImageLike
} from '@/features/auth/lib/preloadImages'

type FakeBehavior = 'load' | 'error' | 'never'

/** 可控行为的假图片元素：赋值 src 时按 behavior 同步触发回调 */
class FakeImage implements PreloadImageLike {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly assignedSrc: string[] = []

  constructor(private readonly behavior: FakeBehavior) {}

  set src(value: string) {
    this.assignedSrc.push(value)
    if (this.behavior === 'load') {
      this.onload?.()
    }
    if (this.behavior === 'error') {
      this.onerror?.()
    }
  }

  get src(): string {
    return this.assignedSrc[this.assignedSrc.length - 1] ?? ''
  }
}

describe('preloadImages 背景图预加载超时兜底', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('所有图 onload：立即 resolve，不等待超时', async () => {
    const created: FakeImage[] = []
    const promise = preloadImages(
      ['https://img.example.com/a.jpg', 'https://img.example.com/b.jpg'],
      {
        createImage: () => {
          const image = new FakeImage('load')
          created.push(image)
          return image
        }
      }
    )

    await expect(promise).resolves.toBeUndefined()
    expect(created.map(image => image.assignedSrc)).toEqual([
      ['https://img.example.com/a.jpg'],
      ['https://img.example.com/b.jpg']
    ])
    // onload 先到：超时定时器已被清理，无残留
    expect(vi.getTimerCount()).toBe(0)
  })

  it('onerror 也 resolve（加载失败不阻塞登录页）', async () => {
    const promise = preloadImages(['https://img.example.com/broken.jpg'], {
      createImage: () => new FakeImage('error')
    })

    await expect(promise).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('图片永不回调：默认 4000ms 超时后 resolve', async () => {
    const promise = preloadImages(['https://img.example.com/hang.jpg'], {
      createImage: () => new FakeImage('never')
    })
    const onResolved = vi.fn()
    void promise.then(onResolved)

    expect(DEFAULT_PRELOAD_TIMEOUT_MS).toBe(4000)
    await vi.advanceTimersByTimeAsync(DEFAULT_PRELOAD_TIMEOUT_MS - 1)
    expect(onResolved).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(onResolved).toHaveBeenCalledTimes(1)
    await expect(promise).resolves.toBeUndefined()
  })

  it('空数组立即完成，不构造图片、不挂定时器', async () => {
    const createImage = vi.fn(() => new FakeImage('never'))

    await expect(preloadImages([], { createImage })).resolves.toBeUndefined()
    expect(createImage).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('超时 resolve 后定时器被清理，再推进时间无进一步副作用', async () => {
    const promise = preloadImages(
      ['https://img.example.com/a.jpg', 'https://img.example.com/b.jpg'],
      {
        timeoutMs: 1000,
        createImage: () => new FakeImage('never')
      }
    )
    const onResolved = vi.fn()
    void promise.then(onResolved)

    await vi.advanceTimersByTimeAsync(1000)
    expect(onResolved).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    // 已清理的定时器不会再次触发（不会重复 resolve 或产生其它任务）
    await vi.advanceTimersByTimeAsync(60000)
    expect(onResolved).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('createImage 注入的 fake 能验证每个 url 都设置了 src', async () => {
    const urls = [
      'https://images.unsplash.com/photo-1?w=1920&q=80',
      'https://images.unsplash.com/photo-2?w=1920&q=80',
      'https://images.unsplash.com/photo-3?w=1920&q=80'
    ]
    const images: FakeImage[] = []
    const createImage = vi.fn(() => {
      const image = new FakeImage('load')
      images.push(image)
      return image
    })

    await preloadImages(urls, { createImage })

    expect(createImage).toHaveBeenCalledTimes(urls.length)
    expect(images.map(image => image.assignedSrc)).toEqual(urls.map(url => [url]))
  })

  it('自定义 timeoutMs 生效：挂起的图片在指定时长后放行', async () => {
    const promise = preloadImages(['https://img.example.com/hang.jpg'], {
      timeoutMs: 50,
      createImage: () => new FakeImage('never')
    })
    const onResolved = vi.fn()
    void promise.then(onResolved)

    await vi.advanceTimersByTimeAsync(49)
    expect(onResolved).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(onResolved).toHaveBeenCalledTimes(1)
  })

  it('混合场景：成功 / 失败 / 挂起都要等最后一张超时才 resolve', async () => {
    const behaviors: FakeBehavior[] = ['load', 'error', 'never']
    let index = 0
    const promise = preloadImages(
      [
        'https://img.example.com/ok.jpg',
        'https://img.example.com/bad.jpg',
        'https://img.example.com/hang.jpg'
      ],
      {
        timeoutMs: 4000,
        createImage: () => new FakeImage(behaviors[index++])
      }
    )
    const onResolved = vi.fn()
    void promise.then(onResolved)

    await vi.advanceTimersByTimeAsync(3999)
    expect(onResolved).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(onResolved).toHaveBeenCalledTimes(1)
    await expect(promise).resolves.toBeUndefined()
  })

  it('默认使用全局 Image 构造（不注入 createImage 时）', async () => {
    class GlobalImage extends FakeImage {
      constructor() {
        super('load')
      }
    }
    vi.stubGlobal('Image', GlobalImage)

    await expect(preloadImages(['https://img.example.com/a.jpg'])).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('createImage 抛错也 resolve（极端环境不阻塞登录页）', async () => {
    const promise = preloadImages(['https://img.example.com/a.jpg'], {
      createImage: () => {
        throw new Error('Image constructor unavailable')
      }
    })

    await expect(promise).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })
})
