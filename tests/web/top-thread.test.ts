/**
 * The first thread above a chat is the first of the ones that wait on the reader (experiment top_thread;
 * web/src/components/org/top-thread-model.ts, src/core/org/thread-groups.ts threadsForHim;
 * the top's count must match the one Threads shows). Every item is a thread, with no second kind;
 * the top shows the first one and the number that remain, and it can be hidden.
 *
 *  - its N is the header's and the Threads tab's count (threadCounts.shown), with threads of tasks
 *    below (one whose reply is on its way included), snoozed, watched, quiet and closed ones in the mix;
 *  - its order: the ones that need the reader, then the ones to read, each newest change first (a watch
 *    moves nothing: Watching is a group of its own in the Threads view); the Threads view orders the same way under the flag, and as before without it;
 *  - a thread that leaves the list gives its place to the next one;
 *  - an Action needed item that is not a thread still shows; a letter that became a thread does not;
 *  - Hide is kept in the view memory (a reload reads it back).
 * The browser flow is tests/e2e/browser/top-thread.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { listedForHim, orderedForHim } from '../../src/core/org/thread-view.js'
import { threadCounts } from '../../src/core/org/thread-groups.js'
import type { ActionItem } from '../../src/core/action-needed.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { HELD_BY_THREAD, TOP_HIDDEN_VIEW, actionsNotThreads, awakeAt, decisionsElsewhere, hiddenAsk, hiddenLine, hiddenParts, holdingThreads, nextToAnswer, onwardOnceAnswered, stripItems, topIndex, topThreads, withKeptOnShow } from '../../web/src/components/org/top-thread-model'
import { ACTION_KINDS } from '../../src/core/action-needed.js'
import { isBoolean, shownText, storedView, viewKey, writeView } from '../../web/src/utils/view-memory'

const NOW = Date.parse('2026-11-20T08:00:00.000Z')
const at = (min: number) => new Date(NOW - (120 - min) * 60_000).toISOString()

let seq = 0
function thread(state: OrgThread['state'], updated: number, extra: Partial<OrgThread> = {}): OrgThread {
  const id = `th-${++seq}`
  const msgAt = at(updated - 1)
  return {
    id, title: `Thread ${id}`, state, createdAt: at(0), updatedAt: at(updated),
    messages: [{
      id: `${id}-m`, at: msgAt, text: 'Is the seed order in?', via: 'chat',
      // An answered thread with an answer he has not reacted to: something to read.
      ...(state === 'answered' ? { answer: { text: 'Yes, it ships Monday.', at: at(updated) } } : {}),
    }],
    ...extra,
  } as OrgThread
}

/** A busy node: several threads that need him, many to read, plus every kind his view leaves out. */
function realNode(): OrgThread[] {
  seq = 0
  return [
    thread('answered', 90), thread('needs', 30), thread('answered', 100), thread('needs', 80),
    ...Array.from({ length: 12 }, (_, i) => thread('answered', 40 + i)),
    thread('answered', 110, { watched: { at: at(60), by: 'human' } }),
    // Out of his sight: working, pending, closed, snoozed.
    thread('working', 115), thread('pending', 116),
    thread('answered', 117, { closed: { how: 'acked', at: at(117), by: 'human' } }),
    thread('needs', 118, { snoozed: { until: new Date(NOW + 3600_000).toISOString(), at: at(118), by: 'human' } }),
    // A task below: one that waits on him, one whose wait is over.
    thread('needs', 70, { owner: { task_id: 'task-below', title: 'Order the trays' } }),
    thread('working', 119, { owner: { task_id: 'task-below', title: 'Order the trays' } }),
  ]
}

