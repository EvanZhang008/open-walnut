/**
 * One command to a Walnut daemon on this machine's loopback, the way a local client asks it
 * (a WebSocket to the port in `<daemon dir>/daemon.port`, `{id, cmd, ...params}`), printed as
 * one JSON line. net-sim uses it to read each machine's network id and to hand each walnut-net
 * its config (`net.identity`, `net.configure`, `net.status`, `net.forward`).
 *
 *   bun rpc.ts <daemon dir> <cmd> [json params] [--timeout ms]
 *   bun rpc.ts --port <port> <cmd> [json params]       a daemon behind a forward port
 *   bun rpc.ts --port <port> ping-loop <n> <gap ms>     n pings on one socket: the link's floor
 */
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const timeoutAt = args.indexOf('--timeout')
const timeoutMs = timeoutAt >= 0 ? Number(args.splice(timeoutAt, 2)[1]) : 30_000

function portOf(): number {
  if (args[0] === '--port') { args.shift(); return Number(args.shift()) }
  const dir = args.shift()
  if (!dir) throw new Error('usage: rpc.ts <daemon dir> <cmd> [json]')
  return Number(fs.readFileSync(path.join(dir, 'daemon.port'), 'utf8').trim())
}

function open(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    const t = setTimeout(() => { try { ws.close() } catch { /* gone */ } reject(new Error(`no WebSocket to ${port} in ${timeoutMs} ms`)) }, timeoutMs)
    ws.onopen = () => { clearTimeout(t); resolve(ws) }
    ws.onerror = () => { clearTimeout(t); reject(new Error(`WebSocket to ${port} failed`)) }
  })
}

let nextId = 1
function ask(ws: WebSocket, cmd: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ws.removeEventListener('message', on); reject(new Error(`${cmd}: no answer in ${timeoutMs} ms`)) }, timeoutMs)
    const on = (ev: MessageEvent) => {
      let m: Record<string, unknown>
      try { m = JSON.parse(String(ev.data)) } catch { return }
      if (m.id !== id) return
      clearTimeout(t)
      ws.removeEventListener('message', on)
      resolve(m)
    }
    ws.addEventListener('message', on)
    ws.send(JSON.stringify({ id, cmd, ...params }))
  })
}

async function main(): Promise<void> {
  const port = portOf()
  const cmd = args.shift()
  if (!cmd) throw new Error('no command')
  const t0 = performance.now()
  const ws = await open(port)
  const openMs = performance.now() - t0
  if (cmd === 'ping-loop') {
    const n = Number(args[0] ?? 10)
    const gap = Number(args[1] ?? 200)
    const ms: number[] = []
    let failed = 0
    for (let i = 0; i < n; i++) {
      const s = performance.now()
      try { await ask(ws, 'ping', {}); ms.push(Math.round(performance.now() - s)) } catch { failed++ }
      await new Promise((r) => setTimeout(r, gap))
    }
    console.log(JSON.stringify({ ok: true, openMs: Math.round(openMs), ms, failed }))
  } else {
    const params = args[0] ? JSON.parse(args[0]) as Record<string, unknown> : {}
    const r = await ask(ws, cmd, params)
    console.log(JSON.stringify(r))
  }
  ws.close()
}

main().then(() => process.exit(0), (err) => { console.log(JSON.stringify({ ok: false, error: String(err instanceof Error ? err.message : err) })); process.exit(1) })
