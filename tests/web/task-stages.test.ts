/**
 * Where a task's stretches on other engines stand in the chat of one of its sessions (web/src/components/
 * sessions/task-stages.ts): the conversation reads in the order it happened.
 */
import { describe, expect, it } from 'vitest'
import { placeStages, taskStages, type StageRowLike } from '../../web/src/components/sessions/task-stages'
import { carriedWords, turnsText } from '../../web/src/components/sessions/switch-head'
import type { TaskSessionRow } from '../../web/src/api/engine-switch'

/** Minute `m` (and seconds) of one made-up hour. */
const at = (m: number, s = 0) => new Date(Date.UTC(2026, 9, 20, 10, m, s)).toISOString()
const row = (id: string, start: number, over: Partial<TaskSessionRow> = {}): TaskSessionRow => ({
  session_id: id, engine: id.split('-')[0], model: null, host: null, cwd: null, started_at: at(start), last_active_at: null,
  message_count: 1, process_status: 'stopped', active: false, ...over,
})
const from = (id: string, start: number, over: Record<string, unknown> = {}) => ({
  switched_from: { session_id: id, engine: id.split('-')[0], model: null, at: at(start), carried_turns: 1, trimmed_turns: 0, compacted: false, transcript_path: null, ...over },
})
const resume = (id: string, when: number, turns: number | null = null) => ({ session_id: id, engine: id.split('-')[0], at: at(when), carried_turns: turns ?? 1, from_turns: turns })
const said = (m: number, role = 'user', hint = false): StageRowLike => ({ role, timestamp: at(m, 5), ...(hint ? { hints: [{ kind: 'engine-switch' }] } : {}) })
/** index -> the sessions drawn there. */
const shown = (p: ReturnType<typeof placeStages>) => ({
  top: p.top?.stages.map((s) => s.row.session_id) ?? [],
  at: Object.fromEntries([...p.at].map(([i, g]) => [i, g.stages.map((s) => s.row.session_id)])),
})

