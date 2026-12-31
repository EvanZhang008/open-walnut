/**
 * One request path on the companion, with the real servers
 * (docs/plan/walnut-control-plane.md "One request path on the companion").
 *
 *   phone ──HTTP──► companion (real Walnut server, WALNUT_CLOUD_MODE=1)
 *                     │ forward (src/web/v1-forward/proxy.ts) while the Mac answers
 *                     ▼ /bridge ◄── the Mac's own daemon (dials out, machine token)
 *                   primary (real Walnut server) runs the call as a paired client
 *
 * Pinned, in order: while the Mac answers, a call the companion refuses by itself
 * is answered by the Mac; a read the companion could answer from its own files
 * is the Mac's; a write is applied once, on the Mac; the Mac's own rules hold
 * (an op that only this Mac may run is refused, as for any paired client); a
 * route the companion keeps is answered there. The user turns "companion takes
 * over" off: the companion answers itself, and on again: the Mac answers. The Mac
 * sleeps (SIGSTOP of the server and its daemon: the sockets stay open and go
 * silent): the first call waits out its read budget and is answered by the
 * companion, every later one at once. The Mac wakes: the Mac answers again.
 *
 * WP13 (bridge-stream-v1): the forward rides a stream through the Mac's own daemon
 * (no size cap: a 4 MB body there and a 4 MB reply back); with the cap dropped from
 * the daemon's bridge hello (an older daemon) it goes through server.http as before.
 * The web console's task writes (/api/tasks, /api/focus) take the same path: once on
 * the Mac while it answers, never first on the companion; away, a local write kept by
 * field in the companion's journal (stage 3a), which the Mac drains when it wakes.
 *
 * Isolation as in leader-takeover-live-e2e.test.ts: own HOME, TMPDIR, data dir
 * and daemon dir per server under one temp base, an allowlisted environment and,
 * on macOS, walls that allow only loopback connections and writes under the base
 * (tests/helpers/live-isolation.ts); fresh random tokens; a `claude` that refuses
 * to run. Every process is registered with its proof of ownership the moment it
 * exists, and only those are signalled; cleanup is TERM and a proven exit, never
 * KILL, and anything left running fails the run and keeps the base
 * (tests/helpers/live-procs.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import zlib from 'node:zlib'
import { LiveProcs, realProcTable, type Owned } from '../helpers/live-procs.js'
import { liveEnv, liveWallsAvailable } from '../helpers/live-isolation.js'
import { BOOT_HEAD, BOOT_TAIL, blankServer, bootLiveServer, claudeLogOf, finishLive, guardLogOf, liveBase, prepareServer, resumeOnTerm, type LiveServer } from '../helpers/live-run.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
// The companion counts the Mac silent after min(three of its own 15s beats, T).
// T is longer than the read budget (8s), so a call that goes out to a sleeping
// Mac comes back before the Mac counts as silent: the suspect rule is what
// answers the next one at once, as in production (45s).
const T = 20_000
const SILENT_MS = T

// LIVE_VIDEO_DIR=<dir>: the servers serve the built web app (bun run build first), and the
// inbox steps are also done in a real WebKit page on each box, recorded there as video.
const VIDEO_DIR = process.env.LIVE_VIDEO_DIR ?? ''

/** A solid-colour RGB PNG of w x h (CRC-32 by hand: zlib.crc32 is not in every runtime). */
function solidPng(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b: Buffer): number => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(t))
    return Buffer.concat([len, t, sum])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from(rgb)))])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const sha256 = (t: string): string => crypto.createHash('sha256').update(t, 'utf-8').digest('hex')
const newToken = (): string => crypto.randomBytes(16).toString('hex')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k]
  return env
}

