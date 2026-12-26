import { createHmac, randomUUID } from 'node:crypto'
import type { Venue } from './market.js'
import type { Leg } from './plan.js'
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

type State = 'open' | 'partial' | 'filled'
function accepted(id: unknown, state: State = 'open') {
  if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || !/^[\w-]{1,128}$/.test(String(id)))
    throw Error('Missing order ID')
  return { id: String(id), state }
}
function terminal(state?: string) {
  switch (state?.toLowerCase()) {
    case 'filled':
      return 'filled' as const
    case 'cancelled':
    case 'canceled':
    case 'partial-canceled':
    case 'partiallyfilledcanceled':
      return 'cancelled' as const
    default:
      return 'cancel-unknown' as const
  }
}
function required(name: string) {
  const value = process.env[name]
  if (!value?.trim()) throw Error(`Missing ${name}`)
  return value
}
export function broker(venue: Venue) {
  const prefix = venue.toUpperCase()
  const apiKey = venue === 'hyperliquid' ? '' : required(`${prefix}_API_KEY`)
  const apiSecret = required(
    venue === 'hyperliquid' ? 'HYPERLIQUID_PRIVATE_KEY' : `${prefix}_API_SECRET`,
  )
  const apiPass = ['okx', 'bitget', 'kucoin'].includes(venue)
    ? required(`${prefix}_PASSPHRASE`)
    : ''
  const account = venue === 'htx' ? required('HTX_ACCOUNT_ID') : ''
  const options = { ...transport, apiKey, apiSecret }
  const proof = (...fields: string[]) =>
    createHmac('sha256', apiSecret)
      .update(JSON.stringify([venue, apiKey, apiPass, account, ...fields]))
      .digest('hex')
  const hyper =
    venue === 'hyperliquid' ? new Hyper({ ...transport, privateKey: apiSecret }) : undefined
  async function submit({ symbol, price, quantity, side }: Leg) {
    const buy = side === 'buy'
    switch (venue) {
      case 'gateio': {
        const r = await new Gate(options).submitSpotOrder({
          currency_pair: symbol,
          type: 'limit',
          side,
          amount: quantity,
          price,
          time_in_force: 'gtc',
        })
        if (r.status === 'cancelled') throw Error()
        return accepted(
          r.id,
          r.status === 'closed' && Number(r.left) === 0
            ? 'filled'
            : Number(r.filled_amount) > 0
              ? 'partial'
              : 'open',
        )
      }
      case 'kucoin': {
        const r = await new Kucoin({ ...options, apiPassphrase: apiPass }).submitHFOrder({
          symbol,
          price,
          size: quantity,
          type: 'limit',
          side,
          clientOid: randomUUID(),
        })
        return accepted(r.data.orderId)
      }
      case 'coinbase': {
        const r = await new Coinbase(options).submitOrder({
          product_id: symbol,
          side: buy ? 'BUY' : 'SELL',
          order_configuration: {
            limit_limit_gtc: { base_size: quantity, limit_price: price, post_only: false },
          },
        })
        return accepted(r.success ? r.success_response?.order_id : undefined)
      }
      case 'hyperliquid': {
        const r = await hyper?.submitOrder({
          orders: [
            { a: symbol, b: buy, p: price, r: false, s: quantity, t: { limit: { tif: 'Gtc' } } },
          ],
        })
        if (r?.status !== 'ok') throw Error()
        const s = r.response.data.statuses[0]
        if ('error' in s) throw Error()
        return 'filled' in s ? accepted(s.filled.oid, 'filled') : accepted(s.resting.oid)
      }
      case 'kraken': {
        const r = await new Kraken(options).submitOrder({
          pair: symbol,
          type: side,
          ordertype: 'limit',
          volume: quantity,
          price,
        })
        return accepted(r.result.txid?.[0])
      }
      case 'htx': {
        const r = await new Htx(options).submitOrder({
          'account-id': account,
          symbol,
          type: buy ? 'buy-limit' : 'sell-limit',
          amount: quantity,
          price,
        })
        return accepted(r.status === 'ok' ? r.data : undefined)
      }
      case 'binance': {
        const r = await new Binance({
          ...transport,
          api_key: apiKey,
          api_secret: apiSecret,
        }).submitNewOrder({
          symbol,
          side: buy ? 'BUY' : 'SELL',
          type: 'LIMIT',
          timeInForce: 'GTC',
          quantity: Number(quantity),
          price: Number(price),
          newOrderRespType: 'RESULT',
        })
        if (!['NEW', 'FILLED', 'PARTIALLY_FILLED'].includes(r.status)) throw Error()
        return accepted(
          r.orderId,
          r.status === 'FILLED' ? 'filled' : r.status === 'PARTIALLY_FILLED' ? 'partial' : 'open',
        )
      }
      case 'bybit': {
        const r = await new Bybit({ ...transport, key: apiKey, secret: apiSecret }).submitOrder({
          category: 'spot',
          symbol,
          side: buy ? 'Buy' : 'Sell',
          orderType: 'Limit',
          price,
          qty: quantity,
        })
        return accepted(r.retCode === 0 ? r.result.orderId : undefined)
      }
      case 'okx': {
        const [r] = await new Okx({ ...options, apiPass }).submitOrder({
          instId: symbol,
          tdMode: 'cash',
          side,
          ordType: 'limit',
          px: price,
          sz: quantity,
        })
        return accepted(r.sCode === '0' ? r.ordId : undefined)
      }
      case 'bitget': {
        const r = await new Bitget({ ...options, apiPass }).spotSubmitOrder({
          symbol,
          side,
          orderType: 'limit',
          force: 'gtc',
          price,
          size: quantity,
        })
        return accepted(r.data.orderId)
      }
    }
  }
  async function cancel(symbol: string, id: string) {
    switch (venue) {
      case 'gateio': {
        const r = await new Gate(options).cancelSpotOrder({ currency_pair: symbol, order_id: id })
        return terminal(r.id === id ? r.status : undefined)
      }
      case 'kucoin': {
        const r = await new Kucoin({ ...options, apiPassphrase: apiPass }).cancelHFOrderSync({
          symbol,
          orderId: id,
        })
        return terminal(
          r.data.orderId === id && Number(r.data.remainSize) === 0
            ? Number(r.data.canceledSize) > 0
              ? 'cancelled'
              : Number(r.data.dealSize) > 0
                ? 'filled'
                : undefined
            : undefined,
        )
      }
      case 'coinbase': {
        const client = new Coinbase(options)
        const [r] = (await client.cancelOrders({ order_ids: [id] })).results
        if (!r.success || r.order_id !== id) return terminal()
        const { order } = await client.getOrder({ order_id: id })
        return terminal(order.order_id === id ? order.status : undefined)
      }
      case 'hyperliquid': {
        const r = await hyper?.cancelOrders({ cancels: [{ a: symbol, o: Number(id) }] })
        return terminal(
          r?.status === 'ok' && r.response.data.statuses[0] === 'success' ? 'cancelled' : undefined,
        )
      }
      case 'kraken': {
        const r = await new Kraken(options).cancelOrder({ txid: id })
        return terminal(r.result.count === 1 && !r.result.pending ? 'cancelled' : undefined)
      }
      case 'htx': {
        const client = new Htx(options)
        if ((await client.cancelOrderById({ orderId: id })).data !== id) return terminal()
        const { data } = await client.getOrder({ orderId: id })
        return terminal(String(data.id) === id ? data.state : undefined)
      }
      case 'binance': {
        const r = await new Binance({
          ...transport,
          api_key: apiKey,
          api_secret: apiSecret,
        }).cancelOrder({ symbol, orderId: id })
        return terminal(String(r.orderId) === id ? r.status : undefined)
      }
      case 'bybit': {
        const client = new Bybit({ ...transport, key: apiKey, secret: apiSecret })
        const r = await client.cancelOrder({ category: 'spot', symbol, orderId: id })
        if (r.retCode !== 0 || r.result.orderId !== id) return terminal()
        const s = await client.getActiveOrders({
          category: 'spot',
          symbol,
          orderId: id,
          openOnly: 1,
        })
        return terminal(
          s.retCode === 0 ? s.result.list.find((o) => o.orderId === id)?.orderStatus : undefined,
        )
      }
      case 'okx': {
        const client = new Okx({ ...options, apiPass })
        const [r] = await client.cancelOrder({ instId: symbol, ordId: id })
        if (r.sCode !== '0' || r.ordId !== id) return terminal()
        const [o] = await client.getOrderDetails({ instId: symbol, ordId: id })
        return terminal(o.ordId === id ? o.state : undefined)
      }
      case 'bitget': {
        const client = new Bitget({ ...options, apiPass })
        if ((await client.spotCancelOrder({ symbol, orderId: id })).data.orderId !== id)
          return terminal()
        const { data } = await client.getSpotOrder({ orderId: id })
        return terminal(data.find((o) => o.orderId === id)?.status)
      }
    }
  }
  return { proof, submit, cancel }
}
