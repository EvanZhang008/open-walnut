/**
 * A thread in needs whose decision a task already asks him is a pointer to that task's ask, never a
 * second ask (src/core/org/thread-task-ask.ts). Fails when a linked task asking ANOTHER decision
 * hides a thread, when an unlinked task or another area's task hides one, when the pointer outlives
 * the task's ask (completed, stopped asking, a new decision), or when the counts, the overdue clock
 * and the stored state disagree with the projection. A result (answered) is held by the thread of
 * the task it was handed to while that thread asks him; fails when an ask is ever hidden that way,
 * when his answer there brings the result back, or when a task's ask holds the wrong one of two
 * results. Chinese test data is written with \u escapes.
 */
import { describe, it, expect } from 'vitest'
import { askOwnerKept, askOwnerOf, askOwnerTask, askPointerView, threadAskedIn } from '../../../src/core/org/thread-task-ask.js'
import { ownThreadTaskIds } from '../../../src/core/org/thread-subject-pairs.js'
import { askKey } from '../../../src/core/same-ask.js'
import { shownToHim, threadOverdue, watchingOf } from '../../../src/core/org/thread-view.js'
import { threadCounts } from '../../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { Task } from '../../../src/core/types.js'

/** The node's threads as he reads them (askPointerView). */
const withAskPointers = (...args: Parameters<typeof askPointerView>) => askPointerView(...args).threads

const NOW = Date.parse('2026-11-15T12:00:00Z')
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3600_000).toISOString()
const NODE = { id: 'lead-1' }
const REVIEW_ASK = 'Approve the Sunflower bed seed planting list'

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id, title: `Task ${id}`, phase: 'NEED_ACTION', status: 'todo',
    user_status: { state: 'needs', source: 'session', ask: REVIEW_ASK, decision: { id: 'ask-aaaaaa', key: 'k1' } },
    ...over,
  } as Task
}

function thread(over: Partial<OrgThread> = {}): OrgThread {
  return {
    id: 'th-000001', title: 'Sunflower list', titled: true, state: 'needs',
    reply: '**Needs you:** approve the Sunflower bed seed planting list. The doc covers seed spacing, soil depth and watering.',
    tasks: ['t-owner'],
    messages: [{ id: 'tm-00000101', at: iso(30), text: 'Where is the Sunflower list?', via: 'chat' }],
    createdAt: iso(30), updatedAt: iso(26), by: 'task:lead-1', replyAt: iso(26),
    ...over,
  } as OrgThread
}

const byId = (...ts: Task[]) => new Map(ts.map((t) => [t.id, t] as const))

/** The node named that task's question on the thread (`ask_owner`), with the id and words it had then. */
const OWNER = { task: 't-owner', decision: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(5), by: 'task:lead-1' as const }
const pointed = (over: Partial<OrgThread> = {}): OrgThread => thread({ askOwner: OWNER, ...over })

describe('words: a linked task asking the same, with no word of the node', () => {
  it.each([
    ['its summary asks it', {}],
    ['its ask is the very same words', { ask: REVIEW_ASK, reply: undefined }],
    ['its ask says it with more detail', { ask: 'Please approve the Sunflower bed seed planting list for the display', reply: undefined }],
    ['its title says it', { ask: undefined, reply: undefined, title: REVIEW_ASK }],
  ] as const)('%s: he sees both', (_name, over) => {
    expect(threadAskedIn(thread(over), NODE, byId(task('t-owner')))).toBeNull()
    const [read] = withAskPointers(NODE, [thread(over)], [task('t-owner')])
    expect(read).toMatchObject({ state: 'needs' })
    expect(read.askedIn).toBeUndefined()
  })
})

describe('the node named the task: where it points', () => {
  it('only at a foldable question (its session, a Board choice), never a live prompt or a failure', () => {
    for (const source of ['prompt', 'error', 'letter'] as const) {
      expect(threadAskedIn(pointed(), NODE, byId(task('t-owner', { user_status: { state: 'needs', source, ask: REVIEW_ASK } } as Partial<Task>))), source).toBeNull()
    }
    expect(threadAskedIn(pointed(), NODE, byId(task('t-owner', { user_status: { state: 'needs', source: 'choice', ask: REVIEW_ASK } } as Partial<Task>)))?.via).toBe('owner')
  })

  it('never at a task in another incoming-item area', () => {
    expect(threadAskedIn(pointed(), NODE, byId(task('t-owner', { router_area_id: 'area-x' })))).toBeNull()
    expect(threadAskedIn(pointed(), { id: 'lead-1', router_area_id: 'area-x' }, byId(task('t-owner', { router_area_id: 'area-x' })))?.task).toBe('t-owner')
  })
})

