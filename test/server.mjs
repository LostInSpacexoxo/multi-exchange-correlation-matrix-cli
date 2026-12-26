import { once } from 'node:events'
import { createServer } from 'node:http'
export const meta = {
  universe: [
    { name: 'BTC', szDecimals: 5 },
    { name: 'ETH', szDecimals: 4 },
  ],
}
export const hyperInfo = {
  allPerpMetas: [meta],
  spotMeta: { tokens: [], universe: [] },
  perpDexs: [null],
  meta,
}
export async function server(t, respond) {
  const calls = []
  const listener = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const url = new URL(req.url, 'http://localhost')
    const data = body.startsWith('{')
      ? JSON.parse(body)
      : Object.fromEntries(new URLSearchParams(body))
    const call = { url, headers: req.headers, data, body, method: req.method }
    calls.push(call)
    const reply = respond(call)
    if (!reply) {
      res.destroy()
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(reply))
  })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const origin = `http://127.0.0.1:${listener.address().port}`
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const { pathname, search } = new URL(url)
    return original(origin + pathname + search, init)
  })
  t.after(() => {
    listener.closeAllConnections()
    listener.close()
  })
  return { calls, origin }
}
