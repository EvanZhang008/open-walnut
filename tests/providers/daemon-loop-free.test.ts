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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLogAppender } from '../../src/providers/log-appender-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'
import { createDaemonSessionCommands } from '../../src/providers/daemon-session-commands.js'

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
})