describe('restored the moment the task stops asking it', () => {
  it.each([
    ['completed', { phase: 'COMPLETE' }],
    ['done (legacy)', { status: 'done' }],
    ['asks nothing now', { user_status: { state: 'working' } }],
    ['asks another decision', { user_status: { state: 'needs', source: 'session', ask: 'Delete the old Lighthouse practice drawing' } }],
  ] as const)('%s', (_name, over) => {
    const tasks = [task('t-owner', over as Partial<Task>)]
    expect(threadAskedIn(pointed(), NODE, byId(...tasks))).toBeNull()
    const [read] = withAskPointers(NODE, [pointed()], tasks)
    expect(read.state).toBe('needs')
    expect(read.askedIn).toBeUndefined()
  })

  it('a closed thread or one not waiting on him is never a pointer', () => {
    expect(threadAskedIn(pointed({ closed: { how: 'acked', at: iso(1), by: 'human' } }), NODE, byId(task('t-owner')))).toBeNull()
    expect(threadAskedIn(pointed({ state: 'answered' }), NODE, byId(task('t-owner')))).toBeNull()
  })
})

describe('owner: the node named the task', () => {
  const owner = { task: 't-owner', decision: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(2), by: 'task:lead-1' as const }
  const unlike = thread({ tasks: [], ask: 'Can you look at the Lighthouse beside the door?', reply: 'Waiting on the review.', title: 'Lighthouse' })

  it('points whatever the words while that task keeps the same decision id', () => {
    const reworded = task('t-owner', { user_status: { state: 'needs', source: 'session', ask: 'Sign off on the Lighthouse lamp sketch?', decision: { id: 'ask-aaaaaa', key: 'k2' } } } as Partial<Task>)
    expect(threadAskedIn({ ...unlike, askOwner: owner }, NODE, byId(reworded))).toMatchObject({ task: 't-owner', via: 'owner' })
  })

  it('a new decision id there restores the thread', () => {
    const other = task('t-owner', { user_status: { state: 'needs', source: 'session', ask: REVIEW_ASK, decision: { id: 'ask-bbbbbb', key: 'k3' } } } as Partial<Task>)
    expect(threadAskedIn({ ...unlike, askOwner: owner }, NODE, byId(other))).toBeNull()
  })

  it('with no decision id, only its question word for word as named holds it', () => {
    const noId = { ...owner, decision: undefined }
    const same = task('t-owner', { user_status: { state: 'needs', source: 'session', ask: REVIEW_ASK } } as Partial<Task>)
    const diff = task('t-owner', { user_status: { state: 'needs', source: 'session', ask: 'Delete the Lighthouse practice drawing' } } as Partial<Task>)
    expect(threadAskedIn({ ...unlike, askOwner: noId }, NODE, byId(same))?.via).toBe('owner')
    expect(threadAskedIn({ ...unlike, askOwner: noId }, NODE, byId(diff))).toBeNull()
    for (const ask of [`${REVIEW_ASK} for the display`, 'Please approve this Sunflower bed seed planting list']) {
      const close = task('t-owner', { user_status: { state: 'needs', source: 'session', ask } } as Partial<Task>)
      expect(threadAskedIn({ ...unlike, askOwner: noId }, NODE, byId(close)), ask).toBeNull()
    }
  })

  it('an owner whose ask does not fold (a live prompt, a failure, a letter) is never a pointer, and cannot be named', () => {
    for (const source of ['prompt', 'error', 'letter'] as const) {
      const t = task('t-owner', { user_status: { state: 'needs', source, ask: REVIEW_ASK, decision: { id: 'ask-aaaaaa', key: 'k' } } } as Partial<Task>)
      expect(threadAskedIn({ ...unlike, askOwner: owner }, NODE, byId(t)), source).toBeNull()
      expect(() => askOwnerOf('t-owner', NODE, t, 'agent', iso(0)), source).toThrow(/asks the user nothing/)
    }
  })

  it('an owner gone, finished, not asking, in another area or the node itself points nowhere', () => {
    expect(threadAskedIn({ ...unlike, askOwner: owner }, NODE, byId())).toBeNull()
    expect(threadAskedIn({ ...unlike, askOwner: owner }, NODE, byId(task('t-owner', { phase: 'COMPLETE' })))).toBeNull()
    expect(threadAskedIn({ ...unlike, askOwner: owner }, NODE, byId(task('t-owner', { router_area_id: 'area-x' })))).toBeNull()
    expect(threadAskedIn({ ...unlike, askOwner: { ...owner, task: 'lead-1' } }, NODE, byId(task('lead-1')))).toBeNull()
  })

  it('an owner with no saved decision identity never hides an ask', () => {
    const incomplete = { task: 't-owner', at: iso(2), by: 'agent' as const };
    expect(threadAskedIn({ ...unlike, askOwner: incomplete }, NODE, byId(task('t-owner')))).toBeNull();
  })

  it('a question he ended on the owner\'s card is linked by its id alone: the card holds it, or the lead names it; the link then stands', () => {
    const asked = { ask: REVIEW_ASK, ask_id: 'ask-aaaaaa' }
    const t = task('t-owner', { user_status: { state: 'working' }, status_report: { state: 'working', at: iso(1), last_ask: { id: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(1), over: { why: 'You answered it on this card.', at: iso(2), asked } } } } as unknown as Partial<Task>)
    const its = { askId: 'ask-aaaaaa' }, owner = askOwnerOf('t-owner', NODE, t, 'agent', iso(3), true, its)
    expect(owner).toMatchObject({ task: 't-owner', decision: 'ask-aaaaaa', ask: REVIEW_ASK })
    expect(askOwnerOf('t-owner', NODE, t, 'agent', iso(3), true, {}, 'ask-aaaaaa')).toEqual(owner)
    expect(() => askOwnerOf('t-owner', NODE, t, 'agent', iso(3), true, {}, 'ask-bbbbbb')).toThrow('ask-aaaaaa')
    expect(threadAskedIn({ state: 'needs', askOwner: owner }, NODE, byId(t), { nowMs: NOW })).toMatchObject({ answered: true })
    for (const card of [undefined, {}, { askId: 'ask-bbbbbb' }]) {
      expect(() => askOwnerOf('t-owner', NODE, t, 'agent', iso(3), true, card)).toThrow(REVIEW_ASK.slice(0, 40))
    }
    // Its threads kept from the reader: the id of the question, and none of its words.
    const said = (() => { try { askOwnerOf('t-owner', NODE, t, 'agent', iso(3), false, {}); return '' } catch (e) { return (e as Error).message } })()
    expect(said).toContain('ask-aaaaaa')
    expect(said).not.toContain(REVIEW_ASK.slice(0, 20))
    expect(() => askOwnerOf('t-owner', NODE, { ...t, phase: 'COMPLETE' } as never, 'agent', iso(3), true, its)).toThrow(/asks the user nothing now: the thread/)
  })
  it('askOwnerOf records the decision id and words, and refuses a task that asks nothing or is out of the area', () => {
    expect(askOwnerOf('t-owner', NODE, task('t-owner'), 'task:lead-1', iso(0))).toEqual({ task: 't-owner', decision: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(0), by: 'task:lead-1' })
    expect(() => askOwnerOf('t-owner', NODE, task('t-owner', { user_status: { state: 'working' } } as Partial<Task>), 'agent', iso(0))).toThrow(/asks the user nothing/)
    expect(() => askOwnerOf('t-owner', NODE, task('t-owner', { router_area_id: 'area-x' }), 'agent', iso(0))).toThrow(/No task/)
    expect(() => askOwnerOf('t-x', NODE, undefined, 'agent', iso(0))).toThrow(/No task/)
  })

  // 2026-11-23: a task with Threads on naming the decision its own subtask asks was refused.
  it('askOwnerTask: the tree around the node by id or unique prefix; a task with Threads on also reaches anything below it', () => {
    const keeper = { id: 'keeper-1111' }
    const all = [task('keeper-1111'), task('sub-aaaa1111', { parent_task_id: 'keeper-1111' }), task('deep-bbbb2222', { parent_task_id: 'sub-aaaa1111' }), task('sub-aaaa3333', { parent_task_id: 'keeper-1111' }), task('elsewhere-1')]
    expect(askOwnerTask('deep-bbbb2222', keeper, [], all)?.id).toBe('deep-bbbb2222')
    expect(askOwnerTask('deep-b', keeper, [], all)?.id).toBe('deep-bbbb2222')
    // Two below it share the prefix: no guess.
    expect(askOwnerTask('sub-aaaa', keeper, [], all)).toBeUndefined()
    expect(askOwnerTask('elsewhere-1', keeper, [], all)).toBeUndefined()
    // An Org node keeps its team check: only the tree it is handed.
    expect(askOwnerTask('deep-bbbb2222', { id: 'keeper-1111', org_role: 'lead' }, [], all)).toBeUndefined()
    expect(askOwnerTask('elsewhere-1', { id: 'lead-1', org_role: 'lead' }, [all[4]], all)?.id).toBe('elsewhere-1')
  })
})

