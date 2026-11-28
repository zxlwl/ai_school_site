/**
 * 后台 · 评论管理。
 *
 * 交互取舍：
 * 1. 默认筛选「已发布」，因为这是绝大多数情况；隐藏/删除是异常路径，
 *    放进下拉里而不是并列的 tab，避免管理员以为「隐藏」是常态操作。
 * 2. 隐藏而不是删除。评论区的争议往往需要回看，删掉正文就没了证据。
 *    真正清库的「彻底删除」只在测试数据清理时用。
 * 3. 每条评论都带文章标题和链接，否则管理员看到一段话不知道它挂在哪。
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ExternalLink, EyeOff, MessageSquare, RotateCcw, Trash2 } from 'lucide-react'
import type { AdminComment, CommentStatus } from '@school/shared'
import { COMMENT_STATUSES, formatDateCN } from '@school/shared'
import { adminCommentApi } from '../../lib/api'
import { useAsync } from '../../lib/hooks'
import {
  Breadcrumbs,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Pagination,
  Skeleton,
  cn,
  toast,
} from '../../components/ui'

const STATUS_LABEL: Record<CommentStatus, string> = {
  published: '已发布',
  hidden: '已隐藏',
  deleted: '已删除',
}

const STATUS_CLASS: Record<CommentStatus, string> = {
  published: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
  hidden: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  deleted: 'bg-[color-mix(in_srgb,var(--c-muted)_14%,transparent)] text-muted',
}

export default function AdminComments() {
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState<CommentStatus | ''>('published')
  const [search, setSearch] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [busy, setBusy] = useState<number | null>(null)
  const [purge, setPurge] = useState<AdminComment | null>(null)
  const [purging, setPurging] = useState(false)

  const { data, loading, error, reload } = useAsync(
    () =>
      adminCommentApi.list({
        page,
        pageSize: 20,
        status: status || undefined,
        search: search || undefined,
      }),
    [page, status, search],
  )

  const patchStatus = async (comment: AdminComment, next: CommentStatus) => {
    setBusy(comment.id)
    try {
      await adminCommentApi.setStatus(comment.id, next)
      toast.success(next === 'hidden' ? '评论已隐藏' : next === 'published' ? '评论已恢复' : '评论已标记删除')
      reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败')
    } finally {
      setBusy(null)
    }
  }

  const handlePurge = async () => {
    if (!purge) return
    setPurging(true)
    try {
      await adminCommentApi.remove(purge.id)
      toast.success('评论已彻底删除')
      setPurge(null)
      reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败')
    } finally {
      setPurging(false)
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <Breadcrumbs items={[{ label: '后台', to: '/admin' }, { label: '评论管理' }]} />
        <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-fg md:text-xl">评论管理</h1>
            <p className="mt-0.5 text-sm text-muted">
              {data ? `已发布评论 ${data.publishedCount} 条` : '正在读取…'}
            </p>
          </div>
        </div>
      </div>

      {/* 筛选栏：手机上换行堆叠，不硬塞一行 */}
      <div className="card-theme flex flex-wrap items-center gap-2 p-3 md:p-4">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => {
              setStatus('')
              setPage(1)
            }}
            className={cn(
              'rounded-full px-3 py-1.5 text-sm transition-colors',
              status === ''
                ? 'bg-primary text-primary-fg'
                : 'border border-border text-muted hover:text-fg',
            )}
          >
            全部
          </button>
          {COMMENT_STATUSES.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                setStatus(value)
                setPage(1)
              }}
              className={cn(
                'rounded-full px-3 py-1.5 text-sm transition-colors',
                status === value
                  ? 'bg-primary text-primary-fg'
                  : 'border border-border text-muted hover:text-fg',
              )}
            >
              {STATUS_LABEL[value]}
            </button>
          ))}
        </div>

        <form
          className="ml-auto flex min-w-0 flex-1 gap-2 sm:flex-none"
          onSubmit={(event) => {
            event.preventDefault()
            setSearch(searchInput.trim())
            setPage(1)
          }}
        >
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="搜索评论、文章或作者"
            className="input-theme min-w-0 flex-1 !py-1.5 text-sm sm:w-52"
          />
          <button type="submit" className="btn-ghost shrink-0 !py-1.5 text-sm">
            搜索
          </button>
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('')
                setSearch('')
                setPage(1)
              }}
              className="btn-ghost shrink-0 !py-1.5 text-sm"
            >
              清除
            </button>
          )}
        </form>
      </div>

      {/* 列表 */}
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : loading ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card-theme p-4">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="mt-2 h-3 w-full" />
              <Skeleton className="mt-1.5 h-3 w-2/3" />
            </div>
          ))}
        </div>
      ) : !data?.items.length ? (
        <EmptyState
          title={search ? '没有匹配的评论' : '暂无评论'}
          description={search ? '换个关键词试试' : '文章详情页开放评论后，这里会出现内容'}
        />
      ) : (
        <ul className="space-y-2">
          {data.items.map((comment) => (
            <li
              key={comment.id}
              className={cn(
                'card-theme p-3.5 md:p-4',
                busy === comment.id && 'opacity-60',
              )}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-sm font-medium text-fg">{comment.author.displayName}</span>
                <span className="text-xs text-muted">@{comment.author.username}</span>
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[11px] font-medium',
                    STATUS_CLASS[comment.status],
                  )}
                >
                  {STATUS_LABEL[comment.status]}
                </span>
                {comment.parentId != null && (
                  <span className="rounded bg-[color-mix(in_srgb,var(--c-muted)_12%,transparent)] px-1.5 py-0.5 text-[11px] text-muted">
                    回复
                  </span>
                )}
                <time className="ml-auto text-xs text-muted">
                  {formatDateCN(comment.createdAt)}
                </time>
              </div>

              <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
                {comment.content || <span className="italic text-muted">（正文已清空）</span>}
              </p>

              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                <Link
                  to={`/article/${comment.articleSlug}`}
                  target="_blank"
                  className="flex min-w-0 items-center gap-1 text-primary hover:underline"
                >
                  <MessageSquare size={13} className="shrink-0" aria-hidden />
                  <span className="max-w-[16rem] truncate">{comment.articleTitle}</span>
                  <ExternalLink size={11} className="shrink-0" aria-hidden />
                </Link>

                <div className="ml-auto flex items-center gap-1.5">
                  {comment.status !== 'hidden' && (
                    <button
                      type="button"
                      onClick={() => patchStatus(comment, 'hidden')}
                      disabled={busy === comment.id}
                      className="btn-ghost !px-2 !py-1 text-xs"
                      title="隐藏后前台不再展示，但保留正文"
                    >
                      <EyeOff size={13} aria-hidden />
                      隐藏
                    </button>
                  )}
                  {comment.status !== 'published' && (
                    <button
                      type="button"
                      onClick={() => patchStatus(comment, 'published')}
                      disabled={busy === comment.id}
                      className="btn-ghost !px-2 !py-1 text-xs"
                      title="恢复为公开可见"
                    >
                      <RotateCcw size={13} aria-hidden />
                      恢复
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPurge(comment)}
                    disabled={busy === comment.id}
                    className="btn-ghost !px-2 !py-1 text-xs text-red-600 hover:bg-red-500/10"
                    title="彻底删除，不可恢复"
                  >
                    <Trash2 size={13} aria-hidden />
                    彻底删除
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {data && data.totalPages > 1 && (
        <Pagination page={data.page} totalPages={data.totalPages} onChange={setPage} />
      )}

      <ConfirmDialog
        open={purge != null}
        title="彻底删除评论"
        message="这会从数据库里永久移除该评论（以及它下面的回复），无法恢复。如果只是想让它从前台消失，用「隐藏」即可。"
        confirmText="确认删除"
        danger
        loading={purging}
        onConfirm={handlePurge}
        onCancel={() => setPurge(null)}
      />
    </div>
  )
}
