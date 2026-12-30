/**
 * A Follow up typed on a thread's card is his receipt for the answers that card showed when he sent
 * it (experiment threads_reply_is_card; src/core/org/reads-nothing.ts readTo;
 * 2026-12-04: he replied under an answer, and the card came back with that answer still to
 * acknowledge, because his reply had been filed as reading nothing). A message typed in the chat that
 * Walnut filed into the thread keeps the 2026-12-03 rule: it reads nothing. Every order:
 *   - answer, Follow up, answer (the incident): the first is read, the second is not. Filing the Follow up
 *     marks the first answer, and every reader goes by that mark: a stored message reads nothing later;
 *   - three questions typed before any answer came, then three answers: three to acknowledge;
 *   - an answer that was there when his Follow up came: read, a second or an hour before it, unless his
 *     card says it had not drawn it yet (drewTo);
 *   - a reply an agent sent in his place, or a Follow up a merge brought from another card: no receipt;
 *   - an answer of the thread folded behind Earlier (a reply shared with another thread): read too;
 *   - the node's other threads: the Follow up is no receipt there (lastReactionAt);
 *   - an answer the leader attached after his Follow up (its row time earlier: a late attach, a host
 *     clock behind): unread, the leader's stamp decides (ThreadAnswer.filedAt);
 *   - a Follow up not sent live (a drained or after-the-fact filing, a send held on the way): no
 *     receipt, his card may have shown an older thread (ThreadMessage.notLive);
 *   - the switch off: as before the mark.
 * And what a read says of why a card is where it is (thread-group-why.ts). Invented bakery data.
 */
