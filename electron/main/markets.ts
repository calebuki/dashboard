import { safeStorage, shell } from 'electron'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ChartPoint,
  ChartRange,
  CompanionSide,
  ManualPortfolioData,
  MarketsConfigPatch,
  MarketsPriceAlert,
  MarketsRefreshInterval,
  MarketsSnapshotResult,
  MarketsStatus,
  PortfolioPosition,
  PortfolioSnapshot,
  SnapTradeConnectResult,
  StockChartData,
  StockQuote,
  StockSearchResult,
  WatchlistItem
} from '../../src/types'
import { todayKey } from '../../src/lib/date'
import {
  computeManualPortfolio,
  computeMarketSession,
  evaluatePriceAlerts,
  isAllowedMarketUrl,
  normalizeSymbol
} from '../../src/lib/markets'

const CONFIG_FILE = 'markets-config.json'
const DEFAULT_BENCHMARKS = ['SPY', 'QQQ', 'BTC-USD']
const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com']
const SNAPTRADE_BASE_URL = 'https://api.snaptrade.com'
const SNAPTRADE_PREFIX = '/api/v1'
const QUOTE_CACHE_TTL_MS = 15_000
const CHART_SHORT_TTL_MS = 30_000
const CHART_LONG_TTL_MS = 300_000
const PORTFOLIO_CACHE_TTL_MS = 60_000

const ALLOWED_SEARCH_TYPES = new Set(['EQUITY', 'ETF', 'CRYPTOCURRENCY', 'INDEX', 'MUTUALFUND'])
const VALID_REFRESH = new Set<MarketsRefreshInterval>([0, 30, 60, 300])

export type FetchLike = typeof fetch

export interface FullMarketsConfig {
  windowSide: CompanionSide
  windowDocked: boolean
  stealthMode: boolean
  refreshSeconds: MarketsRefreshInterval
  hideDuringFocus: boolean
  showBenchmarks: boolean
  benchmarks: string[]
  watchlist: WatchlistItem[]
  snapTradeClientId: string
  snapTradeConsumerKey: string
  snapTradeUserId: string
  snapTradeUserSecret: string
  manualPortfolio: ManualPortfolioData | null
  cachedPortfolio: PortfolioSnapshot | null
  triggeredAlerts: Record<string, string>
}

interface StoredMarketsConfig {
  windowSide?: CompanionSide
  windowDocked?: boolean
  stealthMode?: boolean
  refreshSeconds?: MarketsRefreshInterval
  hideDuringFocus?: boolean
  showBenchmarks?: boolean
  benchmarks?: string[]
  watchlist?: WatchlistItem[]
  snapTradeClientId?: string
  snapTradeConsumerKey?: string
  snapTradeConsumerKeyEncrypted?: string
  snapTradeUserId?: string
  snapTradeUserSecret?: string
  snapTradeUserSecretEncrypted?: string
  manualPortfolio?: ManualPortfolioData | null
  cachedPortfolio?: PortfolioSnapshot | null
  triggeredAlerts?: Record<string, string>
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

const quoteCache = new Map<string, CacheEntry<StockQuote>>()
const chartCache = new Map<string, CacheEntry<StockChartData>>()
const writeQueues = new Map<string, Promise<void>>()
const inFlightRefresh = new Map<string, { force: boolean; promise: Promise<MarketsSnapshotResult> }>()

function enqueueConfigOp<T>(userDataPath: string, op: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(userDataPath) ?? Promise.resolve()
  const run = prev.then(op, op)
  const settled = run.then(
    () => undefined,
    () => undefined
  )
  writeQueues.set(userDataPath, settled)
  return run
}

async function renameWithRetry(tempPath: string, targetPath: string): Promise<void> {
  const retryable = new Set(['EPERM', 'EBUSY', 'EACCES'])
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await rename(tempPath, targetPath)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!code || !retryable.has(code) || attempt === 3) {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 35 * (attempt + 1)))
    }
  }
}

function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = 12_000
): Promise<Response> {
  if (init.signal || typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
    return fetchImpl(url, init)
  }
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
}

function canEncrypt(): boolean {
  try {
    return Boolean(
      safeStorage &&
        typeof safeStorage.isEncryptionAvailable === 'function' &&
        safeStorage.isEncryptionAvailable()
    )
  } catch {
    return false
  }
}

function encryptSecret(plain: string): { encrypted?: string; plain?: string } {
  if (!plain) return {}
  if (canEncrypt()) {
    return { encrypted: safeStorage.encryptString(plain).toString('base64') }
  }
  return { plain }
}

function decryptSecret(encrypted?: string, plain?: string): string {
  if (typeof encrypted === 'string' && encrypted) {
    try {
      if (canEncrypt()) {
        return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
      }
    } catch {
      return ''
    }
  }
  return typeof plain === 'string' ? plain : ''
}

function defaultWatchlist(): WatchlistItem[] {
  const addedAt = new Date().toISOString()
  return [
    { symbol: 'NVDA', name: 'NVIDIA Corporation', addedAt },
    { symbol: 'AAPL', name: 'Apple Inc.', addedAt },
    { symbol: 'MSFT', name: 'Microsoft Corporation', addedAt }
  ]
}

export function defaultMarketsConfig(): FullMarketsConfig {
  return {
    windowSide: 'left',
    windowDocked: true,
    stealthMode: false,
    refreshSeconds: 60,
    hideDuringFocus: false,
    showBenchmarks: true,
    benchmarks: [...DEFAULT_BENCHMARKS],
    watchlist: defaultWatchlist(),
    snapTradeClientId: '',
    snapTradeConsumerKey: '',
    snapTradeUserId: '',
    snapTradeUserSecret: '',
    manualPortfolio: null,
    cachedPortfolio: null,
    triggeredAlerts: {}
  }
}

