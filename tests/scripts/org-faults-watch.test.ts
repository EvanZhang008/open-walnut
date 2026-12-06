/**
 * The org-node faults rehearsal's watch for a new session's row (scripts/leader-switch/machine-ops-faults.ts
 * pauseAtNewSession): with the server that writes the store named, a server that is gone for 3 s in a row ends the
 * watch at once, saying so and quoting the crash line its log wrote since the watch began (never an older one),
 * instead of a wait to the timeout read as "no new session". A server that still listens, or that is back within
 * 3 s, never ends it that way, and a port that cannot be looked at is not known, never gone. Synthetic files and a
 * loopback port only; no process is signalled.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { FAULT_OPS, listensOn } from '../../scripts/leader-switch/machine-ops-faults.js'
import { ledNumberOf, leadsByThisSwitch } from '../../scripts/leader-switch/org-follow-faults.js'
import Database from '../../src/lib/sqlite.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

const OLD_CRASH = 'panic(main thread): Segmentation fault at address 0x1 (an earlier run)'
const NEW_CRASH = 'panic(main thread): Bus error at address 0x7F7F9C0662FE'

function world(): { dir: string; db: string; log: string; cancel: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'org-watch-'))
  dirs.push(dir)
  const db = path.join(dir, 'sessions.sqlite')
  const d = new Database(db)
  d.exec('CREATE TABLE sessions (claude_session_id TEXT PRIMARY KEY, task_id TEXT)')
  d.prepare('INSERT INTO sessions (claude_session_id, task_id) VALUES (?, ?)').run('old-sid', 't1')
  d.close()
  const log = path.join(dir, 'server-leader.log')
  fs.writeFileSync(log, `04:00:00 INF [web] an earlier server run\n${OLD_CRASH}\n`)
  return { dir, db, log, cancel: path.join(dir, 'cancel') }
}

const listen = (port = 0) => new Promise<net.Server>((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(port, '127.0.0.1', () => resolve(s)) })
const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port
const close = (s: net.Server) => new Promise<void>((r) => s.close(() => r()))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(process.platform !== 'linux')('the org faults watch for a new session row', () => {
  it('ends once the server that writes the store is gone, quoting only the crash line written since it began', async () => {
    const w = world()
    const server = await listen()
    const port = portOf(server)
    // The watch's own limit (60 s) outlasts this test (30 s): it can only end here because the server is gone.
    const watch = FAULT_OPS.pauseAtNewSession({ db: w.db, taskId: 't1', known: ['old-sid'], pid: 999_999, under: w.dir, timeoutMs: 60_000, cancel: w.cancel, server: { port, log: w.log } })
    await sleep(1_000)
    fs.appendFileSync(w.log, `04:20:22 INF [session] session record updated\n${NEW_CRASH}\n`)
    await close(server)
    const r = await watch
    expect(r.sid).toBeUndefined()
    expect(r.timedOut).toBe(true)
    expect(r.why).toContain(`nothing listens on port ${port}`)
    expect(r.why).toContain(NEW_CRASH)
    expect(r.why).not.toContain(OLD_CRASH)
  }, 30_000)

  it('quotes a crash line written before the watch began when the log size from before the switch is given', async () => {
    const w = world()
    // The size of the log before the switch; the server then crashes between its lead and the start of the watch.
    const before = fs.statSync(w.log).size
    fs.appendFileSync(w.log, `04:20:22 INF [session] session record updated\n${NEW_CRASH}\n`)
    const gone = await listen()
    const port = portOf(gone)
    await close(gone)
    const common = { db: w.db, taskId: 't1', known: ['old-sid'], pid: 999_999, under: w.dir, timeoutMs: 60_000, cancel: w.cancel }
    const given = await FAULT_OPS.pauseAtNewSession({ ...common, server: { port, log: w.log, logFrom: before } })
    expect(given.timedOut).toBe(true)
    expect(given.why).toContain(NEW_CRASH)
    expect(given.why).not.toContain(OLD_CRASH)
    // Without it the log's size when the watch starts is taken: that crash line is then not quoted.
    const absent = await FAULT_OPS.pauseAtNewSession({ ...common, server: { port, log: w.log } })
    expect(absent.why).not.toContain(NEW_CRASH)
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

  it('waits on when the port is back within 3 s: a short gap starts the count over', async () => {
    const w = world()
    const first = await listen()
    const port = portOf(first)
    const watch = FAULT_OPS.pauseAtNewSession({ db: w.db, taskId: 't1', known: ['old-sid'], pid: 999_999, under: w.dir, timeoutMs: 7_000, cancel: w.cancel, server: { port, log: w.log } })
    await sleep(700)
    await close(first)
    // Gone for about 1 s (well under the 3 s of the rule, so a loaded machine cannot stretch it over), then back for the rest of the watch.
    await sleep(1_000)
    const back = await listen(port)
    try {
      const r = await watch
      expect(r.timedOut).toBe(true)
      expect(r.why).toBe(`no new session of t1 in ${w.db} within 7000 ms`)
    } finally { await close(back) }
  }, 30_000)

  it('keeps waiting for the row when the port cannot be looked at: not known is never gone', async () => {
    const w = world()
    const files = [path.join(w.dir, 'no-tcp'), path.join(w.dir, 'no-tcp6')] as const
    const watch = FAULT_OPS.pauseAtNewSession({ db: w.db, taskId: 't1', known: ['old-sid'], pid: 999_999, under: w.dir, timeoutMs: 60_000, cancel: w.cancel, server: { port: 1, log: w.log, files } })
    // Well past the 3 s a gone server would end the watch in: it is still waiting, and only the cancel ends it.
    const early = await Promise.race([watch.then(() => 'ended'), sleep(4_500).then(() => 'waiting')])
    expect(early).toBe('waiting')
    fs.writeFileSync(w.cancel, '')
    const r = await watch
    expect(r.timedOut).toBe(true)
    expect(r.why).toBe('the watch was ended before a new session appeared')
  }, 30_000)

  it('says a port that cannot be looked at is not known, never that nothing listens on it', async () => {
    const w = world()
    const missing = [path.join(w.dir, 'no-tcp'), path.join(w.dir, 'no-tcp6')] as const
    expect(listensOn(1, missing)).toBeNull()
    const server = await listen()
    try {
      expect(listensOn(portOf(server))).toBe(true)
    } finally { await close(server) }
  })
})

describe('the org faults watch begins once the new leader leads by this switch', () => {
  it('takes a mayAct on a record of its own newer than the old leader\'s, and nothing older', () => {
    // The old leader led with #198 before the switch.
    expect(leadsByThisSwitch({ mayAct: true, record: { number: 200, holder: 'machine-b' } }, 'machine-b', 198)).toBe(true)
    // A server of machine-b from an earlier lead (#150) that still says mayAct: not this switch's lead.
    expect(leadsByThisSwitch({ mayAct: true, record: { number: 150, holder: 'machine-b' } }, 'machine-b', 198)).toBe(false)
    expect(leadsByThisSwitch({ mayAct: true, record: { number: 199, holder: 'machine-a' } }, 'machine-b', 198)).toBe(false)
    expect(leadsByThisSwitch({ mayAct: false, record: { number: 200, holder: 'machine-b' } }, 'machine-b', 198)).toBe(false)
    expect(leadsByThisSwitch(null, 'machine-b', 198)).toBe(false)
  })

  it('judges nothing without the old leader\'s number: no mayAct is taken as this switch\'s lead', () => {
    expect(leadsByThisSwitch({ mayAct: true, record: { number: 3, holder: 'machine-b' } }, 'machine-b', null)).toBe(false)
    expect(leadsByThisSwitch({ mayAct: true, record: { number: 9_999, holder: 'machine-b' } }, 'machine-b', null)).toBe(false)
  })

  it('reads the old leader\'s number again when the status fails or has no permit, and gives null when it never comes', async () => {
    let calls = 0
    const flaky = async () => { calls++; if (calls === 1) throw new Error('ECONNRESET'); return calls === 2 ? null : { mayAct: true, record: { number: 198, holder: 'machine-a' } } }
    expect(await ledNumberOf(flaky, 5, 0)).toBe(198)
    expect(calls).toBe(3)
    let never = 0
    expect(await ledNumberOf(async () => { never++; return { mayAct: true, record: null } }, 5, 0)).toBeNull()
    expect(never).toBe(5)
  })
})