import { describe, expect, it } from 'vitest'
import {
  emptyThreads, fileMessage, lastReactionAt, normalizeThreads, setAnswers, type OrgThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { cardView, exchangesOf, hasUnreadReply, unreadReplies } from '../../../src/core/org/thread-view.js'
import { THREAD_GROUPS, WAIT_REASONS, WORK_REASONS, threadGroupWhy } from '../../../src/core/org/thread-groups.js'
import { UNREAD_IDS_MAX, WHY_WORDS, capUnread, groupWhyWords, threadWhy } from '../../../src/core/org/thread-group-why.js'

const T0 = Date.UTC(2026, 11, 4, 9, 0)
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const NODE = 'lead-bakery'

/** Words for him, well over the bare holding cut (thread-answer-facts.ts BARE_HOLD_MAX). */
const LONG = 'The rye starter doubled overnight and smells right; the oven reached temperature in forty minutes, so the first batch can go in at six. '.repeat(3)
const A2 = 'The second oven is free after eight; the seeded loaves can go in then, and the rolls after them.'.repeat(2)

/** His question, its answer, then his Follow up and its answer, as stored: with the read mark filing the Follow up writes, or without (`marked` false). */
function storedIncident(over: { via?: string; delivery?: { state: string; at: string; by?: string }; mergedFrom?: string; interim?: false; filedAt?: string; notLive?: true; marked?: false } = {}): OrgThread {
  const held = over.interim === false ? {} : { interim: true }
  const marked = over.marked !== false && !over.via
  const raw = {
    version: 1, taskId: NODE, threads: [{
      id: 'th-0000000b0001', title: 'Morning bake', state: 'working', createdAt: at(0), updatedAt: at(600),
      messages: [
        { id: 'tm-0000000b0011', at: at(0), text: 'Is the starter ready for the morning bake?', via: 'follow-up', ...(marked ? { readAt: at(330) } : {}), answer: { text: LONG, at: at(60), part: true, ...held, ...(over.filedAt ? { filedAt: over.filedAt } : {}) } },
        { id: 'tm-0000000b0012', at: at(330), text: 'Then which oven takes the seeded loaves, and when?', via: over.via ?? 'follow-up', readsNothing: true,
          ...(over.delivery ? { delivery: over.delivery } : {}), ...(over.mergedFrom ? { mergedFrom: over.mergedFrom } : {}), ...(over.notLive ? { notLive: over.notLive } : {}),
          answer: { text: A2, at: at(510), part: true, ...held } },
      ],
    }],
  }
  return normalizeThreads(JSON.parse(JSON.stringify(raw)), NODE).threads[0]!
}
/** The same card with his Follow up filed now, through the writer that marks what it read. */
function typedIncident(over: { filedAt?: string; answeredAt?: string; drewTo?: string; delivery?: { state: 'delivered'; at: string; by?: string } } = {}): OrgThread {
  const stored = storedIncident({ marked: false, ...(over.filedAt ? { filedAt: over.filedAt } : {}) })
  const first = stored.messages[0]!
  const before = { ...stored, messages: [{ ...first, answer: { ...first.answer!, at: over.answeredAt ?? first.answer!.at } }] }
  const r = fileMessage({ version: 1, taskId: NODE, threads: [before] }, {
    text: 'Then which oven takes the seeded loaves, and when?', via: 'follow-up', at: at(330), threadId: stored.id,
    ...(over.drewTo ? { drewTo: over.drewTo } : {}), ...(over.delivery ? { delivery: over.delivery } : {}),
  })
  return setAnswers(r.file, new Map([[r.message.id, { text: A2, at: at(510) }]])).file.threads.find((x) => x.id === stored.id)!
}
const knownOf = (t: OrgThread) => exchangesOf(t).map((x) => x.known)
const entryKeys = (t: OrgThread) => cardView(t, new Set(), { reply: true }).entries!.map((e) => e.key)
const unreadIds = (t: OrgThread, now = T0 + 3_600_000) => unreadReplies(t, {}, now).flatMap((x) => x.messages.map((m) => m.id))

describe('a Follow up typed on the card reads what the card showed', () => {
  it('the incident, stored: the answer marked read stays read, the answer to his Follow up is not, and no mark means unread', () => {
    const t = storedIncident()
    expect(t.messages[1]!.readsNothing).toBe(true)
    expect(knownOf(t)).toEqual([true, false])
    expect(unreadIds(t)).toEqual(['tm-0000000b0012'])
    // The same with results in place of holding words: the card draws the second answer only.
    expect(entryKeys(storedIncident({ interim: false }))).toEqual(['tm-0000000b0012'])
    expect(hasUnreadReply(t, {}, T0 + 3_600_000)).toBe(true)
    // The mark alone decides: his later message reads nothing by itself.
    expect(knownOf(storedIncident({ marked: false }))).toEqual([false, false])
  })

  it('the same words typed in the chat and filed into the thread read nothing: both answers wait', () => {
    const t = storedIncident({ via: 'chat' })
    expect(knownOf(t)).toEqual([false, false])
    expect(unreadIds(t)).toEqual(['tm-0000000b0011', 'tm-0000000b0012'])
  })

  it('the incident as filed now: the Follow up keeps the mark for other threads and writes its receipt on its card', () => {
    let f: ThreadsFile = fileMessage(emptyThreads(NODE), { text: 'Is the starter ready for the morning bake?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    const q1 = f.threads[0]!.messages[0]!.id
    f = setAnswers(f, new Map([[q1, { text: LONG, at: at(60) }]])).file
    const r = fileMessage(f, { text: 'Then which oven takes the seeded loaves, and when?', via: 'follow-up', at: at(330), threadId: id })
    expect(r.message.readsNothing).toBe(true)
    expect(r.thread.messages[0]!.readAt).toBe(at(330))
    expect(r.thread.reactedAt).toBe(at(330))
    const after = setAnswers(r.file, new Map([[r.message.id, { text: A2, at: at(510) }]])).file.threads.find((x) => x.id === id)!
    expect(knownOf(after)).toEqual([true, false])
    expect(entryKeys(after)).toEqual([r.message.id])
  })

  it('three questions typed on the card before any answer came, then three answers: three to acknowledge', () => {
    let f: ThreadsFile = fileMessage(emptyThreads(NODE), { text: 'How many loaves today?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    const ids = [f.threads[0]!.messages[0]!.id]
    for (const [text, sec] of [['And how many rolls?', 20], ['And is the rye flour in?', 40]] as const) {
      const r = fileMessage(f, { text, via: 'follow-up', at: at(sec), threadId: id })
      f = r.file
      ids.push(r.message.id)
    }
    const answers = new Map(ids.map((m, i) => [m, { text: `${LONG} (${i + 1})`, at: at(300 + i * 60), part: true }]))
    const t = normalizeThreads(JSON.parse(JSON.stringify(setAnswers(f, answers).file)), NODE).threads.find((x) => x.id === id)!
    expect(knownOf(t)).toEqual([false, false, false])
    expect(entryKeys(t)).toEqual(ids)
    expect(unreadIds(t)).toEqual(ids)
  })

  it('an answer that stood when his Follow up came is read however short the time, unless his card had not drawn it', () => {
    expect(knownOf(typedIncident({ answeredAt: at(329) }))).toEqual([true, false])
    expect(knownOf(typedIncident({ answeredAt: at(329), drewTo: at(329) }))).toEqual([true, false])
    expect(knownOf(typedIncident({ answeredAt: at(329), drewTo: at(300) }))).toEqual([false, false])
    // An hour of writing changes nothing: what his card had not drawn waits.
    expect(knownOf(typedIncident({ answeredAt: at(60), drewTo: at(59) }))).toEqual([false, false])
  })

  it('a reply an agent sent in his place is no receipt', () => {
    expect(knownOf(typedIncident({ delivery: { state: 'delivered', at: at(330), by: 'task:helper' } }))).toEqual([false, false])
    expect(knownOf(typedIncident({ delivery: { state: 'delivered', at: at(330) } }))).toEqual([true, false])
  })

  it('an answer of the thread folded behind Earlier (a reply shared with another thread) is read by it too', () => {
    const t = storedIncident({ interim: false })
    const shared = new Set(['tm-0000000b0011'])
    // Not drawn as an entry (the shared reply stays off the card), yet read: one rule for the whole thread.
    expect(cardView(t, shared, { reply: true }).entries!.map((e) => e.key)).toEqual(['tm-0000000b0012'])
    expect(knownOf(t)[0]).toBe(true)
  })

  it('on the node\'s other threads the Follow up is no receipt', () => {
    const file: ThreadsFile = { version: 1, taskId: NODE, threads: [storedIncident()] }
    // His first message (typed before the mark existed) is the newest receipt there; the Follow up is none.
    expect(lastReactionAt(file)).toBe(at(0))
  })
})

describe('which clock decides, and a Follow up not sent live (unsure is unseen)', () => {
  it('order A: the answer was attached after his Follow up (row time before it): unread; attached before it: read', () => {
    expect(knownOf(typedIncident({ filedAt: at(400) }))).toEqual([false, false])
    expect(knownOf(typedIncident({ filedAt: at(329) }))).toEqual([true, false])
    expect(knownOf(typedIncident({ filedAt: at(61) }))).toEqual([true, false])
    // No stamp (an answer filed before the stamp): the row time alone, as before.
    expect(knownOf(typedIncident())).toEqual([true, false])
  })

  it('order A as filed: the leader stamps each answer it writes, keeps the stamp on the same answer again, and the Follow up writes no receipt on an answer not yet attached', () => {
    let f: ThreadsFile = fileMessage(emptyThreads(NODE), { text: 'Is the starter ready for the morning bake?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    const q1 = f.threads[0]!.messages[0]!.id
    // His Follow up at 330 s; the answer written at 60 s on the host reaches the leader only at 400 s.
    const r = fileMessage(f, { text: 'Then which oven takes the seeded loaves, and when?', via: 'follow-up', at: at(330), threadId: id })
    f = setAnswers(r.file, new Map([[q1, { text: LONG, at: at(60), part: true }]]), { filedAt: at(400) }).file
    const t = f.threads.find((x) => x.id === id)!
    expect(t.messages[0]!.answer).toMatchObject({ at: at(60), filedAt: at(400) })
    expect(t.messages[0]!.readAt).toBeUndefined()
    // His q1's answer, and his Follow up still waiting: neither known.
    expect(knownOf(t)).toEqual([false, false])
    expect(hasUnreadReply(t, {}, T0 + 3_600_000)).toBe(true)
    // The same answer filed again later keeps its first stamp.
    const again = setAnswers(f, new Map([[q1, { text: LONG, at: at(60), part: true }]]), { filedAt: at(900) }).file.threads.find((x) => x.id === id)!
    expect(again.messages[0]!.answer!.filedAt).toBe(at(400))
  })

  it('order B: a Follow up filed after the fact, or stated not live, keeps the mark on its own card and writes no receipt', () => {
    let f: ThreadsFile = fileMessage(emptyThreads(NODE), { text: 'Is the starter ready for the morning bake?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    const q1 = f.threads[0]!.messages[0]!.id
    f = setAnswers(f, new Map([[q1, { text: LONG, at: at(60) }]]), { filedAt: at(61) }).file
    for (const late of [{ filedLate: {} }, { notLive: true as const }]) {
      const r = fileMessage(f, { text: 'Then which oven takes the seeded loaves, and when?', via: 'follow-up', at: at(330), threadId: id, ...late })
      expect(r.message).toMatchObject({ notLive: true, readsNothing: true })
      expect(r.thread.messages[0]!.readAt).toBeUndefined()
      expect(knownOf(r.thread)).toEqual([false, false])
    }
    // Stored so: read the same, and a live one beside it reads as before.
    expect(knownOf(storedIncident({ notLive: true, marked: false }))).toEqual([false, false])
    // A chat message is never marked (it reads nothing anyway).
    expect(fileMessage(f, { text: 'And the rolls?', via: 'chat', at: at(330), threadId: id, filedLate: {} }).message.notLive).toBeUndefined()
  })

  it('a stored stamp or mark that is not one is dropped on read', () => {
    const raw = JSON.parse(JSON.stringify({ version: 1, taskId: NODE, threads: [storedIncident({ filedAt: at(61), notLive: true })] }))
    raw.threads[0].messages[0].answer.filedAt = 'soon'
    raw.threads[0].messages[1].notLive = 'yes'
    const t = normalizeThreads(raw, NODE).threads[0]!
    expect(t.messages[0]!.answer!.filedAt).toBeUndefined()
    expect(t.messages[1]!.notLive).toBeUndefined()
  })
})

describe('why a card is in its group, in words', () => {
  it('the incident\'s card: in Done for him, one answer not acknowledged, its work Working', () => {
    const t = storedIncident()
    const now = T0 + 3_600_000
    const g = threadGroupWhy(t, true, now)
    expect(g).toMatchObject({ group: 'read', why: 'unread_reply', stands: 'working' })
    expect(threadWhy(g, t, now)).toEqual({ why: '1 answer not acknowledged', unread: ['tm-0000000b0012'] })
    const chat = storedIncident({ via: 'chat' })
    expect(threadWhy(threadGroupWhy(chat, true, now), chat, now)).toEqual({ why: '2 answers not acknowledged', unread: ['tm-0000000b0011', 'tm-0000000b0012'] })
  })

  it('with nothing unread it says the reason its group has, and no ids', () => {
    const t = storedIncident()
    const read = { ...t, ackedAt: at(900) }
    expect(threadWhy(threadGroupWhy(read, true, T0 + 3_600_000), read, T0 + 3_600_000)).toEqual({ why: 'the node says working' })
  })

  it('every group and every Waiting or Working reason has its words (a new one fails here)', () => {
    expect(Object.keys(WHY_WORDS.groups).sort()).toEqual([...THREAD_GROUPS].sort())
    expect(Object.keys(WHY_WORDS.reasons).sort()).toEqual([...Object.keys(WAIT_REASONS), ...Object.keys(WORK_REASONS)].sort())
    for (const w of [...Object.values(WHY_WORDS.groups), ...Object.values(WHY_WORDS.reasons)]) {
      expect(w.length).toBeGreaterThan(5)
      expect(w.length).toBeLessThanOrEqual(60)
    }
    expect(groupWhyWords({ group: 'read', why: 'unread_reply' }, 2)).toBe('2 answers not acknowledged')
  })

  it('names at most five unread ids, the newest, and how many when there are more', () => {
    const ids = Array.from({ length: 8 }, (_, i) => `tm-00000000b0${i}0`)
    expect(capUnread([])).toEqual({})
    expect(capUnread(ids.slice(0, UNREAD_IDS_MAX))).toEqual({ unread: ids.slice(0, UNREAD_IDS_MAX) })
    expect(capUnread(ids)).toEqual({ unread: ids.slice(-UNREAD_IDS_MAX), unreadTotal: 8 })
    // Short words: each list row carries one (S3, review 2026-12-05).
    for (const w of [...Object.values(WHY_WORDS.groups), ...Object.values(WHY_WORDS.reasons)]) expect(w.length).toBeLessThanOrEqual(32)
  })
})