function sanitizeWatchlist(items?: WatchlistItem[]): WatchlistItem[] {
  if (!Array.isArray(items)) return defaultWatchlist()
  const seen = new Set<string>()
  const result: WatchlistItem[] = []
  for (const item of items) {
    const symbol = normalizeSymbol(String(item?.symbol ?? ''))
    if (!symbol || seen.has(symbol)) continue
    seen.add(symbol)
    const targetPrice =
      typeof item.targetPrice === 'number' && Number.isFinite(item.targetPrice) && item.targetPrice > 0
        ? item.targetPrice
        : undefined
    result.push({
      symbol,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : undefined,
      targetPrice,
      targetDirection:
        targetPrice !== undefined
          ? item.targetDirection === 'below'
            ? 'below'
            : 'above'
          : undefined,
      note: typeof item.note === 'string' && item.note.trim() ? item.note.trim().slice(0, 240) : undefined,
      addedAt: typeof item.addedAt === 'string' && item.addedAt ? item.addedAt : new Date().toISOString()
    })
  }
  return result
}

function sanitizeManualPortfolio(input: ManualPortfolioData | null | undefined): ManualPortfolioData | null {
  if (!input) return null
  const cashAtHand = Math.max(0, Number(input.cashAtHand) || 0)
  const positions = Array.isArray(input.positions)
    ? input.positions
        .map((pos) => ({
          symbol: normalizeSymbol(String(pos?.symbol ?? '')),
          name: typeof pos?.name === 'string' && pos.name.trim() ? pos.name.trim() : undefined,
          quantity: Math.max(0, Number(pos?.quantity) || 0),
          averageCost: Math.max(0, Number(pos?.averageCost) || 0)
        }))
        .filter((pos) => pos.symbol && pos.quantity > 0)
    : []
  return { cashAtHand, positions }
}

export async function readMarketsConfigFull(userDataPath: string): Promise<FullMarketsConfig> {
  const configPath = join(userDataPath, CONFIG_FILE)
  try {
    const raw = JSON.parse(await readFile(configPath, 'utf8')) as StoredMarketsConfig
    const defaults = defaultMarketsConfig()
    const windowSide: CompanionSide = raw.windowSide === 'right' ? 'right' : 'left'
    const refreshSeconds = VALID_REFRESH.has(raw.refreshSeconds as MarketsRefreshInterval)
      ? (raw.refreshSeconds as MarketsRefreshInterval)
      : 60
    return {
      windowSide,
      windowDocked: raw.windowDocked ?? defaults.windowDocked,
      stealthMode: Boolean(raw.stealthMode),
      refreshSeconds,
      hideDuringFocus: Boolean(raw.hideDuringFocus),
      showBenchmarks: raw.showBenchmarks ?? true,
      benchmarks:
        Array.isArray(raw.benchmarks) && raw.benchmarks.length > 0
          ? raw.benchmarks.map((s) => normalizeSymbol(String(s))).filter(Boolean)
          : defaults.benchmarks,
      watchlist: raw.watchlist ? sanitizeWatchlist(raw.watchlist) : defaults.watchlist,
      snapTradeClientId: typeof raw.snapTradeClientId === 'string' ? raw.snapTradeClientId.trim() : '',
      snapTradeConsumerKey: decryptSecret(raw.snapTradeConsumerKeyEncrypted, raw.snapTradeConsumerKey),
      snapTradeUserId: typeof raw.snapTradeUserId === 'string' ? raw.snapTradeUserId.trim() : '',
      snapTradeUserSecret: decryptSecret(raw.snapTradeUserSecretEncrypted, raw.snapTradeUserSecret),
      manualPortfolio: sanitizeManualPortfolio(raw.manualPortfolio),
      cachedPortfolio: raw.cachedPortfolio ?? null,
      triggeredAlerts:
        raw.triggeredAlerts && typeof raw.triggeredAlerts === 'object' ? raw.triggeredAlerts : {}
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('Could not read Markets config', error)
    }
    return defaultMarketsConfig()
  }
}

