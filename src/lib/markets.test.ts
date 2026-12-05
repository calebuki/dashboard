import { describe, expect, it } from 'vitest'
import type { PortfolioSnapshot, StockQuote, WatchlistItem } from '../types'
import {
  buildRobinhoodUrl,
  computeAllocationSegments,
  computeManualPortfolio,
  computeMarketSession,
  evaluatePriceAlerts,
  formatCompactNumber,
  formatCurrency,
  formatPercent,
  formatSignedCurrency,
  isAllowedMarketUrl,
  normalizeSymbol
} from './markets'

function makeQuote(symbol: string, price: number, previousClose: number): StockQuote {
  const change = price - previousClose
  return {
    symbol,
    name: symbol,
    price,
    previousClose,
    change,
    changePercent: previousClose > 0 ? (change / previousClose) * 100 : 0,
    session: 'regular',
    currency: 'USD',
    sparkline: [previousClose, price],
    updatedAt: '2026-11-29T12:00:00Z'
  }
}

describe('markets helpers', () => {
  it('normalizes ticker symbols cleanly', () => {
    expect(normalizeSymbol(' nvda ')).toBe('NVDA')
    expect(normalizeSymbol('brk.b!')).toBe('BRK.B')
    expect(normalizeSymbol('btc-usd$')).toBe('BTC-USD')
    expect(normalizeSymbol('^gspc')).toBe('^GSPC')
  })

  it('formats currencies, signed deltas, percents, and stealth masks', () => {
    expect(formatCurrency(1234.5)).toBe('$1,234.50')
    expect(formatCurrency(1234.5, true)).toBe('$••••')
    expect(formatSignedCurrency(45.2)).toBe('+$45.20')
    expect(formatSignedCurrency(-45.2)).toBe('-$45.20')
    expect(formatSignedCurrency(-45.2, true)).toBe('$••••')
    expect(formatPercent(2.345)).toBe('+2.35%')
    expect(formatPercent(-0.5)).toBe('-0.50%')
    expect(formatCompactNumber(1_450_000_000)).toBe('1.45B')
    expect(formatCompactNumber(42_300_000)).toBe('42.3M')
  })

  it('computes market session state from trading period windows', () => {
    const periods = {
      pre: { start: 100, end: 200 },
      regular: { start: 200, end: 500 },
      post: { start: 500, end: 700 }
    }
    expect(computeMarketSession(periods, 150)).toBe('pre')
    expect(computeMarketSession(periods, 300)).toBe('regular')
    expect(computeMarketSession(periods, 550)).toBe('post')
    expect(computeMarketSession(periods, 800)).toBe('closed')
    expect(computeMarketSession(undefined, 300)).toBe('closed')
  })

  it('computes allocation segments with Cash + top 4 holdings + Other', () => {
    const portfolio: PortfolioSnapshot = {
      source: 'robinhood',
      totalValue: 1000,
      cashAtHand: 200,
      moneyInvested: 800,
      buyingPower: 200,
      dayChange: 10,
      dayChangePercent: 1,
      totalReturn: 100,
      totalReturnPercent: 12.5,
      updatedAt: '2026-11-29T12:00:00Z',
      positions: [
        { symbol: 'NVDA', name: 'NVIDIA', quantity: 2, averageCost: 100, price: 150, marketValue: 300, totalReturn: 100, totalReturnPercent: 50, currency: 'USD', source: 'robinhood' },
        { symbol: 'AAPL', name: 'Apple', quantity: 1, averageCost: 150, price: 200, marketValue: 200, totalReturn: 50, totalReturnPercent: 33.3, currency: 'USD', source: 'robinhood' },
        { symbol: 'MSFT', name: 'Microsoft', quantity: 1, averageCost: 100, price: 120, marketValue: 120, totalReturn: 20, totalReturnPercent: 20, currency: 'USD', source: 'robinhood' },
        { symbol: 'AMD', name: 'AMD', quantity: 1, averageCost: 80, price: 100, marketValue: 100, totalReturn: 20, totalReturnPercent: 25, currency: 'USD', source: 'robinhood' },
        { symbol: 'PLTR', name: 'Palantir', quantity: 1, averageCost: 30, price: 50, marketValue: 50, totalReturn: 20, totalReturnPercent: 66.7, currency: 'USD', source: 'robinhood' },
        { symbol: 'SOFI', name: 'SoFi', quantity: 1, averageCost: 20, price: 30, marketValue: 30, totalReturn: 10, totalReturnPercent: 50, currency: 'USD', source: 'robinhood' }
      ]
    }
    const segments = computeAllocationSegments(portfolio)
    expect(segments.map((s) => s.label)).toEqual(['Cash', 'NVDA', 'AAPL', 'MSFT', 'AMD', 'Other'])
    expect(segments.find((s) => s.label === 'Other')?.value).toBe(80)
    expect(segments.reduce((sum, s) => sum + s.percent, 0)).toBeCloseTo(100, 4)
  })

  it('computes manual portfolio totals and P&L against live quotes', () => {
    const quotes = {
      NVDA: makeQuote('NVDA', 150, 140),
      AAPL: makeQuote('AAPL', 200, 210)
    }
    const snapshot = computeManualPortfolio(
      {
        cashAtHand: 500,
        positions: [
          { symbol: 'nvda', quantity: 2, averageCost: 100 },
          { symbol: 'AAPL', quantity: 1, averageCost: 180 }
        ]
      },
      quotes
    )
    expect(snapshot.source).toBe('manual')
    expect(snapshot.cashAtHand).toBe(500)
    expect(snapshot.moneyInvested).toBe(500)
    expect(snapshot.totalValue).toBe(1000)
    expect(snapshot.totalReturn).toBe(120)
    expect(snapshot.dayChange).toBe(10)
    expect(snapshot.positions).toHaveLength(2)
  })

  it('evaluates price target alerts once per day per target', () => {
    const watchlist: WatchlistItem[] = [
      { symbol: 'NVDA', targetPrice: 145, targetDirection: 'above', addedAt: '2026-11-29' },
      { symbol: 'AAPL', targetPrice: 190, targetDirection: 'below', addedAt: '2026-11-29' }
    ]
    const quotes = {
      NVDA: makeQuote('NVDA', 150, 140),
      AAPL: makeQuote('AAPL', 200, 210)
    }
    const first = evaluatePriceAlerts(watchlist, quotes, { 'OLD:above:10': '2026-11-28' }, '2026-11-29')
    expect(first.alerts).toEqual([{ symbol: 'NVDA', targetPrice: 145, direction: 'above', price: 150 }])
    expect(first.nextTriggeredMap['OLD:above:10']).toBeUndefined()

    const second = evaluatePriceAlerts(watchlist, quotes, first.nextTriggeredMap, '2026-11-29')
    expect(second.alerts).toHaveLength(0)
  })

  it('builds Robinhood deep links and validates external market URLs', () => {
    expect(buildRobinhoodUrl('nvda')).toBe('https://robinhood.com/stocks/NVDA')
    expect(buildRobinhoodUrl('BTC-USD')).toBe('https://robinhood.com/crypto/BTC')
    expect(isAllowedMarketUrl('https://robinhood.com/stocks/NVDA')).toBe(true)
    expect(isAllowedMarketUrl('https://app.snaptrade.com/connect')).toBe(true)
    expect(isAllowedMarketUrl('http://robinhood.com/stocks/NVDA')).toBe(false)
    expect(isAllowedMarketUrl('https://evil.example.com')).toBe(false)
  })
})
