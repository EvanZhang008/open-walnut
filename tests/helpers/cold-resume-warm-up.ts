/**
 * One whole cold --resume through the real runner, run in a file's beforeAll, before its first case.
 *
 * The first cold resume of a test process pays costs no later one pays: the transcript probe on
 * `__local__` (the real DaemonFileReader) dials this machine's process manager, which starts its
 * runtime inside the test process, and the delivery and spawn paths load their modules through
 * dynamic imports, each transformed for the first time. Measured on a loaded test host
 * (2026-12-11, load 135 to 160 on 48 cores): 3 to 4 s from the enqueue to "resuming session via
 * CLI" and 6.5 to 7.9 s in the spawn's probe step (probeMs) for the first case, 5 to 15 ms in every
 * later one. A case that bounds the first send by 10 s therefore failed as the first case of its
 * file, and passed in any other place. A server pays these once at boot, not at a delivery.
 *
 * The warm-up goes the ways the cases go (a first line answered cut after its write died, the
 * CLI's exit on it, a resume into a next process, its init, a write into that live process), so
 * whatever those ways load or start is loaded before any case. It runs between the file's own
 * setUp and tearDown, as a case does, and fails when it did not go the whole way. Its waits have
 * no bound of their own: the hook's timeout bounds it, and the cases' bounds stay as they are.
 *
 * Every test file that drives a cold resume this way calls it (cold-resume-warm-up-guard.test.ts).
 */
import { expect } from 'vitest'
import { SessionRunner } from '../../src/providers/claude-code-session.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'
import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'

type Reply = Record<string, unknown> | Error
const FALLBACK: Record<string, Reply> = { stop: { ok: true, stopped: true }, status: { ok: true, exists: false } }

/** A daemon connection answering from a script; after exit() every send is answered as for a dead session. */
function warmDaemon(sid: () => string, replies: Record<string, Reply[]>) {
  const sent: string[] = []
  const listeners = new Set<(event: Record<string, unknown>) => void>()
  let dead = false
  const conn = {
    connected: true,
    hasCapability: (c: string) => ['send-markers-v1', 'send-dedupe-v1', 'owner-home-v1'].includes(c),
    onEvent: (fn: (event: Record<string, unknown>) => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    send: async (cmd: string) => {
      sent.push(cmd)
      if (dead && cmd === 'send') return { ok: false, reason: 'session_dead', exitCode: 1 }
      const next = replies[cmd]?.shift() ?? FALLBACK[cmd] ?? { ok: true }
      if (next instanceof Error) throw next
      return next
    },
  }
  const emit = (event: Record<string, unknown>) => { for (const fn of listeners) fn(event) }
  return {
    conn,
    sends: () => sent.filter((c) => c === 'send').length,
    started: () => sent.includes('start'),
    exit: () => { dead = true; emit({ ev: 'exit', sid: sid(), code: 1, stderr: 'Error parsing streaming input line' }) },
    init: () => emit({ ev: 'jsonl', sid: sid(), line: JSON.stringify({ type: 'system', subtype: 'init', session_id: sid(), tools: [], model: 'test' }) }),
  }
}

/** Waits for `ok` with no deadline of its own (the hook's timeout is the bound). */
async function until(ok: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await ok())) await new Promise((r) => setTimeout(r, 20))
}

export async function warmColdResume(p: {
  /** The session id the file's setUp created a record for. */
  sid: () => string
  /** Installs the file's createSessionManager stand-in (null clears it). */
  install: (make: ((tmpId: string) => unknown) | null) => void
  /** The file's own beforeEach and afterEach bodies. */
  setUp: () => Promise<void>
  tearDown: () => Promise<void>
}): Promise<void> {
  await p.setUp()
  const sid = p.sid()
  const first = warmDaemon(p.sid, {
    start: [{ ok: true, pid: 5151, outputFile: '/nonexistent/warm-up.jsonl', offset: 0 }],
    send: [new Error('connection closed'), { ok: true, cut: true }],
  })
  const next = warmDaemon(p.sid, { start: [{ ok: true, pid: 5252, outputFile: '/nonexistent/warm-up.jsonl', offset: 0 }] })
  const daemons = [first, next]
  p.install((tmpId: string) => {
    const d = daemons.shift()!
    const mgr = new RemoteSessionManager(tmpId, '__local__', null)
    Object.assign(mgr as unknown as Record<string, unknown>, { conn: d.conn, ensureConnected: async () => d.conn })
    return mgr
  })
  const runner = new SessionRunner('/bin/true')
  const internals = runner as unknown as {
    activeProcessing: Set<string>
    processNext(sid: string): Promise<void>
    injectMidTurn(sid: string): Promise<void>
  }
  const statuses = async () => (await getQueue(sid)).map((m) => m.status)
  try {
    // The cold resume: its first line's write dies with the daemon, the confirm is answered cut.
    await enqueueMessage(sid, 'warm-up first')
    await internals.processNext(sid)
    await until(() => first.sends() === 2)
    // The CLI exits on the cut copy: the line goes back, and the next delivery resumes a new process.
    first.exit()
    await until(async () => (await statuses()).join() === 'pending')
    await internals.processNext(sid)
    await until(() => next.started() && next.sends() === 1)
    next.init()
    await until(async () => (await statuses()).length === 0)
    // A line written into the live process.
    await enqueueMessage(sid, 'warm-up second')
    await (internals.activeProcessing.has(sid) ? internals.injectMidTurn(sid) : internals.processNext(sid))
    await until(async () => next.sends() === 2 && (await statuses()).length === 0)
    expect(next.sends(), 'the warm-up went the whole way: a resume, its exit, a resume into the next process and a write into it').toBe(2)
  } finally {
    runner.destroyAndKill()
    p.install(null)
    await p.tearDown()
  }
}