describe('owner: a decision settled there stays settled', () => {
  const owner = { task: 't-owner', decision: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(3), by: 'task:lead-1' as const }
  const unlike = thread({ tasks: ['t-owner'], ask: 'Can you look at the Lighthouse beside the door?', askOwner: owner })
  const answer = (over: Record<string, unknown> = {}) => ({ key: askKey(REVIEW_ASK), ask: REVIEW_ASK, text: 'Approved.', by: 'lead-1', byTitle: 'Lead', at: iso(2), askId: 'ask-aaaaaa', ...over })
  const settled = (over: Partial<Task> = {}) => task('t-owner', { phase: 'IN_PROGRESS', user_status: { state: 'waiting', kind: 'self' }, ...over } as Partial<Task>)

  it('answered there for him: a quiet pointer marked answered, never his raw needs again', () => {
    const t = settled({ ask_answered: answer() } as Partial<Task>)
    expect(threadAskedIn(unlike, NODE, byId(t), { nowMs: NOW })).toMatchObject({ task: 't-owner', via: 'owner', answered: true, ask: REVIEW_ASK, decision: 'ask-aaaaaa' })
    const [read] = withAskPointers(NODE, [unlike], [t], { nowMs: NOW })
    expect(read.state).toBe('pending')
    expect(threadCounts([read], NOW)).toMatchObject({ shown: 0, needs: 0 })
    // Asked there in other words by then: the id says it, for an answer given since the node named the task.
    const reworded = { key: askKey('Sign off on the Lighthouse lamp sketch?'), ask: 'Sign off on the Lighthouse lamp sketch?' }
    expect(threadAskedIn(unlike, NODE, byId(settled({ ask_answered: answer(reworded) } as Partial<Task>)), { nowMs: NOW })?.answered).toBe(true)
    expect(threadAskedIn(unlike, NODE, byId(settled({ ask_answered: answer({ ...reworded, at: iso(4) }) } as Partial<Task>)), { nowMs: NOW })).toBeNull()
    expect(threadAskedIn(unlike, NODE, byId(settled({ ask_answered: answer({ ...reworded, askId: undefined }) } as Partial<Task>)), { nowMs: NOW })).toBeNull()
  })

  it('withdrawn by him for good: quiet too, past the answer hold', () => {
    const t = settled({ asks_answered: [answer({ withdrawn: true, at: iso(24 * 30) })] } as Partial<Task>)
    expect(threadAskedIn(unlike, NODE, byId(t), { nowMs: NOW })?.answered).toBe(true)
  })

  it('an answer taken back since, one past its hold, or one to another decision restores the thread', () => {
    const back = settled({ ask_answered: answer(), asks_withdrawn: [{ key: askKey(REVIEW_ASK), ask: REVIEW_ASK, at: iso(1) }] } as unknown as Partial<Task>)
    expect(threadAskedIn(unlike, NODE, byId(back), { nowMs: NOW })).toBeNull()
    const old = settled({ ask_answered: answer({ at: iso(24 * 8) }) } as Partial<Task>)
    expect(threadAskedIn(unlike, NODE, byId(old), { nowMs: NOW })).toBeNull()
    const other = settled({ ask_answered: answer({ key: askKey('Delete the Lighthouse practice drawing'), ask: 'Delete the Lighthouse practice drawing', askId: 'ask-zzzzzz' }) } as Partial<Task>)
    expect(threadAskedIn(unlike, NODE, byId(other), { nowMs: NOW })).toBeNull()
  })

  it('a real new decision asked there brings the thread back as his own ask, the old answer notwithstanding', () => {
    const t = task('t-owner', {
      ask_answered: answer(),
      user_status: { state: 'needs', source: 'session', ask: 'Pick the Lighthouse display date', decision: { id: 'ask-bbbbbb', key: 'k9' } },
    } as Partial<Task>)
    expect(threadAskedIn(unlike, NODE, byId(t), { nowMs: NOW })).toBeNull()
    expect(withAskPointers(NODE, [unlike], [t], { nowMs: NOW })[0].state).toBe('needs')
  })
})