async function writeMarketsConfigRaw(userDataPath: string, config: FullMarketsConfig): Promise<void> {
  const configPath = join(userDataPath, CONFIG_FILE)
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`
  const tempPath = `${configPath}.${suffix}.tmp`
  const keyPair = encryptSecret(config.snapTradeConsumerKey)
  const secretPair = encryptSecret(config.snapTradeUserSecret)
  const toStore: StoredMarketsConfig = {
    windowSide: config.windowSide,
    windowDocked: config.windowDocked,
    stealthMode: config.stealthMode,
    refreshSeconds: config.refreshSeconds,
    hideDuringFocus: config.hideDuringFocus,
    showBenchmarks: config.showBenchmarks,
    benchmarks: config.benchmarks,
    watchlist: config.watchlist,
    snapTradeClientId: config.snapTradeClientId,
    ...(keyPair.encrypted ? { snapTradeConsumerKeyEncrypted: keyPair.encrypted } : {}),
    ...(keyPair.plain ? { snapTradeConsumerKey: keyPair.plain } : {}),
    snapTradeUserId: config.snapTradeUserId,
    ...(secretPair.encrypted ? { snapTradeUserSecretEncrypted: secretPair.encrypted } : {}),
    ...(secretPair.plain ? { snapTradeUserSecret: secretPair.plain } : {}),
    manualPortfolio: config.manualPortfolio,
    cachedPortfolio: config.cachedPortfolio,
    triggeredAlerts: config.triggeredAlerts
  }
  await mkdir(userDataPath, { recursive: true })
  try {
    await writeFile(tempPath, JSON.stringify(toStore, null, 2), 'utf8')
    await renameWithRetry(tempPath, configPath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
}

async function writeMarketsConfigFull(userDataPath: string, config: FullMarketsConfig): Promise<void> {
  return enqueueConfigOp(userDataPath, () => writeMarketsConfigRaw(userDataPath, config))
}

async function updateMarketsConfigAtomic(
  userDataPath: string,
  updater: (current: FullMarketsConfig) => FullMarketsConfig
): Promise<FullMarketsConfig> {
  return enqueueConfigOp(userDataPath, async () => {
    const current = await readMarketsConfigFull(userDataPath)
    const next = updater(current)
    await writeMarketsConfigRaw(userDataPath, next)
    return next
  })
}

function toMarketsStatus(config: FullMarketsConfig): MarketsStatus {
  const configuredSnapTrade = Boolean(config.snapTradeClientId && config.snapTradeConsumerKey)
  const hasSnapTradeUser = Boolean(config.snapTradeUserId && config.snapTradeUserSecret)
  const connectedRobinhood = Boolean(
    configuredSnapTrade &&
      config.cachedPortfolio?.source === 'robinhood' &&
      !config.cachedPortfolio.error
  )
  return {
    configuredSnapTrade,
    connectedRobinhood,
    hasSnapTradeUser,
    snapTradeClientId: config.snapTradeClientId,
    stealthMode: config.stealthMode,
    refreshSeconds: config.refreshSeconds,
    hideDuringFocus: config.hideDuringFocus,
    showBenchmarks: config.showBenchmarks,
    benchmarks: config.benchmarks,
    watchlist: config.watchlist,
    manualPortfolio: config.manualPortfolio,
    cachedPortfolio: config.cachedPortfolio,
    windowSide: config.windowSide,
    windowDocked: config.windowDocked
  }
}

export async function getMarketsStatus(userDataPath: string): Promise<MarketsStatus> {
  const config = await readMarketsConfigFull(userDataPath)
  return toMarketsStatus(config)
}

export async function setMarketsConfig(
  userDataPath: string,
  patch: MarketsConfigPatch
): Promise<MarketsStatus> {
  const next = await updateMarketsConfigAtomic(userDataPath, (current) => ({
    ...current,
    ...(patch.windowSide !== undefined ? { windowSide: patch.windowSide === 'right' ? 'right' : 'left' } : {}),
    ...(patch.windowDocked !== undefined ? { windowDocked: Boolean(patch.windowDocked) } : {}),
    ...(patch.stealthMode !== undefined ? { stealthMode: Boolean(patch.stealthMode) } : {}),
    ...(patch.refreshSeconds !== undefined && VALID_REFRESH.has(patch.refreshSeconds)
      ? { refreshSeconds: patch.refreshSeconds }
      : {}),
    ...(patch.hideDuringFocus !== undefined ? { hideDuringFocus: Boolean(patch.hideDuringFocus) } : {}),
    ...(patch.showBenchmarks !== undefined ? { showBenchmarks: Boolean(patch.showBenchmarks) } : {}),
    ...(patch.watchlist !== undefined ? { watchlist: sanitizeWatchlist(patch.watchlist) } : {}),
    ...(patch.snapTradeClientId !== undefined
      ? { snapTradeClientId: patch.snapTradeClientId.trim() }
      : {}),
    ...(patch.snapTradeConsumerKey !== undefined
      ? { snapTradeConsumerKey: patch.snapTradeConsumerKey.trim() }
      : {}),
    ...(patch.manualPortfolio !== undefined
      ? { manualPortfolio: sanitizeManualPortfolio(patch.manualPortfolio) }
      : {})
  }))
  return toMarketsStatus(next)
}

/** Recursively sorts object keys and serializes compact JSON for SnapTrade HMAC signing. */
export function canonicalJson(value: unknown): string {
  const normalize = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(normalize)
    if (node && typeof node === 'object') {
      const sorted: Record<string, unknown> = {}
      for (const key of Object.keys(node as Record<string, unknown>).sort()) {
        const entry = (node as Record<string, unknown>)[key]
        if (entry !== undefined) sorted[key] = normalize(entry)
      }
      return sorted
    }
    return node
  }
  return JSON.stringify(normalize(value))
}

/** Computes the Base64 HMAC-SHA256 `Signature` header required by SnapTrade API v1. */
export function signSnapTradeRequest(
  consumerKey: string,
  path: string,
  query: string,
  content: Record<string, unknown> | null = null
): string {
  const payload = canonicalJson({
    content: content ?? null,
    path,
    query
  })
  return createHmac('sha256', encodeURI(consumerKey)).update(payload).digest('base64')
}

async function callSnapTrade<T>(
  config: Pick<FullMarketsConfig, 'snapTradeClientId' | 'snapTradeConsumerKey'>,
  method: 'GET' | 'POST',
  endpointPath: string,
  extraQuery: Record<string, string> = {},
  body: Record<string, unknown> | null = null,
  fetchImpl: FetchLike = fetch
): Promise<T> {
  const path = `${SNAPTRADE_PREFIX}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const params = new URLSearchParams({
    clientId: config.snapTradeClientId,
    timestamp,
    ...extraQuery
  })
  const query = params.toString()
  const signature = signSnapTradeRequest(config.snapTradeConsumerKey, path, query, body)
  const response = await fetchWithTimeout(fetchImpl, `${SNAPTRADE_BASE_URL}${path}?${query}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Signature: signature
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  })
  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    throw new Error(`SnapTrade ${response.status}: ${errText || response.statusText}`)
  }
  return (await response.json()) as T
}

export async function connectRobinhoodSnapTrade(
  userDataPath: string,
  fetchImpl: FetchLike = fetch
): Promise<SnapTradeConnectResult> {
  const config = await readMarketsConfigFull(userDataPath)
  if (!config.snapTradeClientId || !config.snapTradeConsumerKey) {
    return {
      ok: false,
      error: 'Enter your SnapTrade Client ID and Consumer Key first.'
    }
  }

  let userId = config.snapTradeUserId
  let userSecret = config.snapTradeUserSecret

  try {
    // Personal API keys (or already-linked accounts) can read /accounts directly without OAuth portal.
    const directSnapshot = await fetchSnapTradePortfolio(config, {}, fetchImpl).catch(() => null)
    if (directSnapshot && !directSnapshot.error) {
      await writeMarketsConfigFull(userDataPath, {
        ...config,
        cachedPortfolio: directSnapshot
      })
      return { ok: true, connectedDirectly: true }
    }

    const userQuery: Record<string, string> = userId && userSecret ? { userId, userSecret } : {}
    let portal: { redirectURI?: string; sessionId?: string } | null = null

    try {
      portal = await callSnapTrade<{ redirectURI?: string; sessionId?: string }>(
        config,
        'POST',
        '/snapTrade/login',
        userQuery,
        {
          broker: 'ROBINHOOD',
          connectionType: 'read',
          immediateRedirect: true
        },
        fetchImpl
      )
    } catch (loginError) {
      if (userId && userSecret) throw loginError
      // Commercial API keys require registering an end-user before generating a login portal URL.
      userId = `dashboard-${randomUUID().slice(0, 8)}`
      const registered = await callSnapTrade<{ userId?: string; userSecret?: string }>(
        config,
        'POST',
        '/snapTrade/registerUser',
        {},
        { userId },
        fetchImpl
      )
      if (!registered.userSecret) {
        throw loginError
      }
      userId = registered.userId || userId
      userSecret = registered.userSecret
      await writeMarketsConfigFull(userDataPath, {
        ...config,
        snapTradeUserId: userId,
        snapTradeUserSecret: userSecret
      })
      portal = await callSnapTrade<{ redirectURI?: string; sessionId?: string }>(
        config,
        'POST',
        '/snapTrade/login',
        { userId, userSecret },
        {
          broker: 'ROBINHOOD',
          connectionType: 'read',
          immediateRedirect: true
        },
        fetchImpl
      )
    }

    const redirectUrl = portal?.redirectURI ?? ''

    if (!redirectUrl || !isAllowedMarketUrl(redirectUrl)) {
      return { ok: false, error: 'SnapTrade returned an invalid authorization URL.' }
    }
    if (shell && typeof shell.openExternal === 'function') {
      await shell.openExternal(redirectUrl)
    }
    return { ok: true, redirectUrl }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not start Robinhood connection.'
    }
  }
}

export async function disconnectRobinhoodSnapTrade(userDataPath: string): Promise<MarketsStatus> {
  const current = await readMarketsConfigFull(userDataPath)
  const next: FullMarketsConfig = {
    ...current,
    snapTradeClientId: '',
    snapTradeConsumerKey: '',
    snapTradeUserId: '',
    snapTradeUserSecret: '',
    cachedPortfolio: current.cachedPortfolio?.source === 'robinhood' ? null : current.cachedPortfolio
  }
  await writeMarketsConfigFull(userDataPath, next)
  return toMarketsStatus(next)
}

interface SnapTradeAccountRaw {
  id?: string
  name?: string
  institution_name?: string
  brokerage_authorization?: string
  balance?: { total?: { amount?: number; currency?: string } }
}

interface SnapTradeBalanceRaw {
  cash?: number | null
  buying_power?: number | null
  currency?: { code?: string } | string
}

interface SnapTradeSymbolObject {
  symbol?: string | SnapTradeSymbolObject
  raw_symbol?: string
  description?: string
  currency?: { code?: string } | string
}

interface SnapTradeInstrumentRaw {
  kind?: string
  symbol?: string | SnapTradeSymbolObject
  raw_symbol?: string
  description?: string
  currency?: { code?: string } | string
  ticker?: string
}

interface SnapTradeTaxLotRaw {
  cost_basis?: number | string | null
  purchased_price?: number | string | null
  quantity?: number | string | null
}

interface SnapTradePositionRaw {
  instrument?: SnapTradeInstrumentRaw
  symbol?: string | SnapTradeSymbolObject
  units?: number | string | null
  fractional_units?: number | string | null
  quantity?: number | string | null
  price?: number | string | null
  average_purchase_price?: number | string | null
  cost_basis?: number | string | null
  open_pnl?: number | string | null
  currency?: { code?: string } | string
  tax_lots?: SnapTradeTaxLotRaw[]
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function extractCurrencyCode(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  if (raw && typeof raw === 'object' && 'code' in raw) {
    const code = (raw as { code?: unknown }).code
    if (typeof code === 'string' && code.trim()) return code.trim()
  }
  return ''
}

function extractSymbolFromNode(raw: string | SnapTradeSymbolObject | undefined): {
  symbol: string
  name: string
  currency: string
} {
  if (!raw) return { symbol: '', name: '', currency: '' }
  if (typeof raw === 'string') {
    const clean = normalizeSymbol(raw)
    return { symbol: clean, name: clean, currency: '' }
  }
  const inner = raw.symbol
  let ticker = ''
  let name = raw.description ?? ''
  let curr = extractCurrencyCode(raw.currency)
  if (typeof inner === 'string') {
    ticker = inner
  } else if (inner && typeof inner === 'object') {
    const nested = extractSymbolFromNode(inner)
    ticker = nested.symbol
    if (!name) name = nested.name
    if (!curr) curr = nested.currency
  }
  if (!ticker) ticker = raw.raw_symbol ?? ''
  const clean = normalizeSymbol(ticker)
  return {
    symbol: clean,
    name: name.trim() || clean,
    currency: curr
  }
}

function extractSnapTradePositionMeta(pos: SnapTradePositionRaw): {
  symbol: string
  name: string
  currency: string
  kind: string
} {
  const kind = String(pos.instrument?.kind ?? '').toLowerCase()
  const fromInstrument = pos.instrument
    ? extractSymbolFromNode({
        symbol: pos.instrument.symbol ?? pos.instrument.ticker,
        raw_symbol: pos.instrument.raw_symbol,
        description: pos.instrument.description,
        currency: pos.instrument.currency
      })
    : { symbol: '', name: '', currency: '' }
  const fromSymbol = extractSymbolFromNode(pos.symbol)

  const symbol = fromInstrument.symbol || fromSymbol.symbol
  const name = fromInstrument.name || fromSymbol.name || symbol
  const currency =
    extractCurrencyCode(pos.currency) ||
    fromInstrument.currency ||
    fromSymbol.currency ||
    'USD'

  return { symbol, name, currency, kind }
}

function unwrapPositionsPayload(raw: unknown): SnapTradePositionRaw[] {
  if (Array.isArray(raw)) return raw as SnapTradePositionRaw[]
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    for (const key of ['results', 'positions', 'data']) {
      if (Array.isArray(record[key])) return record[key] as SnapTradePositionRaw[]
    }
  }
  return []
}

async function fetchSnapTradeAccountPositions(
  config: Pick<FullMarketsConfig, 'snapTradeClientId' | 'snapTradeConsumerKey'>,
  accountId: string,
  userQuery: Record<string, string>,
  fetchImpl: FetchLike
): Promise<{ positions: SnapTradePositionRaw[]; error?: string }> {
  const encodedId = encodeURIComponent(accountId)
  const paths = [
    `/accounts/${encodedId}/positions/all`,
    `/accounts/${encodedId}/positions`,
    `/accounts/${encodedId}/holdings`
  ]
  let lastError = ''
  let anySucceeded = false
  for (const path of paths) {
    try {
      const payload = await callSnapTrade<unknown>(config, 'GET', path, userQuery, null, fetchImpl)
      anySucceeded = true
      const positions = unwrapPositionsPayload(payload)
      if (positions.length > 0) return { positions }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  if (anySucceeded) return { positions: [] }
  return { positions: [], error: lastError || 'Could not load account positions.' }
}

function enrichPortfolioWithQuotes(
  snapshot: PortfolioSnapshot,
  quotes: Record<string, StockQuote>
): PortfolioSnapshot {
  const positions = snapshot.positions.map((pos) => {
    const quote = quotes[pos.symbol]
    if (!quote) return pos
    const price = pos.price > 0 ? pos.price : quote.price
    const marketValue = pos.quantity * price
    const costBasis = pos.quantity * pos.averageCost
    const totalReturn = pos.price > 0 ? pos.totalReturn : marketValue - costBasis
    const totalReturnPercent = costBasis > 0 ? (totalReturn / costBasis) * 100 : pos.totalReturnPercent
    const dayChange = pos.quantity * quote.change
    return {
      ...pos,
      name: quote.name || pos.name,
      price,
      marketValue,
      totalReturn,
      totalReturnPercent,
      dayChange,
      dayChangePercent: quote.changePercent
    }
  })

  const moneyInvested = positions.reduce((sum, p) => sum + p.marketValue, 0)
  const totalCostBasis = positions.reduce((sum, p) => sum + p.averageCost * p.quantity, 0)
  const totalReturn = positions.reduce((sum, p) => sum + p.totalReturn, 0)
  const totalReturnPercent = totalCostBasis > 0 ? (totalReturn / totalCostBasis) * 100 : 0
  const dayChange = positions.reduce((sum, p) => sum + (p.dayChange ?? 0), 0)
  const totalValue = snapshot.cashAtHand + moneyInvested || snapshot.totalValue
  const prevTotal = totalValue - dayChange
  const dayChangePercent = prevTotal > 0 ? (dayChange / prevTotal) * 100 : 0

  return {
    ...snapshot,
    totalValue,
    moneyInvested,
    dayChange,
    dayChangePercent,
    totalReturn,
    totalReturnPercent,
    positions
  }
}

export function resolveSnapTradeCostBasis({
  quantity,
  price,
  avgDirect,
  rootCostBasis,
  lotsCostBasis,
  isRobinhood
}: {
  quantity: number
  price: number
  avgDirect: number | null
  rootCostBasis: number | null
  lotsCostBasis: number
  isRobinhood: boolean
}): { averageCost: number; costBasis: number } {
  if (avgDirect !== null && avgDirect > 0) {
    return { averageCost: avgDirect, costBasis: quantity * avgDirect }
  }
  if (rootCostBasis !== null && rootCostBasis > 0) {
    const marketValue = quantity * price
    let treatAsPerShare = isRobinhood
    if (price > 0 && marketValue > 0 && quantity > 0) {
      const distToPrice = Math.abs(Math.log(rootCostBasis / price))
      const distToTotal = Math.abs(Math.log(rootCostBasis / marketValue))
      if (isRobinhood) {
        if (Math.abs(quantity - 1) > 0.25 && distToTotal + 0.15 < distToPrice) {
          treatAsPerShare = false
        }
      } else if (Math.abs(quantity - 1) > 0.25 && distToPrice + 0.8 < distToTotal) {
        treatAsPerShare = true
      }
    }
    if (treatAsPerShare) {
      return { averageCost: rootCostBasis, costBasis: quantity * rootCostBasis }
    }
    return {
      averageCost: quantity > 0 ? rootCostBasis / quantity : price,
      costBasis: rootCostBasis
    }
  }
  if (lotsCostBasis > 0) {
    return {
      averageCost: quantity > 0 ? lotsCostBasis / quantity : price,
      costBasis: lotsCostBasis
    }
  }
  return { averageCost: price, costBasis: quantity * price }
}

export async function fetchSnapTradePortfolio(
  config: Pick<
    FullMarketsConfig,
    'snapTradeClientId' | 'snapTradeConsumerKey' | 'snapTradeUserId' | 'snapTradeUserSecret'
  >,
  quotes: Record<string, StockQuote>,
  fetchImpl: FetchLike = fetch
): Promise<PortfolioSnapshot> {
  const userQuery: Record<string, string> =
    config.snapTradeUserId && config.snapTradeUserSecret
      ? { userId: config.snapTradeUserId, userSecret: config.snapTradeUserSecret }
      : {}
  const accounts = await callSnapTrade<SnapTradeAccountRaw[]>(
    config,
    'GET',
    '/accounts',
    userQuery,
    null,
    fetchImpl
  )

  const list = Array.isArray(accounts) ? accounts : []
  const robinhoodAccounts = list.filter((acc) => {
    const label = `${acc.institution_name ?? ''} ${acc.name ?? ''}`.toLowerCase()
    return label.includes('robinhood')
  })
  const selectedAccounts = robinhoodAccounts.length > 0 ? robinhoodAccounts : list

  if (selectedAccounts.length === 0) {
    return {
      source: 'robinhood',
      accountName: 'Robinhood',
      totalValue: 0,
      cashAtHand: 0,
      moneyInvested: 0,
      buyingPower: 0,
      dayChange: 0,
      dayChangePercent: 0,
      totalReturn: 0,
      totalReturnPercent: 0,
      positions: [],
      updatedAt: new Date().toISOString(),
      error: 'No connected brokerage accounts found yet. Link Robinhood in SnapTrade or complete authorization.'
    }
  }

  let cashAtHand = 0
  let buyingPower = 0
  let accountReportedTotal = 0
  let positionsError: string | undefined
  const mergedPositions = new Map<string, PortfolioPosition>()

  for (const acc of selectedAccounts) {
    if (!acc.id) continue
    const isRobinhood = `${acc.institution_name ?? ''} ${acc.name ?? ''}`.toLowerCase().includes('robinhood')
    accountReportedTotal += Number(acc.balance?.total?.amount) || 0
    const [balancesRaw, positionsOutcome] = await Promise.all([
      callSnapTrade<SnapTradeBalanceRaw[] | SnapTradeBalanceRaw>(
        config,
        'GET',
        `/accounts/${encodeURIComponent(acc.id)}/balances`,
        userQuery,
        null,
        fetchImpl
      ).catch(() => []),
      fetchSnapTradeAccountPositions(config, acc.id, userQuery, fetchImpl)
    ])

    if (positionsOutcome.error && !positionsError) {
      positionsError = positionsOutcome.error
    }

    const balances = Array.isArray(balancesRaw) ? balancesRaw : balancesRaw ? [balancesRaw] : []
    for (const bal of balances) {
      cashAtHand += toFiniteNumber(bal.cash) ?? 0
      buyingPower += toFiniteNumber(bal.buying_power) ?? toFiniteNumber(bal.cash) ?? 0
    }

    for (const pos of positionsOutcome.positions) {
      const { symbol, name, currency, kind } = extractSnapTradePositionMeta(pos)
      if (kind === 'cash') continue

      const baseUnits = toFiniteNumber(pos.units) ?? toFiniteNumber(pos.quantity) ?? 0
      const fracUnits = toFiniteNumber(pos.fractional_units) ?? 0
      const quantity = baseUnits + fracUnits
      if (!symbol || quantity <= 0) continue

      const quote = quotes[symbol]
      const price = toFiniteNumber(pos.price) ?? quote?.price ?? 0

      const avgDirect = toFiniteNumber(pos.average_purchase_price)
      const rootCostBasis = toFiniteNumber(pos.cost_basis)
      const lotsCostBasis = Array.isArray(pos.tax_lots)
        ? pos.tax_lots.reduce((sum, lot) => sum + (toFiniteNumber(lot.cost_basis) ?? 0), 0)
        : 0

      const { averageCost, costBasis } = resolveSnapTradeCostBasis({
        quantity,
        price,
        avgDirect,
        rootCostBasis,
        lotsCostBasis,
        isRobinhood
      })

      const marketValue = quantity * price
      const openPnl = toFiniteNumber(pos.open_pnl)
      const totalReturn = openPnl !== null ? openPnl : marketValue - costBasis
      const totalReturnPercent = costBasis > 0 ? (totalReturn / costBasis) * 100 : 0
      const dayChange = quote ? quantity * quote.change : undefined
      const dayChangePercent = quote?.changePercent

      const existing = mergedPositions.get(symbol)
      if (existing) {
        const totalQty = existing.quantity + quantity
        const totalCost = existing.averageCost * existing.quantity + averageCost * quantity
        const combinedValue = existing.marketValue + marketValue
        const combinedReturn = existing.totalReturn + totalReturn
        mergedPositions.set(symbol, {
          ...existing,
          quantity: totalQty,
          averageCost: totalQty > 0 ? totalCost / totalQty : averageCost,
          price: price || existing.price,
          marketValue: combinedValue,
          totalReturn: combinedReturn,
          totalReturnPercent: totalCost > 0 ? (combinedReturn / totalCost) * 100 : 0,
          dayChange:
            existing.dayChange !== undefined || dayChange !== undefined
              ? (existing.dayChange ?? 0) + (dayChange ?? 0)
              : undefined
        })
      } else {
        mergedPositions.set(symbol, {
          symbol,
          name: quote?.name || name,
          quantity,
          averageCost,
          price,
          marketValue,
          totalReturn,
          totalReturnPercent,
          dayChange,
          dayChangePercent,
          currency,
          source: 'robinhood'
        })
      }
    }
  }

  const positionList = Array.from(mergedPositions.values()).sort((a, b) => b.marketValue - a.marketValue)
  const moneyInvested = positionList.reduce((sum, p) => sum + p.marketValue, 0)
  const totalCostBasis = positionList.reduce((sum, p) => sum + p.averageCost * p.quantity, 0)
  const totalReturn = positionList.reduce((sum, p) => sum + p.totalReturn, 0)
  const totalReturnPercent = totalCostBasis > 0 ? (totalReturn / totalCostBasis) * 100 : 0
  const dayChange = positionList.reduce((sum, p) => sum + (p.dayChange ?? 0), 0)
  const totalValue = cashAtHand + moneyInvested || accountReportedTotal
  const prevTotal = totalValue - dayChange
  const dayChangePercent = prevTotal > 0 ? (dayChange / prevTotal) * 100 : 0
  const accountLabel =
    selectedAccounts.length === 1
      ? selectedAccounts[0].name || selectedAccounts[0].institution_name || 'Robinhood'
      : `Robinhood (${selectedAccounts.length})`

  return {
    source: 'robinhood',
    accountName: accountLabel,
    totalValue,
    cashAtHand,
    moneyInvested,
    buyingPower,
    dayChange,
    dayChangePercent,
    totalReturn,
    totalReturnPercent,
    positions: positionList,
    updatedAt: new Date().toISOString(),
    ...(positionList.length === 0 && positionsError ? { error: positionsError } : {})
  }
}

async function fetchYahooJson<T>(pathWithQuery: string, fetchImpl: FetchLike = fetch): Promise<T> {
  let lastError: unknown
  for (const host of YAHOO_HOSTS) {
    try {
      const response = await fetchWithTimeout(fetchImpl, `${host}${pathWithQuery}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      })
      if (!response.ok) {
        lastError = new Error(`Yahoo Finance HTTP ${response.status}`)
        continue
      }
      return (await response.json()) as T
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Yahoo Finance request failed')
}

