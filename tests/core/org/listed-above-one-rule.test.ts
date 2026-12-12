/**
 * A card he replied to in a lead's list stays in THAT list, in To read, until he reacted to its
 * answer (2026-12-12: in a lead's Threads he replied on a subtask's decision card; the answer came,
 * and at his next press elsewhere the card left the list, "Nothing open yet", its answer unread).
 * The server lists it (thread-popup.ts poppedIndex), not the client's stay: poppedIndex skipped a
 * task's threads at a prefilter that knew only two of the four reasons listedAbove lists a thread
 * for, so the reason added on 12-03 (an unread answer to his Follow up) never ran.
 *
 * The rule (thread-view.ts ABOVE_REASONS): the prefilter is each reason's `may`, the listing its
 * `on`; an unread answer lists the thread only on the node he typed the reply in (delivery.via),
 * a completed task only for that (DONE_TASK_REASONS). The guard at the end fails when a reason is
 * listed without passing the prefilter, or when the prefilter or listedAbove reads anything else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-listed-above-one-rule'))

import { readCardTags } from '../../../src/lib/card-tag.js'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { emptyThreads, fileMessage, setAnswers, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { poppedIndex } from '../../../src/core/org/thread-popup.js'
import { ABOVE_REASONS, DONE_TASK_REASONS, aboveOn, decidesHere, forHimInList, listedAbove, listedForHim, mayListAbove } from '../../../src/core/org/thread-view.js'
import { groupThreads, threadCounts, threadGroupOf } from '../../../src/core/org/thread-groups.js'
import { ackAnswersOn, owedCardAck } from '../../../src/core/org/thread-answer-ack.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { forgetChoiceReads, setChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { forgetHoldingAck, setHoldingAck } from '../../../src/core/org/holding-ack-switch.js'
import type { Task } from '../../../src/core/types.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 9, min)).toISOString()
const NOW = Date.parse(at(20))
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => { inForce(false); resetReadMarks() })

const RESULT = 'Moved the tomato trays to the south bed; the morning sun reaches them first there.'
const VP = 'vp-orchard', LEAD = 'lead-beds', SUB = 'sub-trays'
// A completed one completed just before (inside thread-popup.ts DONE_LISTED_MS).
const task = (id: string, parent?: string, done = false): Task => ({ id, title: id, phase: done ? 'COMPLETE' : 'IN_PROGRESS', status: done ? 'done' : 'todo', threads_on: true, ...(done ? { completed_at: at(0) } : {}), ...(parent ? { parent_task_id: parent } : {}) } as unknown as Task)
const tasks = (subDone = false): Task[] => [task(VP), task(LEAD, VP), task(SUB, LEAD, subDone)]

/** His reply typed on the subtask's card in `typedIn`'s list ('' : in the subtask's own list), delivered, then answered with a result for him. */
function answeredReply(typedIn: string, via: 'follow-up' | 'chat' = 'follow-up'): { f: ThreadsFile; t: OrgThread } {
  let f = fileMessage(emptyThreads(SUB), {
    text: 'which bed should the tomato trays go to', images: [], via, at: at(1), key: 'k-trays',
    ...(typedIn ? { delivery: { state: 'delivered', at: at(1), via: typedIn, seen: at(1) } } : {}),
  } as never).file
  const id = f.threads[0]!.id
  const reply = `${RESULT}\n<walnut-card thread="${id}" state="answered" summary="Trays moved to the south bed."/>`
  f = setAnswers(f, byMessage(partAnswers(f, readCardTags(reply, { reply: true }).cards, () => true, { after: at(0), upTo: at(2) }, at(2)), { sid: 'S1', host: '__local__' })).file
  // The card line's state, as the turn's end moves the thread there.
  return { f, t: { ...f.threads[0]!, state: 'answered' } }
}

async function store(t: OrgThread): Promise<void> {
  await writeThreadsFor(SUB, (cur) => ({ file: { ...cur, threads: [t] }, out: undefined }))
}