describe('his own word in the task after it asked: settled there, never asked again', () => {
  const owner = { task: 't-owner', decision: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(5), by: 'task:lead-1' as const }
  const named = thread({ tasks: ['t-owner'], ask: 'Can you look at the Lighthouse beside the door?', askOwner: owner })
  /** Only linked, in the very words of the task's ask: his own word there settles nothing here. */
  const linked = thread({ tasks: ['t-owner'], ask: REVIEW_ASK })
  const stopped = (memory: { id: string; ask: string; at: string } | null, over: Partial<Task> = {}) => task('t-owner', {
    phase: 'IN_PROGRESS', user_status: { state: 'working' },
    status_report: { state: 'working', now: 'On it', at: iso(1), ...(memory ? { last_ask: memory } : {}) },
    ...over,
  } as Partial<Task>)
  const lastAsk = { id: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(3) }
  const wrote = (at: string) => ({ nowMs: NOW, personAt: (id: string) => (id === 't-owner' ? at : undefined) })

  it('the named owner: he wrote to it after its last ask of that decision, it asks nothing now', () => {
    expect(threadAskedIn(named, NODE, byId(stopped(lastAsk)), wrote(iso(2)))).toMatchObject({ task: 't-owner', via: 'owner', answered: true })
    expect(withAskPointers(NODE, [named], [stopped(lastAsk)], wrote(iso(2)))[0].state).toBe('pending')
    // Finished after he answered: still settled, never asked again.
    expect(threadAskedIn(named, NODE, byId(stopped(lastAsk, { phase: 'COMPLETE' })), wrote(iso(2)))?.answered).toBe(true)
  })

  it('a task it is only linked to: he answered there, and this thread still asks him', () => {
    expect(threadAskedIn(linked, NODE, byId(stopped(lastAsk)), wrote(iso(2)))).toBeNull()
  })

  it.each([
    ['he wrote before it last asked', stopped(lastAsk), iso(4)],
    ['no word of his at all', stopped(lastAsk), ''],
    ['its report remembers another decision since', stopped({ id: 'ask-bbbbbb', ask: 'Pick the Lighthouse display date', at: iso(2.5) }), iso(2)],
    ['it asks him another decision now', task('t-owner', { user_status: { state: 'needs', source: 'session', ask: 'Pick the Lighthouse display date', decision: { id: 'ask-bbbbbb', key: 'k' } }, status_report: { state: 'needs', ask: 'Pick the Lighthouse display date', ask_id: 'ask-bbbbbb', at: iso(2.5) } } as Partial<Task>), iso(2)],
    ['it asks him something that does not fold', task('t-owner', { user_status: { state: 'needs', source: 'prompt', ask: 'Allow Bash?' } } as Partial<Task>), iso(0.5)],
  ] as const)('restored: %s', (_name, t, at) => {
    const facts = at ? wrote(at) : { nowMs: NOW }
    expect(threadAskedIn(named, NODE, byId(t), facts)).toBeNull()
    expect(threadAskedIn(linked, NODE, byId(t), facts)).toBeNull()
  })

  it('a report that remembers nothing: the named owner counts from when it was named', () => {
    expect(threadAskedIn(named, NODE, byId(stopped(null)), wrote(iso(4)))?.answered).toBe(true)
    expect(threadAskedIn(named, NODE, byId(stopped(null)), wrote(iso(6)))).toBeNull()
    expect(threadAskedIn(linked, NODE, byId(stopped(null)), wrote(iso(4)))).toBeNull()
  })

  it('a live prompt or a failure for a moment over the same decision: a plain pointer, never answered, never his needs', () => {
    for (const source of ['prompt', 'error'] as const) {
      const t = task('t-owner', {
        user_status: { state: 'needs', source, ask: 'Allow Bash?' },
        status_report: { state: 'needs', ask: REVIEW_ASK, ask_id: 'ask-aaaaaa', at: iso(2) },
      } as Partial<Task>)
      expect(threadAskedIn(named, NODE, byId(t), wrote(iso(1))), source).toEqual({ task: 't-owner', title: 'Task t-owner', ask: REVIEW_ASK, via: 'owner', decision: 'ask-aaaaaa' })
      // Its report asks another decision behind the prompt: the thread is his own ask.
      const other = task('t-owner', {
        user_status: { state: 'needs', source, ask: 'Allow Bash?' },
        status_report: { state: 'needs', ask: 'Pick the Lighthouse display date', ask_id: 'ask-bbbbbb', at: iso(2) },
      } as Partial<Task>)
      expect(threadAskedIn(named, NODE, byId(other), wrote(iso(1))), source).toBeNull()
      expect(threadAskedIn(linked, NODE, byId(other), wrote(iso(1))), source).toBeNull()
    }
  })
})

