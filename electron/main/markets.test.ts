import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  canonicalJson,
  clearMarketsMemoryCache,
  connectRobinhoodSnapTrade,
  fetchSnapTradePortfolio,
  getMarketsStatus,
  getStockChart,
  parseYahooChartToQuote,
  refreshMarketsData,
  searchStocks,
  setMarketsConfig,
  signSnapTradeRequest
} from './markets'

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('electron markets engine', () => {
  let tempDir: string

  beforeEach(async () => {
    clearMarketsMemoryCache()
    tempDir = await mkdtemp(join(tmpdir(), 'dashboard-markets-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('persists config defaults, watchlist updates, and masked SnapTrade keys', async () => {
    const initial = await getMarketsStatus(tempDir)
    expect(initial.windowSide).toBe('left')
    expect(initial.windowDocked).toBe(true)
    expect(initial.watchlist.map((w) => w.symbol)).toEqual(['NVDA', 'AAPL', 'MSFT'])
    expect(initial.configuredSnapTrade).toBe(false)

    const updated = await setMarketsConfig(tempDir, {
      stealthMode: true,
      refreshSeconds: 30,
      snapTradeClientId: 'client-123',
      snapTradeConsumerKey: 'secret-xyz',
      watchlist: [{ symbol: 'tsla', targetPrice: 300, targetDirection: 'above', addedAt: '2026-11-29' }]
    })
    expect(updated.stealthMode).toBe(true)
    expect(updated.refreshSeconds).toBe(30)
    expect(updated.configuredSnapTrade).toBe(true)
    expect(updated.snapTradeClientId).toBe('client-123')
    expect(updated.watchlist[0].symbol).toBe('TSLA')
    expect((updated as unknown as Record<string, unknown>).snapTradeConsumerKey).toBeUndefined()
  })

  it('produces deterministic canonical JSON and HMAC-SHA256 SnapTrade signatures', () => {
    expect(canonicalJson({ b: 2, a: { d: 4, c: 3 }, u: undefined })).toBe('{"a":{"c":3,"d":4},"b":2}')
    const sig1 = signSnapTradeRequest('my-key', '/api/v1/accounts', 'clientId=c1&timestamp=100', null)
    const sig2 = signSnapTradeRequest('my-key', '/api/v1/accounts', 'clientId=c1&timestamp=100', null)
    const sig3 = signSnapTradeRequest('other-key', '/api/v1/accounts', 'clientId=c1&timestamp=100', null)
    expect(sig1).toBe(sig2)
    expect(sig1).not.toBe(sig3)
    expect(sig1.length).toBeGreaterThan(20)
  })

  it('parses Yahoo Finance search, quotes, and charts cleanly', async () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/v1/finance/search')) {
        return jsonResponse({
          quotes: [
            { symbol: 'NVDA', shortname: 'NVIDIA Corp', exchDisp: 'NASDAQ', quoteType: 'EQUITY' },
            { symbol: 'BAD_OPT', quoteType: 'OPTION' }
          ]
        })
      }
      return jsonResponse({
        chart: {
          result: [
            {
              meta: {
                symbol: 'NVDA',
                shortName: 'NVIDIA Corporation',
                currency: 'USD',
                exchangeName: 'NMS',
                regularMarketPrice: 142.5,
                chartPreviousClose: 140.0,
                fiftyTwoWeekHigh: 150,
                fiftyTwoWeekLow: 90,
                regularMarketVolume: 42_000_000,
                currentTradingPeriod: {
                  regular: { start: nowSec - 3600, end: nowSec + 3600 }
                }
              },
              timestamp: [nowSec - 1800, nowSec - 900, nowSec - 60],
              indicators: {
                quote: [
                  {
                    open: [140, 141, 142],
                    high: [141, 142, 143],
                    low: [139, 140, 141],
                    close: [140.5, 141.5, 142.5],
                    volume: [1000, 1200, 1500]
                  }
                ]
              }
            }
          ],
          error: null
        }
      })
    }) as unknown as typeof fetch

    const search = await searchStocks('nvidia', fetchMock)
    expect(search).toEqual([{ symbol: 'NVDA', name: 'NVIDIA Corp', exchange: 'NASDAQ', type: 'EQUITY' }])

    const chart = await getStockChart('nvda', '1D', fetchMock)
    expect(chart.symbol).toBe('NVDA')
    expect(chart.previousClose).toBe(140)
    expect(chart.points).toHaveLength(3)

    const quote = parseYahooChartToQuote('NVDA', {
      chart: {
        result: [
          {
            meta: {
              symbol: 'NVDA',
              shortName: 'NVIDIA',
              regularMarketPrice: 142.5,
              chartPreviousClose: 140
            },
            timestamp: [1, 2],
            indicators: { quote: [{ close: [141, 142.5] }] }
          }
        ]
      }
    })
    expect(quote.change).toBeCloseTo(2.5)
    expect(quote.sparkline).toEqual([141, 142.5])
  })

  it('registers SnapTrade user, generates Robinhood portal URL, and aggregates balances/positions', async () => {
    await setMarketsConfig(tempDir, {
      snapTradeClientId: 'cid',
      snapTradeConsumerKey: 'ckey'
    })

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/snapTrade/registerUser')) {
        return jsonResponse({ userId: 'dashboard-u1', userSecret: 'usec-1' })
      }
      if (url.includes('/snapTrade/login')) {
        if (!url.includes('userSecret=')) {
          return jsonResponse({ detail: 'userId required' }, 400)
        }
        return jsonResponse({ redirectURI: 'https://app.snaptrade.com/connect/abc' })
      }
      if (url.endsWith('/balances') || url.includes('/balances?')) {
        return jsonResponse([{ cash: 420.5, buying_power: 420.5 }])
      }
      if (url.endsWith('/positions') || url.includes('/positions?') || url.includes('/positions/all?')) {
        return jsonResponse([
          {
            symbol: { symbol: { symbol: 'NVDA', description: 'NVIDIA Corp' } },
            units: 3,
            price: 140,
            average_purchase_price: 100
          }
        ])
      }
      if (url.includes('/accounts?')) {
        if (!url.includes('userSecret=')) {
          return jsonResponse([])
        }
        return jsonResponse([{ id: 'acc-rh', name: 'Individual', institution_name: 'Robinhood' }])
      }
      return jsonResponse({})
    }) as unknown as typeof fetch

    const connectResult = await connectRobinhoodSnapTrade(tempDir, fetchMock)
    expect(connectResult.ok).toBe(true)
    expect(connectResult.redirectUrl).toBe('https://app.snaptrade.com/connect/abc')

    const snapshot = await fetchSnapTradePortfolio(
      {
        snapTradeClientId: 'cid',
        snapTradeConsumerKey: 'ckey',
        snapTradeUserId: 'dashboard-u1',
        snapTradeUserSecret: 'usec-1'
      },
      {},
      fetchMock
    )
    expect(snapshot.source).toBe('robinhood')
    expect(snapshot.cashAtHand).toBeCloseTo(420.5)
    expect(snapshot.moneyInvested).toBeCloseTo(420)
    expect(snapshot.totalValue).toBeCloseTo(840.5)
    expect(snapshot.totalReturn).toBeCloseTo(120)
    expect(snapshot.positions).toHaveLength(1)
    expect(snapshot.positions[0].symbol).toBe('NVDA')
  })

  it('syncs directly via SnapTrade Personal API key without userId or userSecret', async () => {
    await setMarketsConfig(tempDir, {
      snapTradeClientId: 'personal-cid',
      snapTradeConsumerKey: 'personal-ckey',
      showBenchmarks: false,
      watchlist: [{ symbol: 'NVDA', addedAt: '2026-11-29' }]
    })

    const snapUrls: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('api.snaptrade.com')) {
        snapUrls.push(url)
        expect(url).not.toContain('userId=')
        expect(url).not.toContain('userSecret=')
      }
      if (url.includes('/accounts?')) {
        return jsonResponse([{ id: 'rh-1', name: 'Robinhood Individual', institution_name: 'Robinhood' }])
      }
      if (url.includes('/balances?')) {
        return jsonResponse([{ cash: 300, buying_power: 300 }])
      }
      if (url.includes('/positions?') || url.includes('/positions/all?')) {
        return jsonResponse([
          {
            symbol: { symbol: { symbol: 'NVDA', description: 'NVIDIA Corp' } },
            units: 2,
            price: 150,
            average_purchase_price: 100
          }
        ])
      }
      return jsonResponse({
        chart: {
          result: [
            {
              meta: { symbol: 'NVDA', shortName: 'NVIDIA', regularMarketPrice: 150, chartPreviousClose: 145 },
              timestamp: [1, 2],
              indicators: { quote: [{ close: [145, 150] }] }
            }
          ]
        }
      })
    }) as unknown as typeof fetch

    const connectResult = await connectRobinhoodSnapTrade(tempDir, fetchMock)
    expect(connectResult.ok).toBe(true)
    expect(connectResult.connectedDirectly).toBe(true)

    const refreshed = await refreshMarketsData(tempDir, true, fetchMock)
    expect(refreshed.portfolio.source).toBe('robinhood')
    expect(refreshed.portfolio.cashAtHand).toBe(300)
    expect(refreshed.portfolio.moneyInvested).toBe(300)
    expect(refreshed.portfolio.totalValue).toBe(600)
    expect(snapUrls.length).toBeGreaterThanOrEqual(3)

    const status = await getMarketsStatus(tempDir)
    expect(status.connectedRobinhood).toBe(true)
  })

  it('refreshes manual portfolio and fires price alerts once', async () => {
    await setMarketsConfig(tempDir, {
      watchlist: [{ symbol: 'NVDA', targetPrice: 140, targetDirection: 'above', addedAt: '2026-11-29' }],
      manualPortfolio: {
        cashAtHand: 200,
        positions: [{ symbol: 'NVDA', quantity: 2, averageCost: 100 }]
      }
    })

    const fetchMock = vi.fn(async () =>
      jsonResponse({
        chart: {
          result: [
            {
              meta: {
                symbol: 'NVDA',
                shortName: 'NVIDIA',
                regularMarketPrice: 150,
                chartPreviousClose: 145
              },
              timestamp: [1, 2],
              indicators: { quote: [{ close: [146, 150] }] }
            }
          ]
        }
      })
    ) as unknown as typeof fetch

    const first = await refreshMarketsData(tempDir, false, fetchMock)
    expect(first.portfolio.source).toBe('manual')
    expect(first.portfolio.cashAtHand).toBe(200)
    expect(first.portfolio.moneyInvested).toBe(300)
    expect(first.portfolio.totalValue).toBe(500)
    expect(first.alertsFired).toHaveLength(1)

    const second = await refreshMarketsData(tempDir, false, fetchMock)
    expect(second.alertsFired).toHaveLength(0)
  })

  it('parses SnapTrade /positions/all results with instrument object, string decimals, and cost_basis', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/accounts?')) {
        return jsonResponse([{ id: 'rh-all', name: 'Robinhood Individual', institution_name: 'Robinhood' }])
      }
      if (url.includes('/balances?')) {
        return jsonResponse([{ cash: 214.01, buying_power: 214.01 }])
      }
      if (url.includes('/positions/all?')) {
        return jsonResponse({
          results: [
            {
              instrument: {
                kind: 'stock',
                symbol: 'NVDA',
                description: 'NVIDIA Corporation',
                currency: 'USD'
              },
              units: '2.5',
              price: '140.00',
              cost_basis: '250.00'
            },
            {
              instrument: {
                kind: 'etf',
                symbol: { symbol: 'AAPL', description: 'Apple Inc.' },
                currency: { code: 'USD' }
              },
              units: '1.5',
              price: '200.00',
              cost_basis: '270.00'
            },
            {
              instrument: { kind: 'cash', symbol: 'USD' },
              units: '214.01',
              price: '1.00'
            }
          ]
        })
      }
      return jsonResponse({ error: 'unexpected route' }, 404)
    }) as unknown as typeof fetch

    const snapshot = await fetchSnapTradePortfolio(
      {
        snapTradeClientId: 'cid',
        snapTradeConsumerKey: 'ckey',
        snapTradeUserId: '',
        snapTradeUserSecret: ''
      },
      {},
      fetchMock
    )
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.cashAtHand).toBeCloseTo(214.01)
    expect(snapshot.moneyInvested).toBeCloseTo(650)
    expect(snapshot.totalValue).toBeCloseTo(864.01)
    expect(snapshot.totalReturn).toBeCloseTo(130)
    expect(snapshot.positions).toHaveLength(2)
    expect(snapshot.positions[0]).toMatchObject({ symbol: 'NVDA', quantity: 2.5, averageCost: 100, marketValue: 350 })
    expect(snapshot.positions[1]).toMatchObject({ symbol: 'AAPL', quantity: 1.5, averageCost: 180, marketValue: 300 })
  })

  it('falls back to /positions with fractional_units when /positions/all fails and surfaces errors when all fail', async () => {
    const fallbackFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/accounts?')) {
        return jsonResponse([{ id: 'rh-fb', name: 'Robinhood', institution_name: 'Robinhood' }])
      }
      if (url.includes('/balances?')) {
        return jsonResponse([{ cash: 100, buying_power: 100 }])
      }
      if (url.includes('/positions/all?')) {
        return new Response('Not Found', { status: 404 })
      }
      if (url.includes('/positions?')) {
        return jsonResponse([
          {
            symbol: { symbol: { symbol: 'MSFT', description: 'Microsoft' } },
            units: 0,
            fractional_units: 0.5,
            price: 400,
            average_purchase_price: 360
          }
        ])
      }
      return jsonResponse({})
    }) as unknown as typeof fetch

    const fallbackSnap = await fetchSnapTradePortfolio(
      {
        snapTradeClientId: 'cid',
        snapTradeConsumerKey: 'ckey',
        snapTradeUserId: '',
        snapTradeUserSecret: ''
      },
      {},
      fallbackFetch
    )
    expect(fallbackSnap.positions).toHaveLength(1)
    expect(fallbackSnap.positions[0].symbol).toBe('MSFT')
    expect(fallbackSnap.positions[0].quantity).toBeCloseTo(0.5)
    expect(fallbackSnap.moneyInvested).toBeCloseTo(200)

    const allFailFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/accounts?')) {
        return jsonResponse([{ id: 'rh-err', name: 'Robinhood', institution_name: 'Robinhood' }])
      }
      if (url.includes('/balances?')) {
        return jsonResponse([{ cash: 214.01, buying_power: 214.01 }])
      }
      return new Response('Gone', { status: 410 })
    }) as unknown as typeof fetch

    const errorSnap = await fetchSnapTradePortfolio(
      {
        snapTradeClientId: 'cid',
        snapTradeConsumerKey: 'ckey',
        snapTradeUserId: '',
        snapTradeUserSecret: ''
      },
      {},
      allFailFetch
    )
    expect(errorSnap.cashAtHand).toBeCloseTo(214.01)
    expect(errorSnap.positions).toHaveLength(0)
    expect(errorSnap.error).toContain('410')
  })

  it('handles Robinhood per-share cost_basis on fractional positions without inflating average cost', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/accounts?')) {
        return jsonResponse([{ id: 'rh-frac', name: 'Robinhood Individual', institution_name: 'Robinhood' }])
      }
      if (url.includes('/balances?')) {
        return jsonResponse([{ cash: 214.01, buying_power: 214.01 }])
      }
      if (url.includes('/positions/all?')) {
        return jsonResponse({
          results: [
            {
              instrument: { kind: 'stock', symbol: 'SNDK', description: 'Sandisk Corporation' },
              units: '1.107113',
              price: '89.73',
              cost_basis: '90.325'
            },
            {
              instrument: { kind: 'stock', symbol: 'NVDA', description: 'NVIDIA Corporation' },
              units: '0.035966',
              price: '152.45',
              cost_basis: '164.60'
            }
          ]
        })
      }
      return jsonResponse({ error: 'unexpected route' }, 404)
    }) as unknown as typeof fetch

    const snapshot = await fetchSnapTradePortfolio(
      {
        snapTradeClientId: 'cid',
        snapTradeConsumerKey: 'ckey',
        snapTradeUserId: '',
        snapTradeUserSecret: ''
      },
      {},
      fetchMock
    )
    const sndk = snapshot.positions.find((p) => p.symbol === 'SNDK')
    const nvda = snapshot.positions.find((p) => p.symbol === 'NVDA')
    expect(sndk?.averageCost).toBeCloseTo(90.325, 3)
    expect(nvda?.averageCost).toBeCloseTo(164.6, 2)
    expect(snapshot.moneyInvested).toBeCloseTo(104.82, 2)
    expect(snapshot.totalReturn).toBeCloseTo(-1.1, 1)
    expect(snapshot.totalReturnPercent).toBeCloseTo(-1.04, 1)
  })

  it('serializes concurrent setMarketsConfig writes without ENOENT/EPERM race errors', async () => {
    const writes = Array.from({ length: 10 }, (_, idx) =>
      setMarketsConfig(tempDir, {
        stealthMode: idx % 2 === 0,
        windowSide: idx % 2 === 0 ? 'left' : 'right',
        watchlist: [{ symbol: `SYM${idx}`, addedAt: '2026-12-01' }]
      })
    )
    const results = await Promise.all(writes)
    expect(results).toHaveLength(10)
    const finalStatus = await getMarketsStatus(tempDir)
    expect(finalStatus.watchlist).toHaveLength(1)
  })
})
