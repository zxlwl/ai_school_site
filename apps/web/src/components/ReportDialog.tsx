/**
 * 举报弹窗 — 论坛主题与回复共用。
 *
 * 举报理由用固定枚举（见 REPORT_REASONS），不提供自由文本主因：
 * 后台要按理由排优先级，自由文本做不到。detail 留给补充说明。
 */

import { useEffect, useState } from 'react'
import type { ReportReason, ReportTargetType } from '@school/shared'
import { REPORT_REASON_LABEL, REPORT_REASONS } from '@school/shared'
import { ApiError, forumApi } from '../lib/api'
import { Modal, Spinner, toast } from './ui'

export function ReportDialog({
  open,
  targetType,
  targetId,
  targetLabel,
  onClose,
}: {
  open: boolean
  targetType: ReportTargetType
  targetId: number
  targetLabel?: string
  onClose: () => void
}) {
  const [reason, setReason] = useState<ReportReason>('spam')
  const [detail, setDetail] = useState('')
  const [sending, setSending] = useState(false)

  // 每次重新打开都回到初始状态，避免上次选的理由留在界面上
  useEffect(() => {
    if (open) {
      setReason('spam')
      setDetail('')
      setSending(false)
    }
  }, [open])

  const submit = async () => {
    setSending(true)
    try {
      await forumApi.report({
        targetType,
        targetId,
        reason,
        detail: detail.trim() || null,
      })
      toast.success('已提交举报，管理员会尽快处理')
      onClose()
    } catch (err) {
      if (err instanceof ApiError) {
        // 409 表示重复举报，属于正常用户行为，不当成错误弹窗
        if (err.code === 'already_reported') {
          toast.info('你已经举报过了，请等待处理')
          onClose()
          return
        }
        if (err.code === 'self_report') {
          toast.error('不能举报自己发布的内容')
          return
        }
      }
      toast.error(err instanceof ApiError ? err.message : '举报失败，请稍后重试')
    } finally {
      setSending(false)
    }
  }

  return (
    <Modal
      open={open}
      title="举报内容"
      onClose={onClose}
      width="max-w-lg"
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={sending}>
            取消
          </button>
          <button type="button" className="btn-primary" onClick={submit} disabled={sending}>
            {sending && <Spinner />}
            提交举报
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {targetLabel && (
          <p className="rounded-md bg-surface-2 px-3 py-2 text-xs leading-relaxed text-muted">
            举报对象：{targetLabel}
          </p>
        )}

        <fieldset>
          <legend className="mb-2 text-sm font-medium">举报理由</legend>
          <div className="grid gap-1.5">
            {REPORT_REASONS.map((item) => (
              <label
                key={item}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-surface-2"
              >
                <input
                  type="radio"
                  name="report-reason"
                  value={item}
                  checked={reason === item}
                  onChange={() => setReason(item)}
                />
                {REPORT_REASON_LABEL[item]}
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="report-detail" className="mb-1.5 block text-sm font-medium">
            补充说明（选填）
          </label>
          <textarea
            id="report-detail"
            className="input-theme min-h-20 resize-y"
            value={detail}
            maxLength={500}
            onChange={(event) => setDetail(event.target.value)}
            placeholder="可以补充具体哪一句违规，方便管理员判断"
          />
          <p className="mt-1 text-right text-[11px] text-muted">{detail.length}/500</p>
        </div>

        <p className="text-[11px] leading-relaxed text-muted">
          恶意举报不会导致内容立即下架：举报只会进入待处理列表，由管理员核实后决定。
        </p>
      </div>
    </Modal>
  )
}
