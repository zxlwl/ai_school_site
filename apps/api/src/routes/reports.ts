/**
 * 举报接口 — 挂在 /api/forum/reports（会员提交）与 /api/admin/reports（后台处理）。
 *
 * 设计要点：
 * - 举报是「标记」不是「执法」：提交后只入库，不改被举报内容的状态。
 *   立即隐藏会造成恶意举报即删帖（一个人就能让任何帖子消失）。
 * - 同一用户对同一内容只能举报一次，由唯一索引兜底，重复提交返回 409。
 * - 被举报内容删除后举报记录仍然保留（不设外键），后台能看到「已删除」。
 */

import { Hono } from 'hono'
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm'
import type {
  ForumAuthor,
  ForumReport,
  ReportReason,
  ReportStatus,
  ReportTargetType,
  UserRole,
  UserStatus,
} from '@school/shared'
import { REPORT_REASONS, REPORT_STATUSES } from '@school/shared'
import { getDb } from '../db/client'
import { forumPosts, forumReports, forumTopics, users } from '../db/schema'
import { fail, iso, ok, parseIntParam, readJson } from '../lib/utils'
import { requireOwner } from '../middleware/auth'
import { requireUser, type AppBindings } from '../middleware/auth'

/* ------------------------------------------------------------------ */
/* 会员提交举报                                                        */
/* ------------------------------------------------------------------ */

export const reportRoutes = new Hono<AppBindings>()

const TARGET_TYPES: ReportTargetType[] = ['topic', 'post']
const MAX_DETAIL = 500

function asReason(value: unknown): ReportReason | null {
  const v = String(value ?? '')
  return (REPORT_REASONS as string[]).includes(v) ? (v as ReportReason) : null
}

reportRoutes.post('/', requireUser, async (c) => {
  const db = getDb()
  const session = c.get('user')
  const reporterId = Number(session.sub)

  const body = await readJson<{
    targetType?: string
    targetId?: number
    reason?: string
    detail?: string
  }>(c)
  if (!body) return fail(c, 400, 'invalid_body', '请求格式不正确')

  const targetType = String(body.targetType ?? '') as ReportTargetType
  if (!TARGET_TYPES.includes(targetType)) {
    return fail(c, 400, 'invalid_target', '举报对象类型不正确')
  }

  const targetId = Number(body.targetId)
  if (!Number.isFinite(targetId)) {
    return fail(c, 400, 'invalid_target', '举报对象不正确')
  }

  const reason = asReason(body.reason)
  if (!reason) return fail(c, 400, 'invalid_reason', '请选择举报理由')

  const detail = typeof body.detail === 'string' ? body.detail.trim().slice(0, MAX_DETAIL) : null

  // 目标必须真实存在，否则会攒出一堆指向虚无的举报记录
  let topicId: number | null = null
  let targetAuthorId: number | null = null

  if (targetType === 'topic') {
    const [topic] = await db
      .select({ id: forumTopics.id, authorId: forumTopics.authorId, status: forumTopics.status })
      .from(forumTopics)
      .where(eq(forumTopics.id, targetId))
      .limit(1)
    if (!topic || topic.status === 'deleted') {
      return fail(c, 404, 'not_found', '内容不存在或已被删除')
    }
    topicId = topic.id
    targetAuthorId = topic.authorId
  } else {
    const [post] = await db
      .select({
        id: forumPosts.id,
        topicId: forumPosts.topicId,
        authorId: forumPosts.authorId,
        status: forumPosts.status,
      })
      .from(forumPosts)
      .where(eq(forumPosts.id, targetId))
      .limit(1)
    if (!post || post.status === 'deleted') {
      return fail(c, 404, 'not_found', '内容不存在或已被删除')
    }
    topicId = post.topicId
    targetAuthorId = post.authorId
  }

  // 举报自己的内容没有意义，多半是误点
  if (targetAuthorId === reporterId) {
    return fail(c, 400, 'self_report', '不能举报自己发布的内容')
  }

  const existing = await db
    .select({ id: forumReports.id })
    .from(forumReports)
    .where(
      and(
        eq(forumReports.reporterId, reporterId),
        eq(forumReports.targetType, targetType),
        eq(forumReports.targetId, targetId),
      ),
    )
    .limit(1)

  if (existing.length > 0) {
    return fail(c, 409, 'already_reported', '你已经举报过这条内容，请等待处理')
  }

  const [inserted] = await db
    .insert(forumReports)
    .values({ targetType, targetId, topicId, reporterId, reason, detail })
    .returning({ id: forumReports.id })

  return ok(c, { id: inserted.id }, 201)
})

