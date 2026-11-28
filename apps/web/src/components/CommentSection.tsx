/**
 * 文章评论区。
 *
 * 设计要点：
 * - 未登录也能看评论，只是不能发。让访客看到「有人在讨论」本身就是内容。
 * - 只有一层回复。回复某条回复时自动挂到它的顶级评论下，前台用「回复 @某某」
 *   表示指向，不做缩进嵌套——手机上两层以上缩进会把正文挤成一条窄条。
 * - 评论正文按纯文本渲染（不跑 Markdown）。评论区跑 Markdown 就要防 XSS、
 *   要处理图片撑破布局，收益不抵成本。
 * - 删除是软删除：自己删的立刻从列表消失，但后台仍能看到记录。
 */

import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import type { ArticleComment, UserProfile } from '@school/shared'
import { formatDateCN } from '@school/shared'
import { accountApi, commentApi } from '../lib/api'
import { EmptyState, ErrorState, Spinner, cn, toast } from './ui'

const MAX_LENGTH = 2000

/* ------------------------------------------------------------------ */
/* 头像                                                                */
/* ------------------------------------------------------------------ */

/**
 * 头像：有 avatar 就用图，否则用昵称首字生成色块。
 * 颜色由昵称哈希决定，同一个人每次进来颜色一致，不会闪。
 */
const AVATAR_COLORS = [
  '#2563eb',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#ef4444',
]

function hashColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]
}

