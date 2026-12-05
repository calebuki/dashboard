import { useMemo, useState } from 'react'
import type { ChartRange, StockChartData } from '../types'
import { formatCurrency, formatPercent, formatSignedCurrency } from '../lib/markets'
import { Segmented } from './primitives'
import { cn } from '@/lib/utils'

const RANGES: ChartRange[] = ['1D', '1W', '1M', '3M', '1Y', 'ALL']

function formatPointTime(unixSec: number, range: ChartRange): string {
  const date = new Date(unixSec * 1000)
  if (range === '1D') {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }
  if (range === '1W' || range === '1M') {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}

export function Sparkline({
  data,
  previousClose,
  positive,
  width = 56,
  height = 22
}: {
  data: number[]
  previousClose?: number
  positive: boolean
  width?: number
  height?: number
}) {
  const path = useMemo(() => {
    const values = data.filter((v) => typeof v === 'number' && Number.isFinite(v))
    if (values.length < 2) return null
    const all = previousClose && previousClose > 0 ? [...values, previousClose] : values
    const min = Math.min(...all)
    const max = Math.max(...all)
    const span = max - min || 1
    const padY = 2
    const innerH = height - padY * 2
    const points = values.map((val, idx) => {
      const x = (idx / (values.length - 1)) * width
      const y = padY + innerH - ((val - min) / span) * innerH
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    const refY =
      previousClose && previousClose > 0
        ? padY + innerH - ((previousClose - min) / span) * innerH
        : null
    return { points: points.join(' '), refY }
  }, [data, previousClose, width, height])

  if (!path) {
    return <span className="sparkline-empty" style={{ width, height }} aria-hidden />
  }

  return (
    <svg
      className={cn('sparkline', positive ? 'up' : 'down')}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
    >
      {path.refY !== null && (
        <line
          x1={0}
          y1={path.refY}
          x2={width}
          y2={path.refY}
          className="sparkline-ref"
        />
      )}
      <polyline fill="none" points={path.points} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function InteractiveStockChart({
  chart,
  range,
  onRange,
  targetPrice,
  masked,
  loading
}: {
  chart: StockChartData | null
  range: ChartRange
  onRange: (range: ChartRange) => void
  targetPrice?: number
  masked?: boolean
  loading?: boolean
}) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const width = 340
  const height = 128
  const padTop = 10
  const padBottom = 10

  const geometry = useMemo(() => {
    const pts = chart?.points ?? []
    if (pts.length < 2) return null
    const baseline = chart?.previousClose && chart.previousClose > 0 ? chart.previousClose : pts[0].close
    const values = pts.map((p) => p.close)
    const extremes = [...values, baseline]
    if (typeof targetPrice === 'number' && targetPrice > 0) extremes.push(targetPrice)
    const min = Math.min(...extremes)
    const max = Math.max(...extremes)
    const span = max - min || Math.max(1, max * 0.01)
    const innerH = height - padTop - padBottom

    const coords = pts.map((p, idx) => {
      const x = (idx / (pts.length - 1)) * width
      const y = padTop + innerH - ((p.close - min) / span) * innerH
      return { x, y, point: p }
    })

    const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
    const areaPath = `M 0,${height} L ${coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' L ')} L ${width},${height} Z`
    const refY = padTop + innerH - ((baseline - min) / span) * innerH
    const targetY =
      typeof targetPrice === 'number' && targetPrice > 0
        ? padTop + innerH - ((targetPrice - min) / span) * innerH
        : null
    const last = pts[pts.length - 1].close
    const positive = last >= baseline

    return { coords, polyline, areaPath, refY, targetY, baseline, positive }
  }, [chart, targetPrice])

  const activeCoord =
    geometry && hoverIndex !== null && geometry.coords[hoverIndex]
      ? geometry.coords[hoverIndex]
      : geometry?.coords[geometry.coords.length - 1]

  const activePrice = activeCoord?.point.close ?? 0
  const activeBase = geometry?.baseline ?? activePrice
  const activeDelta = activePrice - activeBase
  const activePct = activeBase > 0 ? (activeDelta / activeBase) * 100 : 0
  const activePositive = activeDelta >= 0

  return (
    <div className="markets-chart">
      <div className="markets-chart-head">
        <div className="markets-chart-readout">
          {geometry && activeCoord ? (
            <>
              <strong className="tabular">
                {formatCurrency(activePrice, false, chart?.currency)}
              </strong>
              <span className={cn('markets-delta tabular', activePositive ? 'up' : 'down')}>
                {masked
                  ? formatPercent(activePct)
                  : `${formatSignedCurrency(activeDelta, false, chart?.currency)} (${formatPercent(activePct)})`}
              </span>
              <small className="tabular">
                {hoverIndex !== null ? formatPointTime(activeCoord.point.time, range) : range}
              </small>
            </>
          ) : (
            <small>{loading ? 'Loading chart…' : 'Chart unavailable'}</small>
          )}
        </div>
        <Segmented<ChartRange>
          size="sm"
          label="Chart range"
          value={range}
          onChange={(next) => {
            setHoverIndex(null)
            onRange(next)
          }}
          options={RANGES.map((r) => ({ value: r, label: r }))}
        />
      </div>

      <div className="markets-chart-canvas">
        {geometry ? (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className={cn('markets-svg', geometry.positive ? 'up' : 'down')}
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              if (rect.width <= 0) return
              const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
              const idx = Math.round(ratio * (geometry.coords.length - 1))
              setHoverIndex(idx)
            }}
            onPointerLeave={() => setHoverIndex(null)}
          >
            <line x1={0} y1={geometry.refY} x2={width} y2={geometry.refY} className="markets-ref-line" />
            {geometry.targetY !== null && targetPrice !== undefined && (
              <g>
                <line
                  x1={0}
                  y1={geometry.targetY}
                  x2={width}
                  y2={geometry.targetY}
                  className="markets-target-line"
                />
                <text
                  x={width - 4}
                  y={Math.max(11, geometry.targetY - 4)}
                  textAnchor="end"
                  className="markets-target-label tabular"
                >
                  Target {formatCurrency(targetPrice, false, chart?.currency)}
                </text>
              </g>
            )}
            <path d={geometry.areaPath} className="markets-area" />
            <polyline
              fill="none"
              points={geometry.polyline}
              className="markets-line"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {hoverIndex !== null && activeCoord && (
              <g>
                <line
                  x1={activeCoord.x}
                  y1={0}
                  x2={activeCoord.x}
                  y2={height}
                  className="markets-crosshair"
                />
                <circle cx={activeCoord.x} cy={activeCoord.y} r={4} className="markets-dot" />
              </g>
            )}
          </svg>
        ) : (
          <div className="markets-chart-empty">{loading ? 'Fetching bars…' : 'No data for this range.'}</div>
        )}
      </div>
    </div>
  )
}
