export const intervals = { '1m': 60000, '5m': 300000, '15m': 900000, '1h': 3600000 } as const
export type Interval = keyof typeof intervals
export interface Close {
  time: number
  close: number
}
export type Series = Record<string, readonly Close[]>
export function logReturns(rows: readonly Close[], interval: Interval) {
  const result: { time: number; value: number }[] = []
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1],
      b = rows[i]
    if (
      b.time - a.time === intervals[interval] &&
      a.close > 0 &&
      b.close > 0 &&
      Number.isFinite(a.close + b.close)
    )
      result.push({ time: b.time, value: Math.log(b.close / a.close) })
  }
  return result
}
function ranks(values: number[]) {
  const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b])
  const out: number[] = []
  for (let i = 0, j = 0; i < order.length; i = j) {
    while (j < order.length && values[order[i]] === values[order[j]]) j++
    for (let k = i; k < j; k++) out[order[k]] = (i + j + 1) / 2
  }
  return out
}
// Weighted Welford updates keep variance stable for small returns.
function moments(x: number[], y: number[], decay = 1) {
  let a = 0,
    b = 0,
    xx = 0,
    yy = 0,
    xy = 0,
    w = 0
  for (let i = 0; i < x.length; i++) {
    w = w * decay + 1
    const dx = x[i] - a,
      dy = y[i] - b
    a += dx / w
    b += dy / w
    xx = decay * xx + dx * (x[i] - a)
    yy = decay * yy + dy * (y[i] - b)
    xy = decay * xy + dx * (y[i] - b)
  }
  const r = xx > 0 && yy > 0 ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null
  return { a, b, xx, yy, xy, r }
}
/** Regress x on y. Alpha is per bar. Volatility uses the sample variance. */
export function statistics(x: number[], y: number[], periodsPerYear: number, decay = 0.94) {
  if (
    x.length !== y.length ||
    ![...x, ...y].every(Number.isFinite) ||
    !(decay > 0 && decay <= 1) ||
    !(periodsPerYear > 0)
  )
    throw Error('Invalid statistics input')
  const { a, b, xx, yy, xy, r } = moments(x, y)
  const beta = yy > 0 ? xy / yy : null
  return {
    count: x.length,
    pearson: r,
    spearman: moments(ranks(x), ranks(y)).r,
    weighted: moments(x, y, decay).r,
    beta,
    alpha: beta === null ? null : a - beta * b,
    rSquared: r === null ? null : r * r,
    volatility: x.length > 1 ? Math.sqrt((xx / (x.length - 1)) * periodsPerYear) : null,
    reason: x.length < 2 ? 'insufficient history' : r === null ? 'zero variance' : null,
  }
}
function grid(series: Series, interval: Interval) {
  const step = intervals[interval]
  if (!step) throw Error('Invalid interval')
  const times = new Set<number>()
  const assets = Object.entries(series).map(([name, rows]) => {
    const prices = new Map(rows.map((c) => [c.time, c.close]))
    const returns = new Map(logReturns(rows, interval).map((r) => [r.time, r.value]))
    for (const row of rows) times.add(row.time)
    return { name, prices, returns }
  })
  return { assets, times: [...times].sort((a, b) => a - b), step }
}
type Asset = ReturnType<typeof grid>['assets'][number]
function paired(a: Asset, b: Asset, end: number, size: number, step: number) {
  const x: number[] = [],
    y: number[] = [],
    spread: number[] = []
  for (let i = size - 1; i >= 0; i--) {
    const t = end - i * step
    const u = a.returns.get(t),
      v = b.returns.get(t)
    if (u === undefined || v === undefined) continue
    x.push(u)
    y.push(v)
    spread.push(Math.log(Number(a.prices.get(t)) / Number(b.prices.get(t))))
  }
  return { x, y, spread }
}
function cells(
  { assets, step }: ReturnType<typeof grid>,
  window: number,
  end: number,
  decay: number,
) {
  if (!Number.isInteger(window) || window < 2 || window > 10000) throw Error('Invalid window')
  return assets.flatMap((a) =>
    assets.map((b) => {
      const { x, y } = paired(a, b, end, window, step)
      const stats = statistics(
        x.length === window ? x : [],
        y.length === window ? y : [],
        31536000000 / step,
        decay,
      )
      return { time: end, asset: a.name, against: b.name, ...stats, count: x.length }
    }),
  )
}
export function matrix(series: Series, interval: Interval, window = 24, decay = 0.94) {
  const data = grid(series, interval)
  return cells(data, window, data.times.at(-1) ?? 0, decay)
}
export function rollingMatrix(series: Series, interval: Interval, window = 24, decay = 0.94) {
  const data = grid(series, interval)
  return data.times.slice(window).map((end) => cells(data, window, end, decay))
}

export interface ScanOptions {
  short?: number
  baseline?: number
  persistence?: number
  minBase?: number
  drop?: number
  minZ?: number
}
export function scan(series: Series, interval: Interval, options: ScanOptions = {}) {
  const {
    short = 12,
    baseline = 48,
    persistence = 2,
    minBase = 0.6,
    drop = 0.4,
    minZ = 0,
  } = options
  if (
    ![short, baseline, persistence].every((n) => Number.isInteger(n) && n >= 1 && n <= 10000) ||
    short < 4 ||
    baseline <= short ||
    !(minBase >= 0 && minBase <= 1 && drop > 0 && drop <= 2 && minZ >= 0 && Number.isFinite(minZ))
  )
    throw Error('Invalid scan thresholds or windows')
  const { assets, times, step } = grid(series, interval)
  const time = times.at(-1) ?? 0
  const fisher = (r: number) => Math.atanh(Math.max(-0.999999, Math.min(0.999999, r)))
  function event(a: Asset, b: Asset, end: number) {
    const old = paired(a, b, end - short * step, baseline, step),
      now = paired(a, b, end, short, step)
    if (old.x.length !== baseline || now.x.length !== short) return
    const base = moments(old.x, old.y),
      recent = moments(now.x, now.y).r
    if (base.r === null || recent === null || base.r < minBase) return
    const delta = base.r - recent,
      flip = base.r > 0 && recent < 0
    const z = (fisher(base.r) - fisher(recent)) / Math.sqrt(1 / (baseline - 3) + 1 / (short - 3))
    if ((delta < drop && !flip) || z < minZ) return
    const spread = moments(old.spread, old.spread)
    const spreadZ =
      spread.xx > 1e-24
        ? (now.spread[short - 1] - spread.a) / Math.sqrt(spread.xx / (baseline - 1))
        : null
    return {
      asset: a.name,
      against: b.name,
      time,
      baseline: base.r,
      recent,
      drop: delta,
      flip,
      z,
      spreadZ,
      beta: base.xy / base.yy,
    }
  }
  const events = []
  for (const [i, a] of assets.entries())
    for (const b of assets.slice(i + 1)) {
      const current = event(a, b, time)
      if (!current) continue
      let streak = 1
      while (streak + short + baseline < times.length && event(a, b, time - step * streak)) streak++
      if (streak >= persistence)
        events.push({ ...current, persistence: streak, score: current.z * Math.sqrt(streak) })
    }
  return events.sort((a, b) => b.score - a.score)
}
