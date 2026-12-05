import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { MotionConfig } from 'motion/react'
import {
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  ChevronDown,
  Eye,
  EyeOff,
  Link2,
  NotebookPen,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Unlink2,
  X
} from 'lucide-react'
import type {
  ChartRange,
  CompanionWindowState,
  ManualPositionInput,
  MarketsSnapshotResult,
  MarketsStatus,
  PortfolioPosition,
  PortfolioSnapshot,
  StockChartData,
  StockQuote,
  StockSearchResult,
  WatchlistItem
} from '../types'
import {
  buildRobinhoodUrl,
  computeAllocationSegments,
  formatCompactNumber,
  formatCurrency,
  formatPercent,
  formatSignedCurrency,
  normalizeSymbol
} from '../lib/markets'
import { Collapse, EmptyNote } from './primitives'
import { InteractiveStockChart, Sparkline } from './StockChart'
import { Toast, type ToastMessage } from './Toast'
import { cn } from '@/lib/utils'

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

const SESSION_LABELS: Record<string, string> = {
  regular: 'Open',
  pre: 'Pre',
  post: 'After',
  closed: 'Closed'
}

function formatFreshness(iso?: string): string {
  if (!iso) return 'Markets'
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return 'Markets'
  const diffSec = Math.max(0, Math.round((Date.now() - parsed) / 1000))
  if (diffSec < 45) return 'Just now'
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  return `${Math.round(diffMin / 60)}h ago`
}

function Range52W({
  low,
  high,
  current,
  currency
}: {
  low?: number
  high?: number
  current?: number
  currency?: string
}) {
  if (
    typeof low !== 'number' ||
    typeof high !== 'number' ||
    typeof current !== 'number' ||
    high <= low
  ) {
    return null
  }
  const pct = Math.min(100, Math.max(0, ((current - low) / (high - low)) * 100))
  return (
    <div className="markets-range-block">
      <div className="markets-range-labels tabular">
        <span>52W {formatCurrency(low, false, currency)}</span>
        <span>{formatCurrency(high, false, currency)}</span>
      </div>
      <div className="markets-range-track" aria-hidden>
        <span className="markets-range-fill" style={{ width: `${pct}%` }} />
        <span className="markets-range-marker" style={{ left: `${pct}%` }} />
      </div>
    </div>
  )
}

