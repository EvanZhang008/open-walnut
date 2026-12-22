/**
 * A session the host's own server started is its Walnut's, after any restart of the daemon and
 * after the server's spec is gone, on REAL daemon processes (2026-11-23 release
 * rehearsal: a host-judged session's next turn after a restart of the host's service never
 * reached the leader). And what that ownership does NOT open.
 *
 *   leader A (marina) ==trusted WS==>+-- daemon (standalone, on bun)
 *   follower of A     ==follower WS=>+    runs the server A configured, on data dir D
 *   A's companion     <==bridge WS===+
 *
 * The host's server starts its own sessions naming its data dir D as their home (origin.home is
 * its OPEN_WALNUT_HOME), so the spawn journal says D; its follower link says A's leader home.
 *
 *   own      A's follower reads the stream and status of a session started with home D, before and
 *            after a daemon restart (before the fix: "no such file" and not_found after a restart,
 *            and the host's runner swallowed the next turn's result)
 *   durable  the journal line names A beside D, so with the spec removed and the daemon restarted A
 *            still stops it as its own
 *   bridge   A's companion bridge never operates such a session directly (send, attach, status,
 *            resume, prompt answer): the host's server and its leader's channel do
 *   read     ...but it reads its history, before and after a restart: reading is no authority, and
 *            A's leader reads the same file (2026-12-08); a session of another home stays refused
 *   taken    a session the Mac started and the host took over by a resume spawn from D stays fenced
 *            from A's bridge after the daemon restarts (the journal keeps the Mac's first home)
 *   swapped  a session first spawned for Walnut A and later resumed from Walnut B's home is B's to
 *            read, and refused to A's bridge, before and after a daemon restart (the read is judged
 *            by the LATEST spawn's Walnut; the journal's first home would hand it back to A)
 *   replica  a stop asked from D (the host's replica) of a session the Mac started and runs is
 *            refused: the replica stops only what its server spawned last here, by its resume record
 *            or, when that record is gone, by the journal's home
 *   judged   ...unless it says it judges that session (`judged`, stop-provenance.ts): one server acts on
 *            a session, so its stop is taken, the record of the last start gone or not; never for a
 *            session of another Walnut (2026-12-22: 12 live sessions could not be restarted)
 *   kept     a restart keeps the records of the sessions still running, also when a CLI that died while
 *            the daemon was down comes first in the registry and over 300 newer records are there
 *   control  a session of another home stays not_found to A's follower
 *   refused  a spec whose data dir is a Walnut's own home is refused at configure
 *   layouts  D as the leader writes it now (<root>/walnuts/<id>/data) and the shared <root>/data from
 *            before the split, which a Walnut keeps when its .walnut-id mark names it
 *
 * Hygiene: every dir is a temp dir; the daemons, the placeholder server, the fake companion and
 * the mock CLIs are ours and are stopped by pid in afterAll.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HOME_A = '/fixture/marina-home'
const WALNUT_A = 'wmarinahost01'
const OWN = 'aaaaaaaa-1a1a-4a1a-8a1a-1a1a1a1a1a1a'
const OTHER = 'cccccccc-2c2c-4c2c-8c2c-2c2c2c2c2c2c'
const MACS = 'dddddddd-3d3d-4d3d-8d3d-3d3d3d3d3d3d'
const TAKEN = 'eeeeeeee-4e4e-4e4e-8e4e-4e4e4e4e4e4e'
const AGED = 'ffffffff-5f5f-4f5f-8f5f-5f5f5f5f5f5f'
const DIED = '77777777-8c8c-4c8c-8c8c-8c8c8c8c8c8c'
const JUDGED = '88888888-7b7b-4b7b-8b7b-7b7b7b7b7b7b'
const SWAPPED = '99999999-6a6a-4a6a-8a6a-6a6a6a6a6a6a'
const HOME_B = '/fixture/acme-home'
const WALNUT_B = 'wacmehost02'
const BUN: string | undefined = testBun()

/** A Claude CLI stand-in: init, a turn's end, idle, and gone with its stdin. */
const MOCK_CLI = `
const sid = process.argv[2]
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: sid })
out({ type: 'result', subtype: 'success', is_error: false, result: 'ready', session_id: sid })
out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
process.stdin.on('data', () => {})
process.stdin.on('end', () => process.exit(0))
setInterval(() => {}, 1 << 30)
`

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor<T>(fn: () => T, ms: number, label: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting for ' + label)
    await sleep(50)
  }
}
async function until<T>(fn: () => Promise<T>, ms: number, label: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v as NonNullable<T>
    if (Date.now() > end) throw new Error('timed out waiting for ' + label)
    await sleep(100)
  }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const read = (f: string) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }

let base = ''
const pids = new Set<number>()
const sockets: WebSocket[] = []
const servers: WebSocketServer[] = []

function connect(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    sockets.push(ws)
    const t = setTimeout(() => reject(new Error('ws connect timeout')), 5000)
    ws.once('open', () => { clearTimeout(t); resolve(ws) })
    ws.once('error', (e) => { clearTimeout(t); reject(e) })
  })
}

let cmdId = 1
function cmd(ws: WebSocket, body: Record<string, unknown>): Promise<Record<string, any>> {
  const id = cmdId++
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { ws.off('message', on); reject(new Error(`cmd ${body.cmd} timed out`)) }, 15_000)
    const on = (data: WebSocket.Data) => {
      try { const m = JSON.parse(data.toString()); if (m.id === id) { clearTimeout(t); ws.off('message', on); resolve(m) } } catch { /* not json */ }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ id, ...body }))
  })
}

/** A fake companion: the daemon dials it; `link()` is its newest open link that said hello. */
async function companion(): Promise<{ url: string; link: (after?: number) => Promise<WebSocket>; count: () => number }> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  servers.push(wss)
  await new Promise<void>((r) => wss.on('listening', () => r()))
  const hellos: WebSocket[] = []
  wss.on('connection', (ws) => {
    sockets.push(ws as unknown as WebSocket)
    ws.on('message', (d) => {
      try {
        const f = JSON.parse(String(d))
        if (f.ev === 'hello' && !hellos.includes(ws as unknown as WebSocket)) hellos.push(ws as unknown as WebSocket)
        if (f.ev === 'bridge-ping') ws.send(JSON.stringify({ cmd: 'ping', ackSeq: f.seq, id: cmdId++ }))
      } catch { /* not json */ }
    })
  })
  return {
    url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}/bridge`,
    link: (after = 0) => waitFor(() => { const open = hellos.slice(after).filter((w) => w.readyState === WebSocket.OPEN); return open[open.length - 1] }, 15_000, 'the bridge hello'),
    count: () => hellos.length,
  }
}

async function spawnDaemon(dir: string): Promise<{ port: number; pid: number }> {
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true })
  for (const f of ['daemon.port', 'daemon.pid']) fs.rmSync(path.join(dir, f), { force: true })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WALNUT_DAEMON_DIR: dir,
    WALNUT_STREAMS_DIR: path.join(dir, 'streams'),
    WALNUT_SPAWN_JOURNAL: path.join(dir, 'spawn-journal.jsonl'),
    WALNUT_REPLICA_DIR: path.join(dir, 'host-replica'),
    WALNUT_HOME_OVERRIDE: path.join(dir, 'home'),
    // The sessions outlive the daemon, as a host's service restart leaves them.
    WALNUT_DAEMON_KEEP_SESSIONS: '1',
  }
  delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
  const proc = spawn(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], { env, stdio: ['ignore', 'ignore', 'pipe'], cwd: ROOT })
  if (process.env.DEBUG_DAEMON) proc.stderr?.on('data', (b) => process.stderr.write('[daemon] ' + b.toString()))
  const portFile = path.join(dir, 'daemon.port')
  await waitFor(() => fs.existsSync(portFile) && fs.existsSync(path.join(dir, 'daemon.pid')), 60_000, 'the daemon')
  const pid = parseInt(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8').trim(), 10)
  pids.add(pid)
  return { port: parseInt(fs.readFileSync(portFile, 'utf8').trim(), 10), pid }
}

async function restartDaemon(dir: string, d: { pid: number }, between?: () => void): Promise<{ port: number; pid: number }> {
  process.kill(d.pid, 'SIGTERM')
  await waitFor(() => !alive(d.pid), 20_000, 'the daemon to stop')
  between?.()
  return spawnDaemon(dir)
}

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hso-')))
})

afterAll(async () => {
  for (const ws of sockets) { try { ws.terminate() } catch { /* closed */ } }
  for (const s of servers) { try { s.close() } catch { /* closed */ } }
  for (const pid of pids) { if (pid > 1 && alive(pid)) { try { process.kill(pid, 'SIGTERM') } catch { /* gone */ } } }
  await sleep(300)
  for (const pid of pids) { if (pid > 1 && alive(pid)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } } }
  try { fs.rmSync(base, { recursive: true, force: true }) } catch { /* best effort */ }
})

const LAYOUTS = ['split', 'legacy'] as const
for (const [n, layout] of LAYOUTS.entries()) {
  describe.skipIf(!BUN)(`${layout} layout: the host's own server's session stays its Walnut's`, () => {
    it('A reads it across a restart and stops it after its spec is gone; A\'s bridge and the replica stay fenced; another home stays not_found', async () => {
      const dir = path.join(base, `d${layout[0]}`)
      // The layouts a leader writes for its server: <host root>/walnuts/<walnut id>/data, or the
      // shared <host root>/data it kept from before the split (marked with its whole id).
      const root = path.join(base, `${layout}-host`)
      const data = layout === 'split' ? path.join(root, 'walnuts', WALNUT_A, 'data') : path.join(root, 'data')
      if (layout === 'legacy') { fs.mkdirSync(data, { recursive: true }); fs.writeFileSync(path.join(data, '.walnut-id'), WALNUT_A) }
      const cwd = path.join(base, `${layout}-work`)
      fs.mkdirSync(cwd, { recursive: true })
      const mock = path.join(base, 'mock-cli.cjs')
      fs.writeFileSync(mock, MOCK_CLI)
      let d = await spawnDaemon(dir)

      const leader = await connect(d.port)
      expect((await cmd(leader, { cmd: 'leader.configure', home: HOME_A, walnutId: WALNUT_A, backup: true })).ok).toBe(true)
      const cloud = await companion()
      expect((await cmd(leader, { cmd: 'bridge.configure', enabled: true, url: cloud.url, token: 'fixture-only', hostAlias: 'fixture-host', home: HOME_A })).ok).toBe(true)
      // The server A's daemon runs for it, on its own data dir D (OPEN_WALNUT_HOME), hands over its token.
      const tokenFile = path.join(base, `${layout}-token`)
      const spec = {
        v: 1, home: HOME_A, walnutId: WALNUT_A, command: process.execPath,
        args: ['-e', `require('fs').writeFileSync(${JSON.stringify(tokenFile)}, process.env.WALNUT_FOLLOWER_TOKEN + ' ' + process.pid); setInterval(() => {}, 1 << 30)`],
        cwd: base, env: { OPEN_WALNUT_HOME: data }, log: path.join(base, `${layout}-placeholder.log`), port: 41_107 + n,
        settings: { expose: { enabled: false, definition: null, options: {} }, exposeRetry: 0 },
      }
      // A data dir that is a Walnut's own home (here this host's production one) is refused: it would
      // hand that Walnut's sessions to A.
      const own = await cmd(leader, { cmd: 'server.configure', home: HOME_A, spec: { ...spec, env: { OPEN_WALNUT_HOME: path.join(dir, 'home', '.open-walnut') } } })
      expect(own, JSON.stringify(own)).toMatchObject({ ok: false })
      expect(String(own.error)).toMatch(/is a Walnut's own home/)
      expect((await cmd(leader, { cmd: 'server.configure', home: HOME_A, spec })).ok).toBe(true)
      const [token, placeholder] = (await waitFor(() => read(tokenFile), 20_000, 'the token')).split(' ')
      pids.add(Number(placeholder))

      // Started as the host's own server starts its sessions (origin.home is its data dir), the
      // control of another home, and one the Mac started itself (its home).
      const journal = path.join(dir, 'spawn-journal.jsonl')
      const startAs = async (sid: string, home: string) => {
        const started = await cmd(leader, { cmd: 'start', sid, cwd, message: 'init', args: [process.execPath, mock, sid], origin: { home, task: 'mwtask-0001' } })
        expect(started.ok, JSON.stringify(started)).toBe(true)
        await waitFor(() => read(path.join(dir, 'streams', `${sid}.jsonl`)).includes('"state":"idle"'), 30_000, `${sid} idle`)
        // Its id is journaled once the tailer reads its init line, which can lag the stream file.
        await waitFor(() => read(journal).includes(sid), 30_000, `${sid} in the spawn journal`)
        const st = await cmd(leader, { cmd: 'status', sid })
        if (typeof st.pid === 'number') pids.add(st.pid)
        return st
      }
      for (const [sid, home] of [[DIED, data], [OWN, data], [OTHER, '/fixture/acme-data'], [MACS, HOME_A], [TAKEN, HOME_A], [AGED, data], [JUDGED, HOME_A]] as const) await startAs(sid, home)
      // taken: the Mac's session, idle, is stopped and resumed by the host's server from D (a live one is never handed over).
      const first = await cmd(leader, { cmd: 'status', sid: TAKEN })
      expect(await cmd(leader, { cmd: 'stop', sid: TAKEN, reason: 'user', home: HOME_A }), 'the Mac stops its idle session').toMatchObject({ ok: true, stopped: true })
      await waitFor(() => typeof first.pid !== 'number' || !alive(first.pid), 20_000, 'the first CLI of the taken session to end')
      const resumed = await cmd(leader, { cmd: 'start', sid: TAKEN, cwd, message: 'resume', args: [process.execPath, mock, TAKEN], origin: { home: data, task: 'mwtask-0001' } })
      expect(resumed.ok, JSON.stringify(resumed)).toBe(true)
      const taken = await until(async () => { const st = await cmd(leader, { cmd: 'status', sid: TAKEN }); return st.alive && st.pid !== first.pid ? st : null }, 30_000, 'the host\'s resume of the taken session')
      if (typeof taken.pid === 'number') pids.add(taken.pid)
      // swapped: Walnut B's server on this host too, with its own companion link; A's session is
      // stopped and resumed from B's home (a non-strict start may resume any id).
      const leaderB = await connect(d.port)
      expect((await cmd(leaderB, { cmd: 'leader.configure', home: HOME_B, walnutId: WALNUT_B, backup: true })).ok).toBe(true)
      const cloudB = await companion()
      expect((await cmd(leaderB, { cmd: 'bridge.configure', enabled: true, url: cloudB.url, token: 'fixture-only', hostAlias: 'fixture-host', home: HOME_B })).ok).toBe(true)
      await startAs(SWAPPED, HOME_A)
      const firstA = await cmd(leader, { cmd: 'status', sid: SWAPPED })
      expect(await cmd(leader, { cmd: 'stop', sid: SWAPPED, reason: 'user', home: HOME_A })).toMatchObject({ ok: true, stopped: true })
      await waitFor(() => typeof firstA.pid !== 'number' || !alive(firstA.pid), 20_000, 'the first CLI of the swapped session to end')
      const resumedB = await cmd(leaderB, { cmd: 'start', sid: SWAPPED, cwd, message: 'resume', args: [process.execPath, mock, SWAPPED], origin: { home: HOME_B, task: 'mwtask-0002' } })
      expect(resumedB.ok, JSON.stringify(resumedB)).toBe(true)
      const swapped = await until(async () => { const st = await cmd(leader, { cmd: 'status', sid: SWAPPED }); return st.alive && st.pid !== firstA.pid ? st : null }, 30_000, 'B\'s resume of the swapped session')
      if (typeof swapped.pid === 'number') pids.add(swapped.pid)
      /** The swapped session is B's to read and refused to A's link. */
      const swappedReads = async (linkA: WebSocket, linkB: WebSocket, when: string) => {
        const b = await cmd(linkB, { cmd: 'read-history', sid: SWAPPED, tailBytes: 65_536 })
        expect(b, `${when}: B reads the session it resumed ${JSON.stringify({ ok: b.ok, error: b.error, errorKind: b.errorKind })}`).toMatchObject({ ok: true })
        expect(await cmd(linkA, { cmd: 'read-history', sid: SWAPPED }), `${when}: A's link is refused the session B resumed`).toMatchObject({ ok: false, errorKind: 'not_owner' })
      }
      const ownLine = JSON.parse(read(journal).split('\n').find((l) => l.includes(OWN))!)
      expect(ownLine, 'the journal keeps the home as it was asked, and names the Walnut it was for').toMatchObject({ home: data, walnut: HOME_A })
      expect(JSON.parse(read(journal).split('\n').find((l) => l.includes(OTHER))!).walnut).toBeUndefined()

      const reads = async (port: number) => {
        const follower = await connect(port)
        const hi = await cmd(follower, { cmd: 'follower.hello', walnutId: WALNUT_A, home: HOME_A, token })
        expect(hi.ok, JSON.stringify(hi)).toBe(true)
        const out: Record<string, { stat: Record<string, any>; status: Record<string, any> }> = {}
        for (const sid of [OWN, OTHER]) {
          out[sid] = {
            stat: await cmd(follower, { cmd: 'fs.stat', path: path.join(dir, 'streams', `${sid}.jsonl`) }),
            status: await cmd(follower, { cmd: 'status', sid }),
          }
        }
        follower.close()
        return out
      }
      const judge = (r: Awaited<ReturnType<typeof reads>>, when: string) => {
        expect(r[OWN]!.stat, `${when}: its own session's stream`).toMatchObject({ ok: true, exists: true })
        expect(r[OWN]!.stat.size, when).toBeGreaterThan(0)
        expect(r[OWN]!.status, `${when}: its own session's status`).toMatchObject({ ok: true, exists: true })
        expect(r[OTHER]!.stat, `${when}: another home's stream`).toMatchObject({ ok: true, exists: false })
        expect(r[OTHER]!.status, `${when}: another home's status`).toMatchObject({ ok: false, errorKind: 'not_found' })
      }
      judge(await reads(d.port), 'before the restart')
      /** A's companion reads the stream of each session of A's the host's server started or took over. */
      const readsOwn = async (on: WebSocket, when: string) => {
        for (const sid of [OWN, TAKEN, AGED]) {
          const r = await cmd(on, { cmd: 'read-history', sid, tailBytes: 65_536 })
          expect(r, `${when}: read-history of ${sid} answered ${JSON.stringify({ ok: r.ok, error: r.error, errorKind: r.errorKind })}`).toMatchObject({ ok: true })
          expect(typeof r.main === 'string' && r.main.length > 0, `${when}: ${sid}'s stream is read`).toBe(true)
        }
        // The stream it answers is the session's own (a resume's stream opens with Walnut's own line first).
        expect(String((await cmd(on, { cmd: 'read-history', sid: OWN, tailBytes: 65_536 })).main), `${when}: the lines of ${OWN}`).toContain(`"session_id":"${OWN}"`)
      }

      // bridge: A's companion reaches A's own session, and never operates the one the host's server started.
      const link = await cloud.link()
      expect(await cmd(link, { cmd: 'status', sid: MACS }), 'the bridge reaches a session of its Walnut').toMatchObject({ ok: true, exists: true })
      for (const frame of [
        { cmd: 'send', sid: OWN, message: 'from the companion', messageId: 'qm-companion-1' },
        { cmd: 'attach', sid: OWN },
        { cmd: 'status', sid: OWN },
        { cmd: 'bridgeResume', sid: OWN, message: 'from the companion', cwd },
        { cmd: 'session.permission', sid: OWN, requestId: 'r-1', allow: true },
      ]) expect(await cmd(link, frame), String(frame.cmd)).toMatchObject({ ok: false, errorKind: 'not_owner' })
      expect(await cmd(link, { cmd: 'status', sid: TAKEN }), 'the taken session, live').toMatchObject({ ok: false, errorKind: 'not_owner' })
      // read: reading the conversation is no authority, and A's leader reads the same file: A's companion
      // reads a session of A's Walnut whichever server of A started it (2026-12-08: the phone's fresh
      // transcript of a host-run session was refused, and it showed the copy without the turn that ended).
      await readsOwn(link, 'before the restart')
      expect(await cmd(link, { cmd: 'read-history', sid: OTHER }), 'a session of another home stays refused').toMatchObject({ ok: false, errorKind: 'not_owner' })
      const linkB = await cloudB.link()
      await swappedReads(link, linkB, 'before the restart')

      // replica: a stop asked from D of the session the Mac started and runs is refused, and it runs on.
      const refused = await cmd(leader, { cmd: 'stop', sid: MACS, reason: 'user', home: data })
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' })
      expect(await cmd(leader, { cmd: 'status', sid: MACS })).toMatchObject({ ok: true, exists: true, alive: true })

      const died = await cmd(leader, { cmd: 'status', sid: DIED })
      // The host's service restarts: a new daemon on the same dirs, the spec file read again at boot.
      leader.close()
      leaderB.close()
      const hellosBefore = cloud.count()
      const hellosBeforeB = cloudB.count()
      // The aged session's resume record is gone (pruned after its 30 days) while the daemon is down.
      d = await restartDaemon(dir, d, () => {
        const records = path.join(dir, 'resume-records')
        for (const sid of [AGED, JUDGED]) fs.rmSync(path.join(records, `${sid}.json`), { force: true })
        // kept: the running sessions' records are the oldest of over 300, and the first registry entry died meanwhile.
        const old = Date.now() / 1000 - 86_400
        for (const name of fs.readdirSync(records)) if (name.endsWith('.json')) fs.utimesSync(path.join(records, name), old, old)
        for (let i = 0; i < 305; i++) fs.writeFileSync(path.join(records, `filler-${i}.json`), JSON.stringify({ v: 1, sid: `filler-${i}`, args: ['claude'], cwd, at: Date.now() }))
        if (typeof died.pid === 'number') process.kill(died.pid, 'SIGKILL')
      })
      for (const sid of [OWN, OTHER, MACS, TAKEN, SWAPPED]) expect(fs.existsSync(path.join(dir, 'resume-records', `${sid}.json`)), `the record of ${sid}, still running`).toBe(true)
      judge(await reads(d.port), 'after the restart')

      // taken, after the restart: the daemon adopted it with no spawn of its own; the bridge is still refused.
      const back = await connect(d.port)
      expect((await cmd(back, { cmd: 'leader.configure', home: HOME_A, walnutId: WALNUT_A, backup: true })).ok).toBe(true)
      expect((await cmd(back, { cmd: 'bridge.configure', enabled: true, url: cloud.url, token: 'fixture-only', hostAlias: 'fixture-host', home: HOME_A })).ok).toBe(true)
      const link2 = await cloud.link(hellosBefore)
      expect(await cmd(link2, { cmd: 'status', sid: MACS }), 'the bridge still reaches its Walnut\'s session').toMatchObject({ ok: true, exists: true })
      for (const frame of [
        { cmd: 'status', sid: TAKEN },
        { cmd: 'send', sid: TAKEN, message: 'from the companion', messageId: 'qm-companion-2' },
        { cmd: 'attach', sid: TAKEN },
        { cmd: 'session.permission', sid: TAKEN, requestId: 'r-2', allow: true },
      ]) expect(await cmd(link2, frame), `${frame.cmd} on the taken session after the restart`).toMatchObject({ ok: false, errorKind: 'not_owner' })
      await readsOwn(link2, 'after the restart')
      expect(await cmd(link2, { cmd: 'read-history', sid: OTHER }), 'another home, after the restart').toMatchObject({ ok: false, errorKind: 'not_owner' })
      const backB = await connect(d.port)
      expect((await cmd(backB, { cmd: 'leader.configure', home: HOME_B, walnutId: WALNUT_B, backup: true })).ok).toBe(true)
      expect((await cmd(backB, { cmd: 'bridge.configure', enabled: true, url: cloudB.url, token: 'fixture-only', hostAlias: 'fixture-host', home: HOME_B })).ok).toBe(true)
      await swappedReads(link2, await cloudB.link(hellosBeforeB), 'after the restart')
      backB.close()
      // aged: with no resume record and no spawn of this daemon, the replica's stop reads the journal's home.
      const aged = await cmd(back, { cmd: 'stop', sid: AGED, reason: 'user', home: data })
      expect(aged, JSON.stringify(aged)).toMatchObject({ ok: true })
      expect(aged.detail, JSON.stringify(aged)).not.toBe('not_this_server')
      // judged: the Mac started it and no record says who started it last; the server that judges it stops it.
      const judged = await cmd(back, { cmd: 'status', sid: JUDGED })
      expect(await cmd(back, { cmd: 'stop', sid: JUDGED, reason: 'maintenance', initiator: 'human', home: data })).toMatchObject({ stopped: false, reason: 'not_owned', detail: 'not_this_server' })
      expect(await cmd(back, { cmd: 'stop', sid: JUDGED, reason: 'maintenance', initiator: 'human', home: data, judged: true })).toMatchObject({ ok: true, stopped: true })
      await waitFor(() => typeof judged.pid !== 'number' || !alive(judged.pid), 20_000, 'the judged session\'s CLI to end')
      for (const sid of [OTHER, SWAPPED]) {
        expect(await cmd(back, { cmd: 'stop', sid, reason: 'user', initiator: 'human', home: data, judged: true }), `${sid} is another Walnut's, whatever the replica says`).toMatchObject({ ok: true, stopped: false, reason: 'not_owned' })
      }
      // MACS stays the Mac's: the replica is still refused.
      expect(await cmd(back, { cmd: 'stop', sid: MACS, reason: 'user', home: data })).toMatchObject({ stopped: false, reason: 'not_owned', detail: 'not_this_server' })
      // dead: once the Mac's CLI is gone, nothing of the Mac's runs, so the replica's stop before its
      // respawn is answered as done and its resume starts (2026-12-06: refused for good, every retry
      // of a host-run session's wake failed with not_this_server).
      const macs = await cmd(back, { cmd: 'status', sid: MACS })
      expect(typeof macs.pid, JSON.stringify(macs)).toBe('number')
      process.kill(macs.pid, 'SIGKILL')
      await waitFor(() => !alive(macs.pid), 20_000, 'the Mac\'s CLI to end')
      const deadStop = await cmd(back, { cmd: 'stop', sid: MACS, reason: 'maintenance', initiator: 'human', home: data })
      expect(deadStop, JSON.stringify(deadStop)).toMatchObject({ ok: true, stopped: true, noop: true, reason: 'not_running' })
      const respawn = await cmd(back, { cmd: 'start', sid: MACS, cwd, message: 'resume', args: [process.execPath, mock, MACS], origin: { home: data, task: 'mwtask-0001' } })
      expect(respawn.ok, JSON.stringify(respawn)).toBe(true)
      const respawned = await until(async () => { const st = await cmd(back, { cmd: 'status', sid: MACS }); return st.alive && st.pid !== macs.pid ? st : null }, 30_000, 'the replica\'s resume of the Mac\'s dead session')
      if (typeof respawned.pid === 'number') pids.add(respawned.pid)
      // ...and the session is the replica's now: its own stop goes through.
      expect(await cmd(back, { cmd: 'stop', sid: MACS, reason: 'user', home: data })).toMatchObject({ ok: true, stopped: true })
      back.close()

      // durable: the spec removed and the daemon restarted again, A still stops the session as its own.
      const again = await connect(d.port)
      expect((await cmd(again, { cmd: 'leader.configure', home: HOME_A, walnutId: WALNUT_A, backup: true })).ok).toBe(true)
      expect((await cmd(again, { cmd: 'server.configure', home: HOME_A, spec: null })).ok).toBe(true)
      again.close()
      d = await restartDaemon(dir, d)
      const last = await connect(d.port)
      expect((await cmd(last, { cmd: 'leader.configure', home: HOME_A, walnutId: WALNUT_A, backup: true })).ok).toBe(true)
      const other = await cmd(last, { cmd: 'stop', sid: OTHER, reason: 'user', home: HOME_A })
      expect(other, 'another home\'s session is not A\'s to stop').toMatchObject({ ok: true, stopped: false, reason: 'not_owned' })
      const stopped = await cmd(last, { cmd: 'stop', sid: OWN, reason: 'user', home: HOME_A })
      expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true })
      expect(stopped.reason, JSON.stringify(stopped)).not.toBe('not_owned')
    }, 240_000)
  })
}
