/**
 * A leader's status carries its subtasks' questions for the user (rollUpAsks in
 * src/core/user-status.ts, 2026-10-31: asks roll up level by level), and agents read them on the
 * leader's task_list row as `asks_below` (src/ops/tasks.ts). Pure.
 */
import { describe, it, expect } from 'vitest'
import { rollUpAsks, ROLLED_ASKS_MAX, type UserStatus } from '../../src/core/user-status.js'
import { LEFT_BELOW_MAX, LEFT_FOR_YOU } from '../../src/core/action-needed.js'
import { leanTaskRow } from '../../src/ops/tasks.js'

const needs = (ask: string, extra: Partial<UserStatus> = {}): UserStatus => ({ state: 'needs', source: 'session', ask, checkedAt: '2026-10-31T10:00:00.000Z', unverified: true, ...extra }) as UserStatus

describe('rollUpAsks', () => {
  it('carries each open subtask\'s own ask, then the ones it carries, naming the way up', () => {
    const asks = rollUpAsks([
      { id: 'w1', title: 'Parser', user_status: { ...needs('Which format?'), asks: [{ id: 'd1', title: 'Lexer', ask: 'Keep tabs?' }] } },
      { id: 'w2', title: 'Docs', phase: 'COMPLETE', user_status: needs('Publish?') },
      { id: 'w3', title: 'Snoozed', user_status: needs('Later?', { snoozed: { until: '2026-11-05' } } as never) },
      { id: 'w4', title: 'Busy', user_status: { state: 'working' } as UserStatus },
    ])
    expect(asks).toEqual([
      { id: 'w1', title: 'Parser', ask: 'Which format?', checkedAt: '2026-10-31T10:00:00.000Z' },
      { id: 'd1', title: 'Lexer', ask: 'Keep tabs?', via: 'w1' },
    ])
    // Its age is read at the asking task: a clock passing rewrites no leader.
    expect(asks[0]).not.toHaveProperty('unverified')
  })

  it('carries everything a close left him: not one he put aside, nor a letter, which is asked at its own place', () => {
    const line = (summary: string, more: object = {}) => ({ kind: 'ask', id: `w1#${summary}`, summary, ...more })
    const [below] = rollUpAsks([{ id: 'w1', title: 'Shed', user_status: needs('Order the netting', { actions: [
      line('Order the netting', { left: true }), line('Oil the hinge', { left: true }), line('A letter of its own', { kind: 'letter' }), line('Name the gate', { left: true, snoozedUntil: '2126-01-01T00:00:00.000Z' }),
    ] } as never) }])
    expect(below).toMatchObject({ ask: 'Order the netting', also: ['Oil the hinge'] })
    expect((leanTaskRow({ id: 'lead', title: 'Lead', phase: 'IN_PROGRESS', project: 'Garden', user_status: { state: 'working', asks: [below] } }) as { asks_below: unknown }).asks_below)
      .toEqual([{ id: 'w1', title: 'Shed', ask: 'Order the netting; Oil the hinge' }])
  })

  it('says once where the things a close left come from, cuts each, and counts those past the cap', () => {
    const steps = Array.from({ length: LEFT_BELOW_MAX + 3 }, (_, i) => `${LEFT_FOR_YOU}${i === 1 ? 'x'.repeat(900) : `step ${i}`}`)
    const [below] = rollUpAsks([{ id: 'w1', title: 'Shed', user_status: needs(steps[0]!, { actions: steps.map((summary, i) => ({ kind: 'ask', id: `s${i}`, summary, left: true })) } as never) }])
    expect(below!.ask).toBe(steps[0])
    expect(below!.also).toHaveLength(LEFT_BELOW_MAX + 1)
    expect(below!.also![0]).toHaveLength(300)
    expect(below!.also!.slice(1, 3)).toEqual(['step 2', 'step 3'])
    expect(below!.also!.at(-1)).toBe('and 2 more')
    // A question first: the list after it opens with where it comes from.
    const [asked] = rollUpAsks([{ id: 'w2', title: 'Pots', user_status: needs('Which pots?', { actions: steps.slice(2, 4).map((summary, i) => ({ kind: 'ask', id: `s${i}`, summary, left: true })) } as never) }])
    expect(asked!.also).toEqual([`${LEFT_FOR_YOU}step 2`, 'step 3'])
  })

  it('never carries its own ask back up a parent loop, never one twice, and at most the cap', () => {
    const loop = rollUpAsks([{ id: 'b', title: 'B', user_status: { ...needs('B?'), asks: [{ id: 'a', title: 'A', ask: 'A?' }, { id: 'b', title: 'B', ask: 'B?' }] } }], 'a')
    expect(loop.map((x) => x.id)).toEqual(['b'])
    const many = rollUpAsks(Array.from({ length: ROLLED_ASKS_MAX + 5 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, user_status: needs(`Q${i}?`) })))
    expect(many).toHaveLength(ROLLED_ASKS_MAX)
  })
})

describe('the agent-facing task row', () => {
  it('lists the asks below a leader as asks_below, and none when there are none', () => {
    const row = leanTaskRow({ id: 'lead', title: 'Lead', phase: 'IN_PROGRESS', project: 'Garden', user_status: { state: 'waiting', asks: [{ id: 'w1', title: 'Parser', ask: 'Which format?', checkedAt: 'x', via: 'y' }] } }) as Record<string, unknown>
    expect(row.asks_below).toEqual([{ id: 'w1', title: 'Parser', ask: 'Which format?' }])
    const plain = leanTaskRow({ id: 'w', title: 'W', phase: 'IN_PROGRESS', project: 'Garden', user_status: { state: 'working' } }) as Record<string, unknown>
    expect(plain).not.toHaveProperty('asks_below')
  })
})
