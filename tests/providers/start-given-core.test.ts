/**
 * A task the primary made, started on a host while the primary is away (src/providers/start-given-core.ts),
 * beside the companion's own door to the same machine (leader-start-core.ts), on a stand-in starter and a
 * stand-in companion; the whole on real processes: tests/e2e/hosts-start-while-away-e2e.test.ts.
 *   - both doors at once, and one door twice: one CLI;
 *   - the companion is asked with the task's id alone, after every check here and before anything starts;
 *   - a yes is worth nothing once the lead moved or the primary answers, asked again after the starter's own wait;
 *   - a lost yes starts nothing, and the same start asked again starts once.
 */
import { describe, expect, it } from 'vitest'
import { createLeaderStart, type LeaderStartDeps } from '../../src/providers/leader-start-core.js'
import { createStartGiven, type GiveAnswer, type StartGivenDeps } from '../../src/providers/start-given-core.js'

const HOME = '/fixture/garden-home'
const TASK = 'mtaskbed-0001'
const YES: GiveAnswer = { ok: true, result: { given: true } }

function rig() {
  const ended: string[] = []
  const state = {
    drains: ['start-given', 'task-start-primary', 'task-start-companion'], records: [] as Array<{ sid: string; taskId: string }>,
    lead: { walnutId: 'w', epoch: 2, ownServer: true } as { walnutId: string; epoch: number; ownServer: boolean } | null,
    primaryAnswers: false, linked: true, ran: new Set<string>(), wait: null as null | Promise<void>, checks: 0, clis: [] as Array<{ sid: string; by: unknown; cmd: Record<string, unknown> }>, asked: [] as unknown[][],
    refuse: null as null | { ok: false; error: string; extra: Record<string, unknown> },
    answer: (_a: GiveAnswer): void => {}, finish: (_ok: boolean): void => {},
  }
  const leaderBook = { fence: () => ({ ok: true, home: HOME, epoch: 2 }), backupLead: () => state.lead, drainsFor: () => state.drains }
  const offline = {
    onCompanionMachine: () => true, hostOf: () => 'devbox',
    sessionsOfTask: (_h: string, taskId: string) => state.records.filter((r) => r.taskId === taskId).map((r) => r.sid),
  }
  const entry = {
    primaryAnswers: () => state.primaryAnswers, sessions: () => ({ sessions: [] }),
    start: (_h: string, cmd: { sid: string; taskId: string; check?: boolean }, by: unknown) => {
      if (state.records.some((r) => r.sid === cmd.sid)) return Promise.resolve({ ok: true, result: { sid: cmd.sid, duplicate: true } })
      if (cmd.check) { state.checks++; return Promise.resolve(state.refuse ?? { ok: true, result: { sid: cmd.sid, checked: true } }) }
      // As the starter waits for a start of the primary's coming up here, then goes on (follower-entry-core.ts leaderComing).
      if (state.wait) {
        const wait = state.wait
        state.wait = null
        return wait.then(() => (by as { led(): unknown }).led() ?? entry.start(_h, cmd, by))
      }
      state.clis.push({ sid: cmd.sid, by, cmd })
      return new Promise((resolve) => {
        state.finish = (ok) => {
          if (ok) state.records.push({ sid: cmd.sid, taskId: cmd.taskId })
          resolve(ok ? { ok: true, result: { sid: cmd.sid, taskId: cmd.taskId } } : { ok: false, error: 'follower.start: spawn failed', extra: { errorKind: 'internal' } })
        }
      })
    },
  }
  const starts = createLeaderStart({ leaderBook, offline, entry, modeOf: () => undefined, ended: (h: string) => { ended.push(h) }, log: () => {} } as unknown as LeaderStartDeps)
  const given = createStartGiven({
    leaderBook, offline, entry, starts, neverRan: (sid: string) => !state.ran.has(sid), log: () => {},
    ask: (...args: unknown[]) => { state.asked.push(args); return state.linked ? new Promise<GiveAnswer>((resolve) => { state.answer = resolve }) : null },
  } as unknown as StartGivenDeps)
  const cmd = (sid: string, taskId = TASK) => ({ run: 'task', sid, taskId, title: 'Water bed 1', firstMessage: 'Row 3 is dry', mode: 'bypass' })
  return {
    state, ended, left: () => starts.leftOnItsWay(HOME),
    job: (sid: string, over: Record<string, unknown> = {}) => given.start(HOME, { ...cmd(sid), ...over }),
    phone: (sid: string) => starts.start({ walnutId: 'w', epoch: 2, sid, taskId: TASK, primaryTask: true }, () => true),
  }
}
const step = () => new Promise((r) => setImmediate(r))