/** What each viewer's list and count read, the route's way (onlyViewer) and the status sync's (every viewer). */
async function lists(subDone = false) {
  const all = tasks(subDone)
  const every = await poppedIndex({ all, now: NOW })
  const lead = (await poppedIndex({ all, onlyViewer: LEAD, now: NOW })).byViewer.get(LEAD) ?? []
  const vp = (await poppedIndex({ all, onlyViewer: VP, now: NOW })).byViewer.get(VP) ?? []
  // The status sync and the route read the same rows: the count equals the list.
  expect((every.byViewer.get(LEAD) ?? []).map((r) => r.id)).toEqual(lead.map((r) => r.id))
  expect((every.byViewer.get(VP) ?? []).map((r) => r.id)).toEqual(vp.map((r) => r.id))
  expect(threadCounts(lead, NOW).shown).toBe(lead.length)
  expect(threadCounts(vp, NOW).shown).toBe(vp.length)
  return { lead: lead.map((r) => r.id), vp: vp.map((r) => r.id) }
}

describe('his reply on a subtask\'s card in a lead\'s list, answered', () => {
  it('is listed in the lead\'s list, with its answer, and on no node further up', async () => {
    const { t } = answeredReply(LEAD)
    expect(t.state).toBe('answered')
    await store(t)
    expect(await lists()).toEqual({ lead: [t.id], vp: [] })
  })

  it('leaves the lead\'s list once he acknowledged the answer', async () => {
    const { t } = answeredReply(LEAD)
    const q = t.messages[0]!
    const acked = ackAnswersOn(t, [{ id: q.id, at: q.answer!.at }], at(5))
    expect(acked.ok).toBe(true)
    if (!acked.ok) return
    await store({ ...t, messages: acked.messages })
    expect(await lists()).toEqual({ lead: [], vp: [] })
  })

  it('a thread of the subtask answered for a reply he made elsewhere is not listed in the lead\'s list', async () => {
    // Typed in the subtask's own list (no delivery: thread-capture.ts) or in the VP's list.
    const own = answeredReply('')
    await store(own.t)
    expect(await lists()).toEqual({ lead: [], vp: [] })
    const inVp = answeredReply(VP)
    await store(inVp.t)
    expect(await lists()).toEqual({ lead: [], vp: [inVp.t.id] })
    // An answer to words he typed in its chat, not on a card above: nowhere above.
    const chat = answeredReply('', 'chat')
    await store(chat.t)
    expect(await lists()).toEqual({ lead: [], vp: [] })
  })

  it('a subtask that completed after answering: still listed where he replied, and only that', async () => {
    const { t } = answeredReply(LEAD)
    await store(t)
    expect(await lists(true)).toEqual({ lead: [t.id], vp: [] })
    // Nothing else of a completed task comes back: a decision of it waiting on him is not listed.
    const asks = { ...answeredReply('').t, state: 'needs' as const }
    expect(listedAbove(asks, undefined, NOW)).toBe(true)
    await store(asks)
    expect(await lists(true)).toEqual({ lead: [], vp: [] })
    expect(await lists(false)).toEqual({ lead: [asks.id], vp: [asks.id] })
  })

  it('a completed subtask\'s decision holding his unread answer: in the lead\'s To read, never Needs you, by the reasons its row carries', async () => {
    // Review F2's probe: the thread still reads needs, his Follow up typed in the lead's list, a part answer unread.
    const { t } = answeredReply(LEAD)
    const asks = { ...t, state: 'needs' as const }
    await store(asks)
    expect(await lists(true)).toEqual({ lead: [asks.id], vp: [] })
    const lead = (await poppedIndex({ all: tasks(true), onlyViewer: LEAD, now: NOW })).byViewer.get(LEAD) ?? []
    const row = lead[0]!
    expect(row.above).toEqual([...DONE_TASK_REASONS])
    // Every reader judges the row by that one fact: listed, drawn for him, in To read, no decision.
    expect(listedForHim(lead, NOW)).toEqual([row])
    expect(forHimInList(lead, NOW)).toEqual([row])
    expect(threadGroupOf(row, true, NOW)).toBe('read')
    expect(groupThreads(lead, NOW).read).toEqual([row])
    expect(decidesHere(row)).toBe(false)
    expect(threadCounts(lead, NOW)).toMatchObject({ shown: 1, needs: 0, below: 1 })
    // The same thread of an OPEN subtask waits on him above: Needs you, every node.
    expect(await lists(false)).toEqual({ lead: [asks.id], vp: [asks.id] })
    const open = (await poppedIndex({ all: tasks(false), onlyViewer: LEAD, now: NOW })).byViewer.get(LEAD) ?? []
    expect(open[0]!.above).toBeUndefined()
    expect(threadGroupOf(open[0]!, true, NOW)).toBe('needs')
    expect(decidesHere(open[0]!)).toBe(true)
  })
})

