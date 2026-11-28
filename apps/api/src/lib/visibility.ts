/**
 * 内容可见性判定。
 *
 * 集中在这里是为了避免「改了一处、漏了六处」——上线前文章列表、
 * 详情页、相关文章、首页精选、归档、博客地图、分类计数都要按同一
 * 标准过滤，任何一处漏掉都会让定时稿提前泄露。
 */

import { and, eq, isNull, lte, or, type SQL } from 'drizzle-orm'
import { articles } from '../db/schema'

/**
 * 「文章对公众可见」的条件。
 *
 * 满足全部条件才算可见：
 *   1. status = 'published'
 *   2. publishedAt 为空（老数据没有时间，视为立即发布）
 *      或者 publishedAt <= 当前时间（定时稿到点才出现）
 *
 * 定时发布不使用额外的 status（比如 'scheduled'），因为那样后台
 * 「已发布列表」里就看不到待发布的稿子，编辑会以为稿子丢了；
 * 到点自动可见也省掉了 cron 任务——这对没有常驻进程的 serverless
 * 部署是刚需。
 */
export function publishedArticleFilter(now = new Date()): SQL {
  const clause = and(
    eq(articles.status, 'published'),
    or(isNull(articles.publishedAt), lte(articles.publishedAt, now)),
  )
  // and() 在参数非空时必定返回 SQL，这里的兜底只是让类型收敛
  return clause ?? eq(articles.status, 'published')
}

/**
 * 后台表示「到点会自动上线」的判断依据。
 *
 * 只在需要展示状态时用（列表徽章、详情提示），不参与数据过滤。
 */
export function isScheduled(publishedAt: Date | null, status: string, now = new Date()): boolean {
  return status === 'published' && publishedAt !== null && publishedAt.getTime() > now.getTime()
}
