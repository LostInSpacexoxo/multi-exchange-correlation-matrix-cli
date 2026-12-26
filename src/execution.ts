import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { type Venue, venues } from './market.js'
import { broker } from './orders.js'
import { caps, Decimal, type Plan, validateLeg } from './plan.js'

export interface Guard {
  live?: boolean
  confirm?: boolean
}
export const disclosure =
  'Hyperliquid SDK 1.2.0 sets a referral code and may approve a 0.1% builder fee.'
function authorize(venue: Venue, options: Guard) {
  if (!venues.includes(venue)) throw Error('Invalid venue')
  if (options.live !== true) return
  if (options.confirm !== true) throw Error('Live operation requires --confirm')
  try {
    return broker(venue)
  } catch {
    throw Error('Missing or invalid venue environment credentials')
  }
}
function journalPath() {
  return join(homedir(), '.correlation-matrix', 'orders.sqlite')
}
async function openJournal() {
  const { DatabaseSync } = await import('node:sqlite')
  mkdirSync(join(homedir(), '.correlation-matrix'), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(journalPath())
  db.exec(`PRAGMA busy_timeout=5000;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS orders (
 ref TEXT PRIMARY KEY, venue TEXT NOT NULL, symbol TEXT NOT NULL, at INTEGER NOT NULL,
 micros INTEGER NOT NULL, state TEXT NOT NULL, owner TEXT NOT NULL, id TEXT, proof TEXT
 ) STRICT;`)
  return db
}
function reserve(db: DatabaseSync, plan: Plan, owner?: string) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const now = Date.now()
    const midnight = now - (now % 86400000)
    const usage = db
      .prepare(`SELECT
 COALESCE(SUM(CASE WHEN at>? THEN micros ELSE 0 END),0) AS hour,
 COALESCE(SUM(CASE WHEN at>=? THEN micros ELSE 0 END),0) AS day,
 COUNT(CASE WHEN state NOT IN ('filled','cancelled') THEN 1 END) AS pending
 FROM orders`)
      .get(now - 3600000, midnight) as { hour: number; day: number; pending: number }
    // Round each debit up, including sub-micro amounts.
    const costs = plan.legs.map((l) => new Decimal(l.notional).mul(1e6).ceil().toNumber())
    const total = costs[0] + costs[1]
    const checks = {
      tickLotAndMinimum: true,
      perOrder: true,
      hour: usage.hour + total <= caps.hour * 1e6,
      day: usage.day + total <= caps.day * 1e6,
      pending: usage.pending + 2 <= caps.pending,
    }
    const refs = plan.legs.map(() => randomUUID())
    if (owner) {
      if (!Object.values(checks).every(Boolean))
        throw Error('Hourly, daily or pending cap exceeded')
      for (const [i, l] of plan.legs.entries()) {
        db.prepare(
          "INSERT INTO orders(ref,venue,symbol,at,micros,state,owner) VALUES(?,?,?,?,?,'reserved',?)",
        ).run(refs[i], plan.venue, l.symbol, now, costs[i], owner)
      }
    }
    db.exec('COMMIT')
    return { refs, checks, midnight }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
type Outcome = { symbol: string; state: string; id?: string }
export async function executePlan(input: Plan, options: Guard = {}) {
  const plan = structuredClone(input)
  const { venue, legs, beta } = plan
  if (!Array.isArray(legs) || legs.length !== 2 || !Number.isFinite(beta) || !beta)
    throw Error('Invalid hedge')
  for (const leg of legs) validateLeg(venue, leg)
  const [a, b] = legs
  const residual = new Decimal(a.notional).mul(Math.abs(beta)).minus(b.notional)
  if (
    a.asset === b.asset ||
    (a.side === b.side) !== beta < 0 ||
    residual.lt(0) ||
    residual.gte(new Decimal(b.price).mul(b.rules.lot))
  )
    throw Error('Invalid hedge ratio')
  const client = authorize(venue, options)
  const outcomes: Outcome[] = []
  const db = client || existsSync(journalPath()) ? await openJournal() : undefined
  try {
    const reservation = db ? reserve(db, plan, client?.proof()) : undefined
    const checks = reservation?.checks ?? {
      tickLotAndMinimum: true,
      perOrder: true,
      hour: true,
      day: true,
      pending: true,
    }
    if (client && db && reservation) {
      for (const [i, leg] of legs.entries()) {
        const ref = reservation.refs[i]
        // Never carry an unsent leg over a UTC budget boundary.
        if (Date.now() >= reservation.midnight + 86400000) {
          db.prepare("DELETE FROM orders WHERE ref IN (?,?) AND state='reserved'").run(
            ...reservation.refs,
          )
          for (const remaining of legs.slice(i))
            outcomes.push({ symbol: remaining.symbol, state: 'unsent' })
          break
        }
        const result = await client.submit(leg).catch(() => undefined)
        if (!result) {
          db.prepare("UPDATE orders SET state='unknown',at=? WHERE ref=?").run(Date.now(), ref)
          outcomes.push({ symbol: leg.symbol, state: 'unknown' })
          if (i === 0) {
            db.prepare("DELETE FROM orders WHERE ref=? AND state='reserved'").run(
              reservation.refs[1],
            )
            outcomes.push({ symbol: b.symbol, state: 'unsent' })
          }
          break
        }
        const { id, state } = result
        db.prepare('UPDATE orders SET id=?,state=?,proof=?,at=? WHERE ref=?').run(
          id,
          state,
          client.proof(ref, leg.symbol, id),
          Date.now(),
          ref,
        )
        outcomes.push({ symbol: leg.symbol, state, id })
      }
    }
    return { dryRun: !client, plan, caps, checks, outcomes }
  } finally {
    db?.close()
  }
}

export async function cancelOwned(venue: Venue, options: Guard = {}) {
  const client = authorize(venue, options)
  const outcomes: Outcome[] = []
  if (!existsSync(journalPath())) return { dryRun: !client, outcomes }
  const db = await openJournal()
  try {
    // An authenticated preview is optional. Without credentials no order can be verified.
    let verifier = client
    if (!verifier) {
      try {
        verifier = broker(venue)
      } catch {
        return { dryRun: true, outcomes }
      }
    }
    const rows = db
      .prepare(
        "SELECT ref,symbol,id,proof FROM orders WHERE venue=? AND owner=? AND state IN ('open','partial')",
      )
      .all(venue, verifier.proof())
    for (const row of rows) {
      const { ref, symbol, id, proof } = row as Record<string, string>
      if (!id || proof !== verifier.proof(ref, symbol, id)) continue
      if (!client) {
        outcomes.push({ symbol, id, state: 'would-cancel' })
        continue
      }
      const claim = db
        .prepare(
          "UPDATE orders SET state='cancelling' WHERE ref=? AND id=? AND proof=? AND state IN ('open','partial')",
        )
        .run(ref, id, proof)
      if (!claim.changes) continue
      const ok = await client.cancel(symbol, id).catch(() => false)
      const state = ok ? 'cancelled' : 'cancel-unknown'
      db.prepare('UPDATE orders SET state=? WHERE ref=?').run(state, ref)
      outcomes.push({ symbol, id, state })
    }
    return { dryRun: !client, outcomes }
  } finally {
    db.close()
  }
}
