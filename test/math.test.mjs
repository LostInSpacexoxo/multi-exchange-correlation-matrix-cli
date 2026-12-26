import assert from 'node:assert/strict'
import { test } from 'node:test'
import { logReturns, matrix, rollingMatrix, scan, statistics } from '../dist/math.js'

const series = (returns) => {
  let close = 100
  return [0, ...returns].map((r, i) => {
    close *= Math.exp(r / 100)
    return { time: i * 60000, close }
  })
}
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-9)
test('regression, rank ties, weighted correlation and degenerate series', () => {
  const s = statistics([3, 5, 5, 9], [1, 2, 2, 4], 1)
  for (const x of [s.pearson, s.spearman, s.weighted, s.rSquared, s.alpha]) near(x, 1)
  near(s.beta, 2)
  near(s.volatility, Math.sqrt(19 / 3))
  assert.equal(statistics([1, 1], [1, 1], 1).beta, null)
  assert.equal(statistics([1], [1], 1).pearson, null)
  assert.ok(statistics([1, 2, 3, 4, 0], [1, 2, 3, 4, 5], 1, 0.5).weighted < 0)
  near(statistics([1, 2, 2, 4], [1, 2, 3, 4], 1).spearman, Math.sqrt(0.9))
})
test('rolling matrix does not bridge or compress gaps', () => {
  const BTC = series([1, 2, 3, 4, 5])
  const ETH = BTC.filter((_, i) => i !== 2)
  assert.equal(logReturns(ETH, '1m').length, 3)
  const m = matrix({ BTC, ETH }, '1m', 4)
  assert.equal(
    m.find((x) => x.asset === 'ETH' && x.against === 'BTC').reason,
    'insufficient history',
  )
  assert.equal(rollingMatrix({ BTC }, '1m', 3).length, 3)
  near(matrix({ BTC, ETH }, '1m', 2)[1].beta, 1)
})
test('rank a persistent flip with spread and Fisher scores', () => {
  const r = [1, -1, 2, -2, 3, -3, 1, -1, 2, -2, 3, -3, 2, -1, 2, -3, 4]
  const BTC = series(r)
  const ETH = series(r.map((x, i) => (i < 12 ? x + 0.1 * (i % 2) : -x)))
  const options = { short: 4, baseline: 10, persistence: 2 }
  const [event] = scan({ ETH, BTC, SOL: BTC }, '1m', options)
  assert.equal(event.flip, true)
  assert.equal(event.persistence, 4)
  assert.ok(event.z > 2 && Number.isFinite(event.spreadZ))
  assert.deepEqual(scan({ BTC, SOL: BTC }, '1m', options), [])
  assert.deepEqual(scan({ BTC, ETH }, '1m', { ...options, persistence: 10 }), [])
})