interface YahooSearchResponse {
  quotes?: Array<{
    symbol?: string
    shortname?: string
    longname?: string
    exchDisp?: string
    exchange?: string
    quoteType?: string
  }>
}

export async function searchStocks(
  query: string,
  fetchImpl: FetchLike = fetch
): Promise<StockSearchResult[]> {
  const trimmed = query.trim()
  if (!trimmed) return []
  const data = await fetchYahooJson<YahooSearchResponse>(
    `/v1/finance/search?q=${encodeURIComponent(trimmed)}&quotesCount=8&newsCount=0`,
    fetchImpl
  )
  const quotes = Array.isArray(data.quotes) ? data.quotes : []
  const results: StockSearchResult[] = []
  for (const item of quotes) {
    const symbol = normalizeSymbol(item.symbol ?? '')
    const type = String(item.quoteType ?? '').toUpperCase()
    if (!symbol || !ALLOWED_SEARCH_TYPES.has(type)) continue
    results.push({
      symbol,
      name: item.shortname || item.longname || symbol,
      exchange: item.exchDisp || item.exchange || '',
      type
    })
  }
  return results
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string
        shortName?: string
        longName?: string
        currency?: string
        exchangeName?: string
        regularMarketPrice?: number
        chartPreviousClose?: number
        previousClose?: number
        regularMarketDayHigh?: number
        regularMarketDayLow?: number
        fiftyTwoWeekHigh?: number
        fiftyTwoWeekLow?: number
        regularMarketVolume?: number
        currentTradingPeriod?: {
          pre?: { start?: number; end?: number }
          regular?: { start?: number; end?: number }
          post?: { start?: number; end?: number }
        }
      }
      timestamp?: number[]
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>
          high?: Array<number | null>
          low?: Array<number | null>
          close?: Array<number | null>
          volume?: Array<number | null>
        }>
      }
    }>
    error?: { description?: string } | null
  }
}