describe('a start of the primary\'s own task on a host', () => {
  it('asks the companion with the task\'s id alone, once everything here passed, and starts with the words its server sent', async () => {
    const r = rig()
    const going = r.job('sid-1')
    await step()
    expect([r.state.checks, r.state.asked, r.state.clis]).toEqual([1, [[HOME, TASK]], []])
    r.state.answer(YES)
    await step()
    expect(r.state.clis).toEqual([{ sid: 'sid-1', by: { primaryTask: true, given: true, led: expect.any(Function) }, cmd: expect.objectContaining({ firstMessage: 'Row 3 is dry', mode: 'bypass' }) }])
    r.state.finish(true)
    expect(await going).toMatchObject({ ok: true, result: { sid: 'sid-1' } })
  })

  it('what this host refuses itself is refused before the companion gives anything', async () => {
    const r = rig()
    r.state.refuse = { ok: false, error: 'follower.start: this host is busy', extra: { errorKind: 'throttled' } }
    expect(await r.job('sid-1')).toEqual(r.state.refuse)
    expect([r.state.asked, r.state.clis]).toEqual([[], []])
  })

  it('a start through each door at once is one CLI, whichever came first', async () => {
    const r = rig()
    const going = r.job('sid-1')
    expect(await r.phone('sid-2')).toMatchObject({ ok: false, extra: { errorKind: 'session_exists', existing: 'sid-1' } })
    await step()
    r.state.answer(YES)
    await step()
    r.state.finish(true)
    await going
    expect(r.state.clis.map((c) => c.sid)).toEqual(['sid-1'])

    const other = rig()
    const first = other.phone('sid-2')
    expect(await other.job('sid-1')).toMatchObject({ ok: false, extra: { errorKind: 'session_exists', existing: 'sid-2' } })
    other.state.finish(true)
    await first
    expect([other.state.clis.map((c) => c.sid), other.state.asked]).toEqual([['sid-2'], []])
  })

  it('a yes that came after the lead moved, ended, or the primary answered starts nothing', async () => {
    const moved: Array<[string, (s: ReturnType<typeof rig>['state']) => void, string]> = [
      ['another epoch', (s) => { s.lead = { ...s.lead!, epoch: 3 } }, 'needs_leader'],
      ['no lead', (s) => { s.lead = null }, 'needs_leader'],
      ['the primary answers', (s) => { s.primaryAnswers = true }, 'leader_answers'],
    ]
    for (const [what, move, code] of moved) {
      const r = rig()
      const going = r.job('sid-1')
      await step()
      move(r.state)
      r.state.answer(YES)
      expect(await going, what).toMatchObject({ ok: false, extra: { errorKind: code } })
      expect(r.state.clis, what).toEqual([])
    }
  })

  it('who leads is asked once more after the starter waited for a start of the primary\'s coming up here', async () => {
    const moved: Array<[string, (s: ReturnType<typeof rig>['state']) => void, string | null]> = [
      ['another epoch', (s) => { s.lead = { ...s.lead!, epoch: 3 } }, 'needs_leader'],
      ['no lead', (s) => { s.lead = null }, 'needs_leader'],
      ['the primary answers', (s) => { s.primaryAnswers = true }, 'leader_answers'],
      ['nothing moved', () => {}, null],
    ]
    for (const [what, move, code] of moved) {
      const r = rig()
      let over = () => {}
      r.state.wait = new Promise((resolve) => { over = resolve })
      const going = r.job('sid-1')
      await step()
      r.state.answer(YES)
      await step()
      expect(r.state.clis, what).toEqual([])
      move(r.state)
      over()
      await step()
      if (!code) r.state.finish(true)
      expect(await going, what).toMatchObject(code ? { ok: false, extra: { errorKind: code } } : { ok: true })
      expect(r.state.clis.length, what).toBe(code ? 0 : 1)
    }
  })

  it('a session the primary recorded that never ran here is said as that, not as one on this machine', async () => {
    const r = rig()
    r.state.records.push({ sid: 'sid-recorded', taskId: TASK })
    const never = await r.job('sid-1') as { ok: false; error: string; extra: unknown }
    expect(never).toMatchObject({ ok: false, extra: { errorKind: 'needs_leader', detail: { why: 'session_not_started', nothingStarted: true } } })
    expect(never.error).toMatch(/sid-recorded.*never started on this machine/)
    r.state.ran.add('sid-recorded')
    expect(await r.job('sid-1')).toMatchObject({ ok: false, error: expect.stringContaining('has a session on this machine already'), extra: { errorKind: 'session_exists', existing: 'sid-recorded' } })
    expect([r.state.asked, r.state.clis]).toEqual([[], []])
  })

  it('a lost yes starts nothing and says so; the same start asked again starts once, and once more is that one', async () => {
    const r = rig()
    const lost = r.job('sid-1')
    await step()
    r.state.answer({ ok: false, error: { code: 'hub_timeout', message: 'no answer in time' } })
    const no = await lost
    expect(no).toMatchObject({ ok: false, extra: { errorKind: 'needs_leader', detail: { why: 'start_not_given', nothingStarted: true } } })
    expect((no as { error: string }).error).toContain('the same call is safe to send again')
    const again = r.job('sid-1')
    const beside = r.job('sid-1')
    await step()
    r.state.answer(YES)
    await step()
    r.state.finish(true)
    expect(await again).toMatchObject({ ok: true })
    expect(await beside).toMatchObject({ ok: true, result: { sid: 'sid-1', duplicate: true } })
    expect(await r.job('sid-1')).toMatchObject({ ok: true, result: { duplicate: true } })
    expect([r.state.clis.length, r.state.asked.length]).toEqual([1, 2])
  })

  it('no companion that leads, no link to it, its no, and an older primary: each refused with its words, nothing started', async () => {
    const cases: Array<[string, (r: ReturnType<typeof rig>) => void, GiveAnswer | null, string, RegExp]> = [
      ['not leading', (r) => { r.state.lead = null }, null, 'start_not_given', /does not lead here yet/],
      ['no link', (r) => { r.state.linked = false }, null, 'start_not_given', /did not answer/],
      ['an older companion', () => {}, { ok: false, error: { code: 'hub_unreachable', message: '"start.give" needs the Walnut server' } }, 'start_not_given', /did not answer/],
      ['a no', () => {}, { ok: true, result: { given: false, why: 'given_to_host', message: 'This task\'s start was given to newdev.' } }, 'given_to_host', /given to newdev/],
      ['an older primary', (r) => { r.state.drains = ['task-start'] }, null, 'mac_too_old', /older Walnut/],
    ]
    for (const [what, set, said, why, words] of cases) {
      const r = rig()
      set(r)
      const going = r.job('sid-1')
      await step()
      if (said) r.state.answer(said)
      const a = await going
      expect(a, what).toMatchObject({ ok: false, extra: { errorKind: 'needs_leader', detail: { why, nothingStarted: true } } })
      expect((a as { error: string }).error, what).toMatch(words)
      expect(r.state.clis, what).toEqual([])
    }
  })

  it('a drain of the primary that comes while it is asked for or comes up hears that a record is still to come', async () => {
    const r = rig()
    const going = r.job('sid-1')
    expect([r.left(), r.ended]).toEqual([true, []])
    await step()
    r.state.answer(YES)
    await step()
    expect(r.left()).toBe(true)
    r.state.finish(true)
    await going
    expect([r.ended, r.left()]).toEqual([[HOME], false])
  })
})
