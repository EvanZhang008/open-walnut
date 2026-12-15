/**
 * The process manager's calls that held the Mac server's event loop leave it.
 *
 * 2026-12-15, three stall flight records of the Mac's server right after a wake (the process
 * manager runs inside the server's process there, in_process_daemon, so its thread is the web
 * server's): one hold had 917 ms in appendFileSync < writeQueuedSync < append < logMsg <
 * errorFrame (log-appender-core.ts), 490 ms in openSync < writeFifoFullyAsync (daemon-core.ts),
 * 248 ms in writeFileSync < writeAtomic < writeSliceNow (offline-host-core.ts), 224 ms in
 * writeFileSync < writeBusyFile (acp-daemon.ts) and 221 ms in statSync < cmdStatus
 * (daemon-session-commands.ts).
 *
 * Each case runs one of those paths with every fs.*Sync call counted: the path makes none, and
 * what it writes or answers is the same as before. The exit and stop paths that must stay
 * synchronous are checked to still be.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLogAppender } from '../../src/providers/log-appender-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'
import { createDaemonSessionCommands } from '../../src/providers/daemon-session-commands.js'
import { createAcpDaemon } from '../../src/providers/acp-daemon.js'
import { buildDeps, makeTestSession, createDaemonCore } from '../helpers/daemon-core-fixtures.js'
import { createOfflineHost, type HostSlice, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js'
import { createSendRules } from '../../src/core/sessions/send-rules.js'

const REPO = path.resolve(import.meta.dirname, '../..')

/** `real` with every fs.*Sync call recorded in `calls` (name and first argument). */
function countingFs(real: typeof fs = fs): { fs: typeof fs; calls: Array<{ call: string; arg: string }> } {
  const calls: Array<{ call: string; arg: string }> = []
  const wrapped = new Proxy(real, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof prop !== 'string' || !/Sync$/.test(prop) || typeof value !== 'function') return value
      return (...args: unknown[]) => { calls.push({ call: prop, arg: String(args[0]) }); return (value as (...a: unknown[]) => unknown).apply(target, args) }
    },
  })
  return { fs: wrapped, calls }
}

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-loop-free-')) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

