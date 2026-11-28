/**
 * 文章评论接口 — 挂在 /api/comments（公开读取 + 会员写入）
 * 与 /api/admin/comments（后台管理）。
 *
 * 设计要点：
 * - 读取公开，写入需会员登录。匿名评论需要图形验证码 + IP 频控 + 审核，
 *   校内站点没必要承担，学生本来就有账号。
 * - 只有一层回复：parentId 指向同文章的顶级评论。前台按「顶级评论 + 折叠回复」
 *   渲染，不做无限嵌套（移动端缩进会挤成一条竖线）。
 * - 软删除：status 取值 published / hidden / deleted。hidden 是管理员下架，
 *   deleted 是作者自己删的。两者都保留记录，出现争议时仍是证据。
 * - 父评论被删除时，它的回复一并标记删除，否则列表里会浮出一串没有根节点的回复。
 */

import { Hono } from 'hono'
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm'
import type {
  ArticleComment,
  CommentStatus,
  ForumAuthor,
  UserRole,
  UserStatus,
} from '@school/shared'
import { COMMENT_STATUSES } from '@school/shared'
import { getDb } from '../db/client'
import { articleComments, articles, users } from '../db/schema'
import { publishedArticleFilter } from '../lib/visibility'
import { fail, iso, ok, parseIntParam, readJson } from '../lib/utils'
import { requireAuth, requireContentWrite, requireUser, type AppBindings } from '../middleware/auth'

/** 单条评论长度上限。比论坛的 20000 小得多——评论区没人写长文 */
const MAX_CONTENT = 2000
/** 频率限制：10 分钟最多 10 条。校园网课后集中刷屏是常态，比论坛宽松一档 */
const RATE_WINDOW_MINUTES = 10
const RATE_MAX_COMMENTS = 10

/* ------------------------------------------------------------------ */
/* 序列化                                                              */
/* ------------------------------------------------------------------ */

function toAuthor(row: {
  id: number
  username: string
  displayName: string
  avatar: string | null
  role: string
  status: string
}): ForumAuthor {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    avatar: row.avatar,
    role: (row.role === 'moderator' ? 'moderator' : 'member') as UserRole,
    status: (
      row.status === 'muted' || row.status === 'banned' ? row.status : 'active'
    ) as UserStatus,
  }
}

function serializeComment(
  row: typeof articleComments.$inferSelect,
  author: ForumAuthor,
  replyToAuthor: string | null = null,
): ArticleComment {
  return {
    id: row.id,
    articleId: row.articleId,
    parentId: row.parentId,
    content: row.content,
    status: row.status as CommentStatus,
    createdAt: iso(row.createdAt)!,
    author,
    replyToAuthor,
  }
}

async function checkRateLimit(db: ReturnType<typeof getDb>, userId: number): Promise<boolean> {
  const since = new Date(Date.now() - RATE_WINDOW_MINUTES * 60 * 1000)
  const [row] = await db
    .select({ n: count() })
    .from(articleComments)
    .where(
      and(
        eq(articleComments.authorId, userId),
        sql`${articleComments.createdAt} > ${since}`,
        sql`${articleComments.status} <> 'deleted'`,
      ),
    )
  return Number(row?.n ?? 0) < RATE_MAX_COMMENTS
}

/* ------------------------------------------------------------------ */
/* 公开 + 会员                                                         */
/* ------------------------------------------------------------------ */

export const commentRoutes = new Hono<AppBindings>()

/**
 * 某篇文章的评论。用 article slug 而不是 id —— 前端路由里只有 slug，
 * 多传一个 id 只会让调用方多查一次。
 */
commentRoutes.get('/', async (c) => {
  const db = getDb()
  const slug = (c.req.query('article') ?? '').trim()
  if (!slug) return fail(c, 400, 'invalid_article', '缺少文章标识')

  const page = parseIntParam(c.req.query('page'), 1, 1, 100000)
  const pageSize = parseIntParam(c.req.query('pageSize'), 20, 1, 50)

  const [article] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.slug, slug), publishedArticleFilter()))
    .limit(1)

  // 文章不存在或不可见时返回空列表而不是 404：
  // 文章详情页可能在文章刚被下架时仍然渲染，评论区不该把整页带崩。
  if (!article) {
    return ok(c, { items: [], total: 0, page, pageSize, totalPages: 0 })
  }

  const [countRow] = await db
    .select({ n: count() })
    .from(articleComments)
    .where(
      and(
        eq(articleComments.articleId, article.id),
        eq(articleComments.status, 'published'),
        isNull(articleComments.parentId),
      ),
    )

  const parentRows = await db
    .select({
      comment: articleComments,
      author: {
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        avatar: users.avatar,
        role: users.role,
        status: users.status,
      },
    })
    .from(articleComments)
    .innerJoin(users, eq(articleComments.authorId, users.id))
    .where(
      and(
        eq(articleComments.articleId, article.id),
        eq(articleComments.status, 'published'),
        isNull(articleComments.parentId),
      ),
    )
    .orderBy(asc(articleComments.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize)

  const parentIds = parentRows.map((r) => r.comment.id)
  const replies = new Map<number, ArticleComment[]>()
  const parentAuthorName = new Map<number, string>()

  for (const r of parentRows) {
    parentAuthorName.set(r.comment.id, r.author.displayName)
  }

  if (parentIds.length) {
    // 一次查完所有回复，避免每条顶级评论查一遍（N+1）
    const replyRows = await db
      .select({
        comment: articleComments,
        author: {
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          avatar: users.avatar,
          role: users.role,
          status: users.status,
        },
      })
      .from(articleComments)
      .innerJoin(users, eq(articleComments.authorId, users.id))
      .where(
        and(
          inArray(articleComments.parentId, parentIds),
          eq(articleComments.status, 'published'),
        ),
      )
      .orderBy(asc(articleComments.createdAt))

    for (const r of replyRows) {
      const pid = r.comment.parentId!
      const list = replies.get(pid) ?? []
      list.push(serializeComment(r.comment, toAuthor(r.author), parentAuthorName.get(pid) ?? null))
      replies.set(pid, list)
    }
  }

  const items = parentRows.map((r) => ({
    ...serializeComment(r.comment, toAuthor(r.author)),
    replies: replies.get(r.comment.id) ?? [],
  }))

  const total = Number(countRow?.n ?? 0)

  return ok(c, {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  })
})

