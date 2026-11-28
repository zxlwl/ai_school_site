/**
 * 后台 · 举报处理。
 *
 * 交互设计上的两个取舍：
 * 1. 「隐藏内容」默认勾选。举报查实后最常见的结果就是内容下线，
 *    默认勾上能少点一次；但它是显式开关，管理员可以选择只驳回。
 * 2. 处理与驳回都要填不填备注都行。强制填备注会让管理员在批量处理时
 *    随手打「1」，反而失去参考价值。
 */

import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check, ExternalLink, ShieldOff } from 'lucide-react'
import type { ForumReport, ReportStatus } from '@school/shared'
import {
  REPORT_REASON_LABEL,
  REPORT_STATUS_LABEL,
  formatDateCN,
} from '@school/shared'
import { ApiError, adminReportApi } from '../../lib/api'
import { useAsync } from '../../lib/hooks'
import {
  Breadcrumbs,
  EmptyState,
  ErrorState,
  Modal,
  Pagination,
  Skeleton,
  Spinner,
  cn,
  toast,
} from '../../components/ui'

/* 语义色标签 —— ui 的 Badge 只接受任意颜色，语义样式在这里就近定义 */
function Tag({
  children,
  tone,
}: {
  children: ReactNode
  tone: 'info' | 'warning' | 'success' | 'neutral'
}) {
  const palette = {
    info: 'bg-primary/12 text-primary',
    warning: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
    success: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
    neutral: 'bg-[color-mix(in_srgb,var(--c-muted)_14%,transparent)] text-muted',
  }[tone]
  return <span className={cn('badge-theme', palette)}>{children}</span>
}

export default function AdminReports() {
  const [status, setStatus] = useState<ReportStatus | 'all'>('pending')
  const [page, setPage] = useState(1)

  const { data, loading, error, reload } = useAsync(
    () =>
      adminReportApi.list({
        page,
        pageSize: 20,
        ...(status === 'all' ? {} : { status }),
      }),
    [status, page],
  )

  const [resolving, setResolving] = useState<{
    report: ForumReport
    status: 'resolved' | 'rejected'
  } | null>(null)
  const [hideTarget, setHideTarget] = useState(true)
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const items = data?.items ?? []
  const pendingCount = data?.pendingCount ?? 0

  const openResolve = (report: ForumReport, next: 'resolved' | 'rejected') => {
    setResolving({ report, status: next })
    // 驳回时默认不隐藏，处理时默认隐藏 —— 与「驳回=内容没问题」的直觉一致
    setHideTarget(next === 'resolved')
    setNote('')
  }

  const submit = async () => {
    if (!resolving) return
    setSubmitting(true)
    try {
      await adminReportApi.resolve(resolving.report.id, {
        status: resolving.status,
        note: note.trim() || undefined,
        hideTarget,
      })
      toast.success(resolving.status === 'resolved' ? '已处理' : '已驳回')
      setResolving(null)
      reload()
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '操作失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Breadcrumbs items={[{ label: '后台', to: '/admin' }, { label: '举报处理' }]} />

      <header>
        <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight md:text-2xl">
          举报处理
          {pendingCount > 0 && (
            <span className="rounded-full bg-red-500/12 px-2 py-0.5 text-xs font-semibold text-red-600 dark:text-red-400">
              {pendingCount} 待处理
            </span>
          )}
        </h1>
        <p className="mt-1 text-sm text-muted">
          举报不会自动下架内容：核实后由你决定是否隐藏，避免恶意举报即删帖。
        </p>
      </header>

      {/* 状态筛选 */}
      <div className="flex gap-1 rounded-theme border border-border p-1 sm:w-fit">
        {(['pending', 'resolved', 'rejected', 'all'] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setStatus(value)
              setPage(1)
            }}
            className={cn(
              'flex-1 rounded-[calc(var(--c-radius)-2px)] px-3 py-1.5 text-sm font-medium transition-colors sm:flex-none',
              status === value ? 'bg-primary text-primary-fg' : 'text-muted hover:text-fg',
            )}
          >
            {value === 'all' ? '全部' : REPORT_STATUS_LABEL[value]}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="grid gap-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-32 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="card-theme">
          <EmptyState
            title={status === 'pending' ? '没有待处理的举报' : '暂无举报记录'}
            description={
              status === 'pending'
                ? '论坛里目前没人在等处理，可以歇一会。'
                : '调整筛选条件可以查看其他状态的举报。'
            }
          />
        </div>
      ) : (
        <div className="grid gap-3">
          {items.map((report) => (
            <ReportCard
              key={report.id}
              report={report}
              onResolve={openResolve}
            />
          ))}
        </div>
      )}

      {data && data.totalPages > 1 && (
        <Pagination page={data.page} totalPages={data.totalPages} onChange={setPage} />
      )}

      <Modal
        open={Boolean(resolving)}
        title={resolving?.status === 'resolved' ? '处理举报' : '驳回举报'}
        onClose={() => setResolving(null)}
        width="max-w-lg"
        footer={
          <>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setResolving(null)}
              disabled={submitting}
            >
              取消
            </button>
            <button type="button" className="btn-primary" onClick={submit} disabled={submitting}>
              {submitting && <Spinner />}
              确认{resolving?.status === 'resolved' ? '处理' : '驳回'}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          {resolving && (
            <div className="rounded-md bg-surface-2 px-3 py-2 text-xs leading-relaxed text-muted">
              <p className="font-medium text-fg">
                {resolving.report.target?.topicTitle ?? '（内容已不存在）'}
              </p>
              <p className="mt-1">
                理由：{REPORT_REASON_LABEL[resolving.report.reason]}
                {resolving.report.detail ? ` —— ${resolving.report.detail}` : ''}
              </p>
            </div>
          )}

          {resolving?.status === 'resolved' && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border px-3 py-2.5">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={hideTarget}
                onChange={(event) => setHideTarget(event.target.checked)}
              />
              <span className="text-sm">
                <span className="font-medium">同时隐藏被举报的内容</span>
                <span className="mt-0.5 block text-xs text-muted">
                  隐藏后普通用户看不到，但不会真正删除，误操作还能恢复。
                </span>
              </span>
            </label>
          )}

          <div>
            <label htmlFor="resolve-note" className="mb-1.5 block text-sm font-medium">
              处理备注（选填）
            </label>
            <textarea
              id="resolve-note"
              className="input-theme min-h-20 resize-y"
              value={note}
              maxLength={200}
              onChange={(event) => setNote(event.target.value)}
              placeholder="记一下处理原因，方便日后回溯"
            />
          </div>
        </div>
      </Modal>
    </div>
  )
}