/** A promise and the function that settles it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>((r) => { open = r })
  return { wait, open }
}

describe('the process manager inside a server leaves the event loop free', () => {
  it('an error line is queued like any other line, never a sync append; the exit flush still writes at once', async () => {
    const file = path.join(dir, 'daemon.log')
    const lines = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').filter(Boolean)
    const c = countingFs()
    const log = createLogAppender({ fs: c.fs, file, urgentSync: false, armDeadline: armFilePoolDeadline })
    log.append('before\n')
    log.append('command error\n', true)
    await log.drained()
    expect(lines()).toEqual(['before', 'command error'])
    expect(c.calls, 'sync calls while logging an error line').toEqual([])
    // A dying process's last words: synchronous, in order.
    log.append('FATAL\n', true)
    log.flushSync()
    expect(lines()).toEqual(['before', 'command error', 'FATAL'])
    expect(c.calls.map((x) => x.call)).toEqual(['appendFileSync'])
  })

  it('only the runtime inside a server queues its error lines; a process manager of its own writes them at once', () => {
    const source = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(source).toMatch(/createLogAppender\(\{ fs, file: LOG_FILE, urgentSync: LISTEN,/)
  })

  it('a status reads its stream file\'s size off the loop, and a death while that read is out is in the answer', async () => {
    const file = path.join(dir, 's1.jsonl')
    fs.writeFileSync(file, 'x'.repeat(1234))
    const frames: Array<Record<string, unknown>> = []
    const session = { jsonlPath: file, state: 'running', pid: null, exitCode: null, exitReason: null, pendingCtrl: null }
    const sessions = new Map([['s1', session]])
    const commands = createDaemonSessionCommands({
      sessions,
      reapSession: () => {},
      afterSubscriberEvents: (_ws: unknown, _sid: string, fn: () => void) => fn(),
      logMsg: () => {},
      sendOk: (_ws: unknown, id: number | null, data: Record<string, unknown>) => frames.push({ id, ok: true, ...data }),
      sendError: (_ws: unknown, id: number | null, error: string) => frames.push({ id, ok: false, error }),
    } as never)
    const statSync = vi.spyOn(fs, 'statSync')
    await commands.cmdStatus({} as never, 1, { sid: 's1' })
    expect(frames[0]).toMatchObject({ id: 1, exists: true, alive: true, size: 1234 })
    expect(typeof frames[0]!.mtime).toBe('string')
    expect(statSync.mock.calls.filter(([p]) => p === file), 'statSync of the stream file').toEqual([])

    // The CLI dies while the stat is out: the answer says so, never alive behind its exit.
    const g = gate()
    const realStat = fs.promises.stat.bind(fs.promises)
    vi.spyOn(fs.promises, 'stat').mockImplementation((async (...a: Parameters<typeof fs.promises.stat>) => { await g.wait; return realStat(...a) }) as never)
    const asked = commands.cmdStatus({} as never, 2, { sid: 's1' })
    await new Promise((r) => setImmediate(r))
    expect(frames.find((f) => f.id === 2)).toBeUndefined()
    session.state = 'dead'
    g.open()
    await asked
    expect(frames.find((f) => f.id === 2)).toMatchObject({ exists: true, alive: false, size: 1234 })
  })

  it('the open ACP turns go to the busy file off the loop: one write at a time, the newest list last, never half a file', async () => {
    const daemonDir = path.join(dir, 'daemon')
    const streamsDir = path.join(dir, 'streams')
    fs.mkdirSync(daemonDir, { recursive: true }); fs.mkdirSync(streamsDir, { recursive: true })
    let sweep: () => void = () => {}
    const acp = createAcpDaemon<object>({
      streamsDir, daemonDir, sendEvent: () => {}, isWsOpen: () => false, log: () => {},
      setIntervalFn: ((fn: () => void) => { sweep = fn; return 0 }) as unknown as typeof setInterval,
    })
    const busyFile = path.join(daemonDir, 'acp-busy.json')
    const busy = () => (JSON.parse(fs.readFileSync(busyFile, 'utf8')) as { busySids: string[] }).busySids
    const worker = (sid: string, turn: string | null) => ({ sid, state: 'running', activeCommandId: turn, activeControlCommandId: null, pendingRpc: new Map(), lastActivity: Date.now() })
    const workers = acp.workers as unknown as Map<string, ReturnType<typeof worker>>
    const writeFileSync = vi.spyOn(fs, 'writeFileSync')
    const realWrite = fs.promises.writeFile.bind(fs.promises)
    const g = gate()
    const writes: string[] = []
    vi.spyOn(fs.promises, 'writeFile').mockImplementation((async (...a: Parameters<typeof fs.promises.writeFile>) => {
      writes.push(String(a[1]))
      if (writes.length === 1) await g.wait
      return realWrite(...a)
    }) as never)

    workers.set('s1', worker('s1', 'turn-1'))
    sweep()
    // Three changes while the first write is out: only the newest goes next.
    workers.set('s2', worker('s2', 'turn-2'))
    sweep()
    workers.get('s1')!.activeCommandId = null
    sweep()
    workers.delete('s2')
    sweep()
    expect(writes).toHaveLength(1)
    g.open()
    await acp.busyWritten()
    expect(writes.map((w) => (JSON.parse(w) as { busySids: string[] }).busySids)).toEqual([['s1'], []])
    expect(busy()).toEqual([])
    expect(writeFileSync.mock.calls.filter(([p]) => String(p).includes('acp-busy')), 'writeFileSync of the busy file').toEqual([])
    // Written beside and renamed over: nothing but the busy file is left.
    expect(fs.readdirSync(daemonDir).filter((n) => n.startsWith('acp-busy'))).toEqual(['acp-busy.json'])
  })

  it('a startup\'s repair of every ACP journal sets their modes off the loop', async () => {
    const daemonDir = path.join(dir, 'daemon')
    const streamsDir = path.join(dir, 'streams')
    fs.mkdirSync(daemonDir, { recursive: true }); fs.mkdirSync(streamsDir, { recursive: true })
    const journals = Array.from({ length: 5 }, (_, i) => path.join(streamsDir, `s${i}.acp.jsonl`))
    for (const j of journals) fs.writeFileSync(j, '', { mode: 0o644 })
    const acp = createAcpDaemon<object>({
      streamsDir, daemonDir, sendEvent: () => {}, isWsOpen: () => false, log: () => {},
      setIntervalFn: (() => 0) as unknown as typeof setInterval,
    })
    const calls: string[] = []
    for (const name of ['chmodSync', 'existsSync', 'mkdirSync'] as const) {
      const real = fs[name].bind(fs) as (...a: unknown[]) => unknown
      vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => { calls.push(`${name} ${String(a[0])}`); return real(...a) }) as never)
    }
    await acp.startupRepair()
    // The startup's own storage check makes the streams dir owner-only once; nothing per journal.
    expect(calls.filter((c) => c.includes('.acp.jsonl')), 'sync calls on the journals').toEqual([])
    expect(calls.filter((c) => c === `chmodSync ${streamsDir}`)).toHaveLength(1)
    for (const j of journals) expect(fs.statSync(j).mode & 0o777).toBe(0o600)
  })

  describe('a send into a session\'s FIFO', () => {
    const batch = [{ message: 'hello', messageId: 'qm-loop' }]
    async function fifoSession(open?: (p: string, flags: number, cb: (err: NodeJS.ErrnoException | null, fd: number) => void) => void) {
      const ctx = await buildDeps()
      const fifo = path.join(ctx.tmpDir, 'loop.pipe')
      execFileSync('mkfifo', [fifo])
      const jsonlPath = path.join(ctx.tmpDir, 'loop.jsonl')
      fs.writeFileSync(jsonlPath, '')
      const reader = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
      const c = countingFs()
      ctx.deps.fs = open ? new Proxy(c.fs, { get: (t, p, r) => (p === 'open' ? open : Reflect.get(t, p, r)) }) : c.fs
      ;(ctx.deps as { fifoOpenWaitMs?: number }).fifoOpenWaitMs = 100
      ctx.sessions.set('sid', makeTestSession({ pid: 962, pipePath: fifo, jsonlPath }))
      vi.spyOn(process, 'kill').mockImplementation(() => { throw new Error('Unexpected process signal in a FIFO test') })
      const readLine = () => { const buf = Buffer.alloc(65536); const n = fs.readSync(reader, buf, 0, buf.length, null); return buf.subarray(0, n).toString('utf8') }
      /** The descriptors of this process open on the FIFO. */
      const fifoFds = () => fs.readdirSync('/proc/self/fd').filter((n) => { try { return fs.readlinkSync(`/proc/self/fd/${n}`) === fifo } catch { return false } }).length
      return { ctx, fifo, reader, calls: c.calls, readLine, fifoFds, core: createDaemonCore(ctx.deps) }
    }

    it('opens it off the loop: no sync open, the line arrives whole', async () => {
      const s = await fifoSession()
      try {
        expect(await s.core.handleSendCommand('sid', 'hello', 'u-1', batch)).toMatchObject({ ok: true })
        expect(s.readLine()).toContain('"hello"')
        expect(s.calls.filter((x) => x.call === 'openSync' && x.arg === s.fifo), 'sync opens of the FIFO').toEqual([])
      } finally { fs.closeSync(s.reader); await s.ctx.cleanup() }
    })

    it.skipIf(process.platform !== 'linux')('a file pool that does not answer: the send opens on the thread and arrives, and the late open is closed', async () => {
      const g = gate()
      let late = false
      const s = await fifoSession((p, flags, cb) => { void g.wait.then(() => fs.open(p, flags, (err, fd) => { late = true; cb(err, fd) })) })
      try {
        const before = s.fifoFds()
        expect(await s.core.handleSendCommand('sid', 'hello', 'u-1', batch)).toMatchObject({ ok: true })
        expect(s.readLine()).toContain('"hello"')
        expect(s.calls.filter((x) => x.call === 'openSync' && x.arg === s.fifo)).toHaveLength(1)
        // The pool answers at last: that descriptor is closed, none is left open on the FIFO.
        g.open()
        await vi.waitFor(() => expect(late).toBe(true))
        await vi.waitFor(() => expect(s.fifoFds()).toBe(before))
      } finally { fs.closeSync(s.reader); await s.ctx.cleanup() }
    })
  })

  describe('a Walnut\'s copy (offline host slice)', () => {
    const HOME = '/fixture/walnut-home'
    const GAP_MS = 5 * 60_000
    const slice = (n: number): HostSlice => ({
      v: 1, home: HOME, hash: `h${n}`, asOf: Date.parse('2026-12-10T10:00:00Z') + n, host: 'devbox',
      sessions: [], tasks: [{ id: 'mtaskaaa-0001', title: `Title ${n}`, phase: 'IN_PROGRESS', project: 'Acme' }], requests: [],
    } as HostSlice)
    function host(owns = () => true) {
      const c = countingFs()
      const clock = { now: Date.parse('2026-12-10T12:00:00Z') }
      const timers: Array<{ at: number; run: () => void }> = []
      const deps: OfflineHostDeps = {
        fs: c.fs, path, dir: path.join(dir, 'offline'),
        now: () => clock.now,
        later: (run: () => void, ms: number) => { timers.push({ at: clock.now + ms, run }) },
        offLoopWrites: { owns },
        randomHex: (n) => randomBytes(n).toString('hex'),
        keyOf: (home) => createHash('sha1').update(home).digest('hex').slice(0, 12),
        kit: createEnvelopeKit(), rules: createSendRules(),
        log: () => {}, isLive: () => false, turnActive: () => false, streamOffset: () => undefined,
        deliver: async () => ({ ok: true }), onJournal: () => {},
      } as OfflineHostDeps
      const h = createOfflineHost(deps)
      const advance = (ms: number) => {
        clock.now += ms
        for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) { if (t.at <= clock.now) t.run(); else timers.push(t) }
      }
      const target = path.join(deps.dir, `slice-${deps.keyOf(HOME)}.json`)
      const onDisk = (): string | null => { try { return (JSON.parse(fs.readFileSync(target, 'utf8')) as HostSlice).hash } catch { return null } }
      const sliceSync = () => c.calls.filter((x) => x.arg.includes(`${path.sep}offline`) && !x.call.startsWith('read') && !x.call.startsWith('exists') && x.arg.includes('slice-'))
      return { h, advance, onDisk, sliceSync, calls: c.calls }
    }

    it('is written off the loop, the newest copy last', async () => {
      const t = host()
      t.h.configure(slice(1))
      expect(t.sliceSync(), 'sync writes of the copy').toEqual([])
      await t.h.slicesWritten()
      expect(t.onDisk()).toBe('h1')
      t.advance(GAP_MS)
      t.h.configure(slice(2))
      t.advance(GAP_MS)
      t.h.configure(slice(3))
      await t.h.slicesWritten()
      expect(t.onDisk()).toBe('h3')
      expect(t.sliceSync(), 'sync writes of the copy').toEqual([])
      expect(fs.readdirSync(path.join(dir, 'offline')).filter((n) => n.startsWith('slice-'))).toHaveLength(1)
    })

    it('a stop writes the newest copy at once, and a write still out never lands over it', async () => {
      const t = host()
      t.h.configure(slice(1))
      // The first copy's write is out; the next one waits for its gap.
      t.advance(1_000)
      t.h.configure(slice(2))
      expect(t.h.flushSlices()).toBe(1)
      expect(t.onDisk()).toBe('h2')
      await t.h.slicesWritten()
      expect(t.onDisk()).toBe('h2')
    })

    it('a process that lost the dir lands nothing', async () => {
      const t = host(() => false)
      t.h.configure(slice(1))
      await t.h.slicesWritten()
      expect(t.onDisk()).toBeNull()
    })

    it('only the runtime inside a server writes its copies off the loop', () => {
      const source = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
      expect(source).toMatch(/\n\s+offLoopWrites: LISTEN \? undefined : \{ owns: ownsDaemonDir \},/)
    })
  })
})
