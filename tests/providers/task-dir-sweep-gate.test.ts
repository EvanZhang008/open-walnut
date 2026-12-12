/**
 * A task-dir sweep never overlaps itself on a host and never holds the host's update
 * (src/providers/task-dir-sweep-gate.ts, daemon-command-drain.ts `yields`, src/core/task-dir-sweep.ts).
 *
 * 2026-12-12, a dev host under heavy load: a remove ran about 20 minutes, the leader gave up after
 * 2, dropped the answer and sent the same list again an hour later while the first still ran; and
 * "service.handover: refused while requests are open" held ["taskdir.prune", "taskdir.pruneBuilds",
 * "taskdir.remove", "workspace.pruneBuilds", ...] for an hour. Pinned:
 *  - the host runs one sweep at a time: a second is answered at once, and the gate opens after;
 *  - every sweep command yields to an update's pause: it never refuses it, its stop signal is
 *    aborted by it, and the pause waits for it to answer what it did;
 *  - the Walnut server runs every sweep command under the gate, and the leader sends every one
 *    with its budget and a wait of that plus a margin, never by a bare send;
 *  - the leader starts no step on a host whose step timed out or answered `sweep_busy` this round,
 *    leaves a host without the gate alone a while after a timeout, and never sweeps one host from
 *    two rounds at once.
 *
 * MACHINE SAFETY: a drain in memory, fake connections and source text; nothing runs on a host.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { createSweepGate, sweepBudgetMs, sweepStop, SWEEP_COMMANDS, MAX_SWEEP_BUDGET_MS, MIN_SWEEP_BUDGET_MS } from '../../src/providers/task-dir-sweep-gate.js'
import { createDaemonCommandDrain } from '../../src/providers/daemon-command-drain.js'
import { SWEEP_YIELDS, passesUpdatePause, yieldsToUpdatePause } from '../../src/providers/daemon-repeatable-commands.js'
import { OLD_HOST_SWEEP_WAIT_MS, SWEEP_ANSWER_MARGIN_MS, SWEEP_BUDGET_MS, resetSweepHostState, sweepTaskDirsOnce, type TaskStateForSweep } from '../../src/core/task-dir-sweep.js'
import type { TaskDirEntry } from '../../src/providers/task-dir-core.js'

const REPO = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8')
const deferred = <T = void>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }

describe('the host runs one sweep at a time, within a budget', () => {
  it('a second sweep is answered at once while one runs, and the gate opens after, a throw too', async () => {
    const gate = createSweepGate(() => 1_000)
    const first = deferred<string>()
    const running = gate.run('taskdir.remove', () => first.promise)
    expect(await gate.run('taskdir.prune', async () => 'never')).toEqual({ ran: false, running: { cmd: 'taskdir.remove', sinceMs: 1_000 } })
    first.resolve('done')
    expect(await running).toEqual({ ran: true, value: 'done' })
    await expect(gate.run('taskdir.prune', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(gate.running()).toBeNull()
    expect((await gate.run('taskdir.prune', async () => 1)).ran).toBe(true)
  })

  it('stops at its budget or when the signal is aborted; an older leader that names no budget gets one under its own wait', () => {
    let t = 0
    const ac = new AbortController()
    const stop = sweepStop(ac.signal, 10_000, () => t)
    expect(stop()).toBeNull()
    t = 10_000
    expect(stop()).toBe('deadline')
    ac.abort()
    expect(stop()).toBe('handover')
    expect(sweepBudgetMs('taskdir.remove', undefined)).toBeLessThan(120_000)
    expect(sweepBudgetMs('taskdir.prune', undefined)).toBeLessThan(300_000)
    expect(sweepBudgetMs('taskdir.prune', 1)).toBe(MIN_SWEEP_BUDGET_MS)
    expect(sweepBudgetMs('taskdir.prune', 10 ** 9)).toBe(MAX_SWEEP_BUDGET_MS)
  })
})

describe('a sweep never holds an update', () => {
  it('every sweep command yields, and none is a read the pause cuts', () => {
    for (const cmd of [...SWEEP_COMMANDS, 'workspace.pruneBuilds']) {
      expect(yieldsToUpdatePause(cmd), cmd).toBe(true)
      expect(passesUpdatePause(cmd), cmd).toBe(false)
    }
    expect(Object.keys(SWEEP_YIELDS).sort()).toEqual([...SWEEP_COMMANDS, 'workspace.pruneBuilds'].sort())
  })

  it('an open sweep neither refuses the pause nor is left running: the pause stops it and waits for its answer', async () => {
    const d = createDaemonCommandDrain({ passes: passesUpdatePause, yields: yieldsToUpdatePause })
    const sweep = deferred()
    let signal: AbortSignal | undefined
    d.admit(() => { signal = d.stopSignal(); return sweep.promise }, 'taskdir.remove')
    expect(d.holdingCommands()).toEqual([])
    const paused = d.pause()
    expect(signal?.aborted).toBe(true)
    let drained = false
    void paused.drained.then(() => { drained = true })
    // One turn of the loop: every promise that could settle without the sweep's answer has.
    await new Promise((r) => setImmediate(r))
    expect(drained).toBe(false)
    sweep.resolve()
    await paused.drained
    // A pause that is resumed leaves later sweeps a fresh signal.
    paused.resume()
    expect(d.stopSignal().aborted).toBe(false)
    // Work a person started still refuses it, beside a sweep.
    const call = deferred()
    const sweep2 = deferred()
    d.admit(() => sweep2.promise, 'taskdir.prune')
    d.admit(() => call.promise, 'mcp.call')
    expect(() => d.pause()).toThrow('active operations')
    expect(d.holdingCommands()).toEqual(['mcp.call'])
    call.resolve(); sweep2.resolve()
  })

  it('the shutdown stops a sweep too', async () => {
    const d = createDaemonCommandDrain({ yields: yieldsToUpdatePause })
    const signal = d.stopSignal()
    await d.close()
    expect(signal.aborted).toBe(true)
  })
})

describe('the Walnut server and the leader wire it', () => {
  const daemon = read('src/providers/daemon-standalone.ts')
  const leader = read('src/core/task-dir-sweep.ts')
  const body = (src: string, start: string) => {
    const at = src.indexOf(start)
    expect(at, start).toBeGreaterThan(-1)
    return src.slice(at, src.indexOf('\n}\n', at))
  }

  it('every sweep command the Walnut server takes runs under the gate, with the stop signal taken before any await', () => {
    for (const cmd of SWEEP_COMMANDS) {
      const route = daemon.match(new RegExp(`case '${cmd.replace('.', '\\.')}': return (cmd\\w+)\\(`))
      expect(route, cmd).not.toBeNull()
      const handler = body(daemon, `async function ${route![1]}(`)
      expect(handler, cmd).toContain('runSweep(ws, id, cmd, ')
      expect(handler, `${cmd} answers through runSweep only`).not.toMatch(/sendOk\(/)
    }
    const run = body(daemon, 'async function runSweep(')
    expect(run.indexOf('daemonCommands.stopSignal()')).toBeLessThan(run.indexOf('await'))
    expect(run).toContain('sweepGate.run(')
    expect(run).toContain("errorKind: 'sweep_busy'")
    expect(body(daemon, 'async function cmdWorkspacePruneBuilds(')).toMatch(/sweepStop\(daemonCommands\.stopSignal\(\)/)
  })

  it('the leader sends every sweep command through sweepCall, never a bare send', () => {
    for (const cmd of SWEEP_COMMANDS) {
      expect(leader, cmd).not.toMatch(new RegExp(`conn\\.send\\('${cmd.replace('.', '\\.')}'`))
      expect(leader, cmd).toMatch(new RegExp(`sweepCall<[^>]+>\\('${cmd.replace('.', '\\.')}'`))
      expect(Object.hasOwn(SWEEP_BUDGET_MS, cmd), cmd).toBe(true)
    }
  })
})

describe('the leader never starts a sweep command on a host that may still run one', () => {
  const NOW = Date.parse('2026-12-12T22:00:00Z')
  const DAY = 86_400_000
  const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString()
  const dir = (taskId: string, extra: Partial<TaskDirEntry> = {}): TaskDirEntry => ({ taskId, path: `/t/${taskId}`, createdAt: iso(30), lastUsedAt: iso(30), mtimeMs: NOW - 30 * DAY, ...extra })
  const tasks = async (ids: string[]): Promise<TaskStateForSweep[]> => ids.map((id) => ({ id, phase: 'COMPLETE', completed_at: iso(20) }))
  const ALL = ['task-dir-v1', 'task-dir-prune-v1', 'task-dir-prune-builds-v1', 'task-dir-prune-repos-v1', 'host-cache-prune-v2']

  function host(name: string, caps: string[], answer: (cmd: string, p: Record<string, unknown>) => Promise<unknown>, dirs = [dir('a'), dir('b', { removeCheckedAt: iso(1) }), dir('c')]) {
    const sent: Array<{ cmd: string; params: Record<string, unknown>; timeoutMs?: number }> = []
    return {
      sent,
      conn: {
        host: name,
        hasCapability: (c: string) => caps.includes(c),
        send: async (cmd: string, params: Record<string, unknown> = {}, timeoutMs?: number) => {
          if (cmd === 'taskdir.list') return { ok: true, dirs }
          sent.push({ cmd, params, timeoutMs })
          return answer(cmd, params)
        },
      },
    }
  }
  const ok = async (cmd: string) => (cmd === 'taskdir.remove' ? { ok: true, removed: [], kept: [], missing: [] } : { ok: true, pruned: [], kept: [], missing: [] })
  beforeEach(() => resetSweepHostState())

  it('names its budget, waits that plus a margin, and asks the never-looked-at first', async () => {
    const h = host('dev', [...ALL, 'task-dir-sweep-gate-v1'], ok)
    await sweepTaskDirsOnce({ conns: [h.conn], loadTasks: tasks, now: NOW, lowDisk: false, sessionFolders: async () => [] })
    const remove = h.sent.find((s) => s.cmd === 'taskdir.remove')!
    expect(remove.params.budgetMs).toBe(SWEEP_BUDGET_MS['taskdir.remove'])
    expect(remove.timeoutMs).toBe(SWEEP_BUDGET_MS['taskdir.remove'] + SWEEP_ANSWER_MARGIN_MS)
    expect((remove.params.taskIds as Array<{ taskId: string }>).map((t) => t.taskId)).toEqual(['a', 'c', 'b'])
    for (const s of h.sent) expect(s.params.budgetMs, s.cmd).toBe(SWEEP_BUDGET_MS[s.cmd])
  })

  it('a step that timed out ends the host round; a gated host is asked next round, one without the gate is left alone a while', async () => {
    const timeout = async (cmd: string) => { if (cmd === 'taskdir.remove') throw new Error(`daemon command timeout: ${cmd} (180000ms)`); return ok(cmd) }
    const gated = host('dev', [...ALL, 'task-dir-sweep-gate-v1'], timeout)
    const old = host('old', ALL, timeout)
    await sweepTaskDirsOnce({ conns: [gated.conn, old.conn], loadTasks: tasks, now: NOW, lowDisk: false, sessionFolders: async () => [] })
    expect(gated.sent.map((s) => s.cmd)).toEqual(['taskdir.remove'])
    expect(old.sent.map((s) => s.cmd)).toEqual(['taskdir.remove'])
    await sweepTaskDirsOnce({ conns: [gated.conn, old.conn], loadTasks: tasks, now: NOW + 60 * 60_000, lowDisk: false, sessionFolders: async () => [] })
    expect(gated.sent.map((s) => s.cmd)).toEqual(['taskdir.remove', 'taskdir.remove'])
    expect(old.sent).toHaveLength(1)
    await sweepTaskDirsOnce({ conns: [old.conn], loadTasks: tasks, now: NOW + OLD_HOST_SWEEP_WAIT_MS, lowDisk: false, sessionFolders: async () => [] })
    expect(old.sent).toHaveLength(2)
  })

  it("a host's answer that an earlier sweep still runs there ends its round, and is no failure", async () => {
    const busy = async (cmd: string) => (cmd === 'taskdir.remove' ? { ok: false, error: 'taskdir.remove: taskdir.prune from an earlier round still runs here', errorKind: 'sweep_busy' } : ok(cmd))
    const h = host('dev', [...ALL, 'task-dir-sweep-gate-v1'], busy)
    await sweepTaskDirsOnce({ conns: [h.conn], loadTasks: tasks, now: NOW, lowDisk: false, sessionFolders: async () => [] })
    expect(h.sent.map((s) => s.cmd)).toEqual(['taskdir.remove'])
  })

  it('two rounds never sweep one host at once', async () => {
    const gate = deferred<unknown>()
    let open = 0
    let most = 0
    const slow = async (cmd: string) => { open++; most = Math.max(most, open); try { return cmd === 'taskdir.remove' ? await gate.promise : await ok(cmd) } finally { open-- } }
    const h = host('dev', [...ALL, 'task-dir-sweep-gate-v1'], slow)
    const first = sweepTaskDirsOnce({ conns: [h.conn], loadTasks: tasks, now: NOW, lowDisk: false, sessionFolders: async () => [] })
    await vi.waitFor(() => expect(h.sent.length).toBe(1))
    await sweepTaskDirsOnce({ conns: [h.conn], loadTasks: tasks, now: NOW, lowDisk: false, sessionFolders: async () => [] })
    expect(h.sent).toHaveLength(1)
    gate.resolve({ ok: true, removed: [], kept: [], missing: [] })
    await first
    expect(most).toBe(1)
  })
})