/** Parses a Yahoo Finance `/v8/finance/chart` response into a normalized `StockQuote`. */
export function parseYahooChartToQuote(symbol: string, raw: unknown): StockQuote {
  const payload = raw as YahooChartResponse
  const result = payload?.chart?.result?.[0]
  if (!result || !result.meta) {
    throw new Error(payload?.chart?.error?.description || `No quote data for ${symbol}`)
  }

  const meta = result.meta
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const quoteSeries = result.indicators?.quote?.[0]
  const closesRaw = Array.isArray(quoteSeries?.close) ? quoteSeries.close : []

  const validPairs: Array<{ time: number; close: number }> = []
  for (let i = 0; i < closesRaw.length; i += 1) {
    const val = closesRaw[i]
    if (typeof val === 'number' && Number.isFinite(val)) {
      validPairs.push({ time: timestamps[i] ?? 0, close: val })
    }
  }

  const session = computeMarketSession(meta.currentTradingPeriod)
  const regularPeriod = meta.currentTradingPeriod?.regular
  const regularPairs =
    regularPeriod && typeof regularPeriod.start === 'number' && typeof regularPeriod.end === 'number'
      ? validPairs.filter((p) => p.time >= regularPeriod.start! && p.time <= regularPeriod.end!)
      : validPairs

  const sparklineSource = regularPairs.length > 1 ? regularPairs : validPairs
  const sparkline = sparklineSource.map((p) => p.close)

  const lastClose = sparklineSource[sparklineSource.length - 1]?.close
  const price =
    typeof meta.regularMarketPrice === 'number' && Number.isFinite(meta.regularMarketPrice)
      ? meta.regularMarketPrice
      : (lastClose ?? 0)

  const previousClose =
    typeof meta.chartPreviousClose === 'number' && meta.chartPreviousClose > 0
      ? meta.chartPreviousClose
      : typeof meta.previousClose === 'number' && meta.previousClose > 0
        ? meta.previousClose
        : price

  const change = price - previousClose
  const changePercent = previousClose > 0 ? (change / previousClose) * 100 : 0

  let extendedPrice: number | undefined
  let extendedChange: number | undefined
  let extendedChangePercent: number | undefined
  if ((session === 'pre' || session === 'post') && validPairs.length > 0) {
    const latestPoint = validPairs[validPairs.length - 1].close
    if (Math.abs(latestPoint - price) > 0.0001) {
      extendedPrice = latestPoint
      extendedChange = latestPoint - price
      extendedChangePercent = price > 0 ? (extendedChange / price) * 100 : 0
    }
  }

  return {
    symbol: normalizeSymbol(meta.symbol || symbol),
    name: meta.shortName || meta.longName || normalizeSymbol(symbol),
    price,
    previousClose,
    change,
    changePercent,
    extendedPrice,
    extendedChange,
    extendedChangePercent,
    session,
    currency: meta.currency || 'USD',
    exchange: meta.exchangeName,
    dayHigh: meta.regularMarketDayHigh,
    dayLow: meta.regularMarketDayLow,
    fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: meta.fiftyTwoWeekLow,
    volume: meta.regularMarketVolume,
    sparkline: sparkline.length > 0 ? sparkline : [previousClose, price],
    updatedAt: new Date().toISOString()
  }
}

