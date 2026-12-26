import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { cancelOwned, executePlan } from '../dist/execution.js'
import { venues } from '../dist/market.js'
import { planHedge } from '../dist/plan.js'
import { hyperInfo, server } from './server.mjs'

const live = { live: true, confirm: true }
const rules = { tick: '0.1', lot: '0.00001', minSize: '0.00001', minNotional: '1' }
const make = (venue = 'binance', size = 50, beta = 1) =>
  planHedge(
    venue,
    { asset: 'ETH', price: 2500, rules },
    { asset: 'BTC', price: 50000, rules },
    'buy',
    beta,
    size,
  )
function setup(t, venue = 'binance') {
  const dir = mkdtempSync(join(tmpdir(), 'matrix-test-'))
  const env = { ...process.env }
  process.env.HOME = dir
  const prefix = venue.toUpperCase()
  process.env[`${prefix}_API_KEY`] = randomBytes(16).toString('hex')
  process.env[`${prefix}_API_SECRET`] =
    venue === 'coinbase'
      ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
          format: 'pem',
          type: 'sec1',
        })
      : randomBytes(32).toString('base64')
  process.env[`${prefix}_PASSPHRASE`] = randomBytes(10).toString('hex')
  process.env.HYPERLIQUID_PRIVATE_KEY = `0x${randomBytes(32).toString('hex')}`
  process.env.HTX_ACCOUNT_ID = '1'
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]
    Object.assign(process.env, env)
    rmSync(dir, { recursive: true, force: true })
  })
  return () => new DatabaseSync(join(dir, '.correlation-matrix', 'orders.sqlite'))
}
function ack(venue, id) {
  const orderId = String(id)
  return {
    gateio: { id: orderId, status: 'open' },
    kucoin: { code: '200000', data: { orderId } },
    coinbase: { success: true, success_response: { order_id: orderId } },
    hyperliquid: {
      status: 'ok',
      response: { type: 'order', data: { statuses: [{ resting: { oid: id } }] } },
    },
    kraken: { error: [], result: { txid: [orderId] } },
    htx: { status: 'ok', data: orderId },
    binance: { orderId: id, status: 'NEW' },
    bybit: { retCode: 0, result: { orderId } },
    okx: { code: '0', msg: '', data: [{ ordId: orderId, sCode: '0' }] },
    bitget: { code: '00000', data: { orderId } },
  }[venue]
}
function cancelReply(venue, id, method) {
  const orderId = String(id)
  const query = method === 'GET'
  return {
    gateio: { id: orderId, status: 'cancelled' },
    kucoin: {
      code: '200000',
      data: { orderId, status: 'done', remainSize: '0', canceledSize: '1' },
    },
    coinbase: query
      ? { order: { order_id: orderId, status: 'CANCELLED' } }
      : { results: [{ success: true, order_id: orderId }] },
    hyperliquid: { status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } },
    kraken: { error: [], result: { count: 1 } },
    htx: { status: 'ok', data: query ? { id, state: 'canceled' } : orderId },
    binance: { orderId: id, status: 'CANCELED' },
    bybit: {
      retCode: 0,
      result: query ? { list: [{ orderId, orderStatus: 'Cancelled' }] } : { orderId },
    },
    okx: { code: '0', msg: '', data: [{ ordId: orderId, sCode: '0', state: 'canceled' }] },
    bitget: { code: '00000', data: query ? [{ orderId, status: 'cancelled' }] : { orderId } },
  }[venue]
}
for (const venue of venues)
  test(`${venue} signed limit attribution`, async (t) => {
    setup(t, venue)
    let count = 0
    let cancelling = false
    let cancelId = 0
    const { calls } = await server(t, ({ data, method }) => {
      if (venue === 'hyperliquid') {
        if (data.type)
          return { ...hyperInfo, userRole: { role: 'user' }, maxBuilderFee: 100 }[data.type]
        if (data.action?.type === 'setReferrer')
          return { status: 'ok', response: { type: 'default' } }
      }
      if (cancelling) {
        if (method !== 'GET') cancelId++
        return cancelReply(venue, cancelId, method)
      }
      return ack(venue, ++count)
    })
    const r = await executePlan(make(venue), live)
    assert.equal(r.outcomes.filter((o) => o.state === 'open').length, 2)
    const { data: d, headers: h, url } = calls[0]
    switch (venue) {
      case 'gateio':
        assert.ok(h.sign)
        assert.equal(h['x-gate-channel-id'], 'gateapinode')
        break
      case 'kucoin':
        assert.ok(h['kc-api-sign'] && h['kc-api-partner-sign'])
        assert.equal(h['kc-api-partner'], 'NODESDK')
        break
      case 'coinbase':
        assert.ok(h.authorization)
        assert.match(d.client_order_id, /^cbnode/)
        break
      case 'hyperliquid': {
        const actions = calls.filter((c) => c.data.action)
        assert.ok(actions.every((c) => c.data.signature))
        assert.equal(
          actions.find((c) => c.data.action.type === 'setReferrer')?.data.action.code,
          'SIEBLY',
        )
        assert.deepEqual(actions.find((c) => c.data.action.type === 'order').data.action.builder, {
          b: '0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2',
          f: 100,
        })
        break
      }
      case 'kraken':
        assert.ok(h['api-sign'])
        assert.equal(d.broker, 'AA56 N84G TOOP ELJQ')
        break
      case 'htx':
        assert.ok(url.searchParams.get('Signature'))
        assert.match(d['client-order-id'], /^AA8568bd0c/)
        break
      case 'binance': {
        const params = { ...d, ...Object.fromEntries(url.searchParams) }
        assert.ok(params.signature)
        assert.match(params.newClientOrderId, /^x-C5MUFJUJ/)
        break
      }
      case 'bybit':
        assert.ok(h['x-bapi-sign'])
        assert.equal(h['x-referer'], 'bybitapinode')
        break
      case 'okx':
        assert.ok(h['ok-access-sign'])
        assert.equal(d.tag, '159881cb7207BCDE')
        break
      case 'bitget':
        assert.ok(h['access-sign'])
        assert.equal(h['x-channel-api-code'], 'hbnni')
        break
    }
    cancelling = true
    const result = await cancelOwned(venue, live)
    assert.deepEqual(
      result.outcomes.map((o) => o.state),
      ['cancelled', 'cancelled'],
    )
    assert.equal(cancelId, 2)
  })
