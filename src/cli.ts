#!/usr/bin/env node
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import {
  cancelOwned,
  disclosure,
  executePlan,
  fetchInstrument,
  fetchMarkets,
  type Interval,
  intervals,
  matrix,
  planHedge,
  scan,
  symbolFor,
  type Venue,
  venues,
} from './index.js'

const help = `multi-exchange-correlation-matrix-cli 0.1.0

  matrix         Rolling estimates for every ordered pair (latest window)
  scan           Rank persistent correlation drops and flips
  watch          Repeat scan --iterations 3 --delay 60 (seconds)
  plan           Preview --venue binance --asset ETH --hedge BTC --side buy --notional 25
                 Add --breakout to require a signal and size with baseline beta
  cancel-owned   Preview cancellations for one --venue and environment credentials

Data: --venues all | binance,kraken  --assets ETH,BTC,SOL  --interval 1m|5m|15m|1h
      --window 24 --decay 0.94 --format table|json|csv|ndjson
Scan: --short 12 --baseline 48 --persistence 2 --min-base 0.6 --drop 0.4 --min-z 0
Live: plan and cancel-owned require --live --confirm and environment credentials.
      ${disclosure}
Venues: ${venues.join(', ')}`
const flag = { type: 'boolean' } as const
const value = { type: 'string' } as const
function parse() {
  try {
    const args = parseArgs({
      tokens: true,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: flag,
        live: flag,
        confirm: flag,
        breakout: flag,
        venue: value,
        venues: value,
        assets: value,
        asset: value,
        hedge: value,
        side: value,
        notional: value,
        interval: value,
        window: value,
        decay: value,
        short: value,
        baseline: value,
        persistence: value,
        'min-base': value,
        drop: value,
        'min-z': value,
        iterations: value,
        delay: value,
        format: value,
      },
    })
    const seen = new Set<string>()
    for (const token of args.tokens)
      if (token.kind === 'option') {
        if (seen.has(token.name)) throw Error()
        seen.add(token.name)
      }
    return args
  } catch {
    throw Error('Invalid arguments. See --help. Credentials are environment-only.')
  }
}
function integer(s: string | undefined, fallback: number, min: number, max: number) {
  const n = Number(s ?? fallback)
  if (!Number.isInteger(n) || n < min || n > max)
    throw Error(`Expected an integer between ${min} and ${max}`)
  return n
}
type Row = Record<string, unknown>
function print(rows: Row[], format: string, header = true) {
  if (format === 'json') {
    console.log(JSON.stringify(rows))
    return
  }
  if (format === 'ndjson') {
    for (const row of rows) console.log(JSON.stringify(row))
    return
  }
  if (format === 'csv') {
    if (!rows.length) return
    const columns = Object.keys(rows[0])
    if (header) console.log(columns.join(','))
    for (const row of rows)
      console.log(columns.map((k) => `"${String(row[k] ?? '').replaceAll('"', '""')}"`).join(','))
    return
  }
  if (!rows.length) console.log('No qualifying pairs.')
  else
    console.table(
      rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([k, v]) => [
            k,
            typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(6)) : v,
          ]),
        ),
      ),
    )
}
function selected(s: string): Venue {
  if (!venues.includes(s as Venue)) throw Error('Invalid venue. See --help.')
  return s as Venue
}
async function run() {
  if (process.argv.slice(2).includes('--live')) console.error(disclosure)
  const { values: v, positionals } = parse()
  const [command] = positionals
  if (v.version) {
    console.log('0.1.0')
    return
  }
  if (v.help || !command) {
    console.log(help)
    return
  }
  if (
    positionals.length !== 1 ||
    !['matrix', 'scan', 'watch', 'plan', 'cancel-owned'].includes(command)
  )
    throw Error('Invalid command. See --help.')
  const order = command === 'plan' || command === 'cancel-owned'
  if (
    command === 'cancel-owned' &&
    Object.keys(v).some((k) => !['venue', 'format', 'live', 'confirm'].includes(k))
  )
    throw Error(
      'cancel-owned targets all verifiable orders at one venue. Asset filters are unsupported.',
    )
  if (!order && (v.asset || v.hedge || v.breakout || v.side || v.notional))
    throw Error('Use --assets for market data. Order options require plan.')
  if ((v.live || v.confirm) && !order) throw Error('Live flags apply only to plan and cancel-owned')
  if (v.live && !v.confirm) throw Error('Live operation requires --confirm')
  const format = v.format ?? (command === 'watch' ? 'ndjson' : 'table')
  if (!['json', 'ndjson', 'csv', 'table'].includes(format)) throw Error('Invalid format')
  const interval = (v.interval ?? '1h') as Interval
  if (!Object.hasOwn(intervals, interval)) throw Error('Unsupported interval')
  const window = integer(v.window, 24, 2, 298)
  const options = {
    short: integer(v.short, 12, 4, 298),
    baseline: integer(v.baseline, 48, 5, 298),
    persistence: integer(v.persistence, 2, 1, 298),
    drop: Number(v.drop ?? 0.4),
    minBase: Number(v['min-base'] ?? 0.6),
    minZ: Number(v['min-z'] ?? 0),
  }
  const signal = command === 'watch' || command === 'scan' || v.breakout
  const size = signal ? options.short + options.baseline + options.persistence : window + 1
  if (signal) scan({}, interval, options)
  if (size > 299) throw Error('Windows require more than 299 candles')
  const limit = Math.max(100, size)
  if (order) {
    if (!v.venue || v.venues || v.assets) throw Error('Specify one --venue for order operations')
    const venue = selected(v.venue)
    const guard = { live: v.live, confirm: v.confirm }
    if (command === 'cancel-owned') {
      const result = await cancelOwned(venue, guard)
      if (!result.dryRun && result.outcomes.some((o) => o.state !== 'cancelled'))
        process.exitCode = 1
      if (format === 'json') console.log(JSON.stringify(result))
      else {
        if (!result.outcomes.length) {
          console.error('No verifiable owned orders.')
          return
        }
        print(
          result.outcomes.map((o) => ({ venue, dryRun: result.dryRun, ...o })),
          format,
        )
      }
      return
    }
    const asset = v.asset?.toUpperCase(),
      hedge = (v.hedge ?? 'BTC').toUpperCase(),
      side = v.side ?? 'buy'
    if (
      !asset ||
      asset === hedge ||
      (side !== 'buy' && side !== 'sell') ||
      (v.live && (!v.side || !v.notional))
    )
      throw Error(
        'Plan needs distinct --asset and --hedge. Specify --side buy|sell and --notional for live use.',
      )
    if (v.notional !== undefined && !/^\d+(\.\d+)?$/.test(v.notional))
      throw Error('Use decimal notional')
    const now = Date.now()
    const [{ series }] = await fetchMarkets([venue], [asset, hedge], interval, limit, now)
    const beta = v.breakout
      ? scan(series, interval, options)[0]?.beta
      : matrix(series, interval, window).find((c) => c.asset === asset && c.against === hedge)?.beta
    if (!beta)
      throw Error(
        v.breakout ? 'No qualifying breakout' : 'No usable beta. Check history, gaps and variance.',
      )
    async function market(name: string) {
      const candle = series[name].at(-1)
      if (
        !candle ||
        candle.time !==
          Math.floor(now / intervals[interval]) * intervals[interval] - intervals[interval]
      )
        throw Error('Missing latest closed candle')
      return {
        asset: name,
        price: candle.close,
        rules: await fetchInstrument(venue, name, candle.close),
      }
    }
    const [a, b] = await Promise.all([market(asset), market(hedge)])
    const result = await executePlan(
      planHedge(venue, a, b, side, beta, Number(v.notional ?? 25)),
      guard,
    )
    if (result.outcomes.some((o) => ['unknown', 'unsent'].includes(o.state))) process.exitCode = 1
    if (format === 'json') console.log(JSON.stringify(result))
    else
      print(
        result.plan.legs.map(({ rules, ...leg }, i) => ({
          venue,
          dryRun: result.dryRun,
          beta,
          ...leg,
          ...rules,
          ...result.checks,
          orderCap: result.caps.order,
          hourCap: result.caps.hour,
          dayCap: result.caps.day,
          pendingCap: result.caps.pending,
          state: result.outcomes[i]?.state ?? 'preview',
          id: result.outcomes[i]?.id ?? '',
        })),
        format,
      )
    return
  }
  if (v.venue && v.venues) throw Error('Specify --venue or --venues')
  const list = v.venues ?? v.venue ?? 'all'
  const exchanges = list === 'all' ? venues : [...new Set(list.split(',').map(selected))]
  const assets = [...new Set((v.assets ?? 'ETH,BTC,SOL').toUpperCase().split(','))]
  if (assets.length < 2 || assets.length > 30) throw Error('Choose 2 to 30 unique assets')
  for (const asset of assets) symbolFor('binance', asset)
  const iterations = command === 'watch' ? integer(v.iterations, 3, 1, 1000) : 1
  const delay = integer(v.delay, 60, 1, 86400)
  const history: Row[] = []
  let header = true
  for (let iteration = 1; iteration <= iterations; iteration++) {
    if (iteration > 1) await wait(1000 * delay)
    const markets = await fetchMarkets(exchanges, assets, interval, limit)
    const rows: Row[] = []
    let usable = false
    for (const { venue, series, failed } of markets) {
      if (failed.length) console.error(`${venue} unavailable: ${failed.join(',')}`)
      if (Object.keys(series).length < 2) continue
      usable = true
      const results =
        command === 'matrix'
          ? matrix(series, interval, window, Number(v.decay ?? 0.94))
          : scan(series, interval, options)
      for (const result of results) rows.push({ iteration, venue, ...result })
    }
    if (!usable) process.exitCode = 1
    if (command !== 'matrix') rows.sort((a, b) => Number(b.score) - Number(a.score))
    if (format === 'json') history.push(...rows)
    else if (command === 'watch' && format === 'ndjson')
      console.log(JSON.stringify({ iteration, events: rows }))
    else {
      print(rows, format, header)
      if (rows.length) header = false
    }
  }
  if (format === 'json') print(history, format)
}
run().catch((error) => {
  console.error(
    error instanceof Error && !('code' in error)
      ? error.message
      : 'Operation failed. Check journal access and arguments.',
  )
  process.exitCode = 1
})
