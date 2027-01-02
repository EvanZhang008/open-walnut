/**
 * The rules of `leader.start` and `leader.sessions` (src/providers/leader-start-core.ts) that need a start held
 * half way, on a stand-in starter; everything else runs on a real process manager
 * (tests/integration/leader-start-twins.test.ts):
 *   - a start under way is in `starting` from its first moment until its record is in the journal or it failed,
 *     so there is no moment at which a start that goes on is in neither list;
 *   - the same start asked again is never refused for what the primary says now: it is that start.
 */
import { describe, expect, it } from 'vitest'
import { createLeaderStart, type LeaderStartDeps } from '../../src/providers/leader-start-core.js'

const HOME = '/fixture/marina-home'
const TASK = 'mtaskrope-0001'

function rig() {
  const ended: string[] = []
  const state = { drains: ['task-start-companion'], records: [] as Array<{ sid: string; taskId: string }>, calls: 0, finish: (_ok: boolean): void => {} }
  const deps = {
    leaderBook: { fence: () => ({ ok: true, home: HOME, epoch: 2 }), backupLead: () => ({ ownServer: true }), drainsFor: () => state.drains },
    offline: {
      onCompanionMachine: () => true, hostOf: () => '__cloudbox__',
      sessionsOfTask: (_home: string, taskId: string) => state.records.filter((r) => r.taskId === taskId).map((r) => r.sid),
      startedRuns: () => state.records.map((r) => ({ ...r, title: 'Count the ropes', cwd: '/srv/dock', mode: 'default', startedAt: 1 })),
    },
    entry: {
      sessions: () => ({ sessions: [] }),
      start: (_home: string, cmd: { sid: string; taskId: string }) => {
        if (++state.calls > 1) return Promise.resolve({ ok: true, result: { sid: cmd.sid, duplicate: true } })
        return new Promise((resolve) => {
          state.finish = (ok) => {
            if (ok) state.records.push({ sid: cmd.sid, taskId: cmd.taskId })
            resolve(ok ? { ok: true, result: { sid: cmd.sid } } : { ok: false, error: 'follower.start: spawn failed', extra: { errorKind: 'internal' } })
          }
        })
      },
    },
    modeOf: () => undefined, ended: (home: string) => { ended.push(home) }, log: () => {},
  } as unknown as LeaderStartDeps
  const core = createLeaderStart(deps)
  const list = (home = HOME) => {
    const r = core.sessions({ walnutId: 'w', epoch: 2 }, (h) => h === home) as { ok: true; result: { sessions: Array<{ sid: string }>; starting: unknown[] } }
    return [r.result.starting, r.result.sessions.map((s) => s.sid)]
  }
  return { state, list, ended, left: () => core.leftOnItsWay(HOME), start: (sid: string, taskId = TASK) => core.start({ walnutId: 'w', epoch: 2, sid, taskId }, () => true) }
}

describe('the sessions the primary started itself right before it fell silent', () => {
  it('are listed beside the runs, each once, back to a minute before its last word', () => {
    const asked: number[] = []
    const core = createLeaderStart({
      leaderBook: { fence: () => ({ ok: true, home: HOME, epoch: 2 }), primaryAgeMs: () => 20_000 },
      offline: { onCompanionMachine: () => true, startedRuns: () => [{ sid: 'run-1', taskId: TASK, title: 'Count the ropes', cwd: '/srv/dock', mode: 'default', startedAt: 1 }] },
      entry: { sessions: () => ({ sessions: [] }) },
      modeOf: () => undefined, log: () => {},
      startedSince: (_home: string, since: number) => {
        asked.push(Date.now() - since)
        return [{ sid: 'run-1', taskId: TASK, startedAt: 2, state: 'idle' }, { sid: 'own-1', taskId: 'mtaskrope-0002', cwd: '/srv/dock', mode: 'plan', startedAt: 3, state: 'working' }]
      },
    } as unknown as LeaderStartDeps)
    const r = core.sessions({ walnutId: 'w', epoch: 2 }, () => true) as { ok: true; result: { sessions: unknown[]; modes: unknown } }
    expect(r.result.sessions).toEqual([expect.objectContaining({ sid: 'run-1', title: 'Count the ropes' }), { sid: 'own-1', taskId: 'mtaskrope-0002', cwd: '/srv/dock', mode: 'plan', startedAt: 3, state: 'working', primary: true }])
    expect(r.result.modes).toEqual({ 'own-1': 'plan' })
    expect(Math.round(asked[0]! / 1_000)).toBe(80)
    // The companion's copy is older than that (this process manager started a moment ago): back to a minute before the copy.
    core.sessions({ walnutId: 'w', epoch: 2, since: Date.now() - 300_000 }, () => true)
    // A newer copy, or no time at all, leaves nothing out.
    core.sessions({ walnutId: 'w', epoch: 2, since: Date.now() }, () => true)
    core.sessions({ walnutId: 'w', epoch: 2, since: 'soon' }, () => true)
    expect(asked.slice(1).map((ms) => Math.round(ms / 1_000))).toEqual([360, 80, 80])
  })
})

