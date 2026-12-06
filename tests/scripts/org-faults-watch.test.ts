/**
 * The org-node faults rehearsal's watch for a new session's row (scripts/leader-switch/machine-ops-faults.ts
 * pauseAtNewSession): with the server that writes the store named, a server that is gone ends the watch at once,
 * saying so and quoting its crash line, instead of a wait to the timeout read as "no new session". A server that
 * still listens never ends it that way. Synthetic files and a loopback port only; no process is signalled.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { FAULT_OPS } from '../../scripts/leader-switch/machine-ops-faults.js'
import Database from '../../src/lib/sqlite.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function world(): { dir: string; db: string; log: string; cancel: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'org-watch-'))
  dirs.push(dir)
  const db = path.join(dir, 'sessions.sqlite')
  const d = new Database(db)
  d.exec('CREATE TABLE sessions (claude_session_id TEXT PRIMARY KEY, task_id TEXT)')
  d.prepare('INSERT INTO sessions (claude_session_id, task_id) VALUES (?, ?)').run('old-sid', 't1')
  d.close()
  const log = path.join(dir, 'server-leader.log')
  fs.writeFileSync(log, '04:20:22 INF [session] session record updated\npanic(main thread): Bus error at address 0x7F7F9C0662FE\noh no: Bun has crashed.\n')
  return { dir, db, log, cancel: path.join(dir, 'cancel') }
}

const listen = () => new Promise<net.Server>((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => resolve(s)) })
const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port
const close = (s: net.Server) => new Promise<void>((r) => s.close(() => r()))

describe.skipIf(process.platform !== 'linux')('the org faults watch for a new session row', () => {
  it('ends once the server that writes the store is gone, naming its crash line, long before its timeout', async () => {
    const w = world()
    const server = await listen()
    const port = portOf(server)
    const t0 = Date.now()
    const watch = FAULT_OPS.pauseAtNewSession({ db: w.db, taskId: 't1', known: ['old-sid'], pid: 999_999, under: w.dir, timeoutMs: 60_000, cancel: w.cancel, server: { port, log: w.log } })
    await new Promise((r) => setTimeout(r, 1_000))
    await close(server)
    const r = await watch
    expect(r.sid).toBeUndefined()
    expect(r.timedOut).toBe(true)
    expect(r.why).toContain(`nothing listens on port ${port}`)
    expect(r.why).toContain('Bus error')
    expect(Date.now() - t0).toBeLessThan(20_000)
  }, 30_000)

  it('waits on while the server listens: no row means its own timeout, as before', async () => {
    const w = world()
    const server = await listen()
    try {
      const r = await FAULT_OPS.pauseAtNewSession({ db: w.db, taskId: 't1', known: ['old-sid'], pid: 999_999, under: w.dir, timeoutMs: 4_500, cancel: w.cancel, server: { port: portOf(server), log: w.log } })
      expect(r.timedOut).toBe(true)
      expect(r.why).toBe(`no new session of t1 in ${w.db} within 4500 ms`)
    } finally { await close(server) }
  }, 30_000)
})
