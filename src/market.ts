import { type Interval, intervals } from './math.js'
import {
  Binance,
  Bitget,
  Bybit,
  Coinbase,
  Gate,
  Htx,
  Hyper,
  Kraken,
  Kucoin,
  Okx,
  transport,
} from './sdk.js'

export const venues = [
  'gateio',
  'kucoin',
  'coinbase',
  'hyperliquid',
  'kraken',
  'htx',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const
export type Venue = (typeof venues)[number]
export function symbolFor(venue: Venue, asset: string) {
  if (!venues.includes(venue) || !/^[A-Z0-9]{2,15}$/.test(asset))
    throw Error('Invalid venue or asset')
  switch (venue) {
    case 'gateio':
      return `${asset}_USDT`
    case 'kucoin':
    case 'okx':
      return `${asset}-USDT`
    case 'coinbase':
      return `${asset}-USD`
    case 'hyperliquid':
      return asset
    case 'kraken':
      return `${asset === 'BTC' ? 'XBT' : asset}USD`
    case 'htx':
      return `${asset.toLowerCase()}usdt`
    default:
      return `${asset}USDT`
  }
}
export interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}
function bar(
  time: unknown,
  open: unknown,
  high: unknown,
  low: unknown,
  close: unknown,
  volume: unknown,
): Candle {
  return {
    time: Number(time),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
  }
}
const minutes = { '1m': 1, '5m': 5, '15m': 15, '1h': 60 } as const
const periods = { '1m': '1min', '5m': '5min', '15m': '15min', '1h': '1hour' } as const
const granularity = {
  '1m': 'ONE_MINUTE',
  '5m': 'FIVE_MINUTE',
  '15m': 'FIFTEEN_MINUTE',
  '1h': 'ONE_HOUR',
} as const
async function request(
  venue: Venue,
  symbol: string,
  interval: Interval,
  limit: number,
  now: number,
) {
  const start = now - limit * intervals[interval]
  switch (venue) {
    case 'gateio':
      return (await new Gate(transport).getSpotCandles({ currency_pair: symbol, interval, limit }))
        .filter((r) => String(r[7]) !== 'false')
        .map(([t, , c, h, l, o, v]) => bar(+t * 1000, o, h, l, c, v))
    case 'kucoin':
      return (
        await new Kucoin(transport).getKlines({
          symbol,
          type: periods[interval],
          startAt: Math.floor(start / 1000),
          endAt: Math.floor(now / 1000),
        })
      ).data.map(([t, o, c, h, l, v]) => bar(+t * 1000, o, h, l, c, v))
    case 'coinbase':
      return (
        await new Coinbase(transport).getPublicProductCandles({
          product_id: symbol,
          start: String(Math.floor(start / 1000)),
          end: String(Math.floor(now / 1000)),
          granularity: granularity[interval],
          limit,
        })
      ).candles.map((r) => bar(+r.start * 1000, r.open, r.high, r.low, r.close, r.volume))
    case 'hyperliquid':
      return (
        await new Hyper(transport).getCandles({
          coin: symbol,
          interval,
          startTime: start,
          endTime: now,
        })
      ).map((r) => bar(r.t, r.o, r.h, r.l, r.c, r.v))
    case 'kraken': {
      const { result } = await new Kraken(transport).getCandles({
        pair: symbol,
        interval: minutes[interval],
        since: Math.floor(start / 1000),
      })
      const rows = Object.values(result).find((r) => Array.isArray(r))
      return (rows ?? []).map(([t, o, h, l, c, , v]) => bar(t * 1000, o, h, l, c, v))
    }
    case 'htx':
      return (
        await new Htx(transport).getKlines({
          symbol,
          period: interval === '1h' ? '60min' : periods[interval],
          size: limit,
        })
      ).data.map((r) => bar(r.id * 1000, r.open, r.high, r.low, r.close, r.amount))
    case 'binance':
      return (await new Binance(transport).getKlines({ symbol, interval, limit })).map(
        ([t, o, h, l, c, v]) => bar(t, o, h, l, c, v),
      )
    case 'bybit': {
      const result = await new Bybit(transport).getKline({
        category: 'spot',
        symbol,
        interval: String(minutes[interval]) as '1' | '5' | '15' | '60',
        limit,
      })
      if (result.retCode !== 0) throw Error()
      return result.result.list.map(([t, o, h, l, c, v]) => bar(t, o, h, l, c, v))
    }
    case 'okx':
      return (
        await new Okx(transport).getCandles({
          instId: symbol,
          bar: interval === '1h' ? '1H' : interval,
          limit: String(limit),
        })
      )
        .filter((r) => String(r[8]) !== '0')
        .map(([t, o, h, l, c, v]) => bar(t, o, h, l, c, v))
    case 'bitget':
      return (
        await new Bitget(transport).getSpotCandles({
          symbol,
          granularity: interval === '1h' ? '1h' : periods[interval],
          limit: String(limit),
        })
      ).data.map(([t, o, h, l, c, v]) => bar(t, o, h, l, c, v))
  }
}
export async function fetchCandles(
  venue: Venue,
  asset: string,
  interval: Interval = '1h',
  limit = 100,
  now = Date.now(),
): Promise<Candle[]> {
  const symbol = symbolFor(venue, asset)
  if (!Object.hasOwn(intervals, interval) || !Number.isInteger(limit) || limit < 1 || limit > 299)
    throw Error('Invalid interval or candle count (1–299)')
  try {
    const step = intervals[interval]
    const rows = await request(venue, symbol, interval, limit + 1, now)
    const closed = new Map<number, Candle>()
    for (const row of rows) {
      if (
        row.time > 0 &&
        row.time % step === 0 &&
        row.time + step <= now &&
        Object.values(row).every(Number.isFinite) &&
        row.volume >= 0 &&
        row.low > 0 &&
        row.low <= Math.min(row.open, row.close) &&
        row.high >= Math.max(row.open, row.close)
      )
        closed.set(row.time, row)
    }
    if (closed.size) return [...closed.values()].sort((a, b) => a.time - b.time).slice(-limit)
  } catch {
    /* Never surface SDK request objects. */
  }
  throw Error(`No valid closed candles for ${venue} ${symbol}`)
}
export async function fetchMarkets(
  exchanges: readonly Venue[],
  assets: string[],
  interval: Interval = '1h',
  limit = 100,
  now = Date.now(),
) {
  return Promise.all(
    exchanges.map(async (venue) => {
      const series: Record<string, Candle[]> = {}
      const failed: string[] = []
      for (const asset of assets) {
        try {
          series[asset] = await fetchCandles(venue, asset, interval, limit, now)
        } catch {
          failed.push(asset)
        }
      }
      return { venue, series, failed }
    }),
  )
}
