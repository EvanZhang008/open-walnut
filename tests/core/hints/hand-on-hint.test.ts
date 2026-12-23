/**
 * The `hand-on` message hint (hint-registry.ts, core/org/core-instructions.ts ORG_HAND_ON_HINT): how Main, every VP and
 * a Pure leader get a fact without doing the work, said at a session's start. From 11-03 to 12-22 it came back every 3
 * messages and after a compaction; 2026-12-22, the user: "every turn reminds you, I think that is a waste". After a
 * compaction the readback says it (sessions/open-items.ts), and the 3rd command inside a turn the org work hook
 * (tests/providers/org-work-guard-hook.test.ts). A worker, an ask and a plain task never hear it.
 */
import { describe, expect, it } from 'vitest'
import type { SessionHintState, Task } from '../../../src/core/types.js'
import { effectiveHints, findHint, validateHintSettings } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, hintTargetOf, planHints } from '../../../src/core/hints/hint-send.js'
import { ORG_HAND_ON_HINT } from '../../../src/core/org/core-instructions.js'

type Rec = { claudeSessionId: string; output_mode: 'markdown'; hintState?: SessionHintState; lastCompactUuid?: string }
const task = (t: Partial<Task>): Task => ({ id: 'x', title: 'X', phase: 'IN_PROGRESS', status: 'in_progress', project: 'Marina', ...t }) as Task
const VP = task({ id: 'vp', org_role: 'lead' })
const MAIN = task({ id: 'main', org_role: 'main', project: 'Main' })

function send(rec: Rec, owner: Task, opts: { afterCompaction?: boolean; config?: unknown } = {}): string[] {
  const config = (opts.config ?? { session: {} }) as never
  const plan = planHints({ hints: effectiveHints(config), target: hintTargetOf(rec.claudeSessionId, owner), record: rec, config, ...(opts.afterCompaction ? { afterCompaction: true } : {}) })
  rec.hintState = advanceHintState(rec.hintState, rec, plan.told, { now: Date.now(), ...(opts.afterCompaction ? { byHook: true, count: false } : {}) })
  return plan.carried.filter((h) => h.kind === 'hand-on').map((h) => h.text)
}

describe('the hand-on hint', () => {
  it('is a built-in for Main and the leads (and a Pure leader by its own switch), at session start only', () => {
    const h = findHint({ session: {} }, 'hand-on')!
    expect(h).toMatchObject({ enabled: true, placement: 'after' })
    expect(h.triggers).toEqual(['session_start'])
    expect(h.audience.roles).toEqual(['main', 'lead'])
  })

  it('a VP hears it on its first message and never again, a compaction included', () => {
    const rec: Rec = { claudeSessionId: 's1', output_mode: 'markdown' }
    const sent = Array.from({ length: 7 }, () => send(rec, VP))
    expect(sent).toEqual([[ORG_HAND_ON_HINT], [], [], [], [], [], []])
    rec.lastCompactUuid = 'compact-1'
    expect(send(rec, VP)).toEqual([])
    expect(send(rec, VP, { afterCompaction: true })).toEqual([])
    expect(send({ claudeSessionId: 's2', output_mode: 'markdown' }, MAIN)).toEqual([ORG_HAND_ON_HINT])
  })

  it('a person may still turn the repeat on in Settings', () => {
    const config = { session: { hints: { 'hand-on': validateHintSettings('hand-on', { triggers: ['session_start', 'every_n_turns'], every_turns: 3 }) } } }
    const rec: Rec = { claudeSessionId: 's3', output_mode: 'markdown' }
    expect(Array.from({ length: 7 }, () => send(rec, VP, { config }).length)).toEqual([1, 0, 0, 1, 0, 0, 1])
  })

  it('a worker, an ask and a plain task never hear it', () => {
    for (const owner of [task({ parent_task_id: 'vp' }), task({ walnut_agent: true }), task({})]) {
      const rec: Rec = { claudeSessionId: `w-${owner.parent_task_id ?? owner.walnut_agent ?? 'p'}`, output_mode: 'markdown' }
      expect(Array.from({ length: 7 }, () => send(rec, owner)).flat()).toEqual([])
      expect(send(rec, owner, { afterCompaction: true })).toEqual([])
    }
  })

  it('turned off in Settings, it is not sent; a widened audience still never tells a worker it is a VP', () => {
    const off = { session: { hints: { 'hand-on': validateHintSettings('hand-on', { enabled: false }) } } }
    const rec: Rec = { claudeSessionId: 's4', output_mode: 'markdown' }
    expect(send(rec, VP, { config: off })).toEqual([])
    const everyone = { session: { hints: { 'hand-on': validateHintSettings('hand-on', { audience: {} }) } } }
    const w: Rec = { claudeSessionId: 's5', output_mode: 'markdown' }
    expect(send(w, task({ parent_task_id: 'vp' }), { config: everyone })).toEqual([])
  })
})
