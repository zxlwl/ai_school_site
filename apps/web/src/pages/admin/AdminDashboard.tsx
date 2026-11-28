/**
 * 后台仪表盘。
 *
 * 布局思路：先回答「现在什么情况」（KPI），再回答「最近发生了什么」
 * （趋势），最后才是「哪里出了问题、该去做什么」（待办 + 快捷入口）。
 * 所以待处理事项放在趋势下方而不是塞进 KPI 里——数字堆在顶部看着热闹，
 * 但真正要动手的是那几条提醒。
 */

import { Link } from 'react-router-dom'
import type { DashboardStats } from '@school/shared'
import { formatDateCN } from '@school/shared'
import { useAsync } from '../../lib/hooks'
import { adminApi } from '../../lib/api'
import { CategoryBars, MiniDonut, TrendChart } from '../../components/Charts'
import { ErrorState, LoadingState, StatusBadge, cn } from '../../components/ui'

/* ------------------------------------------------------------------ */
/* KPI 卡片                                                            */
/* ------------------------------------------------------------------ */

type Accent = 'primary' | 'emerald' | 'amber' | 'violet'

const ACCENT_RING: Record<Accent, string> = {
  primary: 'var(--c-primary)',
  emerald: '#10b981',
  amber: '#f59e0b',
  violet: '#8b5cf6',
}

