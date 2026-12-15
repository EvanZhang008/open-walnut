/**
 * The process manager's calls that held the Mac server's event loop leave it.
 *
 * 2026-12-15, three stall flight records of the Mac's server right after a wake (the process
 * manager runs inside the server's process there, in_process_daemon, so its thread is the web
 * server's): one hold had 917 ms in appendFileSync < writeQueuedSync < append < logMsg <
 * errorFrame (log-appender-core.ts), 490 ms in openSync < writeFifoFullyAsync (daemon-core.ts),
 * 248 ms in writeFileSync < writeAtomic < writeSliceNow (offline-host-core.ts: its own file,
 * offline-slice-writes-off-loop.test.ts), 224 ms in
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
import { execFileSync } from 'node:child_process'
import { eventually, never } from '../helpers/wall-clock-cures.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLogAppender } from '../../src/providers/log-appender-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'
import { createStateFileWriter, type StateFileWriter } from '../../src/providers/state-file-writer-core.js'
import { createDaemonSessionCommands } from '../../src/providers/daemon-session-commands.js'
import { createAcpDaemon } from '../../src/providers/acp-daemon.js'
import { buildDeps, makeTestSession, createDaemonCore } from '../helpers/daemon-core-fixtures.js'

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

/** The off-loop writer a runtime inside a server makes (daemon-standalone.ts offLoopFiles). */
function serverWriter(fsImpl: typeof fs = fs, more: Partial<Parameters<typeof createStateFileWriter>[0]> = {}): StateFileWriter {
  return createStateFileWriter({ fs: fsImpl, dirname: path.dirname, armDeadline: armFilePoolDeadline, log: () => {}, ...more })
}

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
      // The real stat never races the product's limit here (that limit has its own case below).
      statusStatMs: 600_000,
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

  describe('the ACP busy file', () => {
    function acpAt(busyWriter?: StateFileWriter) {
      const daemonDir = path.join(dir, 'daemon')
      const streamsDir = path.join(dir, 'streams')
      fs.mkdirSync(daemonDir, { recursive: true }); fs.mkdirSync(streamsDir, { recursive: true })
      let sweep: () => void = () => {}
      const acp = createAcpDaemon<object>({
        streamsDir, daemonDir, sendEvent: () => {}, isWsOpen: () => false, log: () => {},
        setIntervalFn: ((fn: () => void) => { sweep = fn; return 0 }) as unknown as typeof setInterval,
        ...(busyWriter ? { busyWriter } : {}),
      })
      const busyFile = path.join(daemonDir, 'acp-busy.json')
      const busy = () => (JSON.parse(fs.readFileSync(busyFile, 'utf8')) as { busySids: string[] }).busySids
      const worker = (sid: string, turn: string | null) => ({ sid, state: 'running', activeCommandId: turn, activeControlCommandId: null, pendingRpc: new Map(), lastActivity: Date.now() })
      const workers = acp.workers as unknown as Map<string, ReturnType<typeof worker>>
      return { acp, daemonDir, busyFile, busy, worker, workers, sweep: () => sweep() }
    }

    it('inside a server it goes off the loop: one write at a time, the newest list last, a temp renamed over it', async () => {
      const t = acpAt(serverWriter())
      const writeFileSync = vi.spyOn(fs, 'writeFileSync')
      const realWrite = fs.promises.writeFile.bind(fs.promises)
      const g = gate()
      const writes: Array<{ to: string; text: string }> = []
      vi.spyOn(fs.promises, 'writeFile').mockImplementation((async (...a: Parameters<typeof fs.promises.writeFile>) => {
        writes.push({ to: String(a[0]), text: String(a[1]) })
        if (writes.length === 1) await g.wait
        return realWrite(...a)
      }) as never)
      const rename = vi.spyOn(fs.promises, 'rename')

      t.workers.set('s1', t.worker('s1', 'turn-1'))
      t.sweep()
      await eventually('the first write', () => writes.length === 1)
      // Three changes while the first write is out: only the newest goes next.
      t.workers.set('s2', t.worker('s2', 'turn-2'))
      t.sweep()
      t.workers.get('s1')!.activeCommandId = null
      t.sweep()
      t.workers.delete('s2')
      t.sweep()
      expect(writes).toHaveLength(1)
      g.open()
      await t.acp.busyWritten()
      expect(writes.map((w) => (JSON.parse(w.text) as { busySids: string[] }).busySids)).toEqual([['s1'], []])
      expect(t.busy()).toEqual([])
      expect(writeFileSync.mock.calls.filter(([p]) => String(p).includes('acp-busy')), 'writeFileSync of the busy file').toEqual([])
      // Each write is a temp beside it, renamed over it: a reader never sees half of one.
      for (const w of writes) {
        expect(w.to).not.toBe(t.busyFile)
        expect(path.dirname(w.to)).toBe(t.daemonDir)
        expect(rename.mock.calls.map(([from, to]) => [String(from), String(to)])).toContainEqual([w.to, t.busyFile])
      }
      expect(fs.readdirSync(t.daemonDir).filter((n) => n.startsWith('acp-busy'))).toEqual(['acp-busy.json'])
    })

    it('a process manager of its own writes it at once, synchronously, as before', () => {
      const t = acpAt()
      const writeFileSync = vi.spyOn(fs, 'writeFileSync')
      t.workers.set('s1', t.worker('s1', 'turn-1'))
      t.sweep()
      expect(t.busy()).toEqual(['s1'])
      expect(writeFileSync.mock.calls.filter(([p]) => String(p) === t.busyFile)).toHaveLength(1)
    })

    it('only the runtime inside a server gets the off-loop writer', () => {
      const source = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
      expect(source).toMatch(/\nconst offLoopFiles = LISTEN \? null : createStateFileWriter\(\{/)
      expect(source).toMatch(/\nconst acp = createAcpDaemon<ServerWebSocket<WsData>>\(\{\n\s+\.\.\.\(offLoopFiles \? \{ busyWriter: offLoopFiles \} : \{\}\),/)
    })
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

  it('a worker\'s start sets its journal\'s modes off the loop, before the worker is spawned', async () => {
    const daemonDir = path.join(dir, 'daemon')
    const streamsDir = path.join(dir, 'streams')
    fs.mkdirSync(daemonDir, { recursive: true }); fs.mkdirSync(streamsDir, { recursive: true })
    const journal = path.join(streamsDir, 'sid-start.acp.jsonl')
    fs.writeFileSync(journal, '', { mode: 0o644 })
    fs.chmodSync(journal, 0o644)
    let modeAtSpawn: number | null = null
    const acp = createAcpDaemon<object>({
      streamsDir, daemonDir, sendEvent: () => {}, isWsOpen: () => false, log: () => {},
      setIntervalFn: (() => 0) as unknown as typeof setInterval,
      // Asked right before the spawn: the mode then is what the worker opens, and no worker starts.
      maySpawn: () => { modeAtSpawn = fs.statSync(journal).mode & 0o777; return false },
    })
    const calls: string[] = []
    for (const name of ['chmodSync', 'existsSync', 'mkdirSync'] as const) {
      const real = fs[name].bind(fs) as (...a: unknown[]) => unknown
      vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => { calls.push(`${name} ${String(a[0])}`); return real(...a) }) as never)
    }
    const started = await acp.acpStart({}, { sid: 'sid-start', cwd: dir, workerCmd: ['/bin/false'], adapterCmd: ['/bin/false'] } as never)
    expect(started).toMatchObject({ ok: false, errorKind: 'demo_stopping' })
    expect(modeAtSpawn).toBe(0o600)
    expect(calls.filter((c) => c.endsWith(journal) || c.endsWith(streamsDir)), 'sync calls on the journal and its dir').toEqual([])
  })

  it('a status whose stat the file pool never answers is answered at its limit, the process read then, and keeps no process up', async () => {
    const file = path.join(dir, 's1.jsonl')
    fs.writeFileSync(file, 'x'.repeat(10))
    const frames: Array<Record<string, unknown>> = []
    const session = { jsonlPath: file, state: 'running', pid: null, exitCode: null, exitReason: null, pendingCtrl: null }
    const commands = createDaemonSessionCommands({
      sessions: new Map([['s1', session]]),
      reapSession: () => {},
      afterSubscriberEvents: (_ws: unknown, _sid: string, fn: () => void) => fn(),
      logMsg: () => {},
      sendOk: (_ws: unknown, id: number | null, data: Record<string, unknown>) => frames.push({ id, ok: true, ...data }),
      sendError: (_ws: unknown, id: number | null, error: string) => frames.push({ id, ok: false, error }),
      statusStatMs: 30,
    } as never)
    vi.spyOn(fs.promises, 'stat').mockImplementation((() => never()) as never)
    const timers: Array<{ ms: unknown; t: { hasRef?: () => boolean } }> = []
    const realSetTimeout = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const t = realSetTimeout(fn, ms)
      timers.push({ ms, t: t as unknown as { hasRef?: () => boolean } })
      return t
    }) as never)
    const asked = commands.cmdStatus({} as never, 1, { sid: 's1' })
    // While it waits (a timer that fired holds nothing either way): it keeps no process up.
    const limit = timers.filter((x) => x.ms === 30)
    expect(limit).toHaveLength(1)
    expect(limit[0]!.t.hasRef?.(), 'the limit\'s timer holds the process').toBe(false)
    session.state = 'dead'
    await asked
    // The stat never came back: the file reads as one that could not be read, and the death is in the answer.
    expect(frames).toEqual([expect.objectContaining({ id: 1, exists: true, alive: false, size: 0, mtime: null })])
  })

  describe('a send into a session\'s FIFO', () => {
    const batch = [{ message: 'hello', messageId: 'qm-loop' }]
    async function fifoSession(opts: { open?: (p: string, flags: number, cb: (err: NodeJS.ErrnoException | null, fd: number) => void) => void; openWaitMs?: number } = {}) {
      const ctx = await buildDeps()
      const fifo = path.join(ctx.tmpDir, 'loop.pipe')
      execFileSync('mkfifo', [fifo])
      const jsonlPath = path.join(ctx.tmpDir, 'loop.jsonl')
      fs.writeFileSync(jsonlPath, '')
      const reader = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
      const c = countingFs()
      const open = opts.open
      ctx.deps.fs = open ? new Proxy(c.fs, { get: (t, p, r) => (p === 'open' ? open : Reflect.get(t, p, r)) }) : c.fs
      // The product's own wait unless a case is about the pool not answering: a loaded host never makes the pool lose.
      if (opts.openWaitMs !== undefined) (ctx.deps as { fifoOpenWaitMs?: number }).fifoOpenWaitMs = opts.openWaitMs
      const session = makeTestSession({ pid: 962, pipePath: fifo, jsonlPath })
      ctx.sessions.set('sid', session)
      vi.spyOn(process, 'kill').mockImplementation(() => { throw new Error('Unexpected process signal in a FIFO test') })
      const readLine = () => {
        const buf = Buffer.alloc(65536)
        // EAGAIN: a writer holds it open and nothing is in.
        try { const n = fs.readSync(reader, buf, 0, buf.length, null); return buf.subarray(0, n).toString('utf8') } catch (err) { if ((err as NodeJS.ErrnoException).code === 'EAGAIN') return ''; throw err }
      }
      /** The descriptors of this process open on the FIFO. */
      const fifoFds = () => fs.readdirSync('/proc/self/fd').filter((n) => { try { return fs.readlinkSync(`/proc/self/fd/${n}`) === fifo } catch { return false } }).length
      /** The line records of the session (send-dedupe-v1): a 'begin' says bytes may be in. */
      const begun = () => { try { return fs.readFileSync(`${jsonlPath}.lines`, 'utf8').split('\n').filter((l) => l.includes('"begin"')).length } catch { return 0 } }
      return { ctx, fifo, reader, session, calls: c.calls, readLine, fifoFds, begun, core: createDaemonCore(ctx.deps) }
    }

    it('opens it off the loop: no sync open, the line arrives whole', async () => {
      // A wait the pool cannot lose on a loaded host: the case is that the pool's open is taken.
      const s = await fifoSession({ openWaitMs: 600_000 })
      try {
        expect(await s.core.handleSendCommand('sid', 'hello', 'u-1', batch)).toMatchObject({ ok: true })
        expect(s.readLine()).toContain('"hello"')
        expect(s.calls.filter((x) => x.call === 'openSync' && x.arg === s.fifo), 'sync opens of the FIFO').toEqual([])
      } finally { fs.closeSync(s.reader); await s.ctx.cleanup() }
    })

    it.skipIf(process.platform !== 'linux')('a file pool that does not answer: the send opens on the thread and arrives, and the late open is closed', async () => {
      const g = gate()
      let late = false
      const s = await fifoSession({ openWaitMs: 100, open: (p, flags, cb) => { void g.wait.then(() => fs.open(p, flags, (err, fd) => { late = true; cb(err, fd) })) } })
      try {
        const before = s.fifoFds()
        expect(await s.core.handleSendCommand('sid', 'hello', 'u-1', batch)).toMatchObject({ ok: true })
        expect(s.readLine()).toContain('"hello"')
        expect(s.calls.filter((x) => x.call === 'openSync' && x.arg === s.fifo)).toHaveLength(1)
        // The pool answers at last: that descriptor is closed, none is left open on the FIFO.
        g.open()
        await eventually('the late open', () => late)
        await eventually('no descriptor left on the FIFO', () => s.fifoFds() === before, () => s.fifoFds())
      } finally { fs.closeSync(s.reader); await s.ctx.cleanup() }
    })

    it.skipIf(process.platform !== 'linux')('a session reaped while the open is out takes nothing and is answered dead, its FIFO gone, kept, or kept with no reader', async () => {
      for (const reap of ['unlinked', 'kept', 'kept, its reader gone'] as const) {
        const unlinked = reap === 'unlinked'
        const noReader = reap === 'kept, its reader gone'
        const g = gate()
        let asked = false
        const s = await fifoSession({ openWaitMs: 600_000, open: (p, flags, cb) => { asked = true; void g.wait.then(() => fs.open(p, flags, cb)) } })
        try {
          const before = s.fifoFds()
          const sent = s.core.handleSendCommand('sid', 'hello', 'u-1', batch)
          await eventually('the open on the pool', () => asked)
          // The reap: the session is dead and (when it owns it) its FIFO unlinked, while the open is out.
          s.session.state = 'dead'
          if (unlinked) fs.unlinkSync(s.fifo)
          // The CLI that read the FIFO is gone with the session: the open finds no reader (ENXIO).
          if (noReader) fs.closeSync(s.reader)
          g.open()
          expect(await sent, `FIFO ${reap}`).toMatchObject({ ok: false, reason: 'session_dead' })
          if (!noReader) expect(s.readLine(), 'bytes in the FIFO').toBe('')
          expect(s.begun(), 'a begin record with no byte in').toBe(0)
          if (reap === 'kept') await eventually('no descriptor left on the FIFO', () => s.fifoFds() === before, () => s.fifoFds())
        } finally { if (!noReader) fs.closeSync(s.reader); await s.ctx.cleanup() }
      }
    })

    it('a line is noted begun once its FIFO is open, before the first byte', async () => {
      const s = await fifoSession({ openWaitMs: 600_000 })
      try {
        expect(await s.core.handleSendCommand('sid', 'hello', 'u-1', batch)).toMatchObject({ ok: true })
        expect(s.begun()).toBe(1)
      } finally { fs.closeSync(s.reader); await s.ctx.cleanup() }
    })
  })
})
