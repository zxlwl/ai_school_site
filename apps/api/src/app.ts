/**
 * Hono 应用装配 — 路由挂载、CORS、错误处理。
 *
 * 该文件不绑定任何运行时，Vercel / Cloudflare / Node 三个入口都复用它。
 */

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'
import { adminRoutes } from './routes/admin'
import { adminAccountRoutes } from './routes/admin-accounts'
import { adminForumRoutes } from './routes/admin-forum'
import { adminReportRoutes, reportRoutes } from './routes/reports'
import { adminCommentRoutes, commentRoutes } from './routes/comments'
import { accountRoutes } from './routes/account'
import { authRoutes } from './routes/auth'
import { forumRoutes } from './routes/forum'
import { publicRoutes } from './routes/public'
import { uploadRoutes } from './routes/upload'
import { fail } from './lib/utils'

export interface Env {
  DATABASE_URL?: string
  AUTH_SECRET?: string
  CORS_ORIGIN?: string
  STORAGE_DRIVER?: string
  S3_ENDPOINT?: string
  S3_REGION?: string
  S3_BUCKET?: string
  S3_ACCESS_KEY_ID?: string
  S3_SECRET_ACCESS_KEY?: string
  S3_PUBLIC_BASE_URL?: string
}

export function createApp() {
  const app = new Hono<{ Bindings: Env }>()

  /* -------------------------------------------------------------- */
  /* 全局中间件                                                      */
  /* -------------------------------------------------------------- */

  app.use('*', secureHeaders({ xFrameOptions: false }))

  /**
   * CORS：前后端分离部署时前端域名与 API 域名不同，必须放行。
   * CORS_ORIGIN 支持逗号分隔的多个域名；设为 * 则放行全部（配 credentials 时
   * 浏览器不允许 * ，因此会回显请求来源）。
   */
  app.use('/api/*', async (c, next) => {
    const configured = (c.env?.CORS_ORIGIN ?? process.env.CORS_ORIGIN ?? '').trim()
    const origin = c.req.header('origin') ?? ''

    const allowAll = configured === '*' || configured === ''
    const allowed = configured
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    const allowOrigin = allowAll ? origin || '*' : allowed.includes(origin) ? origin : allowed[0] ?? ''

    return cors({
      origin: allowOrigin,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Filename'],
      exposeHeaders: ['Content-Length'],
      credentials: true,
      maxAge: 86400,
    })(c, next)
  })

  /* -------------------------------------------------------------- */
  /* 健康检查                                                        */
  /* -------------------------------------------------------------- */

  /**
   * 健康检查同时充当**部署诊断**。
   *
   * 踩过的坑：Vercel 上环境变量没配时，首页请求 /api/public/home 会 500，
   * 浏览器只看到一个笼统的错误页，很难判断到底是代码问题还是配置问题。
   * 这里把「关键变量有没有配」直接暴露出来（只报有无与长度，绝不打印值），
   * 再顺手探一次数据库连通性，让问题一眼可见。
   */
  app.get('/api/health', async (c) => {
    const checks: Record<string, string> = {}

    const dbUrl = process.env.DATABASE_URL ?? ''
    const secret = process.env.AUTH_SECRET ?? ''

    checks.DATABASE_URL = dbUrl
      ? `已配置（长度 ${dbUrl.length}${
          /neon\.tech|neon\.build/.test(dbUrl) ? '，Neon HTTP 驱动' : '，postgres-js 驱动'
        }）`
      : '缺失 —— 所有需要数据库的接口都会返回 500'

    checks.AUTH_SECRET = secret
      ? `已配置（长度 ${secret.length}）`
      : '缺失 —— 后台登录无法工作'

    // 真正探一次库，把「配置存在但连不上」也区分出来
    let database = '未检测'
    if (dbUrl) {
      try {
        const { getDb } = await import('./db/client')
        const { sql } = await import('drizzle-orm')
        await getDb().execute(sql`select 1`)
        database = '连接正常'
      } catch (error) {
        database = `连接失败：${error instanceof Error ? error.message : String(error)}`
      }
    } else {
      database = '跳过（DATABASE_URL 未配置）'
    }

    const healthy = Boolean(dbUrl && secret) && database === '连接正常'

    return c.json(
      {
        data: {
          ok: healthy,
          service: 'school-site-api',
          runtime:
            typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers'
              ? 'cloudflare-workers'
              : 'node',
          node: process.version,
          env: checks,
          database,
          time: new Date().toISOString(),
        },
      },
      healthy ? 200 : 503,
    )
  })

  app.get('/', (c) =>
    c.json({
      data: {
        name: '学校官网 API',
        version: '1.0.0',
        endpoints: {
          public: '/api/public/*',
          auth: '/api/auth/*',
          admin: '/api/admin/*',
          upload: '/api/upload',
        },
      },
    }),
  )

  /* -------------------------------------------------------------- */
  /* 业务路由                                                        */
  /* -------------------------------------------------------------- */

  app.route('/api/public', publicRoutes)
  app.route('/api/auth', authRoutes)

  /*
   * 账号管理必须挂在 /api/admin/accounts，且注册在 adminRoutes 之前。
   *
   * 原因：adminRoutes 内部有 `use('*', requireAuth)`，它只判断「是否登录」，
   * 不区分角色。若先挂 adminRoutes，只读账号也能进到账号管理接口。
   * 先注册专用路由，就能让 requireOwner 第一时间接管。
   */
  app.route('/api/admin/accounts', adminAccountRoutes)

  /* 论坛管理同理：必须在 adminRoutes 之前，才能先做角色判定 */
  app.route('/api/admin/forum', adminForumRoutes)

  /* 举报处理：同样要在 adminRoutes 之前 */
  app.route('/api/admin/reports', adminReportRoutes)

  /* 评论管理：同样要在 adminRoutes 之前 */
  app.route('/api/admin/comments', adminCommentRoutes)

  app.route('/api/admin', adminRoutes)

  /* 会员（前台）账号 */
  app.route('/api/account', accountRoutes)

  /*
   * 举报必须挂在 /api/forum 之前。
   *
   * forumRoutes 内部有 `GET /topics/:slug` 之类的通配段，虽然路径不同，
   * 但挂在后面会多走一次子路由匹配；更关键的是语义上举报属于论坛的
   * 子资源，先注册能保证它不被论坛自身的兜底逻辑拦下。
   */
  app.route('/api/forum/reports', reportRoutes)

  /* 论坛（公开读 + 会员写） */
  app.route('/api/forum', forumRoutes)

  /* 文章评论：公开读 + 会员写 */
  app.route('/api/comments', commentRoutes)

  app.route('/api/upload', uploadRoutes)

  /* -------------------------------------------------------------- */
  /* 兜底                                                            */
  /* -------------------------------------------------------------- */

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) {
      return fail(c, 404, 'not_found', `接口不存在：${c.req.method} ${c.req.path}`)
    }
    return c.text('Not Found', 404)
  })

  app.onError((error, c) => {
    console.error('[api error]', error)

    const message = error instanceof Error ? error.message : '未知错误'

    // 配置类错误直接暴露原因，方便部署时快速定位
    if (/DATABASE_URL|AUTH_SECRET/.test(message)) {
      return fail(c, 500, 'configuration_error', message)
    }

    // 唯一约束冲突给出可读提示
    if (/duplicate key value|unique constraint/i.test(message)) {
      return fail(c, 409, 'conflict', '存在重复数据，请检查名称或标识是否已被占用')
    }

    return fail(c, 500, 'internal_error', message)
  })

  return app
}

export const app = createApp()
