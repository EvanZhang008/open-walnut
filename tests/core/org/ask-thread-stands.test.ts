/**
 * The thread Walnut opened for a task's question, while that question still asks (experiment
 * ask_threads; threads-model.ts askQuestionStands): its card IS the question, so
 *   - the auto-merge and the thread audit's repeat check never pair it with another card (its place
 *     would go with a merge), and no merge moves it away;
 *   - the status question lists it as his question waiting on him (as a card in needs, no line asked),
 *     and a done line never closes it.
 * Once its place came off it is an ordinary thread again. Invented words (a bakery).
 */
import { describe, expect, it } from 'vitest'
import { cardRefusal } from '../../../src/core/org/thread-audit-merge.js'
import { repeatCandidates } from '../../../src/core/org/thread-audit-rules.js'
import type { TreeThreads } from '../../../src/core/org/thread-same-subject.js'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { patchForLine, type StatusThreadLine } from '../../../src/core/sessions/status-threads.js'
import { threadQuestionOf } from '../../../src/core/sessions/status-thread-question.js'

const NOW = Date.parse('2026-12-01T09:00:00Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const NODE = 'task-bakery'
const ASK = 'Bake the rye loaves at dawn or at noon?'

/** Walnut's thread for the question, holding its place, and his answer filed on it. */
const askThread = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-eeee0001', title: ASK, titled: true, state: 'working', by: 'human', createdAt: at(60), updatedAt: at(30),
  opener: { text: 'Dawn frees the oven for the pastries.', at: at(60), from: 'task', by: `task:${NODE}` },
  messages: [{ id: 'tm-eeee0001', at: at(30), text: 'Which oven is free at dawn?', via: 'chat' }],
  askThread: { id: 'ask-bake01', at: at(60) }, reportAsk: { id: 'ask-bake01', at: at(60), ask: ASK }, ...over,
} as OrgThread)
/** An ordinary card of the task about the same loaves. */
const plain = (): OrgThread => ({
  id: 'th-eeee0002', title: 'Rye loaves dawn bake', state: 'answered', createdAt: at(50), updatedAt: at(20), reply: 'The rye loaves rise overnight.',
  messages: [{ id: 'tm-eeee0002', at: at(50), text: 'When do the rye loaves bake at dawn?', via: 'chat' }],
} as OrgThread)
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const tree = (...threads: OrgThread[]): TreeThreads[] => [{ task: { id: NODE, title: 'Bakery' }, threads }]
const line = (t: OrgThread, state: StatusThreadLine['state'], progress?: string): StatusThreadLine =>
  ({ id: t.id, title: t.title, state, ...(progress ? { progress } : {}), upTo: t.messages[t.messages.length - 1]?.id ?? '' })
const question = (f: ThreadsFile) => threadQuestionOf(f, { org_role: undefined } as never, { carded: new Set(), dropped: new Set(), last: new Map() }, undefined, NOW)
/** Its row in the status question, or undefined when not listed. */
const rowOf = (f: ThreadsFile, id: string): string | undefined => {
  const q = question(f)
  const ref = [...q.refs.entries()].find(([, r]) => r.id === id)?.[0]
  return ref ? q.block.split(/; |\n/).find((x) => x.includes(`${ref} "`)) : undefined
}

describe('the thread of the task\'s own question while it asks', () => {
  it('the auto-merge refuses it, and no merge moves it away (the other way still goes)', () => {
    expect(cardRefusal(askThread(), NOW)).not.toBeNull()
    // A card the task opened itself too, so only the question holds the merge back.
    const own = { ...plain(), opener: { text: 'The rye loaves rise overnight.', at: at(50), from: 'node', by: `task:${NODE}` }, messages: [] } as OrgThread
    expect(() => mergeThreads(file(askThread(), own), 'th-eeee0001', 'th-eeee0002', `task:${NODE}`, at(0))).toThrow(/own question to him/)
    expect(() => mergeThreads(file(askThread(), own), 'th-eeee0002', 'th-eeee0001', `task:${NODE}`, at(0))).not.toThrow()
    const { reportAsk: _gone, ...ended } = askThread()
    expect(() => mergeThreads(file(ended as OrgThread, own), 'th-eeee0001', 'th-eeee0002', `task:${NODE}`, at(0))).not.toThrow()
  })

  it('the repeat check never pairs it; once its place came off, the rules read it as any card', () => {
    const { reportAsk: _gone, ...ended } = askThread()
    const without = repeatCandidates(NODE, tree(ended as OrgThread, plain()), NOW)
    // The control: the same two cards pair once it no longer asks.
    expect(without.some((c) => [c.a.thread.id, c.b.thread.id].includes('th-eeee0001'))).toBe(true)
    const standing = repeatCandidates(NODE, tree(askThread(), plain()), NOW)
    expect(standing.filter((c) => [c.a.thread.id, c.b.thread.id].includes('th-eeee0001'))).toEqual([])
  })

  it('the status question lists it as his question, no line asked, and a done line never closes it; once it no longer asks, both as before', () => {
    expect(rowOf(file(askThread(), plain()), 'th-eeee0001')).toMatch(/^.*"Bake the rye loaves at dawn or at noon\?" \(needs, waits on him: no line for it/)
    expect(patchForLine(askThread(), line(askThread(), 'done', 'Baked at dawn.'))).toBeNull()
    const { reportAsk: _gone, ...ended } = askThread()
    expect(rowOf(file(ended as OrgThread, plain()), 'th-eeee0001')).toMatch(/\(working/)
    expect(patchForLine(ended as OrgThread, line(ended as OrgThread, 'done', 'Baked at dawn.'))).toMatchObject({ close: 'dropped' })
  })
})