export async function fetchStockQuote(
  symbol: string,
  fetchImpl: FetchLike = fetch
): Promise<StockQuote> {
  const clean = normalizeSymbol(symbol)
  const cached = quoteCache.get(clean)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  const data = await fetchYahooJson<YahooChartResponse>(
    `/v8/finance/chart/${encodeURIComponent(clean)}?interval=15m&range=1d&includePrePost=true`,
    fetchImpl
  )
  const quote = parseYahooChartToQuote(clean, data)
  quoteCache.set(clean, { value: quote, expiresAt: Date.now() + QUOTE_CACHE_TTL_MS })
  return quote
}

export async function fetchStockQuotes(
  symbols: string[],
  fetchImpl: FetchLike = fetch
): Promise<Record<string, StockQuote>> {
  const unique = [...new Set(symbols.map((s) => normalizeSymbol(s)).filter(Boolean))]
  const result: Record<string, StockQuote> = {}
  const concurrency = 5

  for (let i = 0; i < unique.length; i += concurrency) {
    const batch = unique.slice(i, i + concurrency)
    const settled = await Promise.allSettled(
      batch.map(async (sym) => {
        const quote = await fetchStockQuote(sym, fetchImpl)
        return { sym, quote }
      })
    )
    for (const item of settled) {
      if (item.status === 'fulfilled') {
        result[item.value.sym] = item.value.quote
      }
    }
  }
  return result
}

