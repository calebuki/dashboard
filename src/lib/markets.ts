import type {
  ManualPortfolioData,
  MarketSessionState,
  MarketsPriceAlert,
  PortfolioPosition,
  PortfolioSnapshot,
  StockQuote,
  WatchlistItem
} from '../types'

export interface AllocationSegment {
  label: string
  value: number
  percent: number
  color: string
}

const ALLOCATION_COLORS = [
  'var(--route-cobalt)',
  'var(--route-jade)',
  'var(--route-plum)',
  'var(--route-tangerine)',
  'var(--route-sky)'
]

/** Normalizes a ticker symbol to uppercase valid characters (`A-Z`, `0-9`, `.`, `-`, `^`). */
export function normalizeSymbol(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9.\-^]/g, '')
}

/** Formats a dollar amount, masking digits when stealth mode is active. */
export function formatCurrency(value: number, masked = false, currency = 'USD'): string {
  if (masked) return '$••••'
  const safe = Number.isFinite(value) ? value : 0
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(safe)
  } catch {
    return `$${safe.toFixed(2)}`
  }
}

/** Formats a signed currency delta (`+$12.34` or `-$12.34`), or masked in stealth mode. */
export function formatSignedCurrency(value: number, masked = false, currency = 'USD'): string {
  if (masked) return '$••••'
  const safe = Number.isFinite(value) ? value : 0
  const prefix = safe > 0 ? '+' : safe < 0 ? '-' : ''
  return `${prefix}${formatCurrency(Math.abs(safe), false, currency)}`
}

/** Formats a signed percentage (`+1.42%`, `-0.85%`, `0.00%`). */
export function formatPercent(value: number): string {
  const safe = Number.isFinite(value) ? value : 0
  const prefix = safe > 0 ? '+' : safe < 0 ? '-' : ''
  return `${prefix}${Math.abs(safe).toFixed(2)}%`
}