describe('the top steps through the Threads view\'s own list', () => {
  it('its N is the count the header and the Threads tab show', () => {
    const all = realNode()
    const list = topThreads(all, NOW)
    expect(list.length).toBe(threadCounts(all, NOW).shown)
    expect(list.length).toBe(listedForHim(all, NOW).length)
    // 2 needs + 1 watched + 14 to read + 1 below = 18; none of the hidden ones.
    expect(list.length).toBe(18)
    const states = new Set(list.map((t) => t.state))
    expect(states).toEqual(new Set(['needs', 'answered']))
    expect(list.some((t) => t.closed || t.snoozed)).toBe(false)
  })

  // 2026-11-21: a VP's row read "1 thread" while its Threads showed no such card.
  // The user's reply on the thread makes it the task's move (Working), not the user's.
  it('a thread below whose reply is on its way is listed in Working, never counted nor on top', () => {
    const all = realNode()
    const before = threadCounts(all, NOW).shown
    const below = all[all.length - 1]!
    below.messages[0] = { ...below.messages[0]!, delivery: { state: 'pending', at: at(119) } }
    expect(listedForHim(all, NOW).map((t) => t.id)).toContain(below.id)
    expect(topThreads(all, NOW).map((t) => t.id)).not.toContain(below.id)
    expect(threadCounts(all, NOW).shown).toBe(before)
    expect(topThreads(all, NOW).length).toBe(threadCounts(all, NOW).shown)
  })

  it('orders decisions and words to read alike, newest change first, as the Threads view does; a watch moves nothing', () => {
    const list = topThreads(realNode(), NOW)
    const times = list.map((t) => t.updatedAt)
    expect(times).toEqual([...times].sort().reverse())
    expect(list.map((t) => t.id)).toEqual(orderedForHim(listedForHim(realNode(), NOW)).map((t) => t.id))
    // The newest is one to read, though older ones wait on a decision of his.
    expect(list[0]!.state).toBe('answered')
    expect(list.some((t) => t.state === 'needs')).toBe(true)
  })

  it('a newer thread sorts in before the one on show and never replaces it', () => {
    const before = topThreads(realNode(), NOW)
    const shown = before[0]!
    const after = topThreads([...realNode(), thread('needs', 119)], NOW)
    expect(after[0]!.id).not.toBe(shown.id)
    expect(after[topIndex(after, shown.id, 0)]!.id).toBe(shown.id)
  })

  it('a thread that leaves the list gives its place to the next one', () => {
    const list = topThreads(realNode(), NOW)
    expect(topIndex(list, null, 0)).toBe(0)
    expect(topIndex(list, list[3]!.id, 0)).toBe(3)
    // He replied to the 4th: it is working now and out of the list; the 4th place shows the next.
    const after = list.filter((_, i) => i !== 3)
    expect(after[topIndex(after, list[3]!.id, 3)]!.id).toBe(list[4]!.id)
    // The last one left: the new last one.
    expect(topIndex(after.slice(0, 2), list[3]!.id, 3)).toBe(1)
    expect(topIndex([], null, 2)).toBe(-1)
  })
  it('once he answered, the next thread he has not answered comes up, round from the first; none left: it stays', () => {
    const list = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
    const next = (i: number, ...answered: string[]) => nextToAnswer(list, i, (id) => answered.includes(id))
    expect(next(0, 'a')).toBe(1)
    expect(next(1, 'b', 'c')).toBe(3)
    expect(next(3, 'd', 'a')).toBe(1)
    expect(next(2, 'a', 'b', 'c', 'd')).toBe(-1)
    expect(nextToAnswer([{ id: 'a' }], 0, () => true)).toBe(-1)
  })
  it('with his Hide all key the top never goes on by itself once he answered; without it, to the next he has not answered', () => {
    const list = ['a', 'b', 'c'].map((id) => ({ id }))
    const done = (id: string) => id === 'a'
    // The key is how a greyed card leaves: the answered card stays on show, whatever else waits.
    expect(onwardOnceAnswered(list, 0, done, true)).toBe(-1)
    expect(onwardOnceAnswered(list, 2, () => false, true)).toBe(-1)
    // No key: the rule from before it (nextToAnswer).
    expect(onwardOnceAnswered(list, 0, done, false)).toBe(1)
    expect(onwardOnceAnswered(list, 2, done, false)).toBe(1)
    expect(onwardOnceAnswered([{ id: 'a' }], 0, () => true, false)).toBe(-1)
  })
  it('the thread he greyed on show keeps its place once the list holds it no more, drawn from its row as read now', () => {
    const row = (id: string, words = '') => ({ id, words })
    const all = [row('a'), row('b', 'news'), row('c'), row('d')]
    const ids = (list: { id: string }[]) => list.map((t) => t.id)
    // News made it its node's move: back at the place it stood, with the row that holds the news.
    const kept = withKeptOnShow([all[0]!, all[2]!], all, { id: 'b', at: 1 })
    expect(ids(kept)).toEqual(['a', 'b', 'c'])
    expect(kept[1]).toBe(all[1])
    // The list got shorter meanwhile: the last place; the first when it stood there.
    expect(ids(withKeptOnShow([all[0]!], all, { id: 'b', at: 5 }))).toEqual(['a', 'b'])
    expect(ids(withKeptOnShow([], all, { id: 'b', at: 0 }))).toEqual(['b'])
    expect(ids(withKeptOnShow([all[2]!, all[3]!], all, { id: 'b', at: 0 }))).toEqual(['b', 'c', 'd'])
    // Listed, none kept, or no row of the node's any more: the list itself.
    const list = [all[0]!, all[1]!]
    expect(withKeptOnShow(list, all, { id: 'b', at: 0 })).toBe(list)
    expect(withKeptOnShow(list, all, null)).toBe(list)
    expect(withKeptOnShow(list, all, { id: 'gone', at: 0 })).toBe(list)
    expect(withKeptOnShow(list, null, { id: 'c', at: 0 })).toBe(list)
  })

  // A watch only adds a card to the Watching list. It never makes the card wait on the reader and
  // never gives it a place in the top, because that would shift the position and the count while a
  // card is being read. The top's list, its order and its N stay, and the card on show stays on show.
  it('watching a card that waits on nobody, or one of its own, leaves the top as it was', () => {
    const all = realNode()
    const before = topThreads(all, NOW)
    const onShow = before[0]!.id
    all.find((t) => t.state === 'pending')!.watched = { at: at(119), by: 'human' }
    expect(topThreads(all, NOW).map((t) => t.id)).toEqual(before.map((t) => t.id))
    expect(threadCounts(all, NOW).shown).toBe(before.length)
    const other = before.find((t) => !t.watched && t.id !== onShow)!
    all.find((t) => t.id === other.id)!.watched = { at: at(119), by: 'human' }
    const watchedOwn = topThreads(all, NOW)
    expect(watchedOwn.map((t) => t.id)).toEqual(before.map((t) => t.id))
    expect(watchedOwn[topIndex(watchedOwn, onShow, 0)]!.id).toBe(onShow)
  })

  it('the hidden line counts them and the ones that need him', () => {
    const list = topThreads(realNode(), NOW)
    expect(hiddenLine(list)).toBe('18 threads (3 need you)')
    expect(hiddenLine(list.filter((t) => t.state !== 'needs' || t.owner))).toBe('16 threads (1 needs you)')
    expect(hiddenLine(list.filter((t) => t.state !== 'needs'))).toBe('15 threads')
    expect(hiddenLine(list.filter((t) => t.state !== 'needs').slice(-1))).toBe('1 thread')
  })

  it('the hidden line names the thread that holds a decision, else the first waiting on him, else none', () => {
    seq = 400
    const answered = thread('answered', 90)
    const waiting = thread('needs', 80)
    const holding = thread('answered', 70, { heldAsk: { id: 'ask-1', ask: 'Skip it?', was: 'answered' }, askId: 'ask-1' } as Partial<OrgThread>)
    const ask: ActionItem = { kind: 'ask', id: 'ask-1', summary: 'Skip it?' }
    // A decision the strip leaves to a thread that is not waiting on him: the line still names it.
    expect(hiddenAsk([answered, waiting, holding], [ask])?.id).toBe(holding.id)
    expect(hiddenAsk([answered, waiting, holding], [])?.id).toBe(waiting.id)
    expect(hiddenAsk([answered], [ask])).toBeUndefined()
  })

  it('a completed task\'s card below, listed only for its unread answer, is never the line\'s "needs you" (review 2, R3)', () => {
    seq = 450
    // Its state still reads needs as the task left it; the row says the only reason it may be listed here for.
    const done = thread('needs', 60, { owner: { task_id: 'sub-1', title: 'Seed trays' }, above: ['reply_unread'] } as Partial<OrgThread>)
    const answered = thread('answered', 50)
    expect(hiddenParts([done, answered])).toEqual(['2 threads'])
    expect(hiddenAsk([answered, done], [])).toBeUndefined()
    // The same row of an open task (no `above`) is his decision, as before.
    const open = thread('needs', 40, { owner: { task_id: 'sub-2', title: 'Bean rows' } } as Partial<OrgThread>)
    expect(hiddenParts([open, answered])).toEqual(['2 threads (1 needs you)'])
    expect(hiddenAsk([answered, open], [])?.id).toBe(open.id)
  })
})

