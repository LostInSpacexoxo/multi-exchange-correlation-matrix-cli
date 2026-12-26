if (process.env.RUN_LIVE_TESTS !== '1') {
  console.error('Set RUN_LIVE_TESTS=1 to enable public network checks.')
  process.exitCode = 1
} else {
  const { venues, fetchCandles } = await import('../dist/index.js')
  await Promise.all(
    venues.map(async (venue) => {
      try {
        const rows = await fetchCandles(venue, 'BTC', '1h', 5)
        if (rows.length < 2) throw Error()
        console.log(`${venue} PASS (${rows.length} closed candles)`)
      } catch {
        console.error(`${venue} FAIL (public BTC candles)`)
        process.exitCode = 1
      }
    }),
  )
}