const CHART_PARAMS: Record<ChartRange, { range: string; interval: string; ttl: number }> = {
  '1D': { range: '1d', interval: '5m', ttl: CHART_SHORT_TTL_MS },
  '1W': { range: '5d', interval: '15m', ttl: CHART_SHORT_TTL_MS },
  '1M': { range: '1mo', interval: '1h', ttl: CHART_LONG_TTL_MS },
  '3M': { range: '3mo', interval: '1d', ttl: CHART_LONG_TTL_MS },
  '1Y': { range: '1y', interval: '1d', ttl: CHART_LONG_TTL_MS },
  ALL: { range: '5y', interval: '1wk', ttl: CHART_LONG_TTL_MS }
}

export async function getStockChart(
  symbol: string,
  range: ChartRange,
  fetchImpl: FetchLike = fetch
): Promise<StockChartData> {
  const clean = normalizeSymbol(symbol)
  const spec = CHART_PARAMS[range] ?? CHART_PARAMS['1D']
  const cacheKey = `${clean}:${range}`
  const cached = chartCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }

  const data = await fetchYahooJson<YahooChartResponse>(
    `/v8/finance/chart/${encodeURIComponent(clean)}?interval=${spec.interval}&range=${spec.range}&includePrePost=false`,
    fetchImpl
  )
  const result = data.chart?.result?.[0]
  if (!result || !result.meta) {
    throw new Error(data.chart?.error?.description || `No chart data for ${clean}`)
  }

  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const quote = result.indicators?.quote?.[0]
  const points: ChartPoint[] = []

  for (let i = 0; i < timestamps.length; i += 1) {
    const close = quote?.close?.[i]
    if (typeof close !== 'number' || !Number.isFinite(close)) continue
    points.push({
      time: timestamps[i],
      close,
      open: typeof quote?.open?.[i] === 'number' ? quote.open[i]! : undefined,
      high: typeof quote?.high?.[i] === 'number' ? quote.high[i]! : undefined,
      low: typeof quote?.low?.[i] === 'number' ? quote.low[i]! : undefined,
      volume: typeof quote?.volume?.[i] === 'number' ? quote.volume[i]! : undefined
    })
  }

  const previousClose =
    range === '1D' && typeof result.meta.chartPreviousClose === 'number' && result.meta.chartPreviousClose > 0
      ? result.meta.chartPreviousClose
      : (points[0]?.close ?? result.meta.regularMarketPrice ?? 0)

  const chart: StockChartData = {
    symbol: normalizeSymbol(result.meta.symbol || clean),
    range,
    previousClose,
    currency: result.meta.currency || 'USD',
    points,
    updatedAt: new Date().toISOString()
  }
  chartCache.set(cacheKey, { value: chart, expiresAt: Date.now() + spec.ttl })
  return chart
}