commentRoutes.post('/', requireUser, async (c) => {
  const db = getDb()
  const session = c.get('user')
  const userId = Number(session.sub)

  const body = await readJson<{
    articleSlug?: string
    articleId?: number
    content?: string
    parentId?: number | null
  }>(c)
  if (!body) return fail(c, 400, 'invalid_body', '请求格式不正确')

  const content = String(body.content ?? '').trim()
  if (!content) return fail(c, 400, 'invalid_content', '评论不能为空')
  if (content.length > MAX_CONTENT) {
    return fail(c, 400, 'invalid_content', `评论不能超过 ${MAX_CONTENT} 字`)
  }

  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1)
  if (!user) return fail(c, 401, 'unauthorized', '请先登录')
  if (user.status === 'banned') return fail(c, 403, 'forbidden', '账号已被封禁，无法评论')
  if (user.status === 'muted') return fail(c, 403, 'forbidden', '账号已被禁言，暂时无法评论')

  // 定位文章：优先 slug（前端就只有 slug），其次 id
  const slug = (body.articleSlug ?? '').trim()
  const articleId = Number(body.articleId)
  let article: { id: number } | undefined

  if (slug) {
    ;[article] = await db
      .select({ id: articles.id })
      .from(articles)
      .where(and(eq(articles.slug, slug), publishedArticleFilter()))
      .limit(1)
  } else if (Number.isFinite(articleId)) {
    ;[article] = await db
      .select({ id: articles.id })
      .from(articles)
      .where(and(eq(articles.id, articleId), publishedArticleFilter()))
      .limit(1)
  }

  if (!article) return fail(c, 404, 'not_found', '文章不存在或尚未发布')

  /*
   * 回复目标必须是**同一篇文章下的顶级评论**。
   * 不校验归属的话，可以把 A 文章的评论挂到 B 文章下面，前台就会显示
   * 「回复 @某人」但原文对不上，看起来像串台。
   */
  let parentId: number | null = null
  let replyToAuthor: string | null = null
  if (body.parentId != null) {
    const candidate = Number(body.parentId)
    if (Number.isFinite(candidate)) {
      const [target] = await db
        .select({
          id: articleComments.id,
          articleId: articleComments.articleId,
          parentId: articleComments.parentId,
          status: articleComments.status,
          displayName: users.displayName,
        })
        .from(articleComments)
        .innerJoin(users, eq(articleComments.authorId, users.id))
        .where(eq(articleComments.id, candidate))
        .limit(1)

      if (!target || target.articleId !== article.id) {
        return fail(c, 400, 'invalid_parent', '回复的评论不存在')
      }
      if (target.status !== 'published') {
        return fail(c, 400, 'invalid_parent', '该评论已不可回复')
      }
      // 回复一条回复时，挂到它的顶级评论下（只有一层）
      parentId = target.parentId ?? target.id
      replyToAuthor = target.displayName
    }
  }

  if (!(await checkRateLimit(db, userId))) {
    return fail(
      c,
      429,
      'too_many_requests',
      `评论过于频繁，${RATE_WINDOW_MINUTES} 分钟内最多 ${RATE_MAX_COMMENTS} 条，请稍后再试`,
    )
  }

  const [comment] = await db
    .insert(articleComments)
    .values({ articleId: article.id, authorId: userId, parentId, content })
    .returning()

  return ok(c, { comment: serializeComment(comment, toAuthor(user), replyToAuthor) }, 201)
})