function Avatar({ author }: { author: ArticleComment['author'] }) {
  const initial = (author.displayName || author.username || '?').slice(0, 1).toUpperCase()

  if (author.avatar) {
    return (
      <img
        src={author.avatar}
        alt=""
        className="h-9 w-9 shrink-0 rounded-full object-cover"
        loading="lazy"
      />
    )
  }

  return (
    <span
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-medium text-white"
      style={{ background: hashColor(author.username || author.displayName) }}
      aria-hidden
    >
      {initial}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* 单条评论                                                            */
/* ------------------------------------------------------------------ */

function CommentItem({
  comment,
  meId,
  isReply = false,
  onReply,
  onDelete,
}: {
  comment: ArticleComment
  meId: number | null
  isReply?: boolean
  onReply: (target: ArticleComment) => void
  onDelete: (comment: ArticleComment) => void
}) {
  const mine = meId != null && comment.author.id === meId

  return (
    <div className={cn('flex gap-3', isReply && 'ml-8 sm:ml-12')}>
      <Avatar author={comment.author} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium text-fg">{comment.author.displayName}</span>
          {comment.author.role === 'moderator' && (
            <span className="rounded bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              管理员
            </span>
          )}
          <time className="text-xs text-muted">{formatDateCN(comment.createdAt)}</time>
        </div>

        <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
          {comment.replyToAuthor && (
            <span className="mr-1 text-primary">回复 @{comment.replyToAuthor}：</span>
          )}
          {comment.content}
        </p>

        <div className="mt-1 flex items-center gap-3 text-xs text-muted">
          <button
            type="button"
            onClick={() => onReply(comment)}
            className="transition-colors hover:text-primary"
          >
            回复
          </button>
          {mine && (
            <button
              type="button"
              onClick={() => onDelete(comment)}
              className="transition-colors hover:text-red-500"
            >
              删除
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 主组件                                                              */
/* ------------------------------------------------------------------ */

export function CommentSection({ articleSlug }: { articleSlug: string }) {
  const location = useLocation()
  const [comments, setComments] = useState<ArticleComment[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [me, setMe] = useState<UserProfile | null>(null)

  const [content, setContent] = useState('')
  const [replyTo, setReplyTo] = useState<ArticleComment | null>(null)
  const [sending, setSending] = useState(false)
  const [deleting, setDeleting] = useState<number | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const page = await commentApi.list(articleSlug, { pageSize: 50 })
      setComments(page.items)
    } catch (err) {
      setError(err instanceof Error ? err.message : '评论加载失败')
    } finally {
      setLoading(false)
    }
  }, [articleSlug])

  useEffect(() => {
    void load()
  }, [load])

  // 登录态单独拉：评论区的登录提示不该阻塞评论列表渲染
  useEffect(() => {
    let alive = true
    accountApi
      .session()
      .then((session) => {
        if (alive) setMe(session.authenticated ? session.user ?? null : null)
      })
      .catch(() => {
        if (alive) setMe(null)
      })
    return () => {
      alive = false
    }
  }, [])

  const total =
    comments.length + comments.reduce((sum, item) => sum + (item.replies?.length ?? 0), 0)

  const handleReply = (target: ArticleComment) => {
    if (!me) {
      toast.info('登录后才能回复')
      return
    }
    // 回复一条回复时，父级传它的顶级评论 id（后端也会再归一化一次）
    setReplyTo(target)
    setContent('')
    document.getElementById('comment-editor')?.focus()
  }

  const handleSubmit = async () => {
    if (!me) return
    const text = content.trim()
    if (!text) {
      toast.error('评论不能为空')
      return
    }
    if (text.length > MAX_LENGTH) {
      toast.error(`评论不能超过 ${MAX_LENGTH} 字`)
      return
    }

    setSending(true)
    try {
      const result = await commentApi.create({
        articleSlug,
        content: text,
        parentId: replyTo?.parentId ?? replyTo?.id ?? null,
      })
      const created = result.comment

      setComments((prev) => {
        // 顶级评论直接追加；回复要塞进对应顶级评论的 replies
        if (created.parentId == null) return [...prev, { ...created, replies: [] }]
        return prev.map((item) =>
          item.id === created.parentId
            ? { ...item, replies: [...(item.replies ?? []), created] }
            : item,
        )
      })
      setContent('')
      setReplyTo(null)
      toast.success('评论已发布')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发布失败')
    } finally {
      setSending(false)
    }
  }

  const handleDelete = async (target: ArticleComment) => {
    if (!window.confirm('确定删除这条评论吗？删除后无法恢复。')) return
    setDeleting(target.id)
    try {
      await commentApi.remove(target.id)
      // 顶级评论被删时它的回复也一起删了，本地同步过滤掉
      setComments((prev) =>
        prev
          .filter((item) => item.id !== target.id)
          .map((item) => ({
            ...item,
            replies: (item.replies ?? []).filter((r) => r.id !== target.id),
          })),
      )
      if (replyTo?.id === target.id) setReplyTo(null)
      toast.success('评论已删除')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败')
    } finally {
      setDeleting(null)
    }
  }

  const loginHref = `/login?redirect=${encodeURIComponent(location.pathname)}`

  return (
    <section className="mt-12 border-t border-border pt-8" id="comments">
      <h2 className="flex items-baseline gap-2 text-lg font-semibold text-fg">
        评论
        {total > 0 && (
          <span className="text-sm font-normal tabular-nums text-muted">{total}</span>
        )}
      </h2>

      {/* 编辑器 / 登录引导 */}
      {me ? (
        <div className="mt-4 rounded-theme border border-border p-3 md:p-4">
          {replyTo && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded bg-[color-mix(in_srgb,var(--c-muted)_8%,transparent)] px-2.5 py-1.5 text-xs text-muted">
              <span className="truncate">
                回复 <span className="text-primary">@{replyTo.author.displayName}</span>
                {replyTo.parentId != null && '（该回复的楼层）'}
              </span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="shrink-0 transition-colors hover:text-fg"
              >
                取消
              </button>
            </div>
          )}
          <textarea
            id="comment-editor"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={replyTo ? `回复 @${replyTo.author.displayName}…` : '说点什么…'}
            rows={3}
            maxLength={MAX_LENGTH}
            className="input-theme w-full resize-y"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted">
              以 <span className="text-fg">{me.displayName}</span> 身份发表
              {content.length > MAX_LENGTH * 0.9 && (
                <span className="ml-2 text-amber-600">
                  还剩 {MAX_LENGTH - content.length} 字
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={sending || !content.trim()}
              className="btn-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sending ? '发布中…' : '发表评论'}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-4 rounded-theme border border-dashed border-border px-4 py-5 text-center">
          <p className="text-sm text-muted">
            <Link to={loginHref} className="text-primary hover:underline">
              登录
            </Link>
            后可以参与讨论
          </p>
        </div>
      )}

      {/* 列表 */}
      <div className="mt-6">
        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Spinner />
          </div>
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : comments.length === 0 ? (
          <EmptyState title="还没有评论" description="来说第一句吧" />
        ) : (
          <ul className="space-y-5">
            {comments.map((comment) => (
              <li key={comment.id}>
                <CommentItem
                  comment={comment}
                  meId={me?.id ?? null}
                  onReply={handleReply}
                  onDelete={handleDelete}
                />
                {(comment.replies?.length ?? 0) > 0 && (
                  <ul className="mt-4 space-y-4">
                    {comment.replies!.map((reply) => (
                      <li key={reply.id} className="relative">
                        {deleting === reply.id && (
                          <span className="absolute inset-0 z-10 rounded bg-surface/70" />
                        )}
                        <CommentItem
                          comment={reply}
                          meId={me?.id ?? null}
                          isReply
                          onReply={handleReply}
                          onDelete={handleDelete}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="mt-6 text-xs text-muted">
        请保持友善。评论仅代表发表者个人观点，管理员有权删除不当内容。
      </p>
    </section>
  )
}
