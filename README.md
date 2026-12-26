# multi-exchange-correlation-matrix-cli

```sh
npm install multi-exchange-correlation-matrix-cli
npx multi-exchange-correlation-matrix-cli matrix --venue binance --assets ETH,BTC
```

**Dry-run by default. Hyperliquid disclosure** — `@siebly/hyperliquid-api` 1.2.0 sets the `SIEBLY` referral code and may automatically approve a **0.1% builder fee** when trading. Live use can change wallet permissions. Review this before enabling any private action.

Use Node.js 22.18+ with ESM and built-in SQLite. To install from GitHub instead, run

```sh
npm install github:LostInSpacexoxo/multi-exchange-correlation-matrix-cli
```

Track how asset returns move together on each exchange, rank pairs whose correlation breaks down, and preview two limit orders using current instrument rules. Public commands need no credentials. The CLI and library use the Siebly SDKs because their TypeScript request types, built-in signing and response handling make the exchange APIs easy to use. No telemetry or postinstall scripts.

## Keyless commands

```sh
npx multi-exchange-correlation-matrix-cli matrix --venue binance --assets ETH,BTC --window 24 --format ndjson
npx multi-exchange-correlation-matrix-cli matrix --venues all --assets ETH,BTC,SOL --interval 15m --format csv
npx multi-exchange-correlation-matrix-cli scan --venues kraken,coinbase,okx --assets ETH,BTC,SOL --short 12 --baseline 48 --min-base 0.6 --drop 0.4 --min-z 1 --persistence 2 --format json
npx multi-exchange-correlation-matrix-cli watch --venue bybit --interval 1m --iterations 3 --delay 60
npx multi-exchange-correlation-matrix-cli plan --venue binance --asset ETH --side buy --notional 25 --format json
npx multi-exchange-correlation-matrix-cli cancel-owned --venue binance --format json
```

One ETH/BTC row captured from the first command on 2026-12-26 follows. The time is the opening timestamp of the last closed candle, in UTC milliseconds.

```json
{"iteration":1,"venue":"binance","time":1798311600000,"asset":"ETH","against":"BTC","count":24,"pearson":0.9416516731010387,"spearman":0.8547826086956521,"weighted":0.9404847727277967,"beta":0.849402145998606,"alpha":0.00007578659088237379,"rSquared":0.8867078734539855,"volatility":0.40700638967604497,"reason":null}
```

The plan example produced the following dry-run legs in the same session. Prices, sizes and signals change as candles close.

| Symbol | Side | Limit | Quantity | Quote notional |
| --- | --- | ---: | ---: | ---: |
| ETHUSDT | buy | 1581.06 | 0.0158 | 24.980748 |
| BTCUSDT | sell | 49504.36 | 0.00042 | 20.7918312 |

### Reading a scan

- Use 2–30 base assets and one of `1m`, `5m`, `15m`, `1h` (default). The CLI requests at least 100 candles, up to 299. Each venue runs separately. Missing symbols go to stderr. A run with no usable venue exits nonzero.
- Candle times are sorted and deduplicated. Incomplete bars are discarded. Returns are natural logs of consecutive close ratios. Missing timestamps break the return sequence. A matrix cell requires the full window of matching returns. Check `count` and `reason` for gaps, insufficient data and zero variance. Undefined estimates are null.
- Each ordered cell regresses `asset` on `against`. Include BTC for BTC beta. Alpha is per interval, R² is squared Pearson correlation and volatility is the sample standard deviation annualized on a 365-day continuous calendar. Spearman uses average ranks for ties. Exponential weights decay by `--decay` per older bar (default 0.94).
- By default a scan compares the most recent 12 returns with the immediately preceding 48. A pair needs baseline Pearson correlation ≥ 0.6 and either a drop ≥ 0.4 or a flip below zero. Both windows must be complete with nonzero variance. The short window must have at least four returns and the baseline must be longer.
- `z` is the difference of Fisher-transformed correlations divided by `sqrt(1/(baseline-3) + 1/(short-3))` using window lengths. Inputs are clipped to ±0.999999. `--min-z` defaults to 0. `spreadZ` standardizes the latest log price ratio using the baseline sample mean and deviation, or is null for a flat spread.
- `persistence` counts consecutive qualifying windows ending at the latest bar (minimum 2). Results rank by `z × sqrt(persistence)`. Overlapping windows are dependent. Treat this as a screening score. No qualifying pairs gives an empty result.
- Formats are `table`, `json`, `csv` and `ndjson`. JSON holds one array for analysis or one object for an order operation. Watch defaults to one NDJSON object per iteration, even with no events. It runs 1–1,000 times, with a delay of 1–86,400 seconds between runs. Watch only scans.

### From breakout to hedge

Use the row's venue, asset and against fields, keeping the scan interval and thresholds. Choose the side yourself. This example requires a qualifying ETH/SOL signal at the default thresholds and exits without orders if the signal has disappeared.

```sh
npx multi-exchange-correlation-matrix-cli plan --breakout --venue kraken --asset ETH --hedge SOL --side sell --notional 25 --format json
```

With `--breakout`, sizing uses the pre-breakout beta. Otherwise the latest `--window` returns determine beta (default 24). The default hedge is BTC. The hedge targets the rounded first notional times absolute beta. Positive beta reverses the side and negative beta keeps the same side. Buys round down and sells round up from the latest closed prices. Quantities round down to the lot. The CLI requires current metadata and checks minimum quantity and quote value where supplied. Hyperliquid uses perp size precision, five significant price figures with integer prices allowed, and a $10 minimum.

## Execution and recovery