let base = ''
let procs: LiveProcs | null = null
let unhookTerm: (() => void) | null = null
// The Mac's server signs in with its own token: what comes with it is a program's (credential-class.ts), never the person's phone.
const tokens = { phone: '', mac: '', local: '' }
const companion: LiveServer = blankServer('companion')
const primary: LiveServer = blankServer('primary')

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(200)
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ''}\n--- companion ---\n${companion.log.slice(-2500)}\n--- primary ---\n${primary.log.slice(-2500)}`)
}

function serverEnv(s: LiveServer, extra: Record<string, string>): NodeJS.ProcessEnv {
  // TMPDIR is the server's own dir, which holds its data dir (see liveEnv).
  return liveEnv({ home: s.home, tmp: path.dirname(s.home), bins: [path.join(s.home, 'bin')], guardLog: guardLogOf(base) }, {
    OPEN_WALNUT_HOME: s.data,
    WALNUT_DAEMON_DIR: s.daemonDir,
    WALNUT_STREAMS_DIR: path.join(s.daemonDir, 'streams'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(s.daemonDir, 'no-legacy'),
    WALNUT_SPAWN_JOURNAL: path.join(s.daemonDir, 'spawn-journal.jsonl'),
    WALNUT_DISABLE_BACKGROUND_AI: '1',
    WALNUT_DISABLE_SEARCH: '1',
    WALNUT_LOCAL_CLAUDE_PROBE: '0',
    WALNUT_LEADER_TAKEOVER_MS: String(T),
    WALNUT_SESSION_HOST: '0',
    WALNUT_TEST_KEEPER_PID: String(process.pid),
    WALNUT_TURN_SNAPSHOTS: '0',
    ...extra,
  })
}

const BOOT = (data: string, cloud: boolean) => `
${BOOT_HEAD}
const c = await import(${JSON.stringify(path.join(REPO_ROOT, 'src/constants.ts'))})
if (c.WALNUT_HOME !== ${JSON.stringify(data)} || c.CLOUD_MODE !== ${cloud}) { process.stderr.write('REFUSING: wrong home ' + c.WALNUT_HOME + '\\n'); process.exit(3) }
const { startServer, stopServer, armGracefulSignalExit } = await import(${JSON.stringify(path.join(REPO_ROOT, 'src/web/server.ts'))})
const server = await startServer({ port: 0, dev: ${JSON.stringify(!VIDEO_DIR)}, bindAddress: '127.0.0.1' })
${cloud ? '' : `const { localDaemon } = await import(${JSON.stringify(path.join(REPO_ROOT, 'src/providers/local-daemon.ts'))})
const dc = await import(${JSON.stringify(path.join(REPO_ROOT, 'src/providers/daemon-connection.ts'))})
const { awaitLocalDaemonLink, failBootLink } = await import(${JSON.stringify(path.join(REPO_ROOT, 'tests/helpers/local-daemon-link.ts'))})
// No hand dial: the boot's own local daemon lane must link the Mac to its daemon with no session.
// A failure ends through stopServer and a non-zero exit; no signal handler is armed yet here.
await awaitLocalDaemonLink({
  wsUrl: localDaemon.wsUrl,
  connected: () => dc.getConnectedDaemonConnection('__local__') !== null,
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
}).catch((err) => failBootLink(err, {
  stop: () => stopServer(),
  write: (line) => process.stderr.write(line + '\\n'),
  exit: (code) => process.exit(code),
}))`}
const addr = server.address()
process.stdout.write('WALNUT_PORT=' + (typeof addr === 'object' && addr ? addr.port : addr) + '\\n')
${BOOT_TAIL}`

async function bootServer(s: LiveServer, name: string, cloud: boolean, env: NodeJS.ProcessEnv): Promise<void> {
  await bootLiveServer(procs!, s, { base, repo: REPO_ROOT, file: path.join(base, `${name}-boot.mts`), script: BOOT(s.data, cloud), env, ownDaemon: !cloud })
}

// A Mac-side file the companion also has a copy of: a user command (core/command-store.ts),
// <data>/commands/<name>.md on each box. Not a copy kind and not journaled; with no git remote
// on the companion here, nothing brings the Mac's file over, so each box answers from its own.
const NOTE = '/api/v1/commands/marina-note'
const noteFile = (s: LiveServer): string => path.join(s.data, 'commands', 'marina-note.md')
const readNote = (s: LiveServer): string => fs.readFileSync(noteFile(s), 'utf8')
// A save writes the content plus a newline (no description, so no frontmatter), and a read
// answers the file as it is: the seeded texts end with one, a written text does not.
const MAC_NOTE = '# Mac note\n- the build is green\n'
const COMPANION_NOTE = '# Companion note\n- an old copy\n'
const seedNote = async (s: LiveServer, text: string): Promise<void> => {
  await fsp.mkdir(path.dirname(noteFile(s)), { recursive: true })
  await fsp.writeFile(noteFile(s), text)
}

async function startCompanion(): Promise<void> {
  await prepareServer(companion, base, 'companion')
  await fsp.mkdir(path.join(base, 'hub'), { recursive: true })
  await fsp.writeFile(path.join(companion.data, 'config.yaml'), 'version: 1\nuser:\n  name: Box\n')
  await seedNote(companion, COMPANION_NOTE)
  const now = new Date().toISOString()
  await fsp.writeFile(path.join(companion.data, 'auth.json'), JSON.stringify({ devices: [
    { name: 'phone', tokenHash: sha256(tokens.phone), createdAt: now },
    { name: 'mac', tokenHash: sha256(tokens.mac), createdAt: now },
    { name: 'bridge-local', tokenHash: sha256(tokens.local), createdAt: now, kind: 'machine' },
  ] }), { mode: 0o600 })
  await bootServer(companion, 'companion', true, serverEnv(companion, {
    WALNUT_CLOUD_MODE: '1', WALNUT_GIT_HUB_DIR: path.join(base, 'hub'), WALNUT_LEADER_TICK_MS: '300',
  }))
}

/** The Mac reaches the companion through this wire, so a test can cut it as a network does. */
const wire = { port: 0, down: false, sockets: new Set<net.Socket>(), server: null as net.Server | null }
async function layWire(): Promise<void> {
  wire.server = net.createServer((near) => {
    if (wire.down) { near.destroy(); return }
    const far = net.connect(companion.port, '127.0.0.1')
    for (const [a, b] of [[near, far], [far, near]] as const) {
      wire.sockets.add(a)
      a.on('error', () => {})
      a.on('close', () => { wire.sockets.delete(a); b.destroy() })
      a.pipe(b)
    }
  })
  await new Promise<void>((r) => wire.server!.listen(0, '127.0.0.1', r))
  wire.port = (wire.server.address() as net.AddressInfo).port
}
function cutWire(ms: number): void {
  wire.down = true
  for (const x of wire.sockets) x.destroy()
  setTimeout(() => { wire.down = false }, ms)
}

async function startPrimary(): Promise<void> {
  await layWire()
  await prepareServer(primary, base, 'primary')
  execFileSync('git', ['init', '-q', primary.data], { env: gitEnv() })
  execFileSync('git', ['-C', primary.data, 'remote', 'add', 'cloud', `http://mac:${tokens.mac}@127.0.0.1:${wire.port}/git/data.git`], { env: gitEnv() })
  await fsp.mkdir(path.join(primary.data, 'sync'), { recursive: true })
  await fsp.writeFile(path.join(primary.data, 'sync', 'bridge-tokens.json'), JSON.stringify({ 'bridge-local': tokens.local }), { mode: 0o600 })
  await fsp.writeFile(path.join(primary.data, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\ndefaults:\n  priority: none\n  platform: local\nprovider:\n  type: claude-code\n')
  await seedNote(primary, MAC_NOTE)
  await bootServer(primary, 'primary', false, serverEnv(primary, { WALNUT_LEADER_HEARTBEAT_MS: '500' }))
}

interface Reply { status: number; by: string | null; json: Record<string, any>; ms: number }

// A call that hangs fails its test instead of holding the run past its deadline.
const CALL_MS = 60_000

/** The phone's call to the companion. */
async function phone(p: string, init: RequestInit = {}): Promise<Reply> {
  const started = Date.now()
  const res = await fetch(`http://127.0.0.1:${companion.port}${p}`, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(CALL_MS),
    headers: { Authorization: `Bearer ${tokens.phone}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
  })
  return { status: res.status, by: res.headers.get('x-walnut-answered-by'), json: await res.json().catch(() => ({})) as Record<string, any>, ms: Date.now() - started }
}

/** A call on the Mac itself (loopback, this machine). */
async function mac(p: string, init: RequestInit = {}): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`http://127.0.0.1:${primary.port}${p}`, {
    ...init, signal: init.signal ?? AbortSignal.timeout(CALL_MS), headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> }
}

const leaderView = async () => (await phone('/api/leader')).json

/** The Mac: the primary server and its own local daemon, as registered. */
function macProcs(): Owned[] {
  if (!primary.server || !primary.daemon) throw new Error('the Mac\'s server and daemon are not registered')
  return [primary.server, primary.daemon]
}
/** The Mac sleeps: SIGSTOP of the server, then its daemon (the sockets stay open and go silent). */
async function sleepMac(): Promise<void> {
  for (const o of macProcs()) expect(await procs!.pause(o), `SIGSTOP ${o.label}: ${procs!.refused.join('; ')}`).toBe(true)
}
/** The Mac wakes: the daemon first, so the server finds it answering. */
async function wakeMac(): Promise<void> {
  for (const o of [...macProcs()].reverse()) expect(await procs!.resume(o), `SIGCONT ${o.label}: ${procs!.refused.join('; ')}`).toBe(true)
}

describe.skipIf(!liveWallsAvailable())('one request path on the companion (real servers, the Mac\'s real daemon)', () => {
  beforeAll(async () => {
    base = await liveBase('wcf-', ['prd', 'cod'])
    procs = new LiveProcs(realProcTable(), base)
    unhookTerm = resumeOnTerm(procs)
    tokens.phone = newToken()
    tokens.mac = newToken()
    tokens.local = newToken()
    await startCompanion()
    await startPrimary()
    expect(primary.server).not.toBeNull()
    expect(primary.daemon).not.toBeNull()
  }, 400_000)

  afterAll(async () => {
    if (!procs) return
    // The web app a video run opens asks each box for the CLI's version (the stub
    // refuses it): that one call is allowed there, any other still fails the run.
    if (VIDEO_DIR) {
      for (const s of [primary, companion]) {
        const calls = await fsp.readFile(claudeLogOf(s), 'utf8').catch(() => null)
        if (calls === null) continue
        const rest = calls.split('\n').filter((l) => l !== '' && l !== '--version')
        if (rest.length === 0) await fsp.rm(claudeLogOf(s), { force: true })
        else await fsp.writeFile(claudeLogOf(s), rest.join('\n') + '\n')
      }
    }
    try { await finishLive(procs, base, [primary, companion]) } finally { unhookTerm?.(); cutWire(0); wire.server?.close() }
  }, 400_000)

  it('the companion hears the Mac, and the Mac lets it stand in', async () => {
    const view = await waitFor(async () => {
      const v = await leaderView()
      return v.primaryHeard === true && v.backupAllowed === true ? v : null
    }, 180_000, 'the companion to hear the Mac\'s heartbeat')
    expect(view).toMatchObject({ role: 'backup', leading: [] })
  }, 200_000)

  it('a call the companion refuses by itself is answered by the Mac', async () => {
    const r = await waitFor(async () => {
      const x = await phone('/api/v1/usage/overview')
      return x.by === 'primary' ? x : null
    }, 30_000, 'a forwarded usage read')
    expect(r.status).toBe(200)
    expect((await mac('/api/v1/usage/overview')).status).toBe(200)
  }, 60_000)

  it('a read the companion could answer from its own files is the Mac\'s', async () => {
    const r = await phone(NOTE)
    expect(r).toMatchObject({ status: 200, by: 'primary' })
    expect(r.json.command.content).toBe(MAC_NOTE)
  })

  it('a write is applied once, on the Mac', async () => {
    const next = '# Mac note\n- written from the phone'
    const r = await phone(NOTE, { method: 'PUT', body: JSON.stringify({ content: next }) })
    expect(r).toMatchObject({ status: 200, by: 'primary' })
    expect(readNote(primary)).toBe(`${next}\n`)
    expect(readNote(companion)).toBe(COMPANION_NOTE)
    expect((await phone(NOTE)).json.command.content).toBe(`${next}\n`)
  })

  // WP13: the Mac's own daemon says bridge-stream-v1 in its bridge hello, so the
  // forward rides a stream through it: no size cap either way.
  it('the forward rides a stream through the Mac\'s daemon: a 4 MB body reaches the Mac, a 4 MB reply comes back', async () => {
    const big = '# Mac note\n- written from the phone\n' + 'x'.repeat(4 * 1024 * 1024)
    const before = (await leaderView()).forward.streamed as number
    const w = await phone(NOTE, { method: 'PUT', body: JSON.stringify({ content: big }) })
    expect(w).toMatchObject({ status: 200, by: 'primary' })
    expect(readNote(primary)).toBe(`${big}\n`)
    const r = await phone(NOTE)
    expect(r).toMatchObject({ status: 200, by: 'primary' })
    expect(r.json.command.content).toBe(`${big}\n`)
    expect((await leaderView()).forward.streamed).toBeGreaterThanOrEqual(before + 2)
    const small = '# Mac note\n- written from the phone'
    expect((await phone(NOTE, { method: 'PUT', body: JSON.stringify({ content: small }) })).status).toBe(200)
    expect(readNote(companion)).toBe(COMPANION_NOTE)
  }, 120_000)

  // A thread action such as Acknowledge must not be refused in the seconds after a short drop of the wire.
  it('the wire to the Mac drops for a second: a press on a thread still goes to the Mac, each time', async () => {
    const press = () => phone('/api/v1/tasks/t-none/threads/th-abcdef123456', { method: 'PATCH', body: JSON.stringify({ ack_answers: [] }) })
    for (let round = 0; round < 3; round++) {
      expect((await press()).by, `round ${round}, the wire up`).toBe('primary')
      cutWire(1_000)
      await waitFor(async () => (await phone('/api/v1/usage/overview')).by !== 'primary', 5_000, 'the companion to see the drop')
      const [a, b, list] = await Promise.all([press(), press(), phone('/api/v1/tasks/t-none/threads?open=1')])
      expect([a.by, b.by, list.by], `round ${round}, after the drop`).toEqual(['primary', 'primary', 'primary'])
      expect((await press()).by).toBe('primary')
    }
  }, 120_000)

  // WP13: the companion's task writes go to the Mac while it answers (one writer); its
  // reads stay on its own copy, and nothing is queued on the companion.
  it('a task write goes to the Mac while it answers (one writer); the read stays on the copy, nothing is queued', async () => {
    const created = await phone('/api/v1/tasks', { method: 'POST', body: JSON.stringify({ title: 'Marina harbour plan', project: 'Acme' }) })
    expect(created).toMatchObject({ status: 201, by: 'primary' })
    const id = created.json.task.id as string
    const patched = await phone(`/api/v1/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ priority: 'important' }) })
    expect(patched).toMatchObject({ status: 200, by: 'primary' })
    expect(patched.json.task).toMatchObject({ id, priority: 'important' })
    const onMac = await waitFor(async () => {
      const list = (await mac('/api/v1/tasks')).json.tasks as Array<Record<string, unknown>> | undefined
      return list?.find((t) => t.id === id && t.priority === 'important') ?? null
    }, 30_000, 'the Mac to list the task the phone wrote')
    expect(onMac.title).toBe('Marina harbour plan')
    expect((await phone('/api/v1/tasks')).by).toBe('companion')
    const queued = (() => { try { return fs.readdirSync(path.join(companion.data, 'cache', 'task-queue')).filter((f) => f.endsWith('.json')) } catch { return [] } })()
    expect(queued).toEqual([])
  }, 60_000)

  // WP13 review: the web console's task writes take the same one-writer path. Before, the
  // companion applied them to its own store first and then sent an op to the Mac.
  const CONSOLE_TITLE = 'Marina console plan'
  let consoleTaskId = ''
  const queuedOps = (): Array<Record<string, any>> => {
    const dir = path.join(companion.data, 'cache', 'task-queue')
    try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) } catch { return [] }
  }
  // Stage 3a: the companion's journal v2 (core/companion-journal.ts), read from its files:
  // the records not acked yet, and the kinds the Mac said it drains.
  const journalRecords = (): Array<Record<string, any>> => {
    const dir = path.join(companion.data, 'cache', 'journal')
    const lines: Array<Record<string, any>> = []
    try {
      for (const f of fs.readdirSync(dir).filter((n) => /^journal-.*\.ndjson$/.test(n))) {
        for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) { try { lines.push(JSON.parse(l)) } catch { /* header, torn tail */ } }
      }
    } catch { return [] }
    const acked = new Set(lines.flatMap((l) => (Array.isArray(l.ack) ? l.ack : [])))
    const superseded = new Set(lines.map((l) => l.supersedes).filter((n) => typeof n === 'number'))
    return lines.filter((l) => typeof l.seq === 'number' && typeof l.kind === 'string' && !acked.has(l.seq) && !superseded.has(l.seq))
  }
  const drainsKnown = (): string[] => { try { return JSON.parse(fs.readFileSync(path.join(companion.data, 'cache', 'journal', 'drains.json'), 'utf8')).kinds ?? [] } catch { return [] } }
  const titled = (list: unknown): string[] => ((list as Array<Record<string, unknown>> | undefined) ?? []).filter((t) => t.title === CONSOLE_TITLE).map((t) => String(t.id))

  it('a console task write goes to the Mac while it answers: applied once there, never first on the companion', async () => {
    const created = await phone('/api/tasks', { method: 'POST', body: JSON.stringify({ title: CONSOLE_TITLE, project: 'Acme', client_request_id: 'c-live-1' }) })
    expect(created).toMatchObject({ status: 201, by: 'primary' })
    consoleTaskId = created.json.task.id as string
    const patched = await phone(`/api/tasks/${encodeURIComponent(consoleTaskId)}`, { method: 'PATCH', body: JSON.stringify({ priority: 'important' }) })
    expect(patched).toMatchObject({ status: 200, by: 'primary' })
    expect(patched.json.task).toMatchObject({ id: consoleTaskId, priority: 'important' })
    const tier = await phone(`/api/focus/tasks/${encodeURIComponent(consoleTaskId)}/tier`, { method: 'PUT', body: JSON.stringify({ tier: 'focus' }) })
    expect(tier).toMatchObject({ status: 200, by: 'primary' })
    // The companion's copy shows the Mac's row (its id, its values) after the round the Mac sends at once.
    await waitFor(async () => {
      const r = await phone(`/api/tasks/${encodeURIComponent(consoleTaskId)}`)
      return r.json.task?.priority === 'important' && r.json.task?.focus_tier === 'focus' ? r : null
    }, 30_000, 'the companion\'s copy to show the console writes')
    // A second copy would come from an op the companion sent after a local write: give it time to land.
    await sleep(2_000)
    expect(titled((await mac('/api/tasks')).json.tasks)).toEqual([consoleTaskId])
    expect(titled((await phone('/api/tasks')).json.tasks)).toEqual([consoleTaskId])
    expect(queuedOps()).toEqual([])
  }, 60_000)

  // A letter can be answered on the phone while the Mac is away. A companion that could only
  // relay would answer 503 and delay the reply, so the reply is kept in the companion's
  // journal (`inbox-reply`) and the Mac drains it once.
  let letterId = ''
  let pictureName = ''
  const REPLY = 'Is the seed list required to water the beds?'
  const REPLY_ID = 'rp-live-away-reply-1'
  const fileHolds = (dir: string, needle: string): boolean => {
    let names: fs.Dirent[]
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch { return false }
    for (const d of names) {
      const full = path.join(dir, d.name)
      if (d.isDirectory()) { if (d.name !== 'journal' && fileHolds(full, needle)) return true; continue }
      if (d.name.endsWith('.json')) { try { if (fs.readFileSync(full, 'utf8').includes(needle)) return true } catch { /* torn */ } }
    }
    return false
  }
  const VIDEO_REPLY = 'Typed on the companion while the Mac sleeps'
  const PICTURE_REPLY = 'This picture, from the phone while the Mac sleeps'
  const PICTURE_ID = 'rp-live-away-picture-1'
  const VIDEO_PICTURE_REPLY = 'With a picture, on the companion while the Mac sleeps'
  const PICTURE = solidPng(240, 140, [0x2e, 0x7d, 0x32])
  const VIDEO_PICTURE = solidPng(240, 140, [0xc6, 0x28, 0x28])
  /** A picture's bytes as a box serves them (GET /api/images/<name>), or null. */
  async function servedPicture(port: number, token: string | null, name: string): Promise<Buffer | null> {
    const res = await fetch(`http://127.0.0.1:${port}/api/images/${encodeURIComponent(name)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(CALL_MS) })
    return res.status === 200 ? Buffer.from(await res.arrayBuffer()) : null
  }
  /** One recorded WebKit page on a box: the letter open in the inbox, then `steps`. */
  async function filmLetter(port: number, token: string | null, clip: string, steps: (reader: import('@playwright/test').Locator) => Promise<void>): Promise<void> {
    const { webkit, expect: see } = await import('@playwright/test')
    const browser = await webkit.launch()
    try {
      const size = { width: 1280, height: 800 }
      const ctx = await browser.newContext({ viewport: size, recordVideo: { dir: path.join(VIDEO_DIR, clip), size } })
      if (token) await ctx.addInitScript((t) => { localStorage.setItem('walnut.deviceToken', t) }, token)
      const page = await ctx.newPage()
      await page.goto(`http://127.0.0.1:${port}/`)
      await see(page.locator('.main-page')).toBeVisible({ timeout: 60_000 })
      await page.getByRole('button', { name: /^Notifications/ }).click()
      const center = page.locator('.notification-panel')
      await center.locator('.nfc-rail-btn').filter({ hasText: 'Inbox' }).click()
      await center.locator('.hib-row').filter({ hasText: 'Shelf labels' }).locator('.hib-subject').click()
      const reader = page.locator('.hib-reader')
      await see(reader.locator('.hib-reader-subject')).toHaveText('Shelf labels: approve two replies', { timeout: 30_000 })
      await steps(reader)
      await page.waitForTimeout(1_500)
      await ctx.close()
    } finally { await browser.close() }
  }

  it('a letter the Mac sent is in the companion\'s copy', async () => {
    const sent = await mac('/api/v1/human-inbox', { method: 'POST', body: JSON.stringify({ subject: 'Shelf labels: approve two replies', type: 'review', markdown: '# Labels\nTwo replies to approve.' }) })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    letterId = sent.json.id as string
    await waitFor(() => fileHolds(companion.data, letterId), 90_000, 'the letter in the companion\'s copy')
  }, 120_000)

  it('the Mac\'s own rules hold: an op only this Mac may run is refused, as for any paired client', async () => {
    const r = await phone('/api/v1/actions/invoke', { method: 'POST', body: JSON.stringify({ tool: 'health_status' }) })
    expect(r).toMatchObject({ status: 403, by: 'primary' })
    expect(r.json.error.code).toBe('local_only')
    const local = await mac('/api/v1/actions/invoke', { method: 'POST', body: JSON.stringify({ tool: 'health_status' }) })
    expect(local.json.error?.code).not.toBe('local_only')
  })

  it('a route the companion keeps is answered there', async () => {
    const r = await phone('/api/v1/status')
    expect(r).toMatchObject({ status: 200, by: 'companion' })
    expect(r.json.mode).toBe('REPLICA')
  })

  it('the user turns "companion takes over" off: the companion answers itself; on again: the Mac answers', async () => {
    const before = (await mac('/api/config')).json.cloud_bridge ?? {}
    expect((await mac('/api/config', { method: 'PUT', body: JSON.stringify({ cloud_bridge: { ...before, backup_leader: false } }) })).status).toBe(200)
    await waitFor(async () => (await leaderView()).backupAllowed === false, 20_000, 'the heartbeat to carry the setting')
    const off = await phone('/api/v1/usage/overview')
    expect(off).toMatchObject({ status: 501, by: 'companion' })
    expect((await mac('/api/config', { method: 'PUT', body: JSON.stringify({ cloud_bridge: { ...before, backup_leader: true } }) })).status).toBe(200)
    await waitFor(async () => (await phone('/api/v1/usage/overview')).by === 'primary', 20_000, 'the Mac to answer again')
  }, 60_000)

  it('the Mac sleeps: the first call waits out its read budget, every later one is answered at once', async () => {
    // Stage 3a: the Mac drained the companion's journal when its bridge connected, so the
    // companion knows the Mac takes task-fields records.
    await waitFor(() => drainsKnown().includes('task-fields'), 30_000, 'the Mac to have drained the companion\'s journal once')
    await sleepMac()
    const stoppedAt = Date.now()
    const first = await phone(NOTE)
    expect(first).toMatchObject({ status: 200, by: 'companion' })
    expect(first.json.command.content).toBe(COMPANION_NOTE)
    const second = await phone(NOTE)
    expect(second).toMatchObject({ status: 200, by: 'companion' })
    // Long after: the Mac is silent, so nothing waits on it.
    await sleep(Math.max(0, stoppedAt + SILENT_MS + 1_000 - Date.now()))
    const later = await phone('/api/v1/usage/overview')
    expect(later).toMatchObject({ status: 501, by: 'companion' })
    // Which path each call took, by the forward's own count: the first went out and got no
    // answer (it waited out the read budget), the second was not sent (the suspect rule), and
    // the later one was not sent either (the Mac counted silent). A second call that went out
    // would be a second 'unanswered'; one answered at once by the wrong rule a second 'suspect'.
    const status = (await leaderView()).forward
    expect(status.answeredHere).toMatchObject({ unanswered: 1, 'primary-suspect': 1 })
    expect((status.answeredHere['primary-silent'] ?? 0) + (status.answeredHere['no-bridge'] ?? 0)).toBeGreaterThanOrEqual(1)
    // WP13 review: away, a console task write runs here at once. Stage 3a: it is kept for
    // the Mac in the companion's journal by field (not the queue), its base the value the
    // companion's copy took from the Mac.
    const edit = await phone(`/api/tasks/${encodeURIComponent(consoleTaskId)}`, { method: 'PATCH', body: JSON.stringify({ title: `${CONSOLE_TITLE}, edited away` }) })
    // Answered here at once: a write that went out to the sleeping Mac waits out the write
    // budget and is told 504 primary_timeout, never a 200 by the companion.
    expect(edit).toMatchObject({ status: 200, by: 'companion' })
    expect((await leaderView()).forward.unanswered).toBe(status.unanswered)
    expect(edit.json.task).toMatchObject({ id: consoleTaskId, title: `${CONSOLE_TITLE}, edited away` })
    const rec = await waitFor(() => journalRecords().find((r) => r.kind === 'task-fields' && r.taskId === consoleTaskId) ?? null, 40_000, 'the console edit in the journal')
    expect(rec.fields?.title).toMatchObject({ base: CONSOLE_TITLE, value: `${CONSOLE_TITLE}, edited away` })
    expect(queuedOps().filter((o) => o.task?.id === consoleTaskId)).toEqual([])
  }, 150_000)

  it('the Mac asleep: a reply to a letter is kept in the companion\'s journal and shown at once', async () => {
    await waitFor(() => drainsKnown().includes('inbox-reply'), 30_000, 'the Mac to drain inbox-reply records')
    const body = JSON.stringify({ text: REPLY, clientId: REPLY_ID })
    const r = await phone(`/api/v1/human-inbox/${encodeURIComponent(letterId)}/human-reply`, { method: 'POST', body })
    expect(r.status, JSON.stringify(r.json)).toBe(202)
    // Kept here at once: a reply sent on to the sleeping Mac would come back 504 primary_timeout.
    expect(r.json).toMatchObject({ queued: true, delivery: { status: 'pending' } })
    expect(r.by).toBe('companion')
    const turns = (l: Record<string, any> | undefined) => (l?.thread ?? []).filter((t: Record<string, any>) => t.clientId === REPLY_ID)
    expect(turns(r.json.letter)).toHaveLength(1)
    // A retry of the same reply (the phone's Retry, a double tap) is the same record.
    const again = await phone(`/api/v1/human-inbox/${encodeURIComponent(letterId)}/human-reply`, { method: 'POST', body })
    expect(again.status).toBe(202)
    expect(journalRecords().filter((x) => x.kind === 'inbox-reply' && x.letterId === letterId)).toHaveLength(1)
    // Every read on the companion shows it while the Mac sleeps.
    const read = await phone(`/api/v1/human-inbox/${encodeURIComponent(letterId)}`)
    expect(read.status).toBe(200)
    expect(turns(read.json.letter)).toHaveLength(1)
    // A reply with a picture, as the phone posts it (inline): kept with its picture, shown at once.
    await waitFor(() => drainsKnown().includes('inbox-reply-pictures'), 30_000, 'the Mac to drain inbox-reply-pictures records')
    const withPicture = JSON.stringify({ text: PICTURE_REPLY, clientId: PICTURE_ID, images: [{ data: PICTURE.toString('base64'), mediaType: 'image/png' }] })
    const p = await phone(`/api/v1/human-inbox/${encodeURIComponent(letterId)}/human-reply`, { method: 'POST', body: withPicture })
    expect(p.status, JSON.stringify(p.json)).toBe(202)
    const [pictureTurn] = (p.json.letter?.thread ?? []).filter((t: Record<string, any>) => t.clientId === PICTURE_ID)
    expect(pictureTurn).toMatchObject({ text: PICTURE_REPLY, delivery: { status: 'pending' } })
    expect(pictureTurn.images).toHaveLength(1)
    // The companion serves the picture itself while the Mac sleeps.
    expect(await servedPicture(companion.port, tokens.phone, pictureTurn.images[0])).not.toBeNull()
    pictureName = pictureTurn.images[0]
    expect((await phone(`/api/v1/human-inbox/${encodeURIComponent(letterId)}/human-reply`, { method: 'POST', body: withPicture })).status).toBe(202)
    expect(journalRecords().filter((x) => x.kind === 'inbox-reply-pictures' && x.letterId === letterId && x.clientId === PICTURE_ID)).toMatchObject([{ images: [pictureName] }])
    if (!VIDEO_DIR) return
    // The same, by hand in the companion's web app: the reply typed and sent, shown at once, no error.
    await filmLetter(companion.port, tokens.phone, '1-companion-mac-asleep', async (reader) => {
      const { expect: see } = await import('@playwright/test')
      // One letter asks the Mac first (6s read budget), then the companion's copy answers.
      await see(reader.locator('.hib-thread')).toContainText(REPLY, { timeout: 30_000 })
      await reader.getByTestId('letter-reply-input').pressSequentially(VIDEO_REPLY, { delay: 40 })
      await reader.getByTestId('letter-reply-send').click()
      await see(reader.locator('.hib-thread')).toContainText(VIDEO_REPLY, { timeout: 20_000 })
      await see(reader.getByTestId('letter-reply-input')).toHaveValue('')
      await see(reader.locator('.hib-error, [role="alert"]')).toHaveCount(0)
      // A picture attached in the composer and sent with words: on the turn at once, no error.
      await reader.locator('.hib-composer').getByTestId('composer-file-input').setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: VIDEO_PICTURE })
      await see(reader.locator('.hib-composer img')).toHaveCount(1, { timeout: 10_000 })
      await reader.getByTestId('letter-reply-input').pressSequentially(VIDEO_PICTURE_REPLY, { delay: 40 })
      await reader.getByTestId('letter-reply-send').click()
      const sent = reader.locator('.hib-turn--human').filter({ hasText: VIDEO_PICTURE_REPLY })
      await see(sent.locator('.hib-turn-images img')).toHaveCount(1, { timeout: 20_000 })
      await see(sent.locator('.hib-turn-images img')).toHaveJSProperty('complete', true)
      expect(await sent.locator('.hib-turn-images img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(240)
      await see(reader.locator('.hib-error, [role="alert"]')).toHaveCount(0)
    })
    expect(journalRecords().filter((x) => x.kind === 'inbox-reply' && x.letterId === letterId && x.text === VIDEO_REPLY)).toHaveLength(1)
    expect(journalRecords().filter((x) => x.kind === 'inbox-reply-pictures' && x.letterId === letterId && x.text === VIDEO_PICTURE_REPLY)).toHaveLength(1)
  }, 240_000)

  it('keeps seven-minute voice and completed text on the companion while the Mac sleeps, then copies both after wake', async () => {
    const id = crypto.randomUUID()
    const audio = Buffer.alloc(13_440_068, 0x32)
    const text = 'Seven-minute voice kept across a disconnect. ' + String.fromCodePoint(0x4f60, 0x597d).repeat(1500)
    const basePath = `/api/v1/stt/recordings/${id}`
    const audioDigest = crypto.createHash('sha256').update(audio).digest('hex')
    await sleepMac()
    try {
      let index = 0
      for (let offset = 0; offset < audio.length; offset += 256 * 1024) {
        const reply = await phone(basePath + '/chunks', { method: 'POST', body: JSON.stringify({ index: index++, audio: audio.subarray(offset, offset + 256 * 1024).toString('base64'), format: 'caf', createdAt: '2026-10-11T07:00:00Z', durationSeconds: 420 }) })
        expect(reply.status).toBe(200)
      }
      const committed = await phone(basePath + '/commit', { method: 'POST', body: JSON.stringify({ chunkCount: index, audioSizeBytes: audio.length, audioSha256: audioDigest, text }) })
      expect(committed.status).toBe(200)
      expect(committed.json).toMatchObject({ id, text, storage: 'companion', primarySaved: false })
      const disk = JSON.parse(await fsp.readFile(path.join(companion.data, 'voice-archive', id, 'metadata.json'), 'utf8'))
      expect(disk.record.text).toBe(text)
      expect((await fsp.readFile(path.join(companion.data, 'voice-archive', id, 'audio'))).equals(audio)).toBe(true)
      const cached = await phone(basePath + '/transcribe', { method: 'POST', body: '{}' })
      expect(cached.json).toMatchObject({ text, recordingId: id })
    } finally {
      // No assertion here: it would hide the failure that brought us here; afterAll resumes anything still paused.
      for (const o of [...macProcs()].reverse()) await procs!.resume(o)
    }
    const synced = await waitFor(async () => {
      const reply = await phone(basePath)
      return reply.status === 200 && reply.json.primarySaved === true ? reply : null
    }, 180_000, 'the voice archive to copy after the Mac wakes')
    expect(synced.json).toMatchObject({ text, storage: 'companion', primarySaved: true })
    const primaryDisk = JSON.parse(await fsp.readFile(path.join(primary.data, 'voice-archive', id, 'metadata.json'), 'utf8'))
    expect(primaryDisk.record.text).toBe(text)
    expect(primaryDisk.record.storage).toBe('primary')
    const copiedAudio = await fsp.readFile(path.join(primary.data, 'voice-archive', id, 'audio'))
    expect(copiedAudio.equals(audio)).toBe(true)
    expect(crypto.createHash('sha256').update(copiedAudio).digest('hex')).toBe(audioDigest)
  }, 300_000)

  it('the Mac back: the reply is on its letter exactly once, and the journal lets it go', async () => {
    await wakeMac()
    const onMac = await waitFor(async () => {
      const l = (await mac(`/api/v1/human-inbox/${encodeURIComponent(letterId)}`)).json.letter as Record<string, any> | undefined
      const mine = (l?.thread ?? []).filter((t: Record<string, any>) => t.clientId === REPLY_ID)
      return mine.length > 0 ? mine : null
    }, 120_000, 'the reply on the Mac\'s letter')
    expect(onMac).toHaveLength(1)
    expect(onMac[0].text).toBe(REPLY)
    await waitFor(() => journalRecords().every((x) => !(x.kind === 'inbox-reply' && x.letterId === letterId)), 60_000, 'the journal to let the reply go')
    // Still once after the drain settled (a redrain or the phone's copy never adds a second).
    await sleep(3_000)
    const l = (await mac(`/api/v1/human-inbox/${encodeURIComponent(letterId)}`)).json.letter as Record<string, any>
    expect((l.thread ?? []).filter((t: Record<string, any>) => t.clientId === REPLY_ID)).toHaveLength(1)
    // The picture reply: once, its picture saved on the Mac under the same name, the same bytes.
    const pictureTurns = await waitFor(async () => {
      const x = (await mac(`/api/v1/human-inbox/${encodeURIComponent(letterId)}`)).json.letter as Record<string, any> | undefined
      const mine = (x?.thread ?? []).filter((t: Record<string, any>) => t.clientId === PICTURE_ID)
      return mine.length > 0 ? mine : null
    }, 120_000, 'the picture reply on the Mac\'s letter')
    expect(pictureTurns).toMatchObject([{ text: PICTURE_REPLY, images: [pictureName] }])
    expect((await servedPicture(primary.port, null, pictureName))?.equals((await servedPicture(companion.port, tokens.phone, pictureName))!)).toBe(true)
    if (!VIDEO_DIR) return
    await waitFor(() => journalRecords().every((x) => x.letterId !== letterId), 60_000, 'the journal to let the typed reply go')
    const onMacNow = (await mac(`/api/v1/human-inbox/${encodeURIComponent(letterId)}`)).json.letter as Record<string, any>
    expect((onMacNow.thread ?? []).filter((t: Record<string, any>) => t.from === 'human' && t.text === VIDEO_REPLY)).toHaveLength(1)
    expect((onMacNow.thread ?? []).filter((t: Record<string, any>) => t.from === 'human' && t.text === VIDEO_PICTURE_REPLY && t.images?.length === 1)).toHaveLength(1)
    // The Mac's own web app: the four replies on the letter, once each, both pictures shown.
    await filmLetter(primary.port, null, '2-mac-back', async (reader) => {
      const { expect: see } = await import('@playwright/test')
      await see(reader.locator('.hib-thread')).toContainText(VIDEO_PICTURE_REPLY, { timeout: 30_000 })
      await see(reader.locator('.hib-turn--human')).toHaveCount(4)
      await see(reader.locator('.hib-turn-images img')).toHaveCount(2)
      for (const img of await reader.locator('.hib-turn-images img').all()) {
        await see(img).toHaveJSProperty('complete', true)
        expect(await img.evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(240)
      }
      await reader.locator('.hib-turn--human').last().scrollIntoViewIfNeeded()
    })
  }, 300_000)

  it('the Mac wakes: the Mac answers again', async () => {
    await wakeMac()
    const r = await waitFor(async () => {
      const x = await phone(NOTE)
      return x.by === 'primary' ? x : null
    }, 60_000, 'the Mac to answer after it wakes')
    expect(r.json.command.content).toMatch(/written from the phone/)
    // The console edit kept while away reaches the Mac (its drain of the journal), merged by
    // field, and leaves the journal; nothing of it was queued.
    await waitFor(async () => {
      const t = (await mac(`/api/tasks/${encodeURIComponent(consoleTaskId)}`)).json.task
      return t?.title === `${CONSOLE_TITLE}, edited away` && t?.priority === 'important' ? t : null
    }, 90_000, 'the journaled console edit to reach the Mac')
    await waitFor(() => journalRecords().every((r) => r.taskId !== consoleTaskId), 30_000, 'the journal to let the console edit go')
    expect(queuedOps().filter((o) => o.task?.id === consoleTaskId)).toEqual([])
    expect(titled((await mac('/api/tasks')).json.tasks)).toEqual([])
  }, 200_000)

  // WP13: an older daemon (its bridge hello without bridge-stream-v1, the cap dropped
  // with WALNUT_BRIDGE_HIDE_CAPS): the Mac and its daemon start again, and the companion
  // forwards through server.http as before, its 1 MB frame cap included.
  it('an old daemon (the cap dropped): the companion forwards through server.http, as today', async () => {
    // The Mac and its daemon stop, each exit proven, before a new pair starts on the same dirs.
    for (const o of [primary.server!, primary.daemon!]) {
      expect(await procs!.stop(o, 30_000), `${o.label} did not exit: ${[...procs!.failures, ...procs!.refused].join('; ')}`).toBe(true)
    }
    await bootServer(primary, 'primary-old-daemon', false, serverEnv(primary, { WALNUT_LEADER_HEARTBEAT_MS: '500', WALNUT_BRIDGE_HIDE_CAPS: 'bridge-stream-v1' }))
    const before = (await leaderView()).forward
    const r = await waitFor(async () => {
      const x = await phone(NOTE)
      return x.by === 'primary' ? x : null
    }, 180_000, 'the Mac to answer again with the older daemon')
    expect(r.json.command.content).toMatch(/written from the phone/)
    const write = await phone(NOTE, { method: 'PUT', body: JSON.stringify({ content: '# Mac note\n- over server.http' }) })
    expect(write).toMatchObject({ status: 200, by: 'primary' })
    expect(readNote(primary)).toBe('# Mac note\n- over server.http\n')
    const after = (await leaderView()).forward
    expect(after.streamed).toBe(before.streamed)
    // Not a stream that was refused and fell back: the companion never tried one (the hello had no cap).
    expect(after.streamRefused).toBe(before.streamRefused)
    expect(after.forwarded).toBeGreaterThanOrEqual(before.forwarded + 2)
    // The server.http frame keeps its cap: a 2 MB body stays on the companion.
    const big = await phone(NOTE, { method: 'PUT', body: JSON.stringify({ content: 'y'.repeat(2 * 1024 * 1024) }) })
    expect(big).toMatchObject({ status: 200, by: 'companion' })
    expect((await leaderView()).forward.answeredHere['body-size']).toBeGreaterThanOrEqual(1)
  }, 300_000)
})