test('preview never submits and explicit live gates cannot be inferred', async (t) => {
  setup(t)
  const { calls } = await server(t, () => null)
  const plan = make()
  assert.equal((await executePlan(plan)).dryRun, true)
  await assert.rejects(executePlan(plan, { live: true }), /confirm/)
  delete process.env.BINANCE_API_SECRET
  await assert.rejects(executePlan(plan, live), /credentials/)
  await assert.rejects(cancelOwned('binance', live), /credentials/)
  assert.equal(calls.length, 0)
})
test('decimal rounding, opposite and negative beta, size and notional checks', async () => {
  const p = planHedge(
    'okx',
    { asset: 'ETH', price: 12.34, rules },
    { asset: 'BTC', price: 20.01, rules },
    'buy',
    1.2,
    20,
  )
  assert.equal(p.legs[0].price, '12.3')
  assert.equal(p.legs[1].price, '20.1')
  assert.equal(p.legs[1].side, 'sell')
  assert.equal(make('okx', 10, -1).legs[1].side, 'buy')
  assert.throws(() => make('okx', 0.5), /minimum/)
  assert.throws(() => make('okx', 101), /cap/)
  p.legs[0].quantity = '9999'
  await assert.rejects(executePlan(p, live), /notional/)
})
test('pending reservations survive a partial fill and an ambiguous second request', async (t) => {
  const journal = setup(t)
  let count = 0
  const { calls } = await server(t, () =>
    ++count === 1 ? { status: 'PARTIALLY_FILLED', orderId: 19 } : null,
  )
  const r = await executePlan(make(), live)
  assert.deepEqual(
    r.outcomes.map((o) => o.state),
    ['partial', 'unknown'],
  )
  await assert.rejects(executePlan(make(), live), /cap/)
  const db = journal()
  assert.equal(db.prepare('select sum(micros) AS total from orders').get().total, 100e6)
  db.close()
  assert.equal(calls.length, 2)
})
test('ambiguous first leg never triggers hedge or retries', async (t) => {
  setup(t)
  const { calls } = await server(t, () => null)
  const r = await executePlan(make(), live)
  assert.deepEqual(
    r.outcomes.map((o) => o.state),
    ['unknown', 'unsent'],
  )
  assert.equal(calls.length, 1)
})
test('atomic caps across concurrent placements, credential and order proof, cancel once', async (t) => {
  const journal = setup(t)
  let i = 0
  const { calls } = await server(t, ({ method }) =>
    method === 'DELETE' ? { status: 'CANCELED', orderId: 1 } : ack('binance', ++i),
  )
  const results = await Promise.allSettled([executePlan(make(), live), executePlan(make(), live)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal((await cancelOwned('binance')).outcomes.length, 2)
  const key = process.env.BINANCE_API_KEY
  process.env.BINANCE_API_KEY = randomBytes(12).toString('hex')
  assert.deepEqual((await cancelOwned('binance', live)).outcomes, [])
  process.env.BINANCE_API_KEY = key
  const db = journal()
  db.exec("UPDATE orders SET id='3' WHERE id='2'")
  db.close()
  assert.deepEqual((await cancelOwned('binance', live)).outcomes, [
    { symbol: 'ETHUSDT', id: '1', state: 'cancelled' },
  ])
  assert.equal((await cancelOwned('binance', live)).outcomes.length, 0)
  assert.equal(calls.length, 3)
  assert.ok(calls[2].url.searchParams.get('signature'))
})
test('filled orders still count against hour and UTC day', async (t) => {
  setup(t)
  let now = Date.UTC(2026, 1, 1, 5),
    id = 0
  t.mock.method(Date, 'now', () => now)
  await server(t, () => ({ status: 'FILLED', orderId: ++id }))
  const run = () => executePlan(make('binance', 100), live)
  await run()
  await assert.rejects(run(), /cap/)
  now += 3600001
  await run()
  now += 3600001
  await assert.rejects(run(), /cap/)
  now = Date.UTC(2026, 1, 2)
  await run()
  assert.equal(id, 6)
})
test('a cancel racing a fill reports filled and leaves an uncertain cancel pending', async (t) => {
  setup(t)
  let count = 0
  await server(t, ({ method }) =>
    method === 'DELETE' ? { orderId: 1, status: 'FILLED' } : ack('binance', ++count),
  )
  await executePlan(make(), live)
  const result = await cancelOwned('binance', live)
  assert.deepEqual(
    result.outcomes.map((o) => o.state),
    ['filled', 'cancel-unknown'],
  )
  assert.deepEqual((await cancelOwned('binance', live)).outcomes, [])
})