describe('his choice on a subtask\'s decision in a lead\'s list, a box of the card still unread', () => {
  // threads_choice_reads_box in force (with the card's boxes): a box his card drew at his choice that he
  // has not read keeps the card listed (thread-view.ts choiceLeftUnread), in the list he chose in.
  beforeEach(() => { setChoiceReads(true); setHoldingAck(false, true) })
  afterEach(() => { forgetChoiceReads(); forgetHoldingAck() })

  /** A thread of the subtask: his question in its chat answered and unread, then his choice on the decision, typed in `typedIn`'s list ('': the subtask's own). */
  const chosen = (typedIn: string, state: 'needs' | 'working', read = false): OrgThread => ({
    id: 'th-0000ch000001', title: 'Tomato stakes', titled: true, state, createdAt: at(0), updatedAt: at(10), needsAt: at(4),
    ask: 'Which stakes go in?', options: [{ id: 'o-cane', label: 'Bamboo canes' }, { id: 'o-spiral', label: 'Spiral stakes' }],
    messages: [
      { id: 'tm-ch-asked', at: at(3), text: 'How tall do they get?', via: 'chat', readsNothing: true, answer: { text: 'About six feet by August.', at: at(5), part: true }, ...(read ? { readAt: at(12) } : {}) },
      { id: 'tm-ch-chose', at: at(10), text: 'Bamboo canes', via: 'follow-up', chose: true, notLive: true, readsNothing: true, ...(typedIn ? { delivery: { state: 'delivered', at: at(10), via: typedIn, seen: at(10) } } : {}) },
    ],
  } as unknown as OrgThread)

  it('is listed in the lead\'s list only, while that box is unread', async () => {
    // The node took his choice up (working): only the box left unread lists it.
    await store(chosen(LEAD, 'working'))
    expect(await lists()).toEqual({ lead: ['th-0000ch000001'], vp: [] })
    // Chosen in the VP's list: there, not the lead's.
    await store(chosen(VP, 'working'))
    expect(await lists()).toEqual({ lead: [], vp: ['th-0000ch000001'] })
  })

  it('before the node took it up (still needs) it is in the lead\'s list too', async () => {
    // A choice reads nothing, so the decision still waits on him while the state is needs: listed on
    // every node above for that (ABOVE_REASONS `his`), the lead's list among them.
    await store(chosen(LEAD, 'needs'))
    expect((await lists()).lead).toEqual(['th-0000ch000001'])
  })

  it('chosen in the subtask\'s own list, or the box read since: listed in no list above', async () => {
    await store(chosen('', 'working'))
    expect(await lists()).toEqual({ lead: [], vp: [] })
    await store(chosen(LEAD, 'working', true))
    expect(await lists()).toEqual({ lead: [], vp: [] })
  })
})