export function MarketsApp() {
  const [status, setStatus] = useState<MarketsStatus | null>(null)
  const [snapshot, setSnapshot] = useState<MarketsSnapshotResult | null>(null)
  const [winState, setWinState] = useState<CompanionWindowState>({
    open: true,
    docked: true,
    side: 'left'
  })
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    darkQuery().matches ? 'dark' : 'light'
  )
  const [refreshing, setRefreshing] = useState(false)
  const [toast, setToast] = useState<ToastMessage | null>(null)

  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null)
  const [chartRange, setChartRange] = useState<ChartRange>('1D')
  const [chartMap, setChartMap] = useState<Record<string, StockChartData>>({})
  const [chartLoadingKey, setChartLoadingKey] = useState<string | null>(null)

  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<StockSearchResult[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [searching, setSearching] = useState(false)

  const [holdingsOpen, setHoldingsOpen] = useState(true)
  const [watchingOpen, setWatchingOpen] = useState(true)
  const [setupOpen, setSetupOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)

  const [clientIdDraft, setClientIdDraft] = useState('')
  const [consumerKeyDraft, setConsumerKeyDraft] = useState('')
  const [connecting, setConnecting] = useState(false)

  const [manualCashDraft, setManualCashDraft] = useState('')
  const [manualPosSymbol, setManualPosSymbol] = useState('')
  const [manualPosQty, setManualPosQty] = useState('')
  const [manualPosCost, setManualPosCost] = useState('')

  const [targetDraft, setTargetDraft] = useState('')
  const [targetDirDraft, setTargetDirDraft] = useState<'above' | 'below'>('above')
  const [noteDraft, setNoteDraft] = useState('')

  const searchContainerRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const inFlightRefreshRef = useRef(false)

  const showToast = useCallback(
    (text: string, action?: ToastMessage['action']) => setToast({ id: Date.now(), text, action }),
    []
  )
  const dismissToast = useCallback(() => setToast(null), [])

  const loadStatusAndRefresh = useCallback(async (forcePortfolio = false) => {
    if (inFlightRefreshRef.current && !forcePortfolio) return
    inFlightRefreshRef.current = true
    setRefreshing(true)
    try {
      const [nextStatus, nextWin, nextSnapshot] = await Promise.all([
        window.dashboard.getMarketsStatus(),
        window.dashboard.getMarketsWindowState(),
        window.dashboard.refreshMarketsData(forcePortfolio)
      ])
      if (!mountedRef.current) return
      setStatus(nextStatus)
      setWinState(nextWin)
      setSnapshot(nextSnapshot)
    } catch (error) {
      if (mountedRef.current) {
        showToast(error instanceof Error ? error.message : 'Could not refresh markets.')
      }
    } finally {
      inFlightRefreshRef.current = false
      if (mountedRef.current) setRefreshing(false)
    }
  }, [showToast])

  useEffect(() => {
    mountedRef.current = true
    document.documentElement.classList.add(`platform-${window.dashboard.platform}`)
    void window.dashboard.loadState().then((stored) => {
      const pref = stored?.settings.theme ?? 'system'
      return window.dashboard.setTheme(pref).then((theme) => {
        if (mountedRef.current) setResolvedTheme(theme)
      })
    })
    const query = darkQuery()
    const onScheme = () => {
      void window.dashboard.loadState().then((stored) => {
        if (mountedRef.current && (stored?.settings.theme ?? 'system') === 'system') {
          setResolvedTheme(query.matches ? 'dark' : 'light')
        }
      })
    }
    query.addEventListener('change', onScheme)
    const offTheme = window.dashboard.onThemeChanged((theme) => {
      if (mountedRef.current) setResolvedTheme(theme)
    })
    const offWin = window.dashboard.onMarketsWindowState((state) => {
      if (mountedRef.current) setWinState(state)
    })
    const offUpdated = window.dashboard.onMarketsUpdated(() => {
      void window.dashboard.getMarketsStatus().then((next) => {
        if (mountedRef.current) setStatus(next)
      })
    })
    void loadStatusAndRefresh(false)
    return () => {
      mountedRef.current = false
      query.removeEventListener('change', onScheme)
      offTheme()
      offWin()
      offUpdated()
    }
  }, [loadStatusAndRefresh])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = resolvedTheme
    root.classList.toggle('dark', resolvedTheme === 'dark')
  }, [resolvedTheme])

  useEffect(() => {
    if (!status) return
    setClientIdDraft(status.snapTradeClientId || '')
    setManualCashDraft(
      status.manualPortfolio ? String(status.manualPortfolio.cashAtHand) : ''
    )
  }, [status?.snapTradeClientId, status?.manualPortfolio])

  // Smart auto-refresh based on user cadence; pause when market is closed after initial load.
  const refreshSec = status?.refreshSeconds ?? 60
  const quotes = snapshot?.quotes ?? {}
  const primarySession = useMemo(() => {
    const vals = Object.values(quotes)
    const active = vals.find((q) => q.session !== 'closed')
    return active?.session ?? vals[0]?.session ?? 'closed'
  }, [quotes])

  useEffect(() => {
    if (!refreshSec || primarySession === 'closed') return
    const id = window.setInterval(() => {
      if (inFlightRefreshRef.current) return
      inFlightRefreshRef.current = true
      void window.dashboard
        .refreshMarketsData(false)
        .then((next) => {
          if (mountedRef.current) setSnapshot(next)
        })
        .catch(() => undefined)
        .finally(() => {
          inFlightRefreshRef.current = false
        })
    }, refreshSec * 1000)
    return () => window.clearInterval(id)
  }, [refreshSec, primarySession])

  // Debounced search
  useEffect(() => {
    const trimmed = searchQuery.trim()
    if (!trimmed) {
      setSearchResults([])
      setSearching(false)
      return
    }
    setSearching(true)
    const id = window.setTimeout(() => {
      void window.dashboard
        .searchStocks(trimmed)
        .then((res) => {
          setSearchResults(res)
          setSearchOpen(true)
        })
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false))
    }, 260)
    return () => window.clearTimeout(id)
  }, [searchQuery])

  // Close search popover when clicking outside
  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!searchContainerRef.current?.contains(event.target as Node)) {
        setSearchOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [])

  const loadChart = useCallback(async (symbol: string, range: ChartRange) => {
    const clean = normalizeSymbol(symbol)
    if (!clean) return
    const key = `${clean}:${range}`
    setChartLoadingKey(key)
    try {
      const data = await window.dashboard.getStockChart(clean, range)
      setChartMap((prev) => ({ ...prev, [key]: data }))
    } catch (error) {
      showToast(error instanceof Error ? error.message : `Could not load ${clean} chart.`)
    } finally {
      setChartLoadingKey((curr) => (curr === key ? null : curr))
    }
  }, [showToast])

  useEffect(() => {
    if (!expandedSymbol) return
    const key = `${expandedSymbol}:${chartRange}`
    if (!chartMap[key]) {
      void loadChart(expandedSymbol, chartRange)
    }
  }, [expandedSymbol, chartRange, chartMap, loadChart])

  const openTicker = useCallback(
    (symbol: string) => {
      const clean = normalizeSymbol(symbol)
      if (!clean) return
      if (expandedSymbol === clean) {
        setExpandedSymbol(null)
        return
      }
      setExpandedSymbol(clean)
      const item = status?.watchlist.find((w) => w.symbol === clean)
      setTargetDraft(item?.targetPrice ? String(item.targetPrice) : '')
      setTargetDirDraft(item?.targetDirection ?? 'above')
      setNoteDraft(item?.note ?? '')
    },
    [expandedSymbol, status?.watchlist]
  )

  const addToWatchlist = useCallback(
    async (symbol: string, name?: string) => {
      const clean = normalizeSymbol(symbol)
      if (!clean || !status) return
      if (status.watchlist.some((w) => w.symbol === clean)) {
        setSearchOpen(false)
        setSearchQuery('')
        openTicker(clean)
        return
      }
      const nextList: WatchlistItem[] = [
        { symbol: clean, name, addedAt: new Date().toISOString() },
        ...status.watchlist
      ]
      const updated = await window.dashboard.setMarketsConfig({ watchlist: nextList })
      setStatus(updated)
      setSearchOpen(false)
      setSearchQuery('')
      setExpandedSymbol(clean)
      setTargetDraft('')
      setTargetDirDraft('above')
      setNoteDraft('')
      const nextSnap = await window.dashboard.refreshMarketsData(false)
      setSnapshot(nextSnap)
      showToast(`Watching ${clean}`)
    },
    [status, openTicker, showToast]
  )

  const removeFromWatchlist = useCallback(
    async (symbol: string) => {
      if (!status) return
      const prev = status.watchlist
      const next = prev.filter((item) => item.symbol !== symbol)
      const updated = await window.dashboard.setMarketsConfig({ watchlist: next })
      setStatus(updated)
      if (expandedSymbol === symbol) setExpandedSymbol(null)
      showToast(`Removed ${symbol}`, {
        label: 'Undo',
        run: () => {
          void window.dashboard.setMarketsConfig({ watchlist: prev }).then((restored) => {
            setStatus(restored)
            void window.dashboard.refreshMarketsData(false).then(setSnapshot)
          })
        }
      })
    },
    [status, expandedSymbol, showToast]
  )

  const patchWatchlistItem = useCallback(
    async (symbol: string, patch: Partial<WatchlistItem>) => {
      if (!status) return
      const next = status.watchlist.map((item) =>
        item.symbol === symbol ? { ...item, ...patch } : item
      )
      const updated = await window.dashboard.setMarketsConfig({ watchlist: next })
      setStatus(updated)
    },
    [status]
  )

  const handleToggleStealth = async () => {
    if (!status) return
    const updated = await window.dashboard.setMarketsConfig({ stealthMode: !status.stealthMode })
    setStatus(updated)
  }

  const handleConnectRobinhood = async () => {
    if (!clientIdDraft.trim()) {
      showToast('Enter your SnapTrade Client ID first.')
      return
    }
    setConnecting(true)
    try {
      const patch: { snapTradeClientId: string; snapTradeConsumerKey?: string } = {
        snapTradeClientId: clientIdDraft.trim()
      }
      if (consumerKeyDraft.trim()) {
        patch.snapTradeConsumerKey = consumerKeyDraft.trim()
      }
      const nextStatus = await window.dashboard.setMarketsConfig(patch)
      setStatus(nextStatus)
      setConsumerKeyDraft('')
      const res = await window.dashboard.connectRobinhoodSnapTrade()
      if (!res.ok) {
        showToast(res.error ?? 'Could not connect Robinhood.')
        return
      }
      if (res.connectedDirectly) {
        setSetupOpen(false)
        await loadStatusAndRefresh(true)
        showToast('Synced Robinhood portfolio')
        return
      }
      showToast('Complete Robinhood login in browser, then click Sync.')
    } finally {
      setConnecting(false)
    }
  }

  const handleSaveManualCash = async () => {
    const cash = Math.max(0, Number(manualCashDraft) || 0)
    const currentPositions = status?.manualPortfolio?.positions ?? []
    const updated = await window.dashboard.setMarketsConfig({
      manualPortfolio: { cashAtHand: cash, positions: currentPositions }
    })
    setStatus(updated)
    const nextSnap = await window.dashboard.refreshMarketsData(true)
    setSnapshot(nextSnap)
    showToast('Updated cash at hand')
  }

  const handleAddManualPosition = async () => {
    const symbol = normalizeSymbol(manualPosSymbol)
    const quantity = Number(manualPosQty)
    const averageCost = Number(manualPosCost)
    if (!symbol || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(averageCost) || averageCost < 0) {
      showToast('Enter a valid ticker, shares, and average cost.')
      return
    }
    const current = status?.manualPortfolio ?? { cashAtHand: Number(manualCashDraft) || 0, positions: [] }
    const existing = current.positions.filter((p) => p.symbol !== symbol)
    const nextPositions: ManualPositionInput[] = [
      ...existing,
      { symbol, quantity, averageCost }
    ]
    const updated = await window.dashboard.setMarketsConfig({
      manualPortfolio: { cashAtHand: current.cashAtHand, positions: nextPositions }
    })
    setStatus(updated)
    setManualPosSymbol('')
    setManualPosQty('')
    setManualPosCost('')
    const nextSnap = await window.dashboard.refreshMarketsData(true)
    setSnapshot(nextSnap)
  }

  const handleRemoveManualPosition = async (symbol: string) => {
    if (!status?.manualPortfolio) return
    const nextPositions = status.manualPortfolio.positions.filter((p) => p.symbol !== symbol)
    const updated = await window.dashboard.setMarketsConfig({
      manualPortfolio: {
        cashAtHand: status.manualPortfolio.cashAtHand,
        positions: nextPositions
      }
    })
    setStatus(updated)
    const nextSnap = await window.dashboard.refreshMarketsData(true)
    setSnapshot(nextSnap)
  }

  const handleSendToBrain = async (symbol: string, quote?: StockQuote, thesis?: string) => {
    const priceLine = quote
      ? `${symbol} @ ${formatCurrency(quote.price, false, quote.currency)} (${formatPercent(quote.changePercent)})`
      : symbol
    const res = await window.dashboard.captureToBrain({
      text: `Stock watch: ${priceLine}`,
      why: thesis?.trim() || `Market thesis & watch note for ${symbol}`,
      section: 'idea',
      tags: ['markets', symbol.toLowerCase()],
      url: buildRobinhoodUrl(symbol)
    })
    if (!res.ok) {
      showToast(res.error ?? 'Could not save to Brain2.')
      return
    }
    showToast(`Saved ${symbol} note to Brain2`)
  }

  const stealth = status?.stealthMode ?? false
  const portfolio: PortfolioSnapshot = snapshot?.portfolio ??
    status?.cachedPortfolio ?? {
      source: 'none',
      totalValue: 0,
      cashAtHand: 0,
      moneyInvested: 0,
      buyingPower: 0,
      dayChange: 0,
      dayChangePercent: 0,
      totalReturn: 0,
      totalReturnPercent: 0,
      positions: [],
      updatedAt: ''
    }

  const allocation = useMemo(() => computeAllocationSegments(portfolio), [portfolio])
  const heldSymbols = useMemo(
    () => new Set(portfolio.positions.map((p) => p.symbol)),
    [portfolio.positions]
  )
  const watchlist = status?.watchlist ?? []
  const watchlistSymbols = useMemo(() => new Set(watchlist.map((w) => w.symbol)), [watchlist])
  const benchmarks = status?.benchmarks ?? ['SPY', 'QQQ', 'BTC-USD']
  const mac = window.dashboard.platform === 'darwin'

  const renderExpandedDetail = (symbol: string, item?: WatchlistItem, position?: PortfolioPosition) => {
    const quote = quotes[symbol]
    const chartKey = `${symbol}:${chartRange}`
    const chart = chartMap[chartKey] ?? null
    const loading = chartLoadingKey === chartKey

    return (
      <div className="markets-expand">
        <InteractiveStockChart
          chart={chart}
          range={chartRange}
          onRange={setChartRange}
          targetPrice={item?.targetPrice}
          masked={stealth}
          loading={loading}
        />

        {quote && (
          <div className="markets-stats">
            {quote.dayLow !== undefined && quote.dayHigh !== undefined && (
              <div className="markets-stat-row tabular">
                <span>Day range</span>
                <strong>
                  {formatCurrency(quote.dayLow, false, quote.currency)} –{' '}
                  {formatCurrency(quote.dayHigh, false, quote.currency)}
                </strong>
              </div>
            )}
            {quote.volume !== undefined && quote.volume > 0 && (
              <div className="markets-stat-row tabular">
                <span>Volume</span>
                <strong>{formatCompactNumber(quote.volume)}</strong>
              </div>
            )}
            {position && (
              <div className="markets-stat-row tabular">
                <span>Avg cost · {position.quantity.toFixed(position.quantity % 1 === 0 ? 0 : 3)} sh</span>
                <strong>
                  {formatCurrency(position.averageCost, stealth, position.currency)} (
                  {formatPercent(position.totalReturnPercent)})
                </strong>
              </div>
            )}
            <Range52W
              low={quote.fiftyTwoWeekLow}
              high={quote.fiftyTwoWeekHigh}
              current={quote.price}
              currency={quote.currency}
            />
          </div>
        )}

        {item && (
          <div className="markets-watch-tools">
            <form
              className="markets-target-form"
              onSubmit={(event) => {
                event.preventDefault()
                const parsed = Number(targetDraft)
                void patchWatchlistItem(symbol, {
                  targetPrice: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
                  targetDirection: targetDirDraft
                })
                showToast(
                  Number.isFinite(parsed) && parsed > 0
                    ? `Alert set ${targetDirDraft} ${formatCurrency(parsed)}`
                    : 'Target alert cleared'
                )
              }}
            >
              <Bell size={13} className="markets-tool-icon" aria-hidden />
              <button
                type="button"
                className="mini-action"
                onClick={() => setTargetDirDraft((d) => (d === 'above' ? 'below' : 'above'))}
              >
                {targetDirDraft === 'above' ? 'Above' : 'Below'}
              </button>
              <input
                type="number"
                step="any"
                min="0"
                className="field-input sm tabular"
                placeholder="Target $"
                aria-label="Target price"
                value={targetDraft}
                onChange={(e) => setTargetDraft(e.target.value)}
              />
              <button type="submit" className="mini-action">
                Save
              </button>
              {item.targetPrice !== undefined && (
                <button
                  type="button"
                  className="mini-action"
                  onClick={() => {
                    setTargetDraft('')
                    void patchWatchlistItem(symbol, { targetPrice: undefined, targetDirection: undefined })
                  }}
                >
                  Clear
                </button>
              )}
            </form>

            <input
              type="text"
              className="field-input sm markets-note-input"
              placeholder="Why I'm watching…"
              aria-label={`Thesis note for ${symbol}`}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={() => {
                if ((item.note ?? '') !== noteDraft.trim()) {
                  void patchWatchlistItem(symbol, { note: noteDraft.trim() || undefined })
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur()
                }
              }}
            />
          </div>
        )}

        <div className="markets-expand-actions">
          <button
            type="button"
            className="mini-action"
            onClick={() => void window.dashboard.openMarketExternal(buildRobinhoodUrl(symbol))}
          >
            Robinhood <ArrowUpRight size={12} />
          </button>
          <button
            type="button"
            className="mini-action"
            onClick={() => void handleSendToBrain(symbol, quote, item?.note)}
          >
            <NotebookPen size={12} /> Send to Brain2
          </button>
          {item && (
            <button
              type="button"
              className="mini-action ml-auto danger-text"
              onClick={() => void removeFromWatchlist(symbol)}
            >
              <Trash2 size={12} /> Remove
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <MotionConfig reducedMotion="user">
      <main className="companion-shell">
        <header className="title-bar companion-title-bar">
          <span className="wordmark companion-wordmark">
            markets
            <span aria-hidden className="wordmark-stop" />
          </span>
          <span className={cn('markets-session-pill', primarySession)}>
            {SESSION_LABELS[primarySession] ?? 'Closed'}
          </span>
          <span className="companion-freshness tabular">
            {formatFreshness(snapshot?.updatedAt)}
          </span>
          <div className="window-actions">
            <button
              type="button"
              aria-label={stealth ? 'Show dollar amounts' : 'Hide dollar amounts'}
              aria-pressed={stealth}
              title={stealth ? 'Stealth mode on (show amounts)' : 'Stealth mode (mask dollar amounts)'}
              className={stealth ? 'active' : ''}
              onClick={() => void handleToggleStealth()}
            >
              {stealth ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
            <button
              type="button"
              aria-label="Refresh markets and portfolio"
              title="Refresh quotes & portfolio"
              disabled={refreshing}
              onClick={() => void loadStatusAndRefresh(true)}
            >
              <RefreshCw size={15} className={refreshing ? 'spin' : undefined} />
            </button>
            {winState.docked && (
              <button
                type="button"
                aria-label={winState.canSwapWithPeer ? 'Swap sides with Briefing' : 'Flip docked side'}
                title={
                  winState.canSwapWithPeer
                    ? 'Swap sides with Briefing'
                    : `Dock on ${winState.side === 'left' ? 'right' : 'left'} side`
                }
                onClick={() =>
                  void window.dashboard.setMarketsSide(winState.side === 'left' ? 'right' : 'left')
                }
              >
                <ArrowLeftRight size={15} />
              </button>
            )}
            <button
              type="button"
              aria-label={winState.docked ? 'Detach window' : 'Dock beside Dashboard'}
              aria-pressed={!winState.docked}
              title={winState.docked ? 'Detach to float freely' : 'Re-dock beside Dashboard'}
              className={!winState.docked ? 'active' : ''}
              onClick={() => void window.dashboard.setMarketsDocked(!winState.docked)}
            >
              {winState.docked ? <Link2 size={15} /> : <Unlink2 size={15} />}
            </button>
            {!mac && (
              <button
                type="button"
                className="close"
                aria-label="Close markets"
                title="Close markets"
                onClick={() => void window.dashboard.toggleMarkets(false)}
              >
                <X size={15} />
              </button>
            )}
          </div>
        </header>

        <div className="companion-scroll">
          {status?.showBenchmarks && (
            <div className="markets-benchmarks-wrap">
              <div className="markets-benchmarks" aria-label="Market benchmarks">
                {benchmarks.map((sym) => {
                  const q = quotes[sym]
                  const pos = (q?.change ?? 0) >= 0
                  const active = expandedSymbol === sym && !watchlistSymbols.has(sym) && !heldSymbols.has(sym)
                  return (
                    <button
                      key={sym}
                      type="button"
                      className={cn('benchmark-pill tabular', active && 'active')}
                      onClick={() => openTicker(sym)}
                    >
                      <span className="benchmark-sym">{sym.replace('-USD', '')}</span>
                      {q ? (
                        <>
                          <span className="benchmark-price">
                            {formatCurrency(q.price, false, q.currency)}
                          </span>
                          <span className={cn('markets-delta', pos ? 'up' : 'down')}>
                            {formatPercent(q.changePercent)}
                          </span>
                        </>
                      ) : (
                        <span className="benchmark-price">–</span>
                      )}
                    </button>
                  )
                })}
              </div>
              {expandedSymbol &&
                benchmarks.includes(expandedSymbol) &&
                !watchlistSymbols.has(expandedSymbol) &&
                !heldSymbols.has(expandedSymbol) &&
                renderExpandedDetail(expandedSymbol)}
            </div>
          )}

          {/* Portfolio Summary */}
          <section className="markets-portfolio" aria-label="Portfolio">
            <div className="markets-portfolio-head">
              <div>
                <div className="markets-portfolio-title-row">
                  <h2>Portfolio</h2>
                  {portfolio.source === 'robinhood' && (
                    <span className="status-pill">{portfolio.accountName || 'Robinhood'}</span>
                  )}
                  {portfolio.source === 'manual' && <span className="status-pill">Manual</span>}
                </div>
                <div className="markets-total tabular">
                  {portfolio.source === 'none'
                    ? '$0.00'
                    : formatCurrency(portfolio.totalValue, stealth)}
                </div>
                {portfolio.source !== 'none' && (
                  <div className="markets-pnl-row tabular">
                    <span className={cn('markets-delta', portfolio.dayChange >= 0 ? 'up' : 'down')}>
                      Today {formatSignedCurrency(portfolio.dayChange, stealth)} (
                      {formatPercent(portfolio.dayChangePercent)})
                    </span>
                    <span className="markets-pnl-sep">·</span>
                    <span
                      className={cn('markets-delta', portfolio.totalReturn >= 0 ? 'up' : 'down')}
                      title="Unrealized return on open positions"
                    >
                      Open {formatSignedCurrency(portfolio.totalReturn, stealth)} (
                      {formatPercent(portfolio.totalReturnPercent)})
                    </span>
                  </div>
                )}
              </div>

              <div className="markets-portfolio-btns">
                {portfolio.source === 'robinhood' ? (
                  <>
                    <button
                      type="button"
                      className="mini-action"
                      disabled={refreshing}
                      onClick={() => void loadStatusAndRefresh(true)}
                    >
                      Sync
                    </button>
                    <button
                      type="button"
                      className="mini-action"
                      onClick={() => setSetupOpen((v) => !v)}
                    >
                      Setup
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={cn('mini-action', setupOpen && 'active')}
                      onClick={() => {
                        setSetupOpen((v) => !v)
                        setManualOpen(false)
                      }}
                    >
                      Connect Robinhood
                    </button>
                    <button
                      type="button"
                      className={cn('mini-action', manualOpen && 'active')}
                      onClick={() => {
                        setManualOpen((v) => !v)
                        setSetupOpen(false)
                      }}
                    >
                      Manual
                    </button>
                  </>
                )}
              </div>
            </div>

            {portfolio.error && <p className="markets-error">{portfolio.error}</p>}

            <div className="markets-metrics">
              <div className="markets-metric">
                <span>Cash at hand</span>
                <strong className="tabular">{formatCurrency(portfolio.cashAtHand, stealth)}</strong>
              </div>
              <div className="markets-metric">
                <span>Money invested</span>
                <strong className="tabular">{formatCurrency(portfolio.moneyInvested, stealth)}</strong>
              </div>
            </div>

            {allocation.length > 0 && (
              <div className="markets-allocation">
                <div className="markets-allocation-bar" aria-label="Portfolio allocation">
                  {allocation.map((seg) => (
                    <span
                      key={seg.label}
                      style={{
                        width: `${Math.max(2, seg.percent)}%`,
                        background: seg.color
                      }}
                      title={`${seg.label}: ${seg.percent.toFixed(1)}%`}
                    />
                  ))}
                </div>
                <div className="markets-allocation-legend tabular">
                  {allocation.map((seg) => (
                    <span key={seg.label} className="markets-legend-item">
                      <i style={{ background: seg.color }} aria-hidden />
                      {seg.label} {Math.round(seg.percent)}%
                    </span>
                  ))}
                </div>
              </div>
            )}

            <Collapse open={setupOpen}>
              <div className="markets-setup">
                <p className="markets-setup-copy">
                  Connect Robinhood read-only via SnapTrade Personal ($0/mo). Keys are encrypted on this
                  computer only.
                </p>
                <div className="markets-setup-fields">
                  <input
                    className="field-input sm"
                    placeholder="SnapTrade Client ID"
                    aria-label="SnapTrade Client ID"
                    value={clientIdDraft}
                    onChange={(e) => setClientIdDraft(e.target.value)}
                  />
                  <input
                    type="password"
                    className="field-input sm"
                    placeholder={
                      status?.configuredSnapTrade ? 'Consumer Key (saved)' : 'SnapTrade Consumer Key'
                    }
                    aria-label="SnapTrade Consumer Key"
                    value={consumerKeyDraft}
                    onChange={(e) => setConsumerKeyDraft(e.target.value)}
                  />
                </div>
                <div className="markets-setup-actions">
                  <button
                    type="button"
                    className="soft-button sm"
                    disabled={connecting}
                    onClick={() => void handleConnectRobinhood()}
                  >
                    {connecting ? 'Syncing…' : 'Save & Sync Robinhood'}
                  </button>
                  {status?.configuredSnapTrade && (
                    <button
                      type="button"
                      className="mini-action"
                      onClick={() => void loadStatusAndRefresh(true)}
                    >
                      Sync now
                    </button>
                  )}
                  <button
                    type="button"
                    className="mini-action"
                    onClick={() => void window.dashboard.openMarketExternal('https://dashboard.snaptrade.com')}
                  >
                    Get keys <ArrowUpRight size={12} />
                  </button>
                  {status?.configuredSnapTrade && (
                    <button
                      type="button"
                      className="mini-action ml-auto"
                      onClick={() => {
                        void window.dashboard.disconnectRobinhoodSnapTrade().then((next) => {
                          setStatus(next)
                          void loadStatusAndRefresh(false)
                        })
                      }}
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              </div>
            </Collapse>

            <Collapse open={manualOpen}>
              <div className="markets-setup">
                <div className="markets-manual-cash">
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="field-input sm tabular"
                    placeholder="Cash at hand ($)"
                    aria-label="Cash at hand"
                    value={manualCashDraft}
                    onChange={(e) => setManualCashDraft(e.target.value)}
                  />
                  <button type="button" className="soft-button sm" onClick={() => void handleSaveManualCash()}>
                    Save cash
                  </button>
                </div>
                <div className="markets-manual-pos">
                  <input
                    className="field-input sm"
                    placeholder="Ticker"
                    aria-label="Position ticker"
                    value={manualPosSymbol}
                    onChange={(e) => setManualPosSymbol(e.target.value)}
                  />
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="field-input sm tabular"
                    placeholder="Shares"
                    aria-label="Shares"
                    value={manualPosQty}
                    onChange={(e) => setManualPosQty(e.target.value)}
                  />
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="field-input sm tabular"
                    placeholder="Avg cost"
                    aria-label="Average cost"
                    value={manualPosCost}
                    onChange={(e) => setManualPosCost(e.target.value)}
                  />
                  <button type="button" className="soft-button sm" onClick={() => void handleAddManualPosition()}>
                    Add
                  </button>
                </div>
              </div>
            </Collapse>
          </section>

          {/* Search bar to add stocks to watch */}
          <div className="markets-search" ref={searchContainerRef}>
            <div className="markets-search-input-wrap">
              <Search size={15} className="markets-search-icon" aria-hidden />
              <input
                type="text"
                className="field-input markets-search-input"
                placeholder="Search ticker or company to watch…"
                aria-label="Search stocks to watch"
                value={searchQuery}
                onFocus={() => {
                  if (searchResults.length > 0) setSearchOpen(true)
                }}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim()) {
                    e.preventDefault()
                    if (searchResults.length > 0) {
                      void addToWatchlist(searchResults[0].symbol, searchResults[0].name)
                    } else {
                      void addToWatchlist(searchQuery)
                    }
                  } else if (e.key === 'Escape') {
                    setSearchOpen(false)
                  }
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="markets-search-clear"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearchQuery('')
                    setSearchResults([])
                    setSearchOpen(false)
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>

            {searchOpen && (searching || searchResults.length > 0 || searchQuery.trim()) && (
              <div className="markets-search-popover" role="listbox" aria-label="Stock search results">
                {searching && <div className="markets-search-status">Searching…</div>}
                {!searching && searchResults.length === 0 && (
                  <button
                    type="button"
                    className="markets-search-result"
                    onClick={() => void addToWatchlist(searchQuery)}
                  >
                    <div>
                      <strong>{normalizeSymbol(searchQuery)}</strong>
                      <small>Add ticker directly</small>
                    </div>
                    <span className="mini-action">
                      <Plus size={12} /> Watch
                    </span>
                  </button>
                )}
                {searchResults.map((res) => {
                  const watching = watchlistSymbols.has(res.symbol)
                  return (
                    <button
                      key={res.symbol}
                      type="button"
                      className="markets-search-result"
                      onClick={() => void addToWatchlist(res.symbol, res.name)}
                    >
                      <div className="markets-search-copy">
                        <strong>
                          {res.symbol}
                          {res.exchange && <span className="markets-exch">{res.exchange}</span>}
                        </strong>
                        <small>{res.name}</small>
                      </div>
                      <span className={cn('mini-action', watching && 'active')}>
                        {watching ? 'Watching' : (
                          <>
                            <Plus size={12} /> Watch
                          </>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* Holdings */}
          {portfolio.positions.length > 0 && (
            <section className="companion-section">
              <div className="companion-section-head">
                <button
                  type="button"
                  className="companion-section-toggle"
                  aria-expanded={holdingsOpen}
                  onClick={() => setHoldingsOpen((v) => !v)}
                >
                  <ChevronDown
                    size={16}
                    className={cn('companion-chevron', !holdingsOpen && 'collapsed')}
                    aria-hidden
                  />
                  <h2>Holdings</h2>
                  <span className="companion-count tabular">{portfolio.positions.length}</span>
                </button>
              </div>
              <Collapse open={holdingsOpen}>
                <div className="companion-list">
                  {portfolio.positions.map((pos) => {
                    const quote = quotes[pos.symbol]
                    const isExpanded = expandedSymbol === pos.symbol
                    const positive = (pos.dayChangePercent ?? pos.totalReturnPercent) >= 0
                    return (
                      <div key={pos.symbol} className="markets-row-wrap">
                        <button
                          type="button"
                          className={cn('markets-row', isExpanded && 'expanded')}
                          onClick={() => openTicker(pos.symbol)}
                        >
                          <div className="markets-row-left">
                            <strong>{pos.symbol}</strong>
                            <small className="tabular">
                              {pos.quantity.toFixed(pos.quantity % 1 === 0 ? 0 : 2)} sh
                            </small>
                          </div>
                          <Sparkline
                            data={quote?.sparkline ?? [pos.averageCost, pos.price]}
                            previousClose={quote?.previousClose}
                            positive={positive}
                          />
                          <div className="markets-row-right tabular">
                            <strong>{formatCurrency(pos.marketValue, stealth, pos.currency)}</strong>
                            <small className={cn('markets-delta', positive ? 'up' : 'down')}>
                              {formatPercent(pos.dayChangePercent ?? pos.totalReturnPercent)}
                            </small>
                          </div>
                          {pos.source === 'manual' && (
                            <span
                              role="button"
                              tabIndex={0}
                              className="markets-row-del"
                              title={`Remove ${pos.symbol} holding`}
                              aria-label={`Remove ${pos.symbol} holding`}
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleRemoveManualPosition(pos.symbol)
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.stopPropagation()
                                  void handleRemoveManualPosition(pos.symbol)
                                }
                              }}
                            >
                              <X size={13} />
                            </span>
                          )}
                        </button>
                        {isExpanded && renderExpandedDetail(pos.symbol, watchlist.find((w) => w.symbol === pos.symbol), pos)}
                      </div>
                    )
                  })}
                </div>
              </Collapse>
            </section>
          )}

          {/* Watching */}
          <section className="companion-section">
            <div className="companion-section-head">
              <button
                type="button"
                className="companion-section-toggle"
                aria-expanded={watchingOpen}
                onClick={() => setWatchingOpen((v) => !v)}
              >
                <ChevronDown
                  size={16}
                  className={cn('companion-chevron', !watchingOpen && 'collapsed')}
                  aria-hidden
                />
                <h2>Watching</h2>
                <span className="companion-count tabular">{watchlist.length}</span>
              </button>
            </div>
            <Collapse open={watchingOpen}>
              {watchlist.length === 0 ? (
                <EmptyNote>Search above to add stocks you are watching.</EmptyNote>
              ) : (
                <div className="companion-list">
                  {watchlist.map((item) => {
                    const quote = quotes[item.symbol]
                    const pos = portfolio.positions.find((p) => p.symbol === item.symbol)
                    const isExpanded = expandedSymbol === item.symbol
                    const positive = (quote?.change ?? 0) >= 0

                    return (
                      <div key={item.symbol} className="markets-row-wrap">
                        <button
                          type="button"
                          className={cn('markets-row', isExpanded && 'expanded')}
                          onClick={() => openTicker(item.symbol)}
                        >
                          <div className="markets-row-left">
                            <span className="markets-sym-line">
                              <strong>{item.symbol}</strong>
                              {heldSymbols.has(item.symbol) && (
                                <span className="markets-held-tag">Held</span>
                              )}
                              {item.targetPrice !== undefined && (
                                <span className="markets-target-tag tabular" title={`Alert ${item.targetDirection ?? 'above'} ${formatCurrency(item.targetPrice)}`}>
                                  <Bell size={10} /> {formatCurrency(item.targetPrice)}
                                </span>
                              )}
                            </span>
                            <small>{quote?.name || item.name || item.symbol}</small>
                          </div>

                          <Sparkline
                            data={quote?.sparkline ?? []}
                            previousClose={quote?.previousClose}
                            positive={positive}
                          />

                          <div className="markets-row-right tabular">
                            <strong>
                              {quote ? formatCurrency(quote.price, false, quote.currency) : '—'}
                            </strong>
                            <small className={cn('markets-delta', positive ? 'up' : 'down')}>
                              {quote ? formatPercent(quote.changePercent) : '…'}
                              {quote?.extendedChangePercent !== undefined && (
                                <span className="markets-ext">
                                  {' '}
                                  · {quote.session === 'pre' ? 'Pre' : 'AH'}{' '}
                                  {formatPercent(quote.extendedChangePercent)}
                                </span>
                              )}
                            </small>
                          </div>
                        </button>
                        {isExpanded && renderExpandedDetail(item.symbol, item, pos)}
                      </div>
                    )
                  })}
                </div>
              )}
            </Collapse>
          </section>
        </div>

        <Toast toast={toast} onDismiss={dismissToast} />
      </main>
    </MotionConfig>
  )
}