function StatCard({
  label,
  value,
  sub,
  icon,
  loading,
  to,
  accent = 'primary',
  donut,
}: {
  label: string
  value: string | number
  sub?: string
  icon?: React.ReactNode
  loading?: boolean
  to?: string
  accent?: Accent
  donut?: { value: number; total: number; label: string }
}) {
  const body = (
    <div className="card-theme flex items-start gap-3 p-4 transition-shadow hover:shadow-md md:p-5">
      {icon && (
        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg md:h-10 md:w-10"
          style={{
            background: `color-mix(in srgb, ${ACCENT_RING[accent]} 12%, transparent)`,
            color: ACCENT_RING[accent],
          }}
        >
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-muted md:text-sm">{label}</p>
        {/* 环形进度与数值同一行：若与整体并排，它会把下面的 sub 文字挤到省略号 */}
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-xl font-semibold tabular-nums text-fg md:text-2xl">
            {loading ? <span className="inline-block h-6 w-12 animate-pulse rounded bg-border" /> : value}
          </p>
          {donut && !loading && (
            <MiniDonut
              value={donut.value}
              total={donut.total}
              label={donut.label}
              color={ACCENT_RING[accent]}
              size={40}
            />
          )}
        </div>
        {sub && <p className="mt-0.5 truncate text-xs text-muted">{sub}</p>}
      </div>
    </div>
  )

  return to ? <Link to={to}>{body}</Link> : body
}

/* ------------------------------------------------------------------ */
/* 待处理事项                                                          */
/* ------------------------------------------------------------------ */

interface TodoItem {
  label: string
  count: number
  to: string
  hint: string
  tone: 'warning' | 'info'
}

function buildTodos(stats: DashboardStats): TodoItem[] {
  const items: TodoItem[] = []

  if (stats.messages.pending > 0) {
    items.push({
      label: '待处理留言',
      count: stats.messages.pending,
      to: '/admin/messages',
      hint: '访客提交的咨询还没人回复',
      tone: 'warning',
    })
  }
  if (stats.forum.pendingReports > 0) {
    items.push({
      label: '待处理举报',
      count: stats.forum.pendingReports,
      to: '/admin/reports',
      hint: '有内容被举报，需要判断是否下架',
      tone: 'warning',
    })
  }
  if (stats.articles.draft > 0) {
    items.push({
      label: '未发布草稿',
      count: stats.articles.draft,
      to: '/admin/articles',
      hint: '写完还没点发布',
      tone: 'info',
    })
  }

  return items
}

/* ------------------------------------------------------------------ */
/* 主体                                                                */
/* ------------------------------------------------------------------ */

export default function AdminDashboard() {
  const { data, loading, error, reload } = useAsync<DashboardStats>(
    () => adminApi.stats(),
    [],
  )

  if (error) {
    return (
      <div>
        <h1 className="text-lg font-semibold text-fg md:text-xl">仪表盘</h1>
        <div className="mt-4">
          <ErrorState message={error} onRetry={reload} />
        </div>
      </div>
    )
  }

  const stats = data
  const todos = stats ? buildTodos(stats) : []
  const publishedRatio =
    stats && stats.articles.total > 0
      ? Math.round((stats.articles.published / stats.articles.total) * 100)
      : 0

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-fg md:text-xl">仪表盘</h1>
          <p className="mt-0.5 text-sm text-muted">
            {loading ? '正在读取站点数据…' : '站点整体运行情况一览'}
          </p>
        </div>
        <Link to="/admin/articles/new" className="btn-primary">
          + 写文章
        </Link>
      </div>

      {/* KPI：手机 2 列，桌面 4 列。4 张卡在窄屏堆成一列会让人一直滚屏 */}
      <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        <StatCard
          label="文章"
          value={stats?.articles.total ?? 0}
          sub={stats ? `已发布 ${stats.articles.published} · 草稿 ${stats.articles.draft}` : undefined}
          loading={loading}
          to="/admin/articles"
          accent="primary"
          donut={stats ? { value: stats.articles.published, total: stats.articles.total, label: `${publishedRatio}%` } : undefined}
          icon={<IconDoc />}
        />
        <StatCard
          label="累计浏览"
          value={stats ? stats.articles.views.toLocaleString('zh-CN') : 0}
          sub={stats ? `评论 ${stats.comments.total} 条` : undefined}
          loading={loading}
          accent="emerald"
          icon={<IconEye />}
        />
        <StatCard
          label="会员"
          value={stats?.users.total ?? 0}
          sub={stats ? `近 7 天 +${stats.users.newThisWeek}` : undefined}
          loading={loading}
          to="/admin/accounts"
          accent="violet"
          icon={<IconUsers />}
        />
        <StatCard
          label="论坛"
          value={stats?.forum.topics ?? 0}
          sub={stats ? `${stats.forum.boards} 个版块 · ${stats.forum.posts} 条回复` : undefined}
          loading={loading}
          to="/admin/forum"
          accent="amber"
          icon={<IconChat />}
        />
      </div>

      {/* 待处理：没有待办时整块收起，不占版面 */}
      {todos.length > 0 && (
        <div className="card-theme p-4 md:p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg">
            <IconBell />
            需要处理
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {todos.map((item) => (
              <li key={item.label}>
                <Link
                  to={item.to}
                  className={cn(
                    'flex items-center gap-3 rounded-lg border p-3 transition-colors',
                    item.tone === 'warning'
                      ? 'border-amber-500/30 bg-amber-500/5 hover:bg-amber-500/10'
                      : 'border-border hover:bg-[color-mix(in_srgb,var(--c-muted)_6%,transparent)]',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-8 min-w-8 items-center justify-center rounded-full px-2 text-sm font-semibold tabular-nums',
                      item.tone === 'warning'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                        : 'bg-[color-mix(in_srgb,var(--c-muted)_14%,transparent)] text-fg',
                    )}
                  >
                    {item.count}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-fg">{item.label}</span>
                    <span className="block truncate text-xs text-muted">{item.hint}</span>
                  </span>
                  <IconArrow />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 趋势 + 分类分布 */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="card-theme min-w-0 p-4 md:p-5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">近 14 天新增趋势</h2>
            <span className="text-xs text-muted">
              {loading
                ? '…'
                : `共 ${stats?.trend.reduce((s, p) => s + p.articles + p.comments + p.messages, 0) ?? 0} 条新增`}
            </span>
          </div>
          {loading ? (
            <div className="h-[200px] animate-pulse rounded-lg bg-[color-mix(in_srgb,var(--c-muted)_8%,transparent)]" />
          ) : (
            <TrendChart data={stats?.trend ?? []} />
          )}
          <p className="mt-2 text-xs text-muted">
            只统计新增量。浏览量是累计字段，没有逐日快照，所以不在这里画。
          </p>
        </div>

        <div className="card-theme min-w-0 p-4 md:p-5">
          <h2 className="mb-3 text-sm font-semibold text-fg">文章分类分布</h2>
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-8 animate-pulse rounded bg-[color-mix(in_srgb,var(--c-muted)_8%,transparent)]" />
              ))}
            </div>
          ) : (
            <CategoryBars data={stats?.categoryDistribution ?? []} />
          )}
        </div>
      </div>

      {/* 最近发布 + 热门内容 */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="card-theme min-w-0 p-4 md:p-5">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">最近发布</h2>
            <Link to="/admin/articles" className="text-xs text-primary hover:underline">
              全部文章
            </Link>
          </div>
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-10 animate-pulse rounded bg-[color-mix(in_srgb,var(--c-muted)_8%,transparent)]" />
              ))}
            </div>
          ) : !stats?.recentArticles.length ? (
            <p className="py-6 text-center text-sm text-muted">还没有文章</p>
          ) : (
            <ul className="divide-y divide-border">
              {stats.recentArticles.map((article) => (
                <li key={article.id} className="py-2.5 first:pt-0 last:pb-0">
                  <Link
                    to={`/admin/articles/${article.id}`}
                    className="flex items-start justify-between gap-3 hover:opacity-80"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{article.title}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                        {article.categoryName && <span>{article.categoryName}</span>}
                        <span>{formatDateCN(article.publishedAt ?? article.createdAt)}</span>
                        <span className="tabular-nums">{article.views} 次浏览</span>
                      </p>
                    </div>
                    <StatusBadge published={article.status === 'published'} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card-theme min-w-0 p-4 md:p-5">
          <h2 className="mb-3 text-sm font-semibold text-fg">热门内容</h2>
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-8 animate-pulse rounded bg-[color-mix(in_srgb,var(--c-muted)_8%,transparent)]" />
              ))}
            </div>
          ) : !stats?.topArticles.length ? (
            <p className="py-6 text-center text-sm text-muted">暂无已发布文章</p>
          ) : (
            <ol className="space-y-2">
              {stats.topArticles.map((article, index) => {
                const max = stats.topArticles[0]?.views || 1
                return (
                  <li key={article.id} className="flex items-center gap-3">
                    <span
                      className={cn(
                        'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold tabular-nums',
                        index === 0
                          ? 'bg-primary/15 text-primary'
                          : 'bg-[color-mix(in_srgb,var(--c-muted)_12%,transparent)] text-muted',
                      )}
                    >
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-fg">{article.title}</p>
                      <div className="mt-1 h-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--c-muted)_12%,transparent)]">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${Math.max(4, (article.views / max) * 100)}%` }}
                        />
                      </div>
                    </div>
                    <span className="shrink-0 text-xs tabular-nums text-muted">{article.views}</span>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      </div>

      {/* 快捷操作：手机上 2 列，避免一长条竖排 */}
      <div className="card-theme p-4 md:p-5">
        <h2 className="mb-3 text-sm font-semibold text-fg">快捷操作</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {[
            { to: '/admin/articles/new', label: '写文章' },
            { to: '/admin/announcements', label: '发公告' },
            { to: '/admin/messages', label: '看留言' },
            { to: '/admin/appearance', label: '调主题' },
            { to: '/admin/settings', label: '站点设置' },
          ].map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="rounded-lg border border-border px-3 py-2.5 text-center text-sm text-fg transition-colors hover:border-primary/40 hover:text-primary"
            >
              {item.label}
            </Link>
          ))}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 图标（内联，避免为几个图标引整包）                                   */
/* ------------------------------------------------------------------ */

const iconProps = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

function IconDoc() {
  return (
    <svg {...iconProps}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" />
    </svg>
  )
}

function IconEye() {
  return (
    <svg {...iconProps}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

function IconUsers() {
  return (
    <svg {...iconProps}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  )
}

function IconChat() {
  return (
    <svg {...iconProps}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  )
}

function IconBell() {
  return (
    <svg {...iconProps} width={16} height={16}>
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
    </svg>
  )
}

function IconArrow() {
  return (
    <svg {...iconProps} width={16} height={16} className="shrink-0 text-muted">
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}