describe('guard: poppedIndex\'s prefilter and listedAbove are one rule', () => {
  const SRC = path.resolve(__dirname, '../../../src/core/org')
  const code = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const body = (text: string, fn: string) => {
    const start = text.indexOf(`export function ${fn}`) >= 0 ? text.indexOf(`export function ${fn}`) : text.indexOf(`export async function ${fn}`)
    expect(start, `${fn} not found`).toBeGreaterThanOrEqual(0)
    return text.slice(start, text.indexOf('\n}\n', start))
  }

  it('the prefilter, the listing and listedAbove read only ABOVE_REASONS', () => {
    const view = code('thread-view.ts')
    expect(body(view, 'mayListAbove')).toMatch(/ABOVE_REASONS\[r\]\.may\(t\)/)
    expect(body(view, 'aboveOn')).toMatch(/ABOVE_REASONS\[name\]/)
    // listedAbove adds no reason of its own: it reads aboveOn alone.
    const listed = body(view, 'listedAbove')
    expect(listed).toMatch(/aboveOn\(/)
    expect(listed).not.toMatch(/aboveForHim|carriedAbove|replyOnItsWay|unreadReply|shownToHim|hasUnreadReply/)
    const popped = body(code('thread-popup.ts'), 'poppedIndex')
    expect(popped).toMatch(/\.some\(\(t\) => mayListAbove\(t, reasons\)\)/)
    expect(popped).toMatch(/aboveOn\(t, shared, now, reasons\)/)
    expect(popped).not.toMatch(/replyUnread|listedAbove\(|state === 'needs'/)
  })

  it('each reason\'s `may` holds wherever its `on` lists the thread (the prefilter never skips one)', () => {
    // The choice shapes list only with a box his choice left unread in force (choiceLeftUnread).
    setChoiceReads(true); setHoldingAck(false, true)
    try { everyShape() } finally { forgetChoiceReads(); forgetHoldingAck() }
  })

  function everyShape(): void {
    const shapes: OrgThread[] = []
    for (const typedIn of [LEAD, VP, '']) for (const via of ['follow-up', 'chat'] as const) {
      const { t } = answeredReply(typedIn, via)
      for (const state of ['answered', 'needs', 'working', 'pending'] as const) {
        shapes.push({ ...t, state }, { ...t, state, carries: 'th-own' } as OrgThread)
        shapes.push({ ...t, state, messages: t.messages.map((m) => ({ ...m, delivery: { state: 'pending', at: at(1), via: LEAD } })) } as OrgThread)
        // His choice on its decision, typed in a list above or its own, after the answer (review F5c).
        const chose = { id: 'tm-guard-chose', at: at(3), text: 'Bamboo canes', via: 'follow-up', chose: true, notLive: true, readsNothing: true, ...(typedIn ? { delivery: { state: 'delivered', at: at(3), via: typedIn, seen: at(3) } } : {}) }
        shapes.push({ ...t, state, messages: [...t.messages, chose] } as OrgThread)
      }
    }
    let listedSome = 0
    for (const [name, r] of Object.entries(ABOVE_REASONS)) {
      for (const t of shapes) {
        const on = r.on(t, new Set(), NOW)
        if (on === true || (Array.isArray(on) && on.length)) {
          listedSome++
          expect(r.may(t), `${name} lists a thread its may skips`).toBe(true)
          expect(mayListAbove(t)).toBe(true)
        }
      }
    }
    expect(listedSome).toBeGreaterThan(0)
    // A choice shape is listed by its reason somewhere, so the guard reads it and not only a skip.
    expect(shapes.some((t) => t.messages.some((m) => m.chose) && ABOVE_REASONS.reply_unread.on(t, new Set(), NOW) !== false && (ABOVE_REASONS.reply_unread.on(t, new Set(), NOW) as readonly string[]).length > 0)).toBe(true)
    for (const t of shapes) if (aboveOn(t, new Set(), NOW, DONE_TASK_REASONS)) expect(mayListAbove(t, DONE_TASK_REASONS)).toBe(true)
  }
})
