/**
 * What a node holds on its Threads, told to its own AI (src/core/org/threads-held.ts, hint
 * `threads-held` in hint-registry.ts): the inventory's text and caps, the hint's schedule (at
 * session start, every 10 messages, after a change made by someone else, never twice in a row for a
 * change, never with no open thread), and thread_create's answer listing the other open threads.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import {
  CREATED_LINES_MAX, HELD_LINES_MAX, THREADS_HELD_MAX_BYTES, changedByOthers, createdAnswer, heldIdentity, heldStateOf, threadsHeldText,
  type HeldRow, type ThreadsHeldState,
} from '../../../src/core/org/threads-held.js'
import { effectiveHints, findHint } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, planHints } from '../../../src/core/hints/hint-send.js'
import type { SessionHintState } from '../../../src/core/types.js'

const NODE = 'node-1'
const ME = `task:${NODE}` as const
const NOW = Date.parse('2026-11-29T12:00:00Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const hex = (n: number) => n.toString(16).padStart(12, '0')

function thread(n: number, over: Partial<OrgThread> = {}): OrgThread {
  return {
    id: `th-${hex(n)}`, title: `Garden row ${n}`, state: 'answered', messages: [], createdAt: at(100 + n), updatedAt: at(n),
    opener: { text: 'x', at: at(100 + n), from: 'node', by: ME }, ...over,
  } as OrgThread
}
const below = (n: number, state: OrgThread['state'] = 'needs') => ({ ...thread(n, { state }), owner: { task_id: 'sub-task-1', title: 'Fence repair' } })

describe('the inventory text', () => {
  it('counts, then groups the open threads by what each waits on, newest first, a task below marked', () => {
    const s = heldStateOf(NODE, [
      thread(1, { state: 'needs' }), thread(2), thread(3, { state: 'working' }), thread(4, { state: 'pending' }),
      thread(5, { closed: { how: 'acked', at: at(60), by: 'human' } }), thread(6, { closed: { how: 'acked', at: at(3000), by: 'human' } }),
    ], [below(7)], NOW)
    const text = threadsHeldText(s)!
    expect(text.split('\n')[0]).toBe('Your 5 open threads (thread_get reads one): 2 waiting on him, 1 answered, 2 working or waiting (1 held by tasks below); '
      + '1 closed in the last 24 hours. Check a new subject against them.')
    expect(text.split('\n').slice(1)).toEqual([
      'Waiting on him (his Needs you):',
      `- ${thread(1).id} "Garden row 1"`,
      `- ${thread(7).id} "Garden row 7" (task "Fence repair" sub-task-1)`,
      'Answered (he has not reacted):',
      `- ${thread(2).id} "Garden row 2"`,
      'Working or waiting:',
      `- ${thread(3).id} "Garden row 3"`,
      `- ${thread(4).id} "Garden row 4"`,
    ])
    // No description, no summary: the node fetches those itself.
    expect(text).not.toContain('reply')
  })

  it('a node with no open thread hears nothing', () => {
    const s = heldStateOf(NODE, [thread(1, { closed: { how: 'acked', at: at(5), by: 'human' } })], [], NOW)
    expect(threadsHeldText(s)).toBeNull()
    expect(heldIdentity(s, undefined, undefined)).toBeNull()
  })

  it('stays within its line and byte caps, the rest a count that points to thread_list', () => {
    const many = Array.from({ length: 60 }, (_, i) => thread(i + 1, { title: `A rather long garden subject title number ${i + 1} that runs past sixty characters easily` }))
    const text = threadsHeldText(heldStateOf(NODE, many, [], NOW))!
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(THREADS_HELD_MAX_BYTES)
    const lines = text.split('\n').filter((l) => l.startsWith('- '))
    expect(lines.length).toBeLessThanOrEqual(HELD_LINES_MAX)
    expect(text).toMatch(new RegExp(`and ${60 - lines.length} more: thread_list\\.$`))
    // Titles are cut to 60 characters.
    expect(lines.every((l) => l.length < 3 + 15 + 66)).toBe(true)
    // The largest text (the measured cap) and a typical one, for the hint's byte budget.
    const typical = threadsHeldText(heldStateOf(NODE, [thread(1, { state: 'needs' }), thread(2), thread(3), thread(4, { state: 'working' }), thread(5, { state: 'working' }), thread(6, { state: 'pending' })], [], NOW))!
    expect(Buffer.byteLength(typical, 'utf8')).toBeLessThan(700)
  })
})

describe('who changed the set', () => {
  const told = (s: ThreadsHeldState) => ({ own: new Set(s.own.map((r) => r.id)), below: new Set(s.below.map((r) => r.id)) })
  const base = heldStateOf(NODE, [thread(1), thread(2)], [below(7)], NOW)

  it('its own open, close and merge are no news; another writer\'s are', () => {
    const was = told(base)
    expect(changedByOthers(was, base)).toBe(false)
    // It opened one itself.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2), thread(3)], [below(7)], NOW))).toBe(false)
    // Walnut opened one (his message filed as a new thread, a letter).
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2), thread(3, { opener: { text: 'x', at: at(1), from: 'mail', by: 'human' } })], [below(7)], NOW))).toBe(true)
    // It closed one itself; he closed one.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2, { closed: { how: 'dropped', at: at(1), by: ME } })], [below(7)], NOW))).toBe(false)
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2, { closed: { how: 'acked', at: at(1), by: 'human' } })], [below(7)], NOW))).toBe(true)
    // A merge it made; one Walnut made.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1, { was: [thread(2).id], by: ME })], [below(7)], NOW))).toBe(false)
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1, { was: [thread(2).id], by: 'agent' })], [below(7)], NOW))).toBe(true)
    // A task below opened or closed one that shows here.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2)], [below(7), below(8)], NOW))).toBe(true)
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2)], [], NOW))).toBe(true)
  })
})

describe('the hint\'s schedule', () => {
  type Rec = { claudeSessionId: string; hintState?: SessionHintState; lastCompactUuid?: string }
  const send = (rec: Rec, s: ThreadsHeldState) => {
    const plan = planHints({ hints: effectiveHints(null).filter((h) => h.kind === 'threads-held'), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec, config: null, threadsHeld: s })
    rec.hintState = advanceHintState(rec.hintState, rec, plan.told, { now: NOW })
    return plan.carried.length ? plan.reasons['threads-held'] : null
  }

  it('is registered on for Main, the leads and a task with Threads on, every 10 messages', () => {
    const h = findHint(null, 'threads-held')!
    expect(h).toMatchObject({ enabled: true, everyTurns: 10, placement: 'after' })
    expect(h.triggers).toEqual(['session_start', 'after_compaction', 'every_n_turns', 'on_change'])
    expect(h.triggers).not.toContain('every_turn')
  })

  it('goes out at the start and every 10 messages, not between, while only the node changes its threads', () => {
    const rec: Rec = { claudeSessionId: 's-held-1' }
    let threads = [thread(1), thread(2)]
    const sent: Array<string[] | null> = []
    for (let i = 0; i < 21; i++) {
      // The node opens one of its own every other message: no news to it.
      if (i % 2) threads = [...threads, thread(100 + i)]
      sent.push(send(rec, heldStateOf(NODE, threads, [], NOW)))
    }
    expect(sent[0]).toEqual(['session_start'])
    expect(sent[10]).toEqual(['every_n_turns'])
    expect(sent[20]).toEqual(['every_n_turns'])
    expect(sent.filter(Boolean)).toHaveLength(3)
  })

  it('a change by someone else goes out on the next message, never on two in a row', () => {
    const rec: Rec = { claudeSessionId: 's-held-2' }
    expect(send(rec, heldStateOf(NODE, [thread(1)], [], NOW))).toEqual(['session_start'])
    // A task below opened one that shows here, right after the list: not on this message...
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7)], NOW))).toBeNull()
    // ...on the next.
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7)], NOW))).toEqual(['on_change'])
    // Another one right after: not twice in a row.
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))).toBeNull()
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))).toEqual(['on_change'])
    // Nothing changed since: quiet.
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))).toBeNull()
  })

  it('never on a node with no open thread', () => {
    const rec: Rec = { claudeSessionId: 's-held-3' }
    for (let i = 0; i < 12; i++) expect(send(rec, heldStateOf(NODE, [], [], NOW))).toBeNull()
  })

  it('after a compaction it is stated whatever it was told', () => {
    const rec: Rec = { claudeSessionId: 's-held-4' }
    send(rec, heldStateOf(NODE, [thread(1)], [], NOW))
    const plan = planHints({ hints: effectiveHints(null), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec, config: null, afterCompaction: true, threadsHeld: heldStateOf(NODE, [thread(1)], [], NOW) })
    expect(plan.carried.find((c) => c.kind === 'threads-held')?.text).toContain(thread(1).id)
  })
})

describe('thread_create\'s answer', () => {
  const row = (n: number, over: Partial<HeldRow> = {}): HeldRow => ({ id: `th-${hex(n)}`, title: `Garden row ${n}`, state: 'answered', updatedAt: at(n), ...over })

  it('lists the other open threads newest first, a named task\'s marked, and how to join one', () => {
    const r = createdAnswer(row(1).id, [row(1), row(3, { state: 'needs' }), row(2, { task: { id: 'sub-task-1', title: 'Fence repair' } })], false)!
    expect(r.open_threads).toEqual([
      `${row(2).id} [answered] "Garden row 2" on task sub-task-1`,
      `${row(3).id} [needs] "Garden row 3"`,
    ])
    expect(r.same_matter).toBe(`If the new thread is the same matter as one of these open threads, join them: thread_update {"id":"${row(1).id}","merge_into":"<that id>"}.`)
    // A session that writes card lines is named the merge line.
    expect(createdAnswer(row(1).id, [row(2)], true)!.same_matter).toContain(`<walnut-card thread="${row(1).id}" merge="<that id>"/>`)
  })

  it('caps its lines and says how many more; none when it holds no other', () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i + 2, { title: `A long garden subject title number ${i} that runs past sixty characters for sure` }))
    const r = createdAnswer(row(1).id, rows, false)!
    expect(r.open_threads.length).toBeLessThanOrEqual(CREATED_LINES_MAX + 1)
    expect(r.open_threads.at(-1)).toMatch(/^and \d+ more: thread_list$/)
    expect(createdAnswer(row(1).id, [row(1)], false)).toBeNull()
  })
})