describe('the owner over a write that does not name it again (askOwnerKept)', () => {
  const askOwner = { task: 't-owner', decision: 'ask-aaaaaa', ask: REVIEW_ASK, at: iso(1), by: 'task:lead-1' as const }
  it.each([
    ['nothing it asks changed', { ask: 'Approve the review', title: 'T' }, { ask: 'Approve the review', title: 'T', reply: 'new summary' }, true],
    ['its ask said again word for word', { ask: REVIEW_ASK, title: 'T' }, { ask: ` ${REVIEW_ASK.toUpperCase()}`, title: 'T' }, true],
    ['its ask said again with detail', { ask: REVIEW_ASK, title: 'T' }, { ask: `${REVIEW_ASK} for the display`, title: 'T' }, false],
    ['its ask now another decision', { ask: REVIEW_ASK, title: 'T' }, { ask: 'Take down the Lighthouse model lamp', title: 'T' }, false],
    ['an ask where there was none', { ask: undefined, title: 'T' }, { ask: REVIEW_ASK, title: 'T' }, false],
    ['its ask cleared', { ask: REVIEW_ASK, title: 'T' }, { ask: undefined, title: 'T' }, false],
    ['a new title, no ask, the owner\'s question as its words', { ask: undefined, title: 'T' }, { ask: undefined, title: 'Review', reply: REVIEW_ASK }, true],
    ['a new title, no ask, the owner\'s question in close words', { ask: undefined, title: 'T' }, { ask: undefined, title: 'Review', reply: `Please ${REVIEW_ASK.toLowerCase()} today.` }, false],
    ['a new title, no ask, words of another', { ask: undefined, title: 'T' }, { ask: undefined, title: 'Takedown', reply: 'Take down the Lighthouse model lamp now.' }, false],
  ] as const)('%s', (_name, before, next, kept) => {
    expect(askOwnerKept(before as Partial<OrgThread> as OrgThread, { ...next, askOwner } as Partial<OrgThread> as OrgThread)).toBe(kept)
  })
})

