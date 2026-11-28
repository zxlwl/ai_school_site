/**
 * 仪表盘图表 — 纯 SVG，不引第三方图表库。
 *
 * 为什么不用 recharts / chart.js：
 * 1. 后台支持换主题色，图表必须跟着变。图表库通常把颜色写死在配置里，
 *    要么每次换主题重新生成配置，要么图表和全站色系对不上。这里直接用
 *    CSS 变量（var(--c-primary) / var(--c-accent) / var(--c-muted)），
 *    换主题即刻生效，无需重新渲染。
 * 2. 打包体积。recharts 约 100KB gzip，而这里需要的就是折线 + 条形，
 *    SVG 手写几十行就够。
 * 3. 移动端。图表库的 tooltip 在小屏上常常溢出色块外，这里自己控制。
 *
 * 代价是 hover 交互要自己写，且只支持柱/线/条三种形态。够用。
 */

import { useEffect, useRef, useState } from 'react'
import type { DashboardTrendPoint } from '@school/shared'
import { cn } from './ui'

/* ------------------------------------------------------------------ */
/* 容器宽度测量                                                        */
/* ------------------------------------------------------------------ */

/**
 * 为什么需要测宽度：
 * SVG 用 viewBox 缩放时，stroke 宽度和字号会一起被缩。手机上缩到 40%
 * 后文字只剩 4px，完全读不了。所以这里按容器实际像素画，字号恒定。
 */
function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const el = ref.current
    if (!el) return

    // 先用同步值，避免首帧闪一下 0 宽度的空图
    const initial = el.getBoundingClientRect().width
    if (initial > 0) setWidth(initial)

    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0
      // 亚像素抖动会导致每帧重绘，取整后比较
      setWidth((prev) => (Math.round(next) === Math.round(prev) ? prev : next))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return { ref, width }
}

/* ------------------------------------------------------------------ */
/* 趋势折线                                                            */
/* ------------------------------------------------------------------ */

interface SeriesSpec {
  key: 'articles' | 'comments' | 'messages'
  label: string
  /** CSS 变量名，跟着主题走 */
  color: string
}

const TREND_SERIES: SeriesSpec[] = [
  { key: 'articles', label: '新增文章', color: 'var(--c-primary)' },
  { key: 'comments', label: '新增评论', color: 'var(--c-accent)' },
  { key: 'messages', label: '新增留言', color: 'var(--c-muted)' },
]

const PAD_TOP = 16
const PAD_BOTTOM = 26
const PAD_LEFT = 30
const PAD_RIGHT = 12

