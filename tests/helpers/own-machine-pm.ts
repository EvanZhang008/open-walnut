/**
 * The process manager of the companion's own machine, for the tests of the sessions the companion starts
 * there: a stand-in that keeps the rules of providers/leader-start-core.ts (one session of a task, the same
 * start asked again is that start), and writes down what it was asked. And the primary's copies, filled as
 * its rounds fill them. A test file mocks src/constants.js before it imports this.
 */
import { expect } from 'vitest'
import { CONFIG_KIND, configFollower } from '../../src/core/replication/kinds/config.js'
import { OWN_MACHINE_EXPERIMENT } from '../../src/core/leader/companion-own-server.js'
import { STARTS_SESSIONS_EXPERIMENT } from '../../src/core/leader/own-started.js'

export const BOX = '__cloudbox__'

/** Between two tests: nothing is owed. */
export async function emptyBook(): Promise<void> {
  const { leaveBook, owedStarts } = await import('../../src/core/leader/starts-owed.js')
  for (const s of await owedStarts()) for (const op of [...(s.then ?? []).map((w) => w.opId), s.opId]) await leaveBook(s.taskId, op, { in: 'deleted task', record: 'deleted here' })
}

export function createStandInPm(modes: () => Record<string, string>) {
  /** What it started, what it was asked, and how it answers a start. */
  const pm = {
    asked: [] as Array<Record<string, any>>,
    /** The starts it was only to check. */
    checked: [] as Array<Record<string, any>>,
    commands: [] as Array<Record<string, any>>,
    runs: new Map<string, Record<string, any>>(),
    /** What went into its sessions, in order, each once under its id: its own record, as a real one reads its sessions' streams. */
    into: [] as Array<{ sid: string; id: string; text: string }>,
    /** Starts under way there, by task. */
    starting: new Map<string, string>(),
    modes: modes(),
    /** `lost`: it starts, and its link ends before it answers. `broke`: its start broke off. `failed`: the same, and nothing of it is there. `slow`: under way, no answer yet. `hour`: agents started all it takes from them in an hour. `crowded`: others start there at this moment. */
    start: 'ok' as 'ok' | 'full' | 'hour' | 'crowded' | 'old_primary' | 'lost' | 'broke' | 'failed' | 'slow',
    reset(): void { pm.asked = []; pm.checked = []; pm.commands = []; pm.into = []; pm.start = 'ok'; pm.starting.clear(); pm.modes = modes() },
  }
  /** False: a session has it already. */
  const take = (sid: string, id: string, text: string): boolean => {
    if (pm.into.some((w) => w.sid === sid && w.id === id)) return false
    pm.into.push({ sid, id, text })
    return true
  }
  /** What goes to a session that is there: a message of one id is in it once. */
  function toSession(cmd: Record<string, any>): Record<string, unknown> | undefined {
    const run = pm.runs.get(String(cmd.sid))
    if (cmd.cmd === 'markers.find') return { found: (cmd.ids as string[]).filter((id) => pm.into.some((w) => w.sid === cmd.sid && w.id === id)), complete: true, ordered: true }
    if (!run) return undefined
    if (cmd.cmd === 'status') return { exists: true, alive: run.state !== 'stopped', sendMarkers: true }
    if (cmd.cmd === 'send') { take(run.sid, String(cmd.markers?.[0]?.messageId), String(cmd.message)); return {} }
    if (cmd.cmd === 'bridgeResume') {
      run.state = 'working'
      return take(run.sid, String(cmd.messageId), String(cmd.message)) ? { pid: 4242 } : { duplicate: true }
    }
    return undefined
  }
  function answer(cmd: Record<string, any>, alias: string): Record<string, unknown> | 'silent' | null | undefined {
    if (alias !== BOX) return undefined
    pm.commands.push(cmd)
    if (cmd.cmd === 'leader.sessions') return { sessions: [...pm.runs.values()], starting: [...pm.starting].map(([taskId, sid]) => ({ sid, taskId })), modes: pm.modes }
    if (cmd.cmd !== 'leader.start') return toSession(cmd)
    ;(cmd.check === true ? pm.checked : pm.asked).push(cmd)
    const no = (errorKind: string, error: string, extra: Record<string, unknown> = {}) => ({ ok: false, errorKind, error, ...extra })
    if (pm.start === 'full') return no('needs_leader', 'this machine runs its live session limit (2); it starts once your Mac is back', { detail: { why: 'machine_full' }, nothingStarted: true })
    if (pm.start === 'crowded') return no('throttled', 'other sessions are starting on this host', { retryAfterMs: 5_000, nothingStarted: true })
    if (pm.start === 'hour') return no('throttled', 'agents started 10 sessions on this host in the last hour, which is the most it takes from them; the next one can start at 14:20 UTC, in 42 min', { detail: { why: 'agent_starts_hour' }, retryAfterMs: 42 * 60_000, nothingStarted: true })
    if (pm.start === 'old_primary') return no('needs_leader', 'your Mac runs an older Walnut that cannot take over a session started on the cloud companion\'s machine', { nothingStarted: true })
    const other = [...pm.runs.values()].find((r) => r.taskId === cmd.taskId && r.sid !== cmd.sid)
    if (other) return no('session_exists', 'this task has a session on this machine already', { existing: other.sid })
    if (cmd.check === true) return { sid: cmd.sid, checked: true }
    if (pm.start === 'failed') return no('internal', 'spawn failed')
    if (pm.start === 'slow') { pm.starting.set(cmd.taskId, cmd.sid); return 'silent' }
    const again = pm.runs.has(cmd.sid)
    pm.runs.set(cmd.sid, { sid: cmd.sid, taskId: cmd.taskId, title: cmd.title, cwd: cmd.cwd, mode: cmd.mode, startedAt: Date.now(), state: 'working' })
    if (!again) take(cmd.sid, String(cmd.messageId), String(cmd.firstMessage))
    if (pm.start === 'lost') return null
    if (pm.start === 'broke') return no('internal', 'spawn failed')
    return { sid: cmd.sid, taskId: cmd.taskId, mode: cmd.mode, cwd: cmd.cwd, ...(again ? { duplicate: true } : {}) }
  }
  return { pm, answer }
}

/** One whole round of a kind's copy. */
export async function fillCopy(kind: { key(r: never): string; hash(r: never): string }, f: { sync(x: never): Promise<unknown>; put(x: never): Promise<unknown> }, rows: unknown[]): Promise<void> {
  await f.sync({ entries: rows.map((r) => ({ k: kind.key(r as never), h: kind.hash(r as never) })), asOf: Date.now() } as never)
  expect(await f.put({ rows, last: true } as never)).toMatchObject({ ok: true })
}

/** The primary's switch, as the copy of its settings says it. */
export const startsSwitch = (on: boolean): Promise<void> => fillCopy(CONFIG_KIND as never, configFollower() as never, [{ key: 'experimental', value: { [OWN_MACHINE_EXPERIMENT]: true, [STARTS_SESSIONS_EXPERIMENT]: on } }])