/** 删除自己的评论。有回复时连回复一起标记删除（否则回复会失去根节点） */
commentRoutes.delete('/:id', requireUser, async (c) => {
  const db = getDb()
  const session = c.get('user')
  const userId = Number(session.sub)
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id)) return fail(c, 400, 'invalid_id', '参数不正确')

  const [comment] = await db
    .select()
    .from(articleComments)
    .where(eq(articleComments.id, id))
    .limit(1)
  if (!comment || comment.status === 'deleted') return fail(c, 404, 'not_found', '评论不存在')
  if (comment.authorId !== userId) {
    return fail(c, 403, 'forbidden', '只能删除自己的评论')
  }

  await db
    .update(articleComments)
    .set({ status: 'deleted', content: '', updatedAt: new Date() })
    .where(eq(articleComments.id, id))

  if (comment.parentId == null) {
    await db
      .update(articleComments)
      .set({ status: 'deleted', content: '', updatedAt: new Date() })
      .where(eq(articleComments.parentId, id))
  }

  return ok(c, { ok: true })
})

/* ------------------------------------------------------------------ */
/* 后台管理                                                            */
/* ------------------------------------------------------------------ */

export const adminCommentRoutes = new Hono<AppBindings>()

adminCommentRoutes.use('*', requireAuth)
// 与 adminRoutes 一致：读取放开给只读角色，写操作要 owner/editor
adminCommentRoutes.use('*', async (c, next) => {
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next()
  return requireContentWrite(c, next)
})

adminCommentRoutes.get('/', async (c) => {
  const db = getDb()
  const page = parseIntParam(c.req.query('page'), 1, 1, 100000)
  const pageSize = parseIntParam(c.req.query('pageSize'), 20, 1, 100)

  const statusRaw = (c.req.query('status') ?? '').trim()
  const status = (COMMENT_STATUSES as string[]).includes(statusRaw)
    ? (statusRaw as CommentStatus)
    : null
  const search = (c.req.query('search') ?? '').trim()

  const filters = []
  if (status) filters.push(eq(articleComments.status, status))
  if (search) {
    const term = `%${search}%`
    filters.push(
      or(
        ilike(articleComments.content, term),
        ilike(articles.title, term),
        ilike(users.displayName, term),
      ),
    )
  }
  const where = filters.length ? and(...filters) : undefined

  const base = db
    .select({
      comment: articleComments,
      articleTitle: articles.title,
      articleSlug: articles.slug,
      author: {
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        avatar: users.avatar,
        role: users.role,
        status: users.status,
      },
    })
    .from(articleComments)
    .innerJoin(articles, eq(articleComments.articleId, articles.id))
    .innerJoin(users, eq(articleComments.authorId, users.id))

  const rows = await base
    .where(where)
    .orderBy(desc(articleComments.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize)

  const [countRow] = await db
    .select({ n: count() })
    .from(articleComments)
    .innerJoin(articles, eq(articleComments.articleId, articles.id))
    .innerJoin(users, eq(articleComments.authorId, users.id))
    .where(where)

  // 「待处理」在这里指被管理员隐藏的评论数为 0 时的待办提示没有意义，
  // 所以改成给导航用的总量：全部已发布评论数。
  const [publishedRow] = await db
    .select({ n: count() })
    .from(articleComments)
    .where(eq(articleComments.status, 'published'))

  const total = Number(countRow?.n ?? 0)

  return ok(c, {
    items: rows.map((r) => ({
      ...serializeComment(r.comment, toAuthor(r.author)),
      articleTitle: r.articleTitle,
      articleSlug: r.articleSlug,
    })),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    publishedCount: Number(publishedRow?.n ?? 0),
  })
})

/** 改状态：发布 / 隐藏 / 删除。删除走这个而不是硬删，保留证据 */
adminCommentRoutes.put('/:id', async (c) => {
  const db = getDb()
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id)) return fail(c, 400, 'invalid_id', '参数不正确')

  const body = await readJson<{ status?: string }>(c)
  if (!body) return fail(c, 400, 'invalid_body', '请求格式不正确')

  const next = String(body.status ?? '')
  if (!(COMMENT_STATUSES as string[]).includes(next)) {
    return fail(c, 400, 'invalid_status', '评论状态不正确')
  }

  const [comment] = await db
    .select()
    .from(articleComments)
    .where(eq(articleComments.id, id))
    .limit(1)
  if (!comment) return fail(c, 404, 'not_found', '评论不存在')

  await db
    .update(articleComments)
    .set({
      status: next as CommentStatus,
      // 隐藏时不删正文（后台还要能看到内容判断是否恢复），只有删除才清空
      content: next === 'deleted' ? '' : comment.content,
      updatedAt: new Date(),
    })
    .where(eq(articleComments.id, id))

  return ok(c, { ok: true })
})

/** 彻底删除（清理测试数据用，正常运营走 PUT 改状态） */
adminCommentRoutes.delete('/:id', async (c) => {
  const db = getDb()
  const id = Number(c.req.param('id'))
  if (!Number.isFinite(id)) return fail(c, 400, 'invalid_id', '参数不正确')

  const [comment] = await db
    .select({ id: articleComments.id })
    .from(articleComments)
    .where(eq(articleComments.id, id))
    .limit(1)
  if (!comment) return fail(c, 404, 'not_found', '评论不存在')

  // 先删子回复，否则外键/孤儿数据留下
  await db.delete(articleComments).where(eq(articleComments.parentId, id))
  await db.delete(articleComments).where(eq(articleComments.id, id))

  return ok(c, { ok: true })
})