describe('the read every surface shares', () => {
  it('reads pending with askedIn (an older phone keeps it out of sight too); the stored thread is untouched', () => {
    const stored = pointed()
    const [read] = withAskPointers(NODE, [stored], [task('t-owner')])
    expect(read.state).toBe('pending')
    expect(read.askedIn?.task).toBe('t-owner')
    expect(stored.state).toBe('needs')
    expect((stored as { askedIn?: unknown }).askedIn).toBeUndefined()
    // Its conversation stays whole.
    expect(read.messages).toEqual(stored.messages)
    expect(read.reply).toBe(stored.reply)
  })

  it('counts: the pointer is no needs and not shown; the raw needs thread was; a watched pointer is in Watching, never listed or counted', () => {
    const other = thread({ id: 'th-000002', tasks: [], title: 'Budget', reply: 'Pick a budget.' })
    const tasks = [task('t-owner')]
    expect(threadCounts([pointed(), other], NOW)).toMatchObject({ shown: 2, needs: 2 })
    const read = withAskPointers(NODE, [pointed(), other], tasks)
    expect(threadCounts(read, NOW)).toMatchObject({ shown: 1, needs: 1, id: 'th-000002' })
    expect(shownToHim(read[0], new Set(), NOW)).toBe(false)
    const watched = withAskPointers(NODE, [pointed({ watched: { at: iso(1), by: 'human' } })], tasks)
    // Watched, it is on his Watching list; its decision is asked in a task, so it waits here and lights nothing up.
    expect(watchingOf(watched).map((t) => t.id)).toEqual([watched[0].id])
    expect(shownToHim(watched[0], new Set(), NOW)).toBe(false)
    expect(threadCounts(watched, NOW)).toEqual({ shown: 0, needs: 0 })
  })

  it('no overdue ask on the pointer: the task asking it is checked on its own clock', () => {
    expect(threadOverdue(pointed(), NOW)?.why).toBe('needs')
    expect(threadOverdue(withAskPointers(NODE, [pointed()], [task('t-owner')])[0], NOW)).toBeNull()
  })
})