describe('placeStages', () => {
  it('back on an engine used before: the other engine\'s part stands between, never above the first message', () => {
    const stages = taskStages([
      row('claude-1', 0, { active: true, resumed: resume('codex-1', 20, 2), resumes: [resume('codex-1', 20, 2)] }),
      row('codex-1', 10, { superseded_by: 'claude-1', ...from('claude-1', 10, { from_turns: 2 }) }),
    ])
    const messages = [said(1), said(2, 'assistant'), said(5), said(6, 'assistant'), said(20, 'user', true), said(21, 'assistant')]
    const placed = placeStages(stages, 'claude-1', messages, true)
    expect(shown(placed)).toEqual({ top: [], at: { 4: ['codex-1'] } })
    expect(placed.at.get(4)?.back).toMatchObject({ kind: 'resumed', missed: 2 })
    expect(placed.at.get(4)?.stages[0].turns).toBe(2)
  })

  it('several goings and comings: each part where it ran, one session cut into its parts', () => {
    const rows = [
      row('claude-1', 0, { active: true, resumes: [resume('codex-1', 20, 1), resume('codex-1', 40, 3)] }),
      row('codex-1', 10, { ...from('claude-1', 10), resumes: [resume('claude-1', 30, 1)] }),
    ]
    const stages = taskStages(rows)
    expect(stages.map((s) => [s.row.session_id, s.turns])).toEqual([['claude-1', null], ['codex-1', 1], ['claude-1', 1], ['codex-1', 3], ['claude-1', null]])
    const messages = [said(1), said(20, 'user', true), said(22, 'assistant'), said(40, 'user', true)]
    expect(shown(placeStages(stages, 'claude-1', messages, true)).at).toEqual({ 1: ['codex-1'], 3: ['codex-1'] })
    // The two parts of the Codex session meet between its leaving (20) and its coming back (30).
    expect(new Date(stages[1].to!).toISOString()).toBe(at(25))
    expect(stages[3].from).toBe(stages[1].to)
    // In the Codex session's own chat: the first Claude part above it, the second one between.
    const codex = placeStages(stages, 'codex-1', [said(10, 'user', true), said(11, 'assistant'), said(30, 'user', true)], true)
    expect(shown(codex)).toEqual({ top: ['claude-1'], at: { 2: ['claude-1'], 3: ['claude-1'] } })
  })

  it('back with no message yet: the newest part is the last thing in the chat', () => {
    const stages = taskStages([row('claude-1', 0, { active: true, resumes: [resume('codex-1', 20, 1)] }), row('codex-1', 10, from('claude-1', 10))])
    expect(shown(placeStages(stages, 'claude-1', [said(1), said(2, 'assistant')], true)).at).toEqual({ 2: ['codex-1'] })
  })

  it('a part whose place is in rows not loaded yet waits for them', () => {
    const stages = taskStages([row('claude-1', 0, { active: true, resumes: [resume('codex-1', 20, 1)] }), row('codex-1', 10, from('claude-1', 10))])
    expect(placeStages(stages, 'claude-1', [said(25), said(26, 'assistant')], false).at.size).toBe(0)
    expect(shown(placeStages(stages, 'claude-1', [said(1), said(20, 'user', true), said(25)], false)).at).toEqual({ 1: ['codex-1'] })
    // The first row loaded is the one that came back: its place is known.
    expect(shown(placeStages(stages, 'claude-1', [said(20, 'user', true), said(25)], false)).at).toEqual({ 0: ['codex-1'] })
  })

  it('a machine whose clock is off still has the part before the message that came back', () => {
    const stages = taskStages([row('claude-1', 0, { active: true, resumes: [resume('codex-1', 11, 1)] }), row('codex-1', 10, from('claude-1', 10))])
    // A minute fast: the answer before the switch is stamped after it. A minute slow: the message that came back before it.
    const fast = [said(1), { role: 'assistant', timestamp: at(10, 50) }, { role: 'user', timestamp: at(12, 5), hints: [{ kind: 'engine-switch' }] }]
    const slow = [said(1), { role: 'assistant', timestamp: at(8, 50) }, { role: 'user', timestamp: at(10, 5), hints: [{ kind: 'engine-switch' }] }]
    for (const messages of [fast, slow]) expect(shown(placeStages(stages, 'claude-1', messages, true)).at).toEqual({ 2: ['codex-1'] })
  })

  it('a record that kept only the newest resume: the older part is placed by the rows\' times', () => {
    const stages = taskStages([
      row('claude-1', 0, { active: true, resumed: resume('codex-1', 40) }),
      row('codex-1', 10, { ...from('claude-1', 10), resumed: resume('claude-1', 30) }),
    ])
    const messages = [said(1), said(20, 'user', true), said(22, 'assistant'), said(40, 'user', true)]
    expect(shown(placeStages(stages, 'claude-1', messages, true)).at).toEqual({ 1: ['codex-1'], 3: ['codex-1'] })
  })

  it('parts with nothing of this session between them are one group, in time order, the empty ones left out', () => {
    const stages = taskStages([
      // Listed out of order: a second session of one engine started before the first one of another.
      row('claude-2', 30, { active: true, ...from('codex-1', 30, { carried: 'summary', from_turns: 4 }) }),
      row('codex-1', 20, from('opencode-1', 20, { from_turns: 0 })),
      row('claude-1', 0),
      row('opencode-1', 10, from('claude-1', 10, { from_turns: 2 })),
    ])
    const placed = placeStages(stages, 'claude-2', [said(30, 'user', true)], true)
    expect(shown(placed)).toEqual({ top: ['claude-1', 'codex-1'], at: {} })
    expect(placed.top?.stages.map((s) => s.turns)).toEqual([2, 4])
    expect(placed.top?.back).toMatchObject({ kind: 'started', carried: 'summary' })
  })

  it('a session nothing was said in leaves no gap: the two parts of the one it stood between are one', () => {
    // OpenCode was tried twice with no message (the first time its record does not say how many turns it had).
    const stages = taskStages([
      row('claude-1', 0, { resumes: [resume('opencode-1', 20)] }),
      row('opencode-1', 10, { active: true, ...from('claude-1', 10, { from_turns: 3 }), resumes: [resume('claude-1', 30, 4)] }),
    ])
    const placed = placeStages(stages, 'opencode-1', [said(30, 'user', true)], true)
    expect(shown(placed)).toEqual({ top: ['claude-1'], at: {} })
    expect(placed.top?.stages[0]).toMatchObject({ turns: 7, from: null, to: null })
    expect(placed.top?.back).toMatchObject({ kind: 'resumed', missed: 4 })
  })

  it('a part whose session never got a message is none, also where no switch counted its turns', () => {
    const rows = [
      row('claude-1', 0, { active: true, resumes: [resume('opencode-1', 20)] }),
      row('opencode-1', 10, { no_turns: true, ...from('claude-1', 10, { from_turns: 1 }) }),
    ]
    // This session's own words go on, with no line between them.
    expect(shown(placeStages(taskStages(rows), 'claude-1', [said(1), said(2, 'assistant'), said(25)], true))).toEqual({ top: [], at: {} })
  })

  it('the group that ends with the task\'s last words says so, until something is said after it', () => {
    const first = taskStages([row('claude-1', 0), row('codex-1', 10, { active: true, ...from('claude-1', 10, { from_turns: 2 }) })])
    expect(placeStages(first, 'codex-1', [], true).top?.newest).toBe(true)
    expect(placeStages(first, 'codex-1', [said(11)], true).top?.newest).toBeUndefined()
    const back = taskStages([row('claude-1', 0, { active: true, resumes: [resume('codex-1', 20, 1)] }), row('codex-1', 10, from('claude-1', 10))])
    expect(placeStages(back, 'claude-1', [said(1), said(2, 'assistant')], true).at.get(2)?.newest).toBe(true)
    expect(placeStages(back, 'claude-1', [said(1), said(2, 'assistant'), said(21)], true).at.get(2)?.newest).toBeUndefined()
    // In the chat of a session the task left, what came later is not its end.
    expect(placeStages(first, 'claude-1', [said(1)], true).at.get(1)?.newest).toBeUndefined()
  })
})

