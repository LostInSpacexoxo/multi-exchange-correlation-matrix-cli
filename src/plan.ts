import { Decimal as BaseDecimal } from 'decimal.js'
import { symbolFor, type Venue } from './market.js'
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

export const Decimal = BaseDecimal.clone({ precision: 80 })
export interface Instrument {
  tick: string
  lot: string
  minSize: string
  minNotional: string
}
function unit(p: unknown) {
  const n = Number(p)
  if (p == null || !Number.isInteger(n) || n < 0 || n > 18) throw Error()
  return new Decimal(10).pow(-n).toFixed()
}
function rules(tick: unknown, lot: unknown, minSize: unknown, minNotional: unknown): Instrument {
  return {
    tick: String(tick),
    lot: String(lot),
    minSize: String(minSize),
    minNotional: String(minNotional),
  }
}
async function metadata(venue: Venue, symbol: string, price: number) {
  switch (venue) {
    case 'gateio': {
      const r = await new Gate(transport).getSpotCurrencyPair({ currency_pair: symbol })
      return rules(
        unit(r.precision),
        unit(r.amount_precision),
        r.min_base_amount ?? 0,
        r.min_quote_amount,
      )
    }
    case 'kucoin': {
      const { data: r } = await new Kucoin(transport).getSymbol({ symbol })
      return rules(r.priceIncrement, r.baseIncrement, r.baseMinSize, r.minFunds)
    }
    case 'coinbase': {
      const r = await new Coinbase(transport).getPublicProduct({ product_id: symbol })
      return rules(
        r.price_increment || r.quote_increment,
        r.base_increment,
        r.base_min_size,
        r.quote_min_size,
      )
    }
    case 'hyperliquid': {
      const r = (await new Hyper(transport).getPerpMetadata()).universe.find(
        (m) => m.name === symbol,
      )
      if (!r || r.isDelisted) throw Error()
      // Perps allow integer prices or five significant figures, at most 6 - szDecimals decimal places.
      const places = Math.max(0, Math.min(6 - r.szDecimals, 4 - Math.floor(Math.log10(price))))
      return rules(unit(places), unit(r.szDecimals), unit(r.szDecimals), 10)
    }
    case 'kraken': {
      const { result } = await new Kraken(transport).getAssetPairs({ pair: symbol })
      const r = Object.values(result)[0]
      return rules(
        r.tick_size ?? unit(r.pair_decimals),
        unit(r.lot_decimals),
        r.ordermin,
        r.costmin ?? 0,
      )
    }
    case 'htx': {
      const r = (await new Htx(transport).getMarketSymbolsSettings({ symbols: symbol })).data.find(
        (m) => m.symbol === symbol,
      )
      return rules(unit(r?.pp), unit(r?.ap), r?.lominoa ?? 0, r?.minov)
    }
    case 'binance': {
      const filters = (await new Binance(transport).getExchangeInfo({ symbol })).symbols[0].filters
      const lot = filters.find((f) => f.filterType === 'LOT_SIZE')
      const min = filters.find((f) => 'minNotional' in f)
      return rules(
        filters.find((f) => f.filterType === 'PRICE_FILTER')?.tickSize,
        lot?.stepSize,
        lot?.minQty,
        min && 'minNotional' in min ? min.minNotional : undefined,
      )
    }
    case 'bybit': {
      const r = (await new Bybit(transport).getInstrumentsInfo({ category: 'spot', symbol })).result
        .list[0]
      return rules(
        r.priceFilter.tickSize,
        r.lotSizeFilter.basePrecision,
        r.lotSizeFilter.minOrderQty ?? 0,
        r.lotSizeFilter.minOrderAmt,
      )
    }
    case 'okx': {
      const [r] = await new Okx(transport).getInstruments({ instType: 'SPOT', instId: symbol })
      return rules(r.tickSz, r.lotSz, r.minSz, 0)
    }
    case 'bitget': {
      const r = (await new Bitget(transport).getSpotSymbolInfo({ symbol })).data[0]
      return rules(
        unit(r.pricePrecision),
        unit(r.quantityPrecision),
        r.minTradeAmount,
        r.minTradeUSDT,
      )
    }
  }
}
function decimal(value: string | number, zero = false) {
  if (!/^\d{1,20}(\.\d{1,20})?$/.test(String(value))) throw Error('Invalid decimal')
  const d = new Decimal(value)
  if (!zero && d.isZero()) throw Error('Expected positive value')
  return d
}
function validateRules(r: Instrument) {
  decimal(r.tick)
  decimal(r.lot)
  decimal(r.minSize, true)
  decimal(r.minNotional, true)
}
export async function fetchInstrument(
  venue: Venue,
  asset: string,
  price: number,
): Promise<Instrument> {
  const symbol = symbolFor(venue, asset)
  try {
    const r = await metadata(venue, symbol, price)
    validateRules(r)
    return r
  } catch {
    throw Error(`Unavailable instrument rules for ${venue} ${symbol}`)
  }
}
export type Side = 'buy' | 'sell'
export interface Leg {
  asset: string
  symbol: string
  side: Side
  price: string
  quantity: string
  notional: string
  rules: Instrument
}
export interface Plan {
  venue: Venue
  beta: number
  legs: [Leg, Leg]
}
export interface Market {
  asset: string
  price: number
  rules: Instrument
}
export const caps = Object.freeze({ order: 100, hour: 250, day: 500, pending: 3 })
export function validateLeg(venue: Venue, l: Leg) {
  if (symbolFor(venue, l.asset) !== l.symbol || !['buy', 'sell'].includes(l.side))
    throw Error('Invalid order')
  const p = decimal(l.price),
    q = decimal(l.quantity),
    r = l.rules
  validateRules(r)
  if (venue === 'binance' && (!p.eq(Number(l.price)) || !q.eq(Number(l.quantity))))
    throw Error('Unsupported numeric precision')
  if (!p.mod(r.tick).isZero() || !q.mod(r.lot).isZero()) throw Error('Off tick or lot')
  const cost = p.mul(q)
  if (cost.toFixed() !== l.notional || cost.gt(caps.order))
    throw Error('Invalid notional or per-order cap exceeded')
  if (q.lt(r.minSize) || cost.lt(r.minNotional)) throw Error('Below venue minimum')
}
export function planHedge(
  venue: Venue,
  asset: Market,
  hedge: Market,
  side: Side,
  beta: number,
  notional: number,
): Plan {
  if (asset.asset === hedge.asset || !Number.isFinite(beta) || !beta)
    throw Error('Need distinct assets and nonzero beta')
  function leg(m: Market, s: Side, target: BaseDecimal): Leg {
    validateRules(m.rules)
    const p = decimal(new Decimal(m.price).toFixed())
      .div(m.rules.tick)
      .toDecimalPlaces(0, s === 'buy' ? Decimal.ROUND_DOWN : Decimal.ROUND_UP)
      .mul(m.rules.tick)
    if (p.lte(0) || target.gt(caps.order)) throw Error('Price below tick or per-order cap exceeded')
    const q = target.div(p).div(m.rules.lot).floor().mul(m.rules.lot)
    const order = {
      asset: m.asset,
      symbol: symbolFor(venue, m.asset),
      side: s,
      price: p.toFixed(),
      quantity: q.toFixed(),
      notional: p.mul(q).toFixed(),
      rules: m.rules,
    }
    validateLeg(venue, order)
    return order
  }
  const first = leg(asset, side, decimal(notional))
  const second = leg(
    hedge,
    beta < 0 ? side : side === 'buy' ? 'sell' : 'buy',
    new Decimal(first.notional).mul(Math.abs(beta)),
  )
  return { venue, beta, legs: [first, second] }
}