/* ------------------------------------------------------------------ */
/* 后台处理举报                                                        */
/* ------------------------------------------------------------------ */

export const adminReportRoutes = new Hono<AppBindings>()

adminReportRoutes.use('*', requireOwner)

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
    status: (row.status === 'muted' || row.status === 'banned' ? row.status : 'active') as UserStatus,
  }
}

adminReportRoutes.get('/', async (c) => {
  const db = getDb()

  const page = parseIntParam(c.req.query('page'), 1, 1, 10_000)
  const pageSize = parseIntParam(c.req.query('pageSize'), 20, 1, 100)
  const offset = (page - 1) * pageSize
  const statusFilter = c.req.query('status')

  const filters = []
  if (statusFilter && (REPORT_STATUSES as string[]).includes(statusFilter)) {
    filters.push(eq(forumReports.status, statusFilter))
  }
  const where = filters.length > 0 ? and(...filters) : undefined

  const [rows, totalRows] = await Promise.all([
    db
      .select({
        report: forumReports,
        reporter: {
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          avatar: users.avatar,
          role: users.role,
          status: users.status,
        },
      })
      .from(forumReports)
      .innerJoin(users, eq(forumReports.reporterId, users.id))
      .where(where)
      // 待处理的排前面，同状态内按时间倒序
      .orderBy(
        sql`case when ${forumReports.status} = 'pending' then 0 else 1 end`,
        desc(forumReports.createdAt),
      )
      .limit(pageSize)
      .offset(offset),
    db.select({ value: count() }).from(forumReports).where(where),
  ])

  /*
   * 批量补全被举报内容的预览。
   *
   * 逐条查会产生 2N 次查询（主题一次、回复一次）；这里分成两批
   * inArray 查询再在内存里对齐，举报量大的时候差别很明显。
   */
  const topicIds = new Set<number>()
  const postIds = new Set<number>()
  for (const { report } of rows) {
    if (report.targetType === 'topic') topicIds.add(report.targetId)
    else postIds.add(report.targetId)
  }

  const [topicTargets, postTargets] = await Promise.all([
    topicIds.size > 0
      ? db
          .select({
            id: forumTopics.id,
            title: forumTopics.title,
            slug: forumTopics.slug,
            status: forumTopics.status,
            // 主题的正文就存在这一列（首楼），不选它预览只能是空的
            content: forumTopics.content,
            authorName: users.displayName,
          })
          .from(forumTopics)
          .leftJoin(users, eq(forumTopics.authorId, users.id))
          .where(inArray(forumTopics.id, [...topicIds]))
      : Promise.resolve([]),
    postIds.size > 0
      ? db
          .select({
            id: forumPosts.id,
            content: forumPosts.content,
            status: forumPosts.status,
            topicId: forumPosts.topicId,
            authorName: users.displayName,
          })
          .from(forumPosts)
          .leftJoin(users, eq(forumPosts.authorId, users.id))
          .where(inArray(forumPosts.id, [...postIds]))
      : Promise.resolve([]),
  ])

  const topicMap = new Map(topicTargets.map((t) => [t.id, t]))
  const postMap = new Map(postTargets.map((p) => [p.id, p]))

  // 回复被举报时需要它所在主题的标题，再补一次查询
  const topicIdsForPosts = new Set<number>()
  for (const p of postTargets) {
    if (p.topicId && !topicMap.has(p.topicId)) topicIdsForPosts.add(p.topicId)
  }
  if (topicIdsForPosts.size > 0) {
    const extra = await db
      .select({
        id: forumTopics.id,
        title: forumTopics.title,
        slug: forumTopics.slug,
        content: forumTopics.content,
      })
      .from(forumTopics)
      .where(inArray(forumTopics.id, [...topicIdsForPosts]))
    for (const t of extra) {
      topicMap.set(t.id, { ...t, status: 'published', authorName: null })
    }
  }

  const items: ForumReport[] = rows.map(({ report, reporter }) => {
    let target: ForumReport['target'] = null

    if (report.targetType === 'topic') {
      const t = topicMap.get(report.targetId)
      if (t) {
        target = {
          topicTitle: t.title,
          topicSlug: t.slug,
          content: t.content ? t.content.slice(0, 200) : null,
          authorName: t.authorName,
          missing: t.status === 'deleted',
        }
      }
    } else {
      const p = postMap.get(report.targetId)
      if (p) {
        const parent = p.topicId ? topicMap.get(p.topicId) : undefined
        target = {
          topicTitle: parent?.title ?? '（主题已删除）',
          topicSlug: parent?.slug ?? null,
          content: p.content.slice(0, 200),
          authorName: p.authorName,
          missing: p.status === 'deleted',
        }
      }
    }

    return {
      id: report.id,
      targetType: report.targetType as ReportTargetType,
      targetId: report.targetId,
      topicId: report.topicId,
      reason: report.reason as ReportReason,
      detail: report.detail,
      status: report.status as ReportStatus,
      createdAt: iso(report.createdAt)!,
      handledAt: iso(report.handledAt),
      reporter: toAuthor(reporter),
      target,
    }
  })

  const total = Number(totalRows[0]?.value ?? 0)

  // 待处理数量单独返回：后台导航要用它显示小红点
  const [pendingRows] = await db
    .select({ value: count() })
    .from(forumReports)
    .where(eq(forumReports.status, 'pending'))

  return ok(c, {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
    pendingCount: Number(pendingRows?.value ?? 0),
  })
})