describe('Action needed items above the top thread', () => {
  const item = (kind: ActionItem['kind'], id: string): ActionItem => ({ kind, id, summary: `${kind} ${id}` })
  it('keeps every item that is not a thread the top shows, and drops a letter a listed thread was opened from', () => {
    const items = [item('permission', 'req-1'), item('approval', 'apr-1'), item('letter', 'lt-a'), item('letter', 'lt-b'), item('letter', 'lt-c'), item('ask', 'ask-1')]
    seq = 100
    const opener = (ref: string, min = 49) => ({ opener: { text: 'Ship the Mac app?', at: at(min), from: 'letter', ref, by: 'node' } })
    const threads = [
      thread('needs', 50, opener('lt-a')),
      // A closed thread is no longer where he answers it: its letter shows again.
      thread('needs', 50, { ...opener('lt-b'), closed: { how: 'acked', at: at(51), by: 'human' } }),
      // Out of the list (the node's move after his reply): its letter shows, so it never vanishes from both.
      thread('working', 119, opener('lt-c', 118)),
    ]
    expect(actionsNotThreads(items, topThreads(threads, NOW)).map((i) => i.id)).toEqual(['req-1', 'apr-1', 'lt-b', 'lt-c', 'ask-1'])
    expect(actionsNotThreads(items, [])).toEqual(items)
  })

  // A snoozed item must not keep filling the top of the chat, or the snooze has no effect there.
  // Every kind he can snooze leaves the strip until its time, then comes back.
  it('leaves out every item he snoozed until its time, of every kind, and brings it back after', () => {
    const kinds = Object.keys(HELD_BY_THREAD) as ActionItem['kind'][]
    const later = new Date(NOW + 60 * 60_000).toISOString()
    const items = kinds.map((k) => ({ ...item(k, `${k}-1`), snoozedUntil: later }))
    expect(stripItems(items, [], NOW)).toEqual([])
    expect(stripItems(items, [], NOW + 61 * 60_000).map((i) => i.id)).toEqual(kinds.map((k) => `${k}-1`))
    expect(stripItems([item('ask', 'ask-awake'), ...items], [], NOW).map((i) => i.id)).toEqual(['ask-awake'])
    expect(awakeAt({ snoozedUntil: 'not a date' }, NOW)).toBe(true)
    expect(awakeAt({}, NOW)).toBe(true)
  })

  it("draws one decision once: a task's ask, a letter or a Board choice a listed thread holds shows only as that thread", () => {
    seq = 200
    const ask = item('ask', 'ask-6vao06')
    const choice = { ...item('choice', 'ch-1'), board: 'mab116cd-a116' }
    const letter = item('letter', 'lt-held')
    const holding = [
      thread('needs', 60, { heldAsk: { id: 'ask-6vao06', ask: 'What happens when the payment provider is down for 10 minutes?', was: 'answered' }, askId: 'ask-6vao06' }),
      thread('needs', 61, { choice: { board: 'mab116cd-a116', id: 'ch-1', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] } }),
      thread('needs', 62, { letter: { id: 'lt-held', task: 'mab116cd-a116', options: [] } }),
    ]
    const listed = topThreads(holding, NOW)
    expect(listed).toHaveLength(3)
    expect(actionsNotThreads([ask, choice, letter], listed)).toEqual([])
    // Another decision, or one a thread no longer holds (the choice ended), still shows.
    const ended = thread('needs', 63, { choice: { board: 'mab116cd-a116', id: 'ch-2', options: [], done: true } })
    const other = [item('ask', 'ask-other'), { ...item('choice', 'ch-2'), board: 'mab116cd-a116' }]
    expect(actionsNotThreads(other, topThreads([...holding, ended], NOW)).map((i) => i.id)).toEqual(['ask-other', 'ch-2'])
  })

  it('a question its card keeps open while the task is at work is that card\'s, by its own id or by the decision its item names', () => {
    seq = 220
    const asks = (more: object = {}) => ({ id: 'tm-q', at: at(50), text: 'Which bed for the sage?', via: 'chat', replies: [{ id: 'r-1', name: 'Sage', at: at(51), kind: 'ask', text: 'Which bed?', ask: 'Which bed?', askId: 'ask-sage01', keptOpen: true, ...more }] })
    const kept = (more?: object, extra: Partial<OrgThread> = {}) => thread('working', 70, { messages: [asks(more)], ...extra } as unknown as Partial<OrgThread>)
    const own = item('ask', 'ASK-sage01'), owed = { ...item('ask', 'hold-1'), decision: 'ask-sage01' }
    expect(actionsNotThreads([own, owed], [kept()])).toEqual([])
    // Another question, one he answered, or a card that is closed: the strip has it.
    expect(actionsNotThreads([{ ...owed, decision: 'ask-other1' }], [kept()])).toHaveLength(1)
    expect(actionsNotThreads([owed], [kept({ acted: { at: at(60), how: 'choice' } })])).toHaveLength(1)
    expect(actionsNotThreads([owed], [kept({}, { closed: { at: at(65), by: 'human', how: 'done' } } as Partial<OrgThread>)])).toHaveLength(1)
  })
  it('a decision on a thread behind the arrows is named on the bar, never redrawn in the strip', () => {
    seq = 250
    const ask = item('ask', 'ask-second')
    // Review 2026-11-22: "1 / 2" on screen, the ask on the second thread.
    const list = topThreads([
      thread('needs', 80, { choice: { board: 'mab116cd-a116', id: 'ch-9', options: [] } }),
      thread('needs', 79, { heldAsk: { id: 'ask-second', ask: 'Which cache?', was: 'answered' }, askId: 'ask-second' }),
    ], NOW)
    const second = list.findIndex((t) => t.askId === 'ask-second')
    expect(second).toBeGreaterThan(-1)
    const other = second === 0 ? 1 : 0
    // The strip leaves it to the listed thread whichever is on show, so stepping never moves the arrows.
    expect(actionsNotThreads([ask], list)).toEqual([])
    // Each asks him: the bar points to the other one, whether the task's status lists that thread's own decision or not.
    expect(decisionsElsewhere(list, other, [ask])).toEqual([second])
    expect(decisionsElsewhere(list, second, [ask])).toEqual([other])
    // Beside one that asks nothing, it points nowhere. A live prompt is held by no thread: never pointed to (the strip draws it).
    const quiet = list.map((t, k) => (k === other ? { ...t, state: 'answered' as const } : t))
    expect(decisionsElsewhere(quiet, second, [ask, item('permission', 'req-1')])).toEqual([])
  })

  it('the strip and the bar read the same cursor and the same decisions', () => {
    const strip = fs.readFileSync('web/src/components/actions/SessionActionStrip.tsx', 'utf8')
    // Hidden or not, a decision a listed thread holds stays its thread's: what the strip draws never
    // reads the hidden switch (2026-11-23); the hidden line names it (hiddenAsk). The switch only folds
    // the strip's own items to their line (FoldedLine).
    expect(strip).toMatch(/const items = actions && task\.phase !== 'COMPLETE' \? stripItems\(all, held, at\)\.filter\(asksStill\) : \[\];/)
    // The same list, each thread as it is now: what waits on the card he is on is its own already (top-stays.ts asIs).
    expect(strip).toMatch(/const held = stays\.asIs\(list\);/)
    expect(strip).toMatch(/<StripLine task=\{task\}/)
    expect(fs.readFileSync('web/src/components/org/TopThread.tsx', 'utf8')).toMatch(/hiddenAsk\(list, decisions\)/)
    expect(strip).toMatch(/cursor=\{cursor\}/)
    expect(strip).toMatch(/decisions=\{/)
    expect(fs.readFileSync('web/src/components/org/TopThread.tsx', 'utf8')).toMatch(/decisionsElsewhere\(list, i, decisions\)/)
  })

  it('names every Action needed kind: whether a thread can hold it, and live prompts and approvals always lead', () => {
    expect(Object.keys(HELD_BY_THREAD).sort()).toEqual([...ACTION_KINDS].sort())
    seq = 300
    // A thread that matches every id cannot take a kind no thread holds.
    const everything = thread('needs', 70, { heldAsk: { id: 'x', ask: 'x', was: 'answered' }, askId: 'x', opener: { text: 'x', at: at(69), from: 'letter', ref: 'x', by: 'node' } } as Partial<OrgThread>)
    for (const kind of ACTION_KINDS) {
      const kept = actionsNotThreads([item(kind, 'x')], topThreads([everything], NOW))
      if (HELD_BY_THREAD[kind] === null) expect(kept, kind).toHaveLength(1)
    }
  })
})

