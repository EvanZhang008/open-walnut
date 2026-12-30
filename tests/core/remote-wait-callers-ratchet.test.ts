/**
 * Ratchet: every way this server waits on another machine's Walnut server reports the wait into the
 * remote-wait meter of the work that waits (src/core/remote-wait.ts meterRemoteWait).
 *
 * The meter is what a bus handler's memory row leaves out of its own growth
 * (observability/bus-handler-memory.ts) and what a slow tick leaves out of its own time. A way to
 * another host that skips it makes that host's slowness the waiting work's again: 2026-12-15
 * 18:30Z, session-request-watch waited 6.1 s on a clouddev transcript read while other work grew
 * the process 377 MB, and its row warned "memory grew while a bus handler ran".
 *
 * The ways: a daemon command (DaemonConnection.send through gatedSend), a stream to the host's
 * server (DaemonConnection.openStream) and each HTTP request over one (requestOver), a call frame on
 * a host-dialed door socket (host-door.ts) or on a companion's listener link (companion-listener.ts),
 * and a read joined to another's host read in flight (host-history-inflight.ts, and remote-read-bound.ts
 * boundSharedHostRead for a read on the host's daemon). A new low-level way
 * (a request over a stream, a call frame, a daemon command that skips sendOnce) fails here until it
 * reports into the meter or is listed with why it is no wait of any work.
 *
 * MACHINE SAFETY: reads source files only.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** Every source file under src/, relative to the repo. */
function sources(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(path.relative(ROOT, p))
    }
  }
  walk(path.join(ROOT, 'src'))
  return out
}

/** The text from `head` to the first line closing at its indent (a function or a method). */
function bodyFrom(src: string, head: RegExp): string {
  const m = head.exec(src)
  if (!m) throw new Error(`no ${head}`)
  const indent = /^\s*/.exec(src.slice(src.lastIndexOf('\n', m.index) + 1))![0]
  const rest = src.slice(m.index)
  const end = rest.search(new RegExp(`\\n${indent}\\}\\n`))
  return rest.slice(0, end)
}

/** The class method a position of daemon-connection.ts sits in. */
function enclosingMethod(src: string, at: number): string {
  const head = /^ {2}(?:(?:private|public|protected|static|async|get|set|override) )*([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\(/gm
  let name = '?'
  for (const m of src.matchAll(head)) {
    if (m.index! > at) break
    name = m[1]!
  }
  return name
}

describe('every wait on another machine\'s Walnut server reports into the remote-wait meter', () => {
  it('each way to another host waits under meterRemoteWait', () => {
    const conn = read('src/providers/daemon-connection.ts')
    expect(bodyFrom(conn, /^ {2}private async gatedSend<T>\(/m)).toMatch(/await meterRemoteWait\(this\.hostKey, /)
    expect(bodyFrom(conn, /^ {2}async openStream\(to: 'follower'/m)).toMatch(/meterRemoteWait\(this\.hostKey, \(\) => this\.openStreamNow\(/)
    expect(bodyFrom(read('src/core/host-server/request-over.ts'), /^export function requestOver\(/m))
      .toMatch(/return meterRemoteWait\(streamHostOf\(stream\), \(\) => requestOverNow\(/)
    expect(read('src/core/session-channel/host-door.ts')).toMatch(/call: \(method, route, body, timeoutMs\) => meterRemoteWait\(hostKey, /)
    expect(bodyFrom(read('src/core/session-channel/companion-listener.ts'), /^export function callListenedHost\(/m)).toMatch(/return meterRemoteWait\(alias, /)
    expect(read('src/core/sessions/host-history-inflight.ts')).toMatch(/await meterRemoteWait\(host, \(\) => joinRead\(shared, host\)\)/)
    expect(read('src/core/hosts/remote-read-bound.ts')).toMatch(/if \(entry\.started\) return meterRemoteWait\(host, \(\) => entry\.work as Promise<T>\)/)
  })

  it('a stream names its host for the requests over it', () => {
    expect(bodyFrom(read('src/providers/daemon-connection.ts'), /^ {2}async openStream\(to: 'follower'/m)).toMatch(/nameStreamHost\(/)
  })

  it('no other code sends a door call frame', () => {
    const METERED = new Set(['src/core/session-channel/host-door.ts', 'src/core/session-channel/companion-listener.ts'])
    const senders = sources().filter((f) => /\{\s*ch: 'door', op: 'call', id\b/.test(read(f)))
    expect(senders.filter((f) => !METERED.has(f)), 'a new call frame to a host: wrap its wait in meterRemoteWait and list it here').toEqual([])
    expect(senders.sort()).toEqual([...METERED].sort())
  })

  it('every HTTP request over a stream is requestOver, but the listed pipes', () => {
    // Not a wait of any work: each pipes a request someone else made through to its target.
    const PIPES: Record<string, string> = {
      'src/web/v1-forward/stream-forward.ts': 'pipes an app\'s request to the host that serves it, as a route; no work awaits it',
      'src/host-server/proxy.ts': 'a host server\'s proxy into its own local server, as a route',
      'src/pods/substrate-actor.ts': 'the pod controller, in the user\'s cluster, hands a new pod its invite: not this server',
    }
    const found: string[] = []
    for (const f of sources()) {
      const src = read(f)
      for (const m of src.matchAll(/http\.request\(\{/g)) {
        const ahead = src.slice(m.index!, m.index! + 800)
        const end = ahead.indexOf('as http.RequestOptions')
        const opts = end >= 0 ? ahead.slice(0, end) : ahead.split('\n')[0]!
        if (/createConnection\s*:/.test(opts)) found.push(f)
      }
    }
    const unlisted = [...new Set(found)].filter((f) => f !== 'src/core/host-server/request-over.ts' && !PIPES[f])
    expect(unlisted, 'a request over a stream to a host: use requestOver (it meters the wait), or list it in PIPES with why').toEqual([])
    expect(Object.keys(PIPES).filter((f) => !found.includes(f)), 'listed but gone: drop it from PIPES').toEqual([])
  })

  it('every daemon command that waits for a reply goes through sendOnce, but the link\'s own handshakes', () => {
    const src = read('src/providers/daemon-connection.ts')
    // sendOnce runs under gatedSend's meter; the rest belong to the link's connect, never to a caller's work.
    const HANDSHAKES = new Set(['_sendHandshake', 'announceProbeRole', 'openBulkSocket'])
    const sites = [...src.matchAll(/this\.pendingCommands\.set\(/g)].map((m) => enclosingMethod(src, m.index!))
    expect(sites.filter((m) => m !== 'sendOnce' && !HANDSHAKES.has(m)), 'a command that waits on the host outside send(): report it into meterRemoteWait').toEqual([])
    expect(sites).toContain('sendOnce')
  })
})