adminReportRoutes.post('/:id/resolve', async (c) => {
  const db = getDb()
  const session = c.get('session')
  const id = Number.parseInt(c.req.param('id'), 10)
  if (Number.isNaN(id)) return fail(c, 400, 'invalid_id', '无效的举报 ID')

  const body = await readJson<{ status?: string; note?: string; hideTarget?: boolean }>(c)
  if (!body) return fail(c, 400, 'invalid_body', '请求格式不正确')

  const status = String(body.status ?? '')
  if (status !== 'resolved' && status !== 'rejected') {
    return fail(c, 400, 'invalid_status', '处理结果只能是 resolved 或 rejected')
  }

  const [report] = await db.select().from(forumReports).where(eq(forumReports.id, id)).limit(1)
  if (!report) return fail(c, 404, 'not_found', '举报不存在')

  /*
   * 隐藏内容与标记举报状态分开执行。
   *
   * 顺序很重要：先隐藏内容、再标记举报已处理。反过来的话，如果隐藏失败
   * （比如内容刚好被作者删了），举报记录已经变成「已处理」，管理员会以为
   * 处置成功了。
   */
  if (body.hideTarget) {
    if (report.targetType === 'topic') {
      await db
        .update(forumTopics)
        .set({ status: 'hidden', updatedAt: new Date() })
        .where(eq(forumTopics.id, report.targetId))
    } else {
      await db
        .update(forumPosts)
        .set({ status: 'hidden', updatedAt: new Date() })
        .where(eq(forumPosts.id, report.targetId))
    }
  }

  await db
    .update(forumReports)
    .set({
      status,
      handledBy: Number(session.sub),
      handledAt: new Date(),
      detail: typeof body.note === 'string' && body.note.trim()
        ? `${report.detail ?? ''}\n[处理备注] ${body.note.trim()}`.trim().slice(0, MAX_DETAIL + 100)
        : report.detail,
    })
    .where(eq(forumReports.id, id))

  return ok(c, { ok: true })
})
