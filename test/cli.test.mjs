import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import * as library from 'multi-exchange-correlation-matrix-cli'
import { server } from './server.mjs'

async function cli(t) {
  const home = mkdtempSync(join(tmpdir(), 'matrix-cli-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const { calls, origin } = await server(t, ({ url }) => {
    if (url.pathname.endsWith('exchangeInfo'))
      return {
        symbols: [
          {
            filters: [
              { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
              { filterType: 'PRICE_FILTER', tickSize: '0.01' },
              { filterType: 'NOTIONAL', minNotional: '1' },
            ],
          },
        ],
      }
    const eth = url.searchParams.get('symbol') === 'ETHUSDT'
    let price = eth ? 100 : 200
    return Array.from({ length: 100 }, (_, i) => {
      const time = Date.UTC(2026, 1, 1) - (100 - i) * 3600000
      const open = price
      price *= Math.exp(
        (eth && i >= 88 ? -1 : 1) * (0.002 * ((i % 5) - 2)) + (eth ? 0.0002 * Math.sin(i) : 0),
      )
      return [time, open, Math.max(price, open), Math.min(price, open), price, 1]
    })
  })
  const run = (...args) =>
    promisify(execFile)(
      process.execPath,
      ['--import', './test/local-fetch.mjs', 'dist/cli.js', ...args],
      { env: { HOME: home, TEST_PORT: new URL(origin).port } },
    )
  return { run, calls }
}
test('ESM entry and CLI matrix / scan / watch', async (t) => {
  assert.equal(library.venues.length, 10)
  const { run } = await cli(t)
  const data = ['--assets', 'ETH,BTC', '--venue', 'binance']
  const csv = (await run('matrix', ...data, '--format', 'csv')).stdout.trim().split('\n')
  assert.equal(csv.length, 5)
  assert.match(csv[0], /pearson,spearman,weighted,beta/)
  const events = JSON.parse((await run('scan', ...data, '--format', 'json')).stdout)
  assert.equal(events[0].flip, true)
  const iterations = (await run('watch', ...data, '--iterations', '2', '--delay', '1')).stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.deepEqual(
    iterations.map((r) => r.iteration),
    [1, 2],
  )
})
test('signal to rounded plan uses only public endpoints', async (t) => {
  const { run, calls } = await cli(t)
  const result = JSON.parse(
    (await run('plan', '--venue', 'binance', '--asset', 'ETH', '--breakout', '--format', 'json'))
      .stdout,
  )
  assert.ok(result.dryRun && result.plan.beta > 0)
  assert.equal(result.plan.legs.length, 2)
  assert.equal(result.plan.legs[1].side, 'sell')
  assert.ok(result.checks.perOrder && result.checks.pending)
  assert.ok(
    calls.every(({ method, url }) => method === 'GET' && /klines|exchangeInfo/.test(url.pathname)),
  )
  const dry = JSON.parse(
    (await run('cancel-owned', '--venue', 'binance', '--format', 'json')).stdout,
  )
  assert.deepEqual(dry, { dryRun: true, outcomes: [] })
})
test('reject secret flags, unconfirmed live and unbounded watch before fetching', async (t) => {
  const { run, calls } = await cli(t)
  await assert.rejects(
    run('plan', '--api-key', 'forbidden-value'),
    (e) => !e.stderr.includes('forbidden-value') && e.code === 1,
  )
  await assert.rejects(
    run('plan', '--live'),
    (e) => /0.1% builder fee/.test(e.stderr) && /confirm/.test(e.stderr),
  )
  await assert.rejects(run('watch', '--iterations', '0'))
  await assert.rejects(
    run('cancel-owned', '--venue', 'kraken', '--asset', 'BTC', '--live', '--confirm'),
  )
  await assert.rejects(run('plan', '--venue', 'kraken', '--venue', 'bybit'))
  assert.equal(calls.length, 0)
})