// Until 2026-11-23 one question was drawn as a thread card and again as a question card under
// its task's row. A decision a listed thread holds is one line on the row.
describe('a task row draws a decision a thread holds once, as a line to that thread', () => {
  const item = (kind: ActionItem['kind'], id: string): ActionItem => ({ kind, id, summary: `${kind} ${id}` })
  it('names each holding thread once, in the list\'s order; what no thread holds keeps its card', () => {
    seq = 500
    const list = topThreads([
      thread('needs', 60, { heldAsk: { id: 'ask-a', ask: 'Skip it?', was: 'answered' }, askId: 'ask-a' } as Partial<OrgThread>),
      thread('needs', 61, { letter: { id: 'lt-a', task: 'task-a', options: [] } }),
      thread('answered', 62),
    ], NOW)
    const items = [item('ask', 'ask-a'), item('letter', 'lt-a'), item('permission', 'req-1'), item('approval', 'apr-1')]
    expect(holdingThreads(list, items).map((t) => t.id)).toEqual(list.filter((t) => t.state === 'needs').map((t) => t.id))
    expect(actionsNotThreads(items, list).map((i) => i.id)).toEqual(['req-1', 'apr-1'])
    expect(holdingThreads(list, [item('permission', 'req-1')])).toEqual([])
    // The hidden line names the same first thread.
    expect(hiddenAsk(list, items)?.id).toBe(holdingThreads(list, items)[0]!.id)
  })
})