describe('a result waiting to be read, beside the card of the task it was handed to', () => {
  // The lead's card holds his own request with its result (Done), and the task's card asks him to
  // pick. An answer on the lead's card would leave the task's card waiting.
  const HIS_ASK = '\u65b0\u706f\u5854\u6a21\u578b\u5e95\u5ea7\uff0c\u753b 10 \u4e2a\u8bbe\u8ba1\u56fe'
  const PICK_ONE = '\u65b0\u5efa\u706f\u5854\u6a21\u578b\uff1a10 \u4e2a\u65b9\u6848\uff0c\u8bf7\u6311\u4e00\u4e2a'
  /** A task that keeps Threads: its status says a thread of its own waits on him. */
  const asker = (id: string, over: Partial<Task> = {}) => task(id, { user_status: { state: 'needs', source: 'thread', ask: 'Answer the thread' } as never, ...over })
  const quiet = (id = 't-owner') => asker(id, { user_status: { state: 'working' } as never })
  /** The lead's card: his request, its result written 4 hours ago (the task was asking by then), linked to the task. */
  const result = (over: Partial<OrgThread> = {}) => thread({ id: 'th-000002', title: HIS_ASK, state: 'answered', reply: 'Ten designs are on one page.', replyAt: iso(4), updatedAt: iso(4), ...over })
  /** The task's own card: handed to him 5 hours ago. */
  const pick = (over: Partial<OrgThread> = {}): OrgThread => ({
    id: 'th-0000aa', title: PICK_ONE, titled: true, state: 'needs', reply: 'Pick one of the ten; 9 is the widest.',
    messages: [], createdAt: iso(6), updatedAt: iso(5), needsAt: iso(5), by: 'task:t-owner', ...over,
  }) as OrgThread
  const hisAnswer = (hoursAgo = 1) => [{ id: 'tm-0000aa01', at: iso(hoursAgo), text: '6 and 8 are fine', via: 'thread' }] as never
  const read = (own: OrgThread[], tasks: Task[], ...files: OrgThread[]) =>
    withAskPointers(NODE, own, tasks, { nowMs: NOW, threadsOf: (id: string) => (id === 't-owner' ? files : undefined) })

  it('while the task asks him, the result waits behind the task\'s card', () => {
    const [shown] = read([result()], [asker('t-owner')], pick())
    expect(shown).toMatchObject({ state: 'pending', askedIn: { task: 't-owner', title: 'Task t-owner', ask: PICK_ONE, via: 'thread', thread: 'th-0000aa' } })
    expect(shownToHim(shown, new Set(), NOW)).toBe(false)
    expect(threadCounts([shown], NOW)).toMatchObject({ shown: 0, needs: 0 })
  })

  it('after his answer there it stays out of his sight, until the node writes it again', () => {
    const answered = pick({ state: 'working', messages: hisAnswer() })
    expect(read([result()], [quiet()], answered)[0].askedIn).toMatchObject({ thread: 'th-0000aa', answered: true })
    // The task done, its thread closed: still read there.
    const closed = { ...answered, state: 'answered', closed: { how: 'acked', at: iso(0.5), by: 'node' } } as OrgThread
    expect(read([result()], [task('t-owner', { phase: 'COMPLETE', user_status: { state: 'done' } as never })], closed)[0].askedIn?.answered).toBe(true)
    // The node writing its card again after his words is news: it shows.
    expect(read([result({ replyAt: iso(0.5), updatedAt: iso(0.5) })], [quiet()], answered)[0].state).toBe('answered')
    // The task's thread stopped asking with no word of his, or his words there are from before it asked or
    // before the result was written: the result is back.
    expect(read([result()], [quiet()], pick({ state: 'working' }))[0].state).toBe('answered')
    expect(read([result()], [quiet()], pick({ state: 'working', messages: hisAnswer(5.5) }))[0].state).toBe('answered')
    expect(read([result()], [quiet()], pick({ state: 'working', messages: hisAnswer(4.5) }))[0].state).toBe('answered')
  })

  it('an ask is never hidden this way: only a result is held', () => {
    for (const state of ['needs', 'working', 'pending'] as const) {
      const own = result({ state, needsAt: iso(4) })
      expect(read([own], [asker('t-owner')], pick())[0], state).toMatchObject({ state })
      expect(read([own], [quiet()], pick({ state: 'working', messages: hisAnswer() }))[0], state).toMatchObject({ state })
    }
    expect(threadAskedIn(result({ state: 'needs' }), NODE, byId(asker('t-owner')), { threadsOf: () => [pick()] })).toBeNull()
  })

  it('titles pair nothing: two results handed to one task hold neither, and one on its own waits whatever it is called', () => {
    const table = result({ id: 'th-000003', title: 'Model proxy usage table, one row per account' })
    const stats = result({ id: 'th-000004', title: PICK_ONE })
    expect(read([table, stats], [asker('t-owner')], pick()).map((t) => t.state)).toEqual(['answered', 'answered'])
    expect(read([table], [asker('t-owner')], pick())[0].state).toBe('pending')
  })

  it('a result he has not read stays in his view where the records leave another subject possible', () => {
    // The task holds another open thread, or the result names another task too: it may be about that one.
    expect(read([result()], [asker('t-owner')], pick(), pick({ id: 'th-0000bb', state: 'working' }))[0].state).toBe('answered')
    expect(read([result({ tasks: ['t-owner', 't-other'] })], [asker('t-owner')], pick())[0].state).toBe('answered')
    // One of the task's that is closed is no other subject.
    expect(read([result()], [asker('t-owner')], pick(), pick({ id: 'th-0000bb', closed: { how: 'acked', at: iso(1), by: 'human' } } as never))[0].state).toBe('pending')
  })

  it('a result written before the task asked stays in his view', () => {
    // It was in his view before the task asked: nothing takes it out, and nothing keeps it out after his answer.
    const earlier = result({ replyAt: iso(6), updatedAt: iso(6) })
    expect(read([earlier], [asker('t-owner')], pick())[0].state).toBe('answered')
    expect(read([earlier], [quiet()], pick({ state: 'working', messages: hisAnswer() }))[0].state).toBe('answered')
    // No record of when the task's thread was handed to him: nothing proves the result came after it.
    expect(read([result()], [asker('t-owner')], pick({ needsAt: undefined }))[0].state).toBe('answered')
  })

  it('not linked, the task complete, older than a week, or no file read: as stored', () => {
    expect(read([result({ tasks: ['t-other'] })], [asker('t-owner')], pick())[0].state).toBe('answered')
    expect(read([result()], [task('t-owner', { phase: 'COMPLETE', user_status: { state: 'done' } as never })], pick())[0].state).toBe('answered')
    expect(read([result({ replyAt: iso(8 * 24), updatedAt: iso(8 * 24) })], [asker('t-owner')], pick({ needsAt: iso(9 * 24) }))[0].state).toBe('answered')
    expect(withAskPointers(NODE, [result()], [asker('t-owner')])[0].state).toBe('answered')
    // A thread that lists its own node reads no task under it for that.
    expect(read([result({ tasks: [NODE.id] })], [asker('t-owner', { parent_task_id: NODE.id })], pick())[0].state).toBe('answered')
  })

  it('reads the linked tasks, and a task under one that asks him now; never for a thread that is no result', () => {
    const tasks = [quiet(), asker('t-sub', { parent_task_id: 't-owner' }), asker('t-else'), quiet('t-idle-sub')]
    tasks[3].parent_task_id = 't-owner'
    expect([...ownThreadTaskIds(NODE, [result()], tasks, NOW)].sort()).toEqual(['t-owner', 't-sub'])
    expect([...ownThreadTaskIds(NODE, [result({ state: 'needs' }), result({ state: 'working' }), result({ closed: { how: 'acked', at: iso(1), by: 'human' } as never })], tasks, NOW)]).toEqual([])
    // The subtask's thread holds the lead's result too.
    const out = withAskPointers(NODE, [result()], tasks, { nowMs: NOW, threadsOf: (id: string) => (id === 't-sub' ? [pick()] : undefined) })
    expect(out[0].askedIn).toMatchObject({ task: 't-sub', via: 'thread' })
  })
})