export function TrendChart({
  data,
  height = 200,
  className,
}: {
  data: DashboardTrendPoint[]
  height?: number
  className?: string
}) {
  const { ref, width } = useElementWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)

  const points = data ?? []
  const innerW = Math.max(0, width - PAD_LEFT - PAD_RIGHT)
  const innerH = height - PAD_TOP - PAD_BOTTOM

  /*
   * Y 轴上界：取所有序列的最大值，向上取整到「好看的刻度」。
   * 全零时给 1，否则除零。
   */
  const maxValue = Math.max(
    1,
    ...points.map((p) => Math.max(p.articles, p.comments, p.messages)),
  )
  const yMax = niceCeil(maxValue)

  const xAt = (i: number) =>
    points.length <= 1 ? PAD_LEFT + innerW / 2 : PAD_LEFT + (innerW * i) / (points.length - 1)
  const yAt = (v: number) => PAD_TOP + innerH - (innerH * v) / yMax

  const gridValues = [0, 0.25, 0.5, 0.75, 1].map((r) => Math.round(yMax * r))

  const fmtDay = (iso: string) => {
    const parts = iso.split('-')
    return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : iso
  }

  return (
    <div ref={ref} className={cn('relative w-full', className)}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label="近 14 天新增趋势"
          className="block overflow-visible"
        >
          {/* 横向网格与 Y 轴刻度 */}
          {gridValues.map((v, i) => {
            const y = yAt(v)
            return (
              <g key={`grid-${i}`}>
                <line
                  x1={PAD_LEFT}
                  x2={width - PAD_RIGHT}
                  y1={y}
                  y2={y}
                  stroke="var(--c-border)"
                  strokeWidth={1}
                  strokeDasharray={i === 0 ? undefined : '3 4'}
                />
                <text
                  x={PAD_LEFT - 6}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize={10}
                  fill="var(--c-muted)"
                >
                  {v}
                </text>
              </g>
            )
          })}

          {/* 折线 */}
          {TREND_SERIES.map((series) => {
            const d = points
              .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(p[series.key]).toFixed(1)}`)
              .join(' ')
            return (
              <g key={series.key}>
                {/* 面积填充只在数据点够多时好看，且会互相遮挡，所以只给第一条 */}
                {series.key === 'articles' && points.length > 1 && (
                  <path
                    d={`${d} L ${xAt(points.length - 1).toFixed(1)} ${PAD_TOP + innerH} L ${xAt(0).toFixed(1)} ${PAD_TOP + innerH} Z`}
                    fill={series.color}
                    opacity={0.08}
                  />
                )}
                <path
                  d={d}
                  fill="none"
                  stroke={series.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            )
          })}

          {/* hover 竖线 + 数据点 */}
          {hover != null && points[hover] && (
            <g>
              <line
                x1={xAt(hover)}
                x2={xAt(hover)}
                y1={PAD_TOP}
                y2={PAD_TOP + innerH}
                stroke="var(--c-border)"
                strokeWidth={1}
              />
              {TREND_SERIES.map((series) => (
                <circle
                  key={series.key}
                  cx={xAt(hover)}
                  cy={yAt(points[hover][series.key])}
                  r={3.5}
                  fill="var(--c-surface)"
                  stroke={series.color}
                  strokeWidth={2}
                />
              ))}
            </g>
          )}

          {/* X 轴日期标签：只标首尾和中间，否则 14 个标签会叠在一起 */}
          {points.map((p, i) => {
            const stride = Math.max(1, Math.ceil(points.length / 5))
            if (i % stride !== 0 && i !== points.length - 1) return null
            return (
              <text
                key={p.date}
                x={xAt(i)}
                y={height - 8}
                textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
                fontSize={10}
                fill="var(--c-muted)"
              >
                {fmtDay(p.date)}
              </text>
            )
          })}

          {/* 命中区：每个日期一条竖带，比在每个点上挂圆点好点中 */}
          {points.map((p, i) => {
            const bandW = points.length > 1 ? innerW / (points.length - 1) : innerW
            return (
              <rect
                key={`hit-${p.date}`}
                x={xAt(i) - bandW / 2}
                y={PAD_TOP}
                width={bandW}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            )
          })}
        </svg>
      )}

      {/* 悬停详情：用 DOM 而不是 SVG text，长中文标签不会变形 */}
      {hover != null && points[hover] && width > 0 && (
        <div
          className="pointer-events-none absolute z-10 min-w-[9rem] rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-lg"
          style={{
            left: Math.min(Math.max(xAt(hover) - 70, 0), Math.max(0, width - 150)),
            top: 0,
          }}
        >
          <div className="mb-1 font-medium text-fg">{points[hover].date}</div>
          {TREND_SERIES.map((series) => (
            <div key={series.key} className="flex items-center justify-between gap-3 text-muted">
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ background: series.color }}
                />
                {series.label}
              </span>
              <span className="font-medium text-fg">{points[hover][series.key]}</span>
            </div>
          ))}
        </div>
      )}

      {/* 图例 */}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        {TREND_SERIES.map((series) => (
          <span key={series.key} className="flex items-center gap-1.5">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ background: series.color }}
            />
            {series.label}
          </span>
        ))}
      </div>
    </div>
  )
}

/** 把最大值抬到 1/2/5×10^n 形式的刻度，让 Y 轴读起来不别扭 */
function niceCeil(value: number): number {
  if (value <= 5) return Math.max(1, Math.ceil(value))
  const exp = Math.floor(Math.log10(value))
  const base = 10 ** exp
  const norm = value / base
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10
  return step * base
}

/* ------------------------------------------------------------------ */
/* 分类分布条形                                                        */
/* ------------------------------------------------------------------ */

const FALLBACK_COLORS = [
  'var(--c-primary)',
  'var(--c-accent)',
  '#8b5cf6',
  '#f59e0b',
  '#10b981',
  '#ef4444',
  '#06b6d4',
  '#d946ef',
]

export function CategoryBars({
  data,
  emptyLabel = '还没有分类',
}: {
  data: Array<{ id: number; name: string; color: string | null; count: number }>
  emptyLabel?: string
}) {
  const items = data ?? []
  const total = items.reduce((sum, item) => sum + item.count, 0)

  if (!items.length) {
    return <p className="py-6 text-center text-sm text-muted">{emptyLabel}</p>
  }

  return (
    <ul className="space-y-3">
      {items.map((item, index) => {
        const pct = total > 0 ? (item.count / total) * 100 : 0
        const color = item.color || FALLBACK_COLORS[index % FALLBACK_COLORS.length]
        return (
          <li key={item.id}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
              <span className="truncate text-fg">{item.name}</span>
              <span className="shrink-0 tabular-nums text-muted">
                {item.count}
                <span className="ml-1 text-xs">{pct > 0 ? `${Math.round(pct)}%` : ''}</span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--c-muted)_14%,transparent)]">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{ width: `${Math.max(pct, item.count > 0 ? 2 : 0)}%`, background: color }}
              />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/* ------------------------------------------------------------------ */
/* 迷你环形图（KPI 卡右上角）                                          */
/* ------------------------------------------------------------------ */

export function MiniDonut({
  value,
  total,
  label,
  size = 56,
  color = 'var(--c-primary)',
}: {
  value: number
  total: number
  label?: string
  size?: number
  color?: string
}) {
  const pct = total > 0 ? Math.min(1, Math.max(0, value / total)) : 0
  const stroke = 6
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="color-mix(in srgb, var(--c-muted) 16%, transparent)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${c * pct} ${c}`}
          className="transition-[stroke-dasharray] duration-500"
        />
      </svg>
      {label && (
        <span className="absolute inset-0 flex items-center justify-center text-[10px] font-medium tabular-nums text-fg">
          {label}
        </span>
      )}
    </div>
  )
}