function ReportCard({
  report,
  onResolve,
}: {
  report: ForumReport
  onResolve: (report: ForumReport, status: 'resolved' | 'rejected') => void
}) {
  const isPending = report.status === 'pending'
  const target = report.target

  return (
    <article className={cn('card-theme p-4', isPending && 'ring-1 ring-red-500/20')}>
      <header className="flex flex-wrap items-center gap-2">
        <Tag tone={report.targetType === 'topic' ? 'info' : 'neutral'}>
          {report.targetType === 'topic' ? '主题' : '回复'}
        </Tag>
        <span className="text-sm font-medium">{REPORT_REASON_LABEL[report.reason]}</span>
        <Tag tone={isPending ? 'warning' : report.status === 'resolved' ? 'success' : 'neutral'}>
          {REPORT_STATUS_LABEL[report.status]}
        </Tag>
        <span className="ml-auto text-[11px] text-muted">
          {formatDateCN(report.createdAt)} · 举报人 {report.reporter.displayName}
        </span>
      </header>

      {report.detail && (
        <p className="mt-2 rounded-md bg-surface-2 px-3 py-2 text-xs leading-relaxed">
          {report.detail}
        </p>
      )}

      {/* 被举报内容预览：省去管理员逐条点进去看 */}
      <div className="mt-3 rounded-md border border-border px-3 py-2.5">
        {target ? (
          <>
            <div className="flex items-center gap-2 text-xs text-muted">
              <span className="font-medium text-fg">{target.topicTitle}</span>
              {target.missing && <Tag tone="neutral">内容已删除</Tag>}
              {target.topicSlug && (
                <Link
                  to={`/forum/t/${target.topicSlug}`}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto inline-flex items-center gap-0.5 hover:text-primary"
                >
                  查看原帖
                  <ExternalLink size={10} aria-hidden />
                </Link>
              )}
            </div>
            {target.content && (
              <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-muted">
                {target.content}
              </p>
            )}
            {target.authorName && (
              <p className="mt-1.5 text-[11px] text-muted">作者：{target.authorName}</p>
            )}
          </>
        ) : (
          <p className="text-xs text-muted">被举报的内容已不存在，仅保留举报记录。</p>
        )}
      </div>

      {isPending && (
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => onResolve(report, 'rejected')}
          >
            <ShieldOff size={13} aria-hidden />
            驳回
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => onResolve(report, 'resolved')}
          >
            <Check size={13} aria-hidden />
            处理
          </button>
        </div>
      )}

      {!isPending && report.handledAt && (
        <p className="mt-3 text-[11px] text-muted">处理于 {formatDateCN(report.handledAt)}</p>
      )}
    </article>
  )
}
