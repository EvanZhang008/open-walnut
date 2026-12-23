// A minimal Chrome DevTools Protocol client (no dependency): one browser, sessions per page.
// Runs on bun (built-in WebSocket and fetch).
export async function connect(port) {
  let info
  for (let i = 0; i < 100; i++) {
    try { info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break } catch { await new Promise((r) => setTimeout(r, 200)) }
  }
  if (!info) throw new Error(`no browser answers on port ${port}`)
  const ws = new WebSocket(info.webSocketDebuggerUrl)
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('websocket failed')) })
  let next = 1
  const waiting = new Map()
  const listeners = new Set()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && waiting.has(msg.id)) {
      const { ok, bad } = waiting.get(msg.id)
      waiting.delete(msg.id)
      if (msg.error) bad(new Error(`${msg.error.message} ${msg.error.data ?? ''}`)); else ok(msg.result)
    } else if (msg.method) for (const l of listeners) l(msg)
  }
  const send = (method, params = {}, sessionId) => new Promise((ok, bad) => {
    const id = next++
    waiting.set(id, { ok, bad })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  return {
    version: info.Browser,
    send,
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    /** A new page; answers a handle whose `evaluate` runs an expression (awaited) and returns its value. */
    async page(url) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
      const s = (method, params) => send(method, params, sessionId)
      await s('Page.enable'); await s('Runtime.enable')
      const handle = {
        sessionId, targetId, send: s,
        async goto(u) {
          const loaded = new Promise((ok) => { const off = listeners.add((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') ok() }); void off })
          await s('Page.navigate', { url: u })
          await Promise.race([loaded, new Promise((r) => setTimeout(r, 15000))])
        },
        async evaluate(expression) {
          const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
          return r.result.value
        },
      }
      if (url) await handle.goto(url)
      return handle
    },
    close: async () => { try { await send('Browser.close') } catch { /* gone */ } },
  }
}