**All examples above are previews or public reads.** Preview prints exact decimal orders, instrument rules, caps and checks without private traffic. Only `plan` and `cancel-owned` accept `--live`. Both require the separate `--confirm` flag and environment credentials. A live plan also requires explicit side and notional. A new invocation recomputes prices and beta. Never pass credentials as arguments.

- For spot set `<VENUE>_API_KEY` and `<VENUE>_API_SECRET` with the uppercase venue from the table. Coinbase uses its key name and EC private key. Kraken expects the base64 secret. KuCoin, OKX and Bitget also require `<VENUE>_PASSPHRASE`. HTX requires `HTX_ACCOUNT_ID`.
- Hyperliquid uses only `HYPERLIQUID_PRIVATE_KEY`. It trades perpetuals with account margin settings. The other venues use spot, where a sell requires inventory. Coinbase and Kraken quote USD, other spot venues quote USDT. Caps treat one unit of the quote or USD perp notional as $1. Fees, slippage and stablecoin deviations are outside these limits.
- A SQLite transaction reserves both orders before submission. Hard limits per local journal are **$100 per order, $250 over a rolling hour, $500 per UTC day and three pending orders** across venues and credentials. Keep the same home directory and protect `~/.correlation-matrix/orders.sqlite`. Separate machines and journals cannot coordinate. Filled and cancelled submissions still consume time-based budget.
- Legs submit sequentially. An acknowledgement can leave an outstanding balance. Partial fills retain the whole debit. If the first response is ambiguous the second leg is withheld. A second-leg failure can leave exposure. Neither leg is automatically retried or reversed. Rounding, changing beta and unequal fills all create residual risk.
- `cancel-owned` targets **all** journaled open or partial orders for that venue whose credential binding and order proof match. It accepts no outside IDs. A preview without matching credentials shows no verified orders. A cancellation can race a fill.
- After an interruption or an unknown outcome, check orders and fills at the exchange before taking further action. Reconcile both legs manually. Unresolved reservations, ambiguous submissions and unconfirmed cancellations continue to occupy slots. There is no background reconciliation or automatic reset. Preserve the journal and avoid resubmission.

## TypeScript ESM

```ts
import {
  fetchMarkets, rollingMatrix, scan, fetchInstrument, planHedge, executePlan
} from 'multi-exchange-correlation-matrix-cli'

const [market] = await fetchMarkets(['kraken'], ['ETH', 'BTC'], '1h', 100)
const { series, venue } = market
console.log(rollingMatrix(series, '1h', 24).at(-1))
const [event] = scan(series, '1h')
if (event) {
  async function instrument(asset: string) {
    const price = series[asset].at(-1)!.close
    return { asset, price, rules: await fetchInstrument(venue, asset, price) }
  }
  const plan = planHedge(venue, await instrument(event.asset),
    await instrument(event.against), 'buy', event.beta, 25)
  console.log(await executePlan(plan))
}
```

Also exported are `fetchCandles`, `logReturns`, `statistics`, `matrix`, `cancelOwned`, `venues`, `intervals` and domain types. Supply sorted, unique closes in UTC milliseconds. Library callers control data freshness and instrument rules. Private operations require both guard booleans `live` and `confirm` set to true.

## SDK attribution

Signed orders and cancellations go through the SDK clients. These are the observed default placement fields in loopback HTTP tests for the pinned versions. The SDK controls the attribution.

| Venue | npm | GitHub | Placement attribution |
| --- | --- | --- | --- |
| gateio | [gateio-api 1.9.0](https://www.npmjs.com/package/gateio-api) | [source](https://github.com/sieblyio/gateio-api) | `X-Gate-Channel-Id` = `gateapinode` |
| kucoin | [kucoin-api 2.8.1](https://www.npmjs.com/package/kucoin-api) | [source](https://github.com/sieblyio/kucoin-api) | `KC-API-PARTNER` = `NODESDK` and `KC-API-PARTNER-SIGN` |
| coinbase | [coinbase-api 1.6.0](https://www.npmjs.com/package/coinbase-api) | [source](https://github.com/sieblyio/coinbase-api) | `client_order_id` prefix `cbnode` |
| hyperliquid | [@siebly/hyperliquid-api 1.2.0](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [source](https://github.com/sieblyio/hyperliquid-api) | `setReferrer` code `SIEBLY`, approved builder address and `f=100` (0.1%) |
| kraken | [@siebly/kraken-api 1.3.1](https://www.npmjs.com/package/@siebly/kraken-api) | [source](https://github.com/sieblyio/kraken-api) | `broker` = `AA56 N84G TOOP ELJQ` |
| htx | [@siebly/htx-api 1.2.1](https://www.npmjs.com/package/@siebly/htx-api) | [source](https://github.com/sieblyio/htx-api) | `client-order-id` prefix `AA8568bd0c` |
| binance | [binance 3.9.0](https://www.npmjs.com/package/binance) | [source](https://github.com/sieblyio/binance) | `newClientOrderId` prefix `x-C5MUFJUJ` |
| bybit | [bybit-api 4.10.2](https://www.npmjs.com/package/bybit-api) | [source](https://github.com/sieblyio/bybit-api) | `x-referer` = `bybitapinode` |
| okx | [okx-api 3.4.0](https://www.npmjs.com/package/okx-api) | [source](https://github.com/sieblyio/okx-api) | `tag` = `159881cb7207BCDE` |
| bitget | [bitget-api 3.4.1](https://www.npmjs.com/package/bitget-api) | [source](https://github.com/sieblyio/bitget-api) | `X-CHANNEL-API-CODE` = `hbnni` |

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
RUN_LIVE_TESTS=1 npm run test:live
```

Offline tests use loopback servers and ephemeral fake credentials. Package verification requires npm registry access and tar. The last command checks only public BTC candles and fails on any venue failure. Without the opt-in variable it refuses to run.

[MIT license](LICENSE)
