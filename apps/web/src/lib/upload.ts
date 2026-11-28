/**
 * 图片上传封装。
 *
 * 放在单独模块里，方便编辑器按需动态 import，也方便其他页面复用。
 * 后端会按 STORAGE_DRIVER 决定落库（data URL）还是推到 S3 兼容存储，
 * 前端只关心拿到一个能直接放进 <img src> 的地址。
 *
 * 为什么在浏览器里压缩：
 * - dataurl 驱动把图片存进数据库，1.5MB 的相机原图既写不进去也拖慢列表；
 * - 服务端压缩要拉一个原生图像库（sharp/libvips），在 Vercel 与 Workers 上
 *   都是负担，而我们只需要把尺寸和体积降下来；
 * - canvas 是浏览器自带的，零依赖。
 */

import { api } from './api'
import type { UploadResult } from '@school/shared'

const ALLOWED = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif']

/** 超过这个体积才压缩；小图不必重编码，反而会损失质量 */
const COMPRESS_THRESHOLD = 300 * 1024

/** 长边上限，按容器与正文宽度留足 2 倍余量 */
const MAX_EDGE = 1600

const COMPRESSIBLE = new Set(['image/jpeg', 'image/png', 'image/webp'])

export async function uploadMedia(payload: {
  filename: string
  mimeType: string
  data: string
}): Promise<string> {
  if (!ALLOWED.includes(payload.mimeType)) {
    throw new Error(`不支持的图片格式：${payload.mimeType || '未知'}`)
  }

  const optimized = await optimize(payload)
  const result = await api.upload<UploadResult>(optimized)
  return result.url
}

/**
 * 按需压缩。
 *
 * 任何一步失败都回退到原图 —— 压缩是优化，不该让上传直接失败。
 * SVG 与 GIF 明确跳过：SVG 是矢量重编码没意义，GIF 走 canvas 会丢动画。
 */
async function optimize(payload: {
  filename: string
  mimeType: string
  data: string
}): Promise<{ filename: string; mimeType: string; data: string }> {
  if (!COMPRESSIBLE.has(payload.mimeType)) return payload

  // base64 长度 × 3/4 约等于原始字节数，够判断是否值得压缩
  if (payload.data.length * 0.75 < COMPRESS_THRESHOLD) return payload

  try {
    const blob = await (await fetch(`data:${payload.mimeType};base64,${payload.data}`)).blob()
    const image = await loadImage(blob)

    const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height))
    const width = Math.round(image.width * scale)
    const height = Math.round(image.height * scale)

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return payload

    // 透明 PNG 铺白底再用 JPEG 会变白块，所以 PNG 优先保留 PNG
    const outputType = payload.mimeType === 'image/png' ? 'image/png' : 'image/jpeg'
    if (outputType === 'image/jpeg') {
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, width, height)
    }
    ctx.drawImage(image, 0, 0, width, height)

    const compressed = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outputType, 0.85),
    )
    if (!compressed) return payload

    // 压缩后反而更大就别用（小图重编码常见）
    if (compressed.size >= blob.size) return payload

    const data = await blobToBase64(compressed)
    const ext = outputType === 'image/png' ? 'png' : 'jpg'
    const base = payload.filename.replace(/\.[^.]+$/, '')

    return { filename: `${base}.${ext}`, mimeType: outputType, data }
  } catch {
    return payload
  }
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片解码失败'))
    }
    image.src = url
  })
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result)
    }
    reader.onerror = () => reject(new Error('读取压缩结果失败'))
    reader.readAsDataURL(blob)
  })
}
