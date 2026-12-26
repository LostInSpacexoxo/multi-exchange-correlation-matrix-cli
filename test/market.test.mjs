import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchCandles, fetchMarkets, venues } from '../dist/market.js'
import { hyperInfo, server } from './server.mjs'

const t = 1700000100,
  ms = t * 1000
const rows = [ms + 60000, ms, ms, ms - 60000].map((time) => [
  String(time),
  '10',
  '12',
  '8',
  '11',
  '5',
])
const seconds = rows.map(([t, ...r]) => [String(+t / 1000), ...r])
const fixtures = {
  gateio: seconds.map(([t, o, h, l, c, v]) => [t, '55', c, h, l, o, v, true]),
  kucoin: { code: '200000', data: seconds.map(([t, o, h, l, c, v]) => [t, o, c, h, l, v, '55']) },
  coinbase: {
    candles: seconds.map(([start, open, high, low, close, volume]) => ({
      start,
      open,
      high,
      low,
      close,
      volume,
    })),
  },
  hyperliquid: rows.map(([t, o, h, l, c, v]) => ({ t: +t, o, h, l, c, v })),
  kraken: {
    error: [],
    result: {
      last: t,
      XXBTZUSD: seconds.map(([t, o, h, l, c, v]) => [+t, o, h, l, c, '10', v, 2]),
    },
  },
  htx: {
    status: 'ok',
    data: seconds.map(([id, open, high, low, close, amount]) => ({
      id,
      open,
      high,
      low,
      close,
      amount,
    })),
  },
  binance: rows,
  bybit: { retCode: 0, result: { list: rows } },
  okx: { code: '0', msg: '', data: rows },
  bitget: { code: '00000', data: rows },
}
for (const venue of venues)
  test(`${venue} closed OHLCV`, async (t) => {
    const { calls } = await server(t, ({ data }) => hyperInfo[data.type] ?? fixtures[venue])
    const candles = await fetchCandles(venue, 'BTC', '1m', 20, ms + 90000)
    assert.deepEqual(
      candles,
      [ms - 60000, ms].map((time) => ({ time, open: 10, high: 12, low: 8, close: 11, volume: 5 })),
    )
    assert.ok(calls.length > 0)
    for (const { headers, url } of calls)
      assert.doesNotMatch(
        JSON.stringify(headers) + url.search,
        /authorization|signature|api-key|apikey/i,
      )
  })
test('venue failures are isolated', async (t) => {
  await server(t, ({ url }) => (url.pathname.includes('klines') ? rows : null))
  const [a, b] = await fetchMarkets(['binance', 'bybit'], ['BTC'], '1m', 20, ms + 90000)
  assert.equal(a.series.BTC.length, 2)
  assert.deepEqual(b.failed, ['BTC'])
})