describe('Hide is kept', () => {
  let store: Map<string, string>
  beforeEach(() => {
    store = new Map()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    }
  })
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage })

  it('in the view memory under an open-walnut- key, so a reload and another device read it back', () => {
    const key = viewKey(TOP_HIDDEN_VIEW.page, TOP_HIDDEN_VIEW.name)
    expect(key.startsWith('open-walnut-')).toBe(true)
    expect(storedView(shownText(key), null, isBoolean)).toBeUndefined()
    writeView(key, null, true)
    // A fresh load reads it from storage.
    expect(storedView(store.get(key) ?? null, null, isBoolean)).toBe(true)
    writeView(key, null, false)
    expect(storedView(store.get(key) ?? null, null, isBoolean)).toBe(false)
  })

  it('the component keeps it with usePageView, never in component state', () => {
    const src = fs.readFileSync('web/src/components/org/TopThread.tsx', 'utf8')
    expect(src).toMatch(/usePageView\(TOP_HIDDEN_VIEW\.page, TOP_HIDDEN_VIEW\.name, false, isBoolean\)/)
  })
})

// The count of threads being worked on ("· 2 working") was the experiment threads_each_question,
// removed 2026-12-19 with its off behaviour for everyone: the top counts the threads for him only,
// and a chat with none for him has no top (review 2026-12-20: the removal had shown the count to all).
describe('the top counts the threads for him only', () => {
  it('the words never name threads being worked on', () => {
    const list = topThreads(realNode(), NOW)
    expect(hiddenLine(list)).toBe('18 threads (3 need you)')
    expect(hiddenParts(list)).toEqual(['18 threads (3 need you)'])
    expect(hiddenParts([])).toEqual([])
    seq = 600
    const all = [thread('new', 100), thread('working', 101), thread('needs', 102), thread('answered', 103)]
    expect(hiddenLine(topThreads(all, NOW))).toBe('2 threads (1 needs you)')
  })

  it('no working count is drawn, and a chat with none for him shows no top', () => {
    const top = fs.readFileSync('web/src/components/org/TopThread.tsx', 'utf8')
    const strip = fs.readFileSync('web/src/components/actions/SessionActionStrip.tsx', 'utf8')
    for (const [f, text] of [['TopThread.tsx', top], ['SessionActionStrip.tsx', strip]] as const) {
      expect(text, f).not.toMatch(/workingThreads|workingLabel|top-thread-working|data-working/)
    }
    expect(top).toContain('if (!t) return null;')
    expect(strip).toContain('const topShown = list.length > 0 && !threadsOpen;')
    expect(top).toMatch(/<TopLeft left=\{n - i - 1\} \/>/)
  })
})