export function emptyPortfolioSnapshot(): PortfolioSnapshot {
  return {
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
    updatedAt: new Date().toISOString()
  }
}

export async function refreshMarketsData(
  userDataPath: string,
  forcePortfolio = false,
  fetchImpl: FetchLike = fetch
): Promise<MarketsSnapshotResult> {
  const existing = inFlightRefresh.get(userDataPath)
  if (existing && (!forcePortfolio || existing.force)) {
    return existing.promise
  }

  const run = (async (): Promise<MarketsSnapshotResult> => {
    const config = await readMarketsConfigFull(userDataPath)
    const symbolSet = new Set<string>()

    if (config.showBenchmarks) {
      config.benchmarks.forEach((s) => symbolSet.add(s))
    }
    config.watchlist.forEach((item) => symbolSet.add(item.symbol))
    config.manualPortfolio?.positions.forEach((pos) => symbolSet.add(pos.symbol))
    config.cachedPortfolio?.positions.forEach((pos) => symbolSet.add(pos.symbol))

    const quotes = await fetchStockQuotes([...symbolSet], fetchImpl)

    const hasSnapTradeCredentials = Boolean(
      config.snapTradeClientId && config.snapTradeConsumerKey
    )

    let portfolio: PortfolioSnapshot
    let updatedCachedPortfolio = config.cachedPortfolio

    if (hasSnapTradeCredentials) {
      const cacheAgeMs = config.cachedPortfolio?.updatedAt
        ? Date.now() - Date.parse(config.cachedPortfolio.updatedAt)
        : Infinity
      if (
        forcePortfolio ||
        config.cachedPortfolio?.source !== 'robinhood' ||
        !Number.isFinite(cacheAgeMs) ||
        cacheAgeMs > PORTFOLIO_CACHE_TTL_MS
      ) {
        try {
          portfolio = await fetchSnapTradePortfolio(config, quotes, fetchImpl)
          const missingSymbols = portfolio.positions
            .map((p) => p.symbol)
            .filter((sym) => !quotes[sym])
          if (missingSymbols.length > 0) {
            const extraQuotes = await fetchStockQuotes(missingSymbols, fetchImpl)
            Object.assign(quotes, extraQuotes)
            portfolio = enrichPortfolioWithQuotes(portfolio, quotes)
          }
          updatedCachedPortfolio = portfolio
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Could not sync Robinhood portfolio.'
          portfolio = config.cachedPortfolio
            ? { ...config.cachedPortfolio, error: message }
            : { ...emptyPortfolioSnapshot(), source: 'robinhood', error: message }
        }
      } else {
        portfolio = config.cachedPortfolio!
      }
    } else if (config.manualPortfolio) {
      portfolio = computeManualPortfolio(config.manualPortfolio, quotes)
      updatedCachedPortfolio = portfolio
    } else {
      portfolio = emptyPortfolioSnapshot()
    }

    const { alerts, nextTriggeredMap } = evaluatePriceAlerts(
      config.watchlist,
      quotes,
      config.triggeredAlerts,
      todayKey()
    )

    const alertsChanged =
      alerts.length > 0 ||
      Object.keys(nextTriggeredMap).length !== Object.keys(config.triggeredAlerts).length
    const portfolioChanged = updatedCachedPortfolio !== config.cachedPortfolio

    if (alertsChanged || portfolioChanged) {
      await updateMarketsConfigAtomic(userDataPath, (latest) => ({
        ...latest,
        ...(portfolioChanged ? { cachedPortfolio: updatedCachedPortfolio } : {}),
        ...(alertsChanged ? { triggeredAlerts: nextTriggeredMap } : {})
      }))
    }

    return {
      quotes,
      portfolio,
      alertsFired: alerts,
      updatedAt: new Date().toISOString()
    }
  })()

  const entry = { force: forcePortfolio, promise: run }
  inFlightRefresh.set(userDataPath, entry)
  try {
    return await run
  } finally {
    if (inFlightRefresh.get(userDataPath) === entry) {
      inFlightRefresh.delete(userDataPath)
    }
  }
}

export function clearMarketsMemoryCache(): void {
  quoteCache.clear()
  chartCache.clear()
}
