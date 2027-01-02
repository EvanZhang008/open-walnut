/**
 * Guard: a card asks him one thing at a time (src/core/org/held-over.ts), whoever writes the question.
 *
 * The rule runs in the one step every write of a threads file goes through (threads-store.ts mutateThreads), so no
 * writer needs a check of its own. Fails when a write goes round that step, when the rule no longer runs in it before
 * anything is kept, when an item is ended anywhere but in endItem, or when a new place puts a decision on a card: add it
 * to WRITERS with how it reaches the step, and a case to tests/core/org/one-ask-on-a-card.test.ts if it is a new way in.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(import.meta.dirname, '../../../src')
const files = (fs.readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.ts'))
const code = (f: string): string[] => fs.readFileSync(path.join(SRC, f), 'utf-8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).map((l) => l.split(' // ')[0]!)
const all = new Map(files.map((f) => [f, code(f)] as const))
const count = (lines: readonly string[], re: RegExp): number => lines.filter((l) => re.test(l)).length
const filesWith = (re: RegExp): Record<string, number> => Object.fromEntries([...all].map(([f, lines]) => [f, count(lines, re)] as const).filter(([, n]) => n > 0).sort())

/** A decision put on a thread: it waits on him, or it takes the task's own question, a question or choices. */
const PUTS = /\bstate: 'needs'|\breportAsk: (?!_|undefined)[a-z{(]|\bnext\.(?:options|reportAsk|ask) = /

/** Every place that does, how many lines, and how it reaches the store's step. */
const WRITERS: Record<string, { lines: number; how: string }> = {
  'core/org/threads-model.ts': { lines: 4, how: 'updateThread: thread_update, a card line, his own writes (patchThread); the read of a stored thread; and, only read, the question a write puts, to compare it (askPut)' },
  'core/org/thread-closed-by.ts': { lines: 1, how: 'the patch of a reopen of a card closed on its question (closedUpdate): updateThread' },
  'core/org/reply-card-decision.ts': { lines: 3, how: 'a card line: patchThread (the decision that stands there with words added, or its own), or openNodeThread for a card of its own' },
  'core/org/ask-named-again.ts': { lines: 5, how: 'the card of a question the report asks again, and of one said to be another, answered or not: the same place under that id, by the store\'s own write and its merge; one that shares its card with another, in its newest words: patchThread' },
  'core/org/ask-on-reply.ts': { lines: 1, how: 'the question a turn\'s report asks, on the reply of that turn: patchThread' },
  'core/org/thread-report-ask.ts': { lines: 2, how: 'the task\'s own question: placeTaskAsk and the turn\'s end write (askThreadsPlaced)' },
  'core/org/report-said.ts': { lines: 2, how: 'what the report says under the question the card holds already, on its place (sayOnPlace), or what a card merged into it said there (withPlaceOf): the question, its time and its card stay' },
  'web/routes/org-threads-v1.ts': { lines: 1, how: 'only served: the place without the report\'s words, which the phone reads in the held ask' },
  'core/org/held-ask-view.ts': { lines: 1, how: 'only drawn: a thread as it reads while it holds that question (heldOn), never stored' },
  'core/org/threads-store.ts': { lines: 1, how: 'a card opened for the task\'s own question (askThreadsPlaced): new, it holds no item' },
  'core/org/ask-thread-open.ts': { lines: 1, how: 'the words of that new card' },
  'core/org/thread-tree-merge.ts': { lines: 1, how: 'the place a card had as it left its task, given back in the write that merges it there (placeKept), so the record of the merge keeps it' },
  'core/org/thread-merge-way.ts': { lines: 2, how: 'mergeThread: the decision a merged card brings' },
  'core/org/thread-message-numbers.ts': { lines: 1, how: 'only read: the task\'s question standing on a kept card by its place, while a merge files the other\'s first post' },
  'core/org/kept-served.ts': { lines: 2, how: 'reads a question left open on a card as the ask it is, to say or compare it (asQuestion) or to serve it (servedAsking); writes nothing' },
  'core/org/held-on-card.ts': { lines: 2, how: 'only read, and a copy of the card as it was given to the close\'s own judge: the place of the report\'s question beside one message of his, to say whether that message answers it' },
  'core/org/thread-decision-waits.ts': { lines: 1, how: 'only read: the card as it stood before his message, to say whether the task\'s question waits on him (taskAskWaits)' },
  'core/org/node-view-compute.ts': { lines: 2, how: 'reads a card as asking, to tell a pointer from a question of its own (pointersOf); writes nothing' },
  'core/org/one-decision-answered.ts': { lines: 1, how: 'the task\'s question moved to the card that keeps it, inside a write of the store' },
  'core/org/held-thread-model.ts': { lines: 2, how: 'the item itself, back on its card (writeHeldThread), and again once an answer to it is taken back, beside whatever the card asks by then (askedAgain)' },
  'core/org/letter-thread-model.ts': { lines: 1, how: 'the letter\'s own card (writeHeldThread)' },
  'core/org/choice-thread-model.ts': { lines: 1, how: 'the Board choice\'s own card (writeHeldThread)' },
  'core/human-inbox/sign-in-card.ts': { lines: 2, how: 'the one sign-in card (writeThreadsFor): no letter or choice of its own' },
  'core/org/ask-beside-ask.ts': { lines: 1, how: 'the question a task still asks beside its new one, on a card of its own: patchThread' },
  'core/org/ask-alike.ts': { lines: 3, how: 'only read: a question of the card, waiting or answered, compared with a write sent again (putTwice, sameWrite); writes no card' },
  'core/org/ask-taken.ts': { lines: 1, how: 'only read: a question beside the report\'s own, to say whether a close left it to him (leftQuestion); writes no card' },
  'core/org/ask-taken-report.ts': { lines: 1, how: 'only read: the question a report asks, as the task last remembers it (memoryOf); writes no card' },
  'core/org/answered-twins.ts': { lines: 1, how: 'reads the question a card shows for its task\'s report as an ask, to compare it with what he answered (placeAsks); writes nothing' },
  'core/sessions/decision-twins.ts': { lines: 1, how: 'reads a report as a card that asks, to compare it (reportAnswered)' },
  'core/sessions/status-thread-question.ts': { lines: 1, how: 'a read for the status' },
}

describe('one thing at a time on a card, for every writer', () => {
  it('every place that puts a decision on a thread is known', () => {
    const found = Object.fromEntries(Object.entries(filesWith(PUTS)).filter(([f]) => /\bOrgThread\b|\bThreadPatch\b/.test(all.get(f)!.join('\n'))))
    expect(found).toEqual(Object.fromEntries(Object.entries(WRITERS).map(([f, w]) => [f, w.lines] as const).sort()))
  })

  it('the rule runs in the store\'s one step, on what the write made and before anything is kept', () => {
    const store = all.get('core/org/threads-store.ts')!
    const text = store.join('\n')
    expect(filesWith(/\bendingItems\(/), 'the one write that ends the items it stands over').toEqual({ 'core/org/held-over.ts': 1, 'core/org/threads-store.ts': 1 })
    expect(count(store, /\bitemsOver\(/)).toBe(1)
    const step = text.slice(text.indexOf('const res = mutate(cur);'))
    expect(step.indexOf('const over = itemsOver(cur, made'), 'read of what the write made').toBeGreaterThan(0)
    expect(step.indexOf('throw new ItemsOver(over)')).toBeLessThan(step.indexOf('out = res.out;'))
    expect(filesWith(/\bdbMutateThreads\(/)).toEqual({ 'core/org/threads-store.ts': 1, 'core/org/threads-sync.ts': 1 })
  })

  it('an item is ended by a question in one place', () => {
    expect(filesWith(/\bendLetterQuietly\(/)).toEqual({ 'core/human-inbox/store.ts': 1, 'core/org/held-over.ts': 1 })
    expect(filesWith(/\bendChoiceQuietly\(/)).toEqual({ 'core/boards/board-items.ts': 1, 'core/org/held-over.ts': 1 })
    expect(filesWith(/\bendItem\(/)).toEqual({ 'core/org/held-over.ts': 2, 'core/org/thread-supersede.ts': 1 })
  })

  it('a planted writer is seen', () => {
    for (const line of ["  return { ...t, state: 'needs' };", '  next.options = given;', '  const put = { ...t, reportAsk: place };']) expect(PUTS.test(line), line).toBe(true)
  })
})