describe('leader.start half way', () => {
  it('the lead is asked again after the starter waited: one that ended meanwhile starts nothing', async () => {
    for (const leads of [true, false]) {
      const state = { epoch: 2, clis: 0, over: () => {} }
      const wait = new Promise<void>((resolve) => { state.over = resolve })
      const core = createLeaderStart({
        leaderBook: { fence: (_w: unknown, epoch: number) => (epoch === state.epoch ? { ok: true, home: HOME, epoch } : { ok: false, code: 'stale_epoch', message: 'another epoch' }), backupLead: () => ({ ownServer: true }), drainsFor: () => ['task-start-companion'] },
        offline: { onCompanionMachine: () => true, hostOf: () => '__cloudbox__', sessionsOfTask: () => [] },
        entry: { start: (_h: string, cmd: { sid: string }, by: { led(): unknown }) => wait.then(() => by.led() ?? (state.clis++, { ok: true, result: { sid: cmd.sid } })) },
        modeOf: () => undefined, log: () => {},
      } as unknown as LeaderStartDeps)
      const going = core.start({ walnutId: 'w', epoch: 2, sid: 'rope-1', taskId: TASK }, () => true)
      if (!leads) state.epoch = 3
      state.over()
      expect(await going).toMatchObject(leads ? { ok: true } : { ok: false, extra: { errorKind: 'stale_epoch', nothingStarted: true } })
      expect(state.clis).toBe(leads ? 1 : 0)
    }
  })

  it('a start is in one of the two lists for as long as it goes on, and in neither once it failed', async () => {
    for (const ok of [true, false]) {
      const r = rig()
      expect(r.list()).toEqual([[], []])
      const going = r.start('sid-1')
      expect(r.list()).toEqual([[{ sid: 'sid-1', taskId: TASK }], []])
      // Asked again meanwhile: the first one's entry stays until the first one is over.
      await r.start('sid-1')
      expect(r.list()[0]).toEqual([{ sid: 'sid-1', taskId: TASK }])
      r.state.finish(ok)
      // Its record is there before its entry goes.
      expect(r.list()).toEqual([[{ sid: 'sid-1', taskId: TASK }], ok ? ['sid-1'] : []])
      await going
      expect(r.list()).toEqual([[], ok ? ['sid-1'] : []])
    }
  })

  it('a drain of the primary hears that one is under way, and is told to come again once it is over, with a record or without', async () => {
    for (const ok of [true, false]) {
      const r = rig()
      expect(r.left()).toBe(false)
      const going = r.start('sid-1')
      expect([r.left(), r.ended]).toEqual([true, []])
      r.state.finish(ok)
      await going
      expect([r.ended, r.left()]).toEqual([[HOME], false])
      // Nobody asked while the next one was under way: nobody is told.
      const next = r.start('sid-2', 'mtaskrope-0002')
      await next
      expect(r.ended).toEqual([HOME])
    }
  })

  it('the same start asked again for a primary that is an older one by now: that start, under way or done; any other is refused', async () => {
    const r = rig()
    const going = r.start('sid-1')
    r.state.drains = []
    expect(await r.start('sid-1')).toMatchObject({ ok: true })
    r.state.finish(true)
    await going
    expect(await r.start('sid-1')).toMatchObject({ ok: true })
    expect(await r.start('sid-2')).toMatchObject({ ok: false, extra: { errorKind: 'session_exists', existing: 'sid-1' } })
    expect(await r.start('sid-3', 'mtaskrope-0002')).toMatchObject({ ok: false, extra: { nothingStarted: true, detail: { why: 'mac_too_old' } } })
    expect(r.state.calls).toBe(3)
  })
})