describe('what the line says', () => {
  it('all a session knew is the whole conversation only when it was given the whole itself', () => {
    const entries = (first: string) => taskStages([
      row('claude-1', 0), row('codex-1', 10, from('claude-1', 10, { carried: first })),
      row('opencode-1', 20, from('codex-1', 20, { carried: 'whole' })), row('claude-2', 30, { active: true, ...from('opencode-1', 30, { carried: 'whole' }) }),
    ]).slice(1).map((s) => s.entry.carried)
    expect(entries('whole')).toEqual(['whole', 'whole', 'whole'])
    expect(entries('summary')).toEqual(['summary', 'known', 'known'])
    // Cut to fit on the way: what came after it holds the same cut text, never a summary nor the whole.
    expect(entries('part')).toEqual(['part', 'part', 'part'])
    expect(carriedWords({ kind: 'started', at: at(1), carried: 'known' })).toBe('the last summary and what came after it went along')
  })

  it('a conversation compacted before the switch went along from its summary on', () => {
    const entries = taskStages([
      row('claude-1', 0), row('codex-1', 10, from('claude-1', 10, { carried: 'whole', compacted: true })),
      row('opencode-1', 20, { active: true, ...from('codex-1', 20, { carried: 'whole' }) }),
    ]).slice(1).map((s) => s.entry.carried)
    expect(entries).toEqual(['known', 'known'])
  })

  it('names what went along, never a count of turns for it', () => {
    const started = (over: object) => carriedWords({ kind: 'started', at: at(1), ...over })
    expect(started({ carried: 'whole' })).toBe('the whole conversation went along')
    expect(started({ carried: 'summary' })).toBe('a summary of the conversation went along')
    expect(started({ carried: 'part', trimmed: 1 })).toBe('only the newest part went along (1 turn left out to fit)')
    expect(started({ carried: null })).toBe('')
    expect(carriedWords({ kind: 'resumed', at: at(1), missed: 1 })).toBe('the 1 turn it missed went along')
    expect(carriedWords({ kind: 'resumed', at: at(1), missed: 0 })).toBe('nothing was missed')
  })
  it('counts one turn as one', () => { expect([turnsText(1), turnsText(3)]).toEqual(['1 turn', '3 turns']) })
})
