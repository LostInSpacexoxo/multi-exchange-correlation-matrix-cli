const original = globalThis.fetch
Date.now = () => Date.UTC(2026, 1, 1, 0, 30)
globalThis.fetch = (url, init) => {
  const { pathname, search } = new URL(url)
  return original(`http://127.0.0.1:${process.env.TEST_PORT}${pathname}${search}`, init)
}
