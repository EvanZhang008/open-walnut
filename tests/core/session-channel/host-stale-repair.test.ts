/**
 * A host repairs its own rows whose process is gone (src/core/session-channel/host-stale-repair.ts):
 * the leader's monitor skips a host-run session and no monitor runs on a replica, so without this a
 * CLI killed without a turn end reads `running` forever. Dead on two sweeps in a row, quiet, of an
 * engine whose liveness its id answers: written stopped. "Dead" includes "no answer", which a
 * reconnect's rescue may undo, so a prompt the row was asking is settled only when the process is
 * known gone (runnerLiveness's `gone`). Anything else is left alone.
 */
import { describe, expect, it, vi } from 'vitest'
import { createHostStaleRepair, runnerLiveness } from '../../../src/core/session-channel/host-stale-repair.js'
import type { SessionRecord } from '../../../src/core/types.js'

const NOW = Date.parse('2026-11-22T12:00:00.000Z')
const old = new Date(NOW - 60 * 60_000).toISOString()
const row = (sid: string, over: Partial<SessionRecord> = {}): SessionRecord =>
  ({ claudeSessionId: sid, process_status: 'running', lastActiveAt: old, engine: 'claude', ...over }) as SessionRecord

/** `gone`: the rows whose process is known gone (absent: the dep is not given). */
function harness(rows: SessionRecord[], dead: Set<string>, gone?: (r: SessionRecord) => Promise<boolean>) {
  const writes: Array<{ sid: string; patch: Partial<SessionRecord> }> = []
  const done: string[] = []
  const repair = createHostStaleRepair({
    ownRows: async () => rows,
    alive: async (r) => !dead.has(r.claudeSessionId),
    probes: (r) => r.engine !== 'codex',
    write: async (sid, patch) => { done.push(`write ${sid}`); writes.push({ sid, patch }) },
    ...(gone ? { gone } : {}),
    settle: async (sid, requestId) => { done.push(`settle ${sid} ${requestId}`) },
    now: () => NOW,
  })
  return { repair, writes, done }
}
const asking = (sid: string) => row(sid, { pendingPermission: { requestId: `req-${sid}`, toolName: 'Bash' } as never })

describe('the stale repair of a host\'s own rows', () => {
  it('writes stopped a row dead on two sweeps in a row, and only that one', async () => {
    const rows = [
      row('dead'), row('alive'), row('idle-dead', { process_status: 'idle' }),
      row('fresh-dead', { lastActiveAt: new Date(NOW - 30_000).toISOString() }),
      row('acp-dead', { engine: 'codex' as never }), row('stopped', { process_status: 'stopped' }),
      row('archived-dead', { archived: true }),
    ]
    const { repair, writes } = harness(rows, new Set(['dead', 'idle-dead', 'fresh-dead', 'acp-dead', 'stopped', 'archived-dead']))
    expect(await repair.sweep()).toEqual([])
    expect(writes).toEqual([])
    expect((await repair.sweep()).sort()).toEqual(['dead', 'idle-dead'])
    expect(writes.find((w) => w.sid === 'dead')!.patch).toMatchObject({ process_status: 'stopped', status_reason: 'liveness_check_failed', status_changed_by: 'system' })
  })

  it('a row it writes stopped that was asking, its process known gone: its prompt is settled after the write; a row that asks nothing is only written', async () => {
    const { repair, done } = harness([asking('asking'), row('quiet')], new Set(['asking', 'quiet']), async () => true)
    await repair.sweep()
    expect(done).toEqual([])
    expect((await repair.sweep()).sort()).toEqual(['asking', 'quiet'])
    expect(done).toEqual(['write asking', 'settle asking req-asking', 'write quiet'])
  })

  it('a row dead only for want of an answer (not known gone), or with no way to know: written stopped, its prompt kept for the rescue', async () => {
    for (const gone of [async () => false, async () => { throw new Error('probe failed') }, undefined]) {
      const { repair, done } = harness([asking('asking')], new Set(['asking']), gone)
      await repair.sweep()
      expect(await repair.sweep()).toEqual(['asking'])
      expect(done).toEqual(['write asking'])
    }
  })

  it('a row alive again between two sweeps starts over', async () => {
    const dead = new Set(['flaky'])
    const { repair, writes } = harness([row('flaky')], dead)
    await repair.sweep()
    dead.clear()
    await repair.sweep()
    dead.add('flaky')
    await repair.sweep()
    expect(writes).toEqual([])
    await repair.sweep()
    expect(writes.map((w) => w.sid)).toEqual(['flaky'])
  })
})

describe('runnerLiveness: what a host asks its runner', () => {
  const runner = (answer: boolean | null) => ({
    getOrAttachLiveSession: vi.fn(async (sid: string) => (answer === true ? { sid } : undefined)),
    turnEndProcessAlive: vi.fn(async () => answer),
  })

  it('alive: the runner holds or attaches the process', async () => {
    expect(await runnerLiveness(runner(true)).alive(row('a'))).toBe(true)
    expect(await runnerLiveness(runner(null)).alive(row('a'))).toBe(false)
  })

  it('gone: only a known death; no answer is not known, nor is a row of this machine with no pid to probe', async () => {
    // A local row (no host) with a pid this machine found dead.
    expect(await runnerLiveness(runner(false)).gone(row('a', { pid: 4242 }))).toBe(true)
    // A session on a host: the daemon's answer, whatever the row's pid.
    expect(await runnerLiveness(runner(false)).gone(row('a', { host: 'remote-box' }))).toBe(true)
    // No answer, or alive.
    expect(await runnerLiveness(runner(null)).gone(row('a', { host: 'remote-box' }))).toBe(false)
    expect(await runnerLiveness(runner(true)).gone(row('a', { pid: 4242 }))).toBe(false)
    // A local row with no pid: nothing to probe, and the runner is not asked.
    const none = runner(false)
    expect(await runnerLiveness(none).gone(row('a'))).toBe(false)
    expect(none.turnEndProcessAlive).not.toHaveBeenCalled()
  })
})
