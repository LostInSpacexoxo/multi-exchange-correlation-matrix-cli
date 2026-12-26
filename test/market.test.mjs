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

import { fetchInstrument } from '../dist/plan.js'

const instrumentResponses = {
  gateio: { precision: 1, amount_precision: 5, min_base_amount: '0.00001', min_quote_amount: '10' },
  kucoin: {
    code: '200000',
    data: {
      priceIncrement: '0.1',
      baseIncrement: '0.00001',
      baseMinSize: '0.00001',
      minFunds: '10',
    },
  },
  coinbase: {
    base_increment: '0.00001',
    price_increment: '0.1',
    base_min_size: '0.00001',
    quote_min_size: '10',
  },
  hyperliquid: hyperInfo.meta,
  kraken: {
    error: [],
    result: { XXBTZUSD: { tick_size: '0.1', lot_decimals: 5, ordermin: '0.00001', costmin: '10' } },
  },
  htx: { status: 'ok', data: [{ symbol: 'btcusdt', pp: 1, ap: 5, lominoa: '0.00001', minov: 10 }] },
  binance: {
    symbols: [
      {
        filters: [
          { filterType: 'LOT_SIZE', stepSize: '0.00001', minQty: '0.00001' },
          { filterType: 'PRICE_FILTER', tickSize: '0.1' },
          { filterType: 'NOTIONAL', minNotional: '10' },
        ],
      },
    ],
  },
  bybit: {
    retCode: 0,
    result: {
      list: [
        {
          priceFilter: { tickSize: '0.1' },
          lotSizeFilter: { basePrecision: '0.00001', minOrderQty: '0.00001', minOrderAmt: '10' },
        },
      ],
    },
  },
  okx: { code: '0', msg: '', data: [{ tickSz: '0.1', lotSz: '0.00001', minSz: '0.00001' }] },
  bitget: {
    code: '00000',
    data: [
      {
        pricePrecision: '1',
        quantityPrecision: '5',
        minTradeAmount: '0.00001',
        minTradeUSDT: '10',
      },
    ],
  },
}
for (const venue of venues)
  test(`${venue} instrument sizing`, async (t) => {
    await server(t, () => instrumentResponses[venue])
    assert.deepEqual(await fetchInstrument(venue, 'BTC', 9000), {
      tick: '0.1',
      lot: '0.00001',
      minSize: '0.00001',
      minNotional: venue === 'okx' ? '0' : '10',
    })
  })
test('HTX hourly requests use the 60min period', async (t) => {
  const { calls } = await server(t, () => ({
    status: 'ok',
    data: [{ id: 1699999200, open: 10, high: 11, low: 9, close: 10, amount: 2 }],
  }))
  await fetchCandles('htx', 'BTC', '1h', 5, ms + 3600000)
  assert.equal(calls[0].url.searchParams.get('period'), '60min')
})