/** Formats large numbers like volume compactly (`45.2M`, `1.4B`, `820K`). */
export function formatCompactNumber(value: number): string {
  const safe = Number.isFinite(value) ? value : 0
  const abs = Math.abs(safe)
  if (abs >= 1_000_000_000_000) return `${(safe / 1_000_000_000_000).toFixed(2)}T`
  if (abs >= 1_000_000_000) return `${(safe / 1_000_000_000).toFixed(2)}B`
  if (abs >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${(safe / 1_000).toFixed(1)}K`
  return String(Math.round(safe))
}

interface TradingPeriodRange {
  start?: number
  end?: number
}

interface CurrentTradingPeriod {
  pre?: TradingPeriodRange
  regular?: TradingPeriodRange
  post?: TradingPeriodRange
}

/** Determines whether the ticker is currently in pre-market, regular, after-hours, or closed session. */
export function computeMarketSession(
  tradingPeriod?: CurrentTradingPeriod,
  nowSec = Math.floor(Date.now() / 1000)
): MarketSessionState {
  if (!tradingPeriod) return 'closed'
  const inWindow = (range?: TradingPeriodRange) =>
    typeof range?.start === 'number' &&
    typeof range?.end === 'number' &&
    nowSec >= range.start &&
    nowSec < range.end

  if (inWindow(tradingPeriod.regular)) return 'regular'
  if (inWindow(tradingPeriod.pre)) return 'pre'
  if (inWindow(tradingPeriod.post)) return 'post'
  return 'closed'
}

/** Computes Cash + top 4 holdings + Other segments for the portfolio allocation strip. */
export function computeAllocationSegments(portfolio: PortfolioSnapshot): AllocationSegment[] {
  const cash = Math.max(0, portfolio.cashAtHand)
  const positivePositions = portfolio.positions
    .filter((pos) => pos.marketValue > 0)
    .sort((a, b) => b.marketValue - a.marketValue)

  const positionsTotal = positivePositions.reduce((sum, pos) => sum + pos.marketValue, 0)
  const total = cash + positionsTotal
  if (total <= 0) return []

  const segments: AllocationSegment[] = []
  if (cash > 0) {
    segments.push({
      label: 'Cash',
      value: cash,
      percent: (cash / total) * 100,
      color: 'var(--ink-soft)'
    })
  }

  const top = positivePositions.slice(0, 4)
  top.forEach((pos, idx) => {
    segments.push({
      label: pos.symbol,
      value: pos.marketValue,
      percent: (pos.marketValue / total) * 100,
      color: ALLOCATION_COLORS[idx % ALLOCATION_COLORS.length]
    })
  })

  const restValue = positivePositions.slice(4).reduce((sum, pos) => sum + pos.marketValue, 0)
  if (restValue > 0) {
    segments.push({
      label: 'Other',
      value: restValue,
      percent: (restValue / total) * 100,
      color: ALLOCATION_COLORS[4]
    })
  }

  return segments
}

/** Computes a live PortfolioSnapshot from manual cash & holdings using latest quotes. */
export function computeManualPortfolio(
  manual: ManualPortfolioData,
  quotes: Record<string, StockQuote>,
  nowIso = new Date().toISOString()
): PortfolioSnapshot {
  const cashAtHand = Math.max(0, Number(manual.cashAtHand) || 0)
  let moneyInvested = 0
  let totalCostBasis = 0
  let totalDayChange = 0
  let prevEquityTotal = 0

  const positions: PortfolioPosition[] = []
  for (const item of manual.positions) {
    const symbol = normalizeSymbol(item.symbol)
    const quantity = Math.max(0, Number(item.quantity) || 0)
    const averageCost = Math.max(0, Number(item.averageCost) || 0)
    if (!symbol || quantity <= 0) continue

    const quote = quotes[symbol]
    const price = quote?.price ?? averageCost
    const marketValue = quantity * price
    const costBasis = quantity * averageCost
    const totalReturn = marketValue - costBasis
    const totalReturnPercent = costBasis > 0 ? (totalReturn / costBasis) * 100 : 0
    const dayChange = quote ? quantity * quote.change : 0
    const prevValue = quote ? quantity * quote.previousClose : marketValue

    moneyInvested += marketValue
    totalCostBasis += costBasis
    totalDayChange += dayChange
    prevEquityTotal += prevValue

    positions.push({
      symbol,
      name: quote?.name || item.name || symbol,
      quantity,
      averageCost,
      price,
      marketValue,
      totalReturn,
      totalReturnPercent,
      dayChange: quote ? dayChange : undefined,
      dayChangePercent: quote?.changePercent,
      currency: quote?.currency || 'USD',
      source: 'manual'
    })
  }

  positions.sort((a, b) => b.marketValue - a.marketValue)

  const totalValue = cashAtHand + moneyInvested
  const totalReturn = moneyInvested - totalCostBasis
  const totalReturnPercent = totalCostBasis > 0 ? (totalReturn / totalCostBasis) * 100 : 0
  const dayDenominator = cashAtHand + prevEquityTotal
  const dayChangePercent = dayDenominator > 0 ? (totalDayChange / dayDenominator) * 100 : 0

  return {
    source: 'manual',
    accountName: 'Manual Portfolio',
    totalValue,
    cashAtHand,
    moneyInvested,
    buyingPower: cashAtHand,
    dayChange: totalDayChange,
    dayChangePercent,
    totalReturn,
    totalReturnPercent,
    positions,
    updatedAt: nowIso
  }
}

/** Checks watchlist price targets against current quotes, firing at most once per day per target key. */
export function evaluatePriceAlerts(
  watchlist: WatchlistItem[],
  quotes: Record<string, StockQuote>,
  triggeredMap: Record<string, string>,
  todayKey: string
): { alerts: MarketsPriceAlert[]; nextTriggeredMap: Record<string, string> } {
  const alerts: MarketsPriceAlert[] = []
  const nextTriggeredMap: Record<string, string> = {}

  // Retain only today's alert keys so old days expire cleanly.
  for (const [key, date] of Object.entries(triggeredMap)) {
    if (date === todayKey) nextTriggeredMap[key] = date
  }

  for (const item of watchlist) {
    if (typeof item.targetPrice !== 'number' || !Number.isFinite(item.targetPrice) || item.targetPrice <= 0) {
      continue
    }
    const symbol = normalizeSymbol(item.symbol)
    const quote = quotes[symbol]
    if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) continue

    const direction = item.targetDirection ?? 'above'
    const crossed = direction === 'above' ? quote.price >= item.targetPrice : quote.price <= item.targetPrice
    if (!crossed) continue

    const alertKey = `${symbol}:${direction}:${item.targetPrice}`
    if (nextTriggeredMap[alertKey] === todayKey) continue

    nextTriggeredMap[alertKey] = todayKey
    alerts.push({
      symbol,
      targetPrice: item.targetPrice,
      direction,
      price: quote.price
    })
  }

  return { alerts, nextTriggeredMap }
}

/** Builds a safe Robinhood web deep-link for a stock, ETF, or crypto ticker. */
export function buildRobinhoodUrl(symbol: string): string {
  const clean = normalizeSymbol(symbol)
  if (!clean) return 'https://robinhood.com'
  if (clean.endsWith('-USD')) {
    const coin = clean.slice(0, -4)
    return `https://robinhood.com/crypto/${encodeURIComponent(coin)}`
  }
  return `https://robinhood.com/stocks/${encodeURIComponent(clean)}`
}

/** Allows opening only HTTPS links on approved financial hosts. */
export function isAllowedMarketUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return (
      host === 'robinhood.com' ||
      host.endsWith('.robinhood.com') ||
      host === 'snaptrade.com' ||
      host.endsWith('.snaptrade.com') ||
      host === 'finance.yahoo.com'
    )
  } catch {
    return false
  }
}
