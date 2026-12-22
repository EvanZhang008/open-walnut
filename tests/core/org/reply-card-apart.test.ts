/**
 * The pure rules of src/core/org/reply-card-apart.ts (experiment threads_apart_own_card): which line
 * splits his tangent off the card it was filed on by timing, which of his messages leave, the record
 * the card left keeps, and the rule every reader follows from it (reply-thread.ts apartOutTo). The
 * server flow is tests/e2e/reply-apart-own-card.test.ts. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { apartAsks, apartStays, apartWhyNot, apartDue, apartOutOf, apartRunOf, linesViaApart, oneLinePerSlot, splitApartFile } from '../../../src/core/org/reply-card-apart.js'
import { joinedToAsk } from '../../../src/core/sessions/status-thread-split.js'
import { apartOutTo } from '../../../src/core/org/reply-thread.js'
import type { ReplyTurn } from '../../../src/core/org/thread-question.js'

const SID = 'sid-apart-1'
const T0 = Date.parse('2026-12-12T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const MIN3 = 3 * 60_000

/**
 * M1 on its card in an earlier turn (titled by the node), then `more` filed after it, each a minute apart.
 * One without `threadId` was joined to the card for its timing: that join is retired (2026-12-19), so
 * its mark (`joined: 'recent'`) is built here as old data, as a store written before still holds it.
 */
function seeded(more: Array<{ text: string; threadId?: true }>): { file: ThreadsFile; id: string; ids: string[] } {
  let r = fileMessage(emptyThreads('task-apart'), { text: 'Order the carrot seed please.', via: 'chat', sid: SID, at: at(0), joinRecent: MIN3 })
  const id = r.thread.id
  let file: ThreadsFile = { ...r.file, threads: r.file.threads.map((t) => (t.id === id ? { ...t, title: 'Carrot seed order', titled: true } : t)) }
  const ids = [r.message.id]
  more.forEach((m, i) => {
    r = fileMessage(file, { text: m.text, via: 'chat', sid: SID, at: at(i + 1), joinRecent: MIN3, threadId: id })
    const mid = r.message.id
    file = m.threadId ? r.file : { ...r.file, threads: r.file.threads.map((t) => (t.id === id ? { ...t, messages: t.messages.map((x) => (x.id === mid ? { ...x, joined: 'recent' as const } : x)) } : t)) }
    ids.push(mid)
  })
  return { file, id, ids }
}
const card = (file: ThreadsFile, id: string): OrgThread => file.threads.find((t) => t.id === id)!
/** This turn: what came after the minute-half mark, up to minute 10. */
const turn: ReplyTurn = { sid: SID, after: at(0.5), upTo: at(10) }
const tangentLine = (id: string) => ({ thread: id, title: 'Shed door paint', apart: 'painting the shed is its own job' })

describe('apartAsks: only a line with a new title, or a new reason on a card with none, asks (B1, r27)', () => {
  const { file, id } = seeded([{ text: 'Also the shed door wants paint.' }])
  const t = card(file, id)
  it('a new title with a real reason asks', () => expect(apartAsks(t, tangentLine(id))).toBe(true))
  it('the card\'s own title again never asks, whatever the reason', () => expect(apartAsks(t, { ...tangentLine(id), title: ' carrot  seed ORDER ' })).toBe(false))
  // QA r27 (the lead's item 1): the session wrote state, under= and apart= alone, and the tangent stayed a box on the card.
  it('no title on a card with no reason of its own asks: his tangent leaves, a sub-card under the matter card its under= names, else its own top card (r27)', () => expect(apartAsks(t, { thread: id, apart: 'painting the shed is its own job' })).toBe(true))
  it('no title on a card with a reason of its own never asks: a reworded reason may restate its placement', () => {
    const placed = { ...t, apart: { reason: 'ordering from the seed shop', at: at(0), by: 'agent' as const, from: [] } }
    expect(apartAsks(placed, { thread: id, apart: 'painting the shed is its own job' })).toBe(false)
    expect(apartStays(placed, { thread: id, apart: 'painting the shed is its own job' })).toBe('needs_title')
    expect(apartAsks(placed, { thread: id, apart: 'Ordering from the  seed shop' })).toBe(false)
  })
  it('the card\'s stored reason again never asks', () => expect(apartAsks({ ...t, apart: { reason: 'painting the shed is its own job', at: at(0), by: 'agent', from: [] } }, tangentLine(id))).toBe(false))
  it('a placeholder or filler reason, or a merge, never asks', () => {
    expect(apartAsks(t, { ...tangentLine(id), apart: '<why>' })).toBe(false)
    expect(apartAsks(t, { ...tangentLine(id), merge: 'th-other' })).toBe(false)
  })
  it('a card the node never titled never asks (the title only names it)', () => expect(apartAsks({ ...t, titled: false }, tangentLine(id))).toBe(false))
})

describe('apartRunOf: only his messages this turn read leave (B1, M1)', () => {
  it('the joined message and the joined run after it, of this turn', () => {
    const { file, id, ids } = seeded([{ text: 'Also the shed door wants paint.' }, { text: 'Blue would be nice.' }])
    expect(card(file, id).messages.map((m) => m.joined)).toEqual([undefined, 'recent', 'recent'])
    expect(apartRunOf(card(file, id), turn)).toEqual(ids.slice(1))
  })
  it('one he sent on the card himself this turn before it: nothing leaves (the joined one follows his own word there)', () => {
    const { file, id } = seeded([{ text: 'And make it the early variety.', threadId: true }, { text: 'Also the shed door wants paint.' }])
    expect(apartRunOf(card(file, id), turn)).toEqual([])
  })
  it('a message still queued, or one after the turn\'s end, stays', () => {
    const { file, id, ids } = seeded([{ text: 'Also the shed door wants paint.' }, { text: 'Blue would be nice.' }])
    expect(apartRunOf(card(file, id), { ...turn, queued: [ids[2]!] })).toEqual([ids[1]])
    expect(apartRunOf(card(file, id), { ...turn, upTo: at(1.5) })).toEqual([ids[1]])
    expect(apartRunOf(card(file, id), { ...turn, queued: [ids[1]!] })).toEqual([])
  })
  it('no earlier turn\'s message before it: nothing leaves', () => {
    const { file, id } = seeded([{ text: 'Also the shed door wants paint.' }])
    expect(apartRunOf(card(file, id), { sid: SID, upTo: at(10) })).toEqual([])
  })
})

describe('a line with no title (QA r27): the split, its record by reason, and the log code of a line that stays', () => {
  const { file, id, ids } = seeded([{ text: 'Also the shed door wants paint.' }])
  const bare = { thread: id, apart: 'painting the shed is its own job' }
  const r = splitApartFile(file, id, { ...bare, sid: SID }, turn, 'task:task-apart', at(11))
  it('his tangent leaves; the record keeps no title and the reason, and names the new card for that reason only', () => {
    expect(r.out).toBeTruthy()
    expect(card(r.file, r.out!).messages.map((m) => m.id)).toEqual([ids[1]])
    expect(card(r.file, id).apartOut).toEqual([{ to: r.out, title: '', why: 'painting the shed is its own job', msg: ids[1], sid: SID, at: at(11), by: 'task:task-apart' }])
    expect(apartOutOf(r.file, { ...bare, apart: ' Painting the shed  is its own job' }, turn)).toBe(r.out)
    expect(apartOutTo(card(r.file, id), { apart: 'the gate is its own job' })).toBeNull()
    expect(apartOutTo(card(r.file, id), { title: 'Shed door paint', apart: 'painting the shed is its own job' })).toBeNull()
  })
  it('applied again: nothing more splits (recorded)', () => {
    expect(splitApartFile(r.file, id, { ...bare, sid: SID }, turn, 'task:task-apart', at(12)).out).toBeNull()
    expect(apartWhyNot(r.file, bare, SID, turn)).toBe('recorded')
  })
  it('each line that stays has its code', () => {
    expect(apartWhyNot(file, bare, SID, turn)).toBeNull()
    expect(apartWhyNot(file, { ...bare, title: 'Carrot seed order' }, SID, turn)).toBe('same_title')
    expect(apartWhyNot(file, bare, SID, { sid: SID, upTo: at(10) })).toBe('no_joined_message')
    expect(apartWhyNot(file, { ...bare, thread: 'th-000000000000' }, SID, turn)).toBe('gone')
  })
})

describe('splitApartFile: one split, a record, and every later reading follows it (B3)', () => {
  const { file, id, ids } = seeded([{ text: 'Also the shed door wants paint.' }, { text: 'Blue would be nice.' }])
  const line = { title: 'Shed door paint', apart: 'painting the shed is its own job', sid: SID }
  const r = splitApartFile(file, id, line, turn, 'task:task-apart', at(11))
  it('his tangent leaves with its run, only its first message unmarked; the card keeps its subject and the record', () => {
    expect(r.out).toBeTruthy()
    const own = card(r.file, r.out!)
    expect(own.messages.map((m) => m.id)).toEqual(ids.slice(1))
    // M-a: the line spoke for the first message's subject; the one after it keeps its mark, as the status split does.
    expect(own.messages.map((m) => m.joined)).toEqual([undefined, 'recent'])
    const left = card(r.file, id)
    expect(left.messages.map((m) => m.id)).toEqual([ids[0]])
    expect(left.title).toBe('Carrot seed order')
    expect(left.apartOut).toEqual([{ to: r.out, title: 'Shed door paint', sid: SID, at: at(11), by: 'task:task-apart' }])
  })
  it('applied again: nothing more splits, and the line names the new card', () => {
    const again = splitApartFile(r.file, id, line, turn, 'task:task-apart', at(12))
    expect(again.out).toBeNull()
    expect(again.file).toBe(r.file)
    expect(apartDue(r.file, tangentLine(id), SID, turn)).toBe(false)
    expect(apartOutOf(r.file, tangentLine(id))).toBe(r.out)
    expect(linesViaApart(r.file, [tangentLine(id), { thread: id, title: 'Carrot seed order' }], turn).map((c) => c.thread)).toEqual([r.out, id])
  })
  it('the chat card\'s rule (apartOutTo) is the same: only a line kept apart with that title follows it', () => {
    const left = card(r.file, id)
    expect(apartOutTo(left, { title: 'shed door  paint', apart: 'x' })).toBe(r.out)
    expect(apartOutTo(left, { title: 'Shed door paint' })).toBeNull()
    expect(apartOutTo(left, { title: 'Carrot seed order', apart: 'x' })).toBeNull()
    expect(apartOutTo(left, { title: 'Shed door paint', apart: 'x', merge: 'th-x' })).toBeNull()
  })
  it('a line that restates the card: the file as it is', () => {
    const same = splitApartFile(file, id, { ...line, title: 'Carrot seed order' }, turn, 'task:task-apart', at(11))
    expect(same.out).toBeNull()
    expect(same.file).toBe(file)
  })
})

describe('review r27 M3: an untitled record names its card only for its own session and turn', () => {
  const { file, id, ids } = seeded([{ text: 'Also the shed door wants paint.' }])
  const bare = { thread: id, apart: 'another piece of work of his' }
  const r = splitApartFile(file, id, { ...bare, sid: SID }, turn, 'task:task-apart', at(11))
  /** Turn 5: his new tangent B, filed on the same card by timing after an earlier turn's answer. */
  const later = (sid: string) => {
    const b = fileMessage(r.file, { text: 'Also the hedge wants trimming.', via: 'chat', sid, at: at(30), joinRecent: 60 * MIN3, threadId: id })
    return { file: { ...b.file, threads: b.file.threads.map((t) => (t.id === id ? { ...t, messages: t.messages.map((m) => (m.id === b.message.id ? { ...m, joined: 'recent' as const } : m)) } : t)) }, msg: b.message.id }
  }
  const turn5: ReplyTurn = { sid: SID, after: at(20), upTo: at(31) }
  it('the same turn again (an end heard twice, a restart): the record names the new card', () => {
    expect(apartOutOf(r.file, bare, turn)).toBe(r.out)
    expect(apartOutOf(r.file, bare, { ...turn, upTo: at(15) })).toBe(r.out)
  })
  it('a later turn, another session, or no turn: the record names nothing', () => {
    expect(apartOutOf(r.file, bare, turn5)).toBeNull()
    expect(apartOutOf(r.file, bare, { ...turn, sid: 'sid-apart-2' })).toBeNull()
    expect(apartOutOf(r.file, bare)).toBeNull()
    expect(apartOutTo(card(r.file, id), bare)).toBeNull()
  })
  it('the chat card follows it only to a card of the reply row', () => {
    expect(apartOutTo(card(r.file, id), bare, (e) => [r.out!].includes(e.to))).toBe(r.out)
    expect(apartOutTo(card(r.file, id), bare, (e) => [id].includes(e.to))).toBeNull()
  })
  it('a later turn\'s new tangent with the same stock reason splits to a card of its own, never onto the old one', () => {
    const l = later(SID)
    expect(apartWhyNot(l.file, bare, SID, turn5)).toBeNull()
    expect(linesViaApart(l.file, [bare], turn5).map((c) => c.thread)).toEqual([id])
    const s5 = splitApartFile(l.file, id, { ...bare, sid: SID }, turn5, 'task:task-apart', at(32))
    expect(s5.out).toBeTruthy()
    expect(s5.out).not.toBe(r.out)
    expect(card(s5.file, s5.out!).messages.map((m) => m.id)).toEqual([l.msg])
    expect(card(s5.file, r.out!).messages.map((m) => m.id)).toEqual([ids[1]])
    // Each record now names its own turn's card.
    expect(apartOutOf(s5.file, bare, turn5)).toBe(s5.out)
    expect(apartOutOf(s5.file, bare, turn)).toBe(r.out)
  })
  it('a later session\'s new tangent with the same reason splits too', () => {
    const l = later('sid-apart-2')
    const t2: ReplyTurn = { ...turn5, sid: 'sid-apart-2' }
    expect(apartWhyNot(l.file, bare, 'sid-apart-2', t2)).toBeNull()
    expect(splitApartFile(l.file, id, { ...bare, sid: 'sid-apart-2' }, t2, 'task:task-apart', at(32)).out).toBeTruthy()
  })
})

describe('review r27 m5: a record\'s `why` is checked where it is read', () => {
  const rec = (why: unknown) => ({ to: 'th-000000000002', title: '', why, msg: 'm-1', sid: SID, at: at(1), by: 'agent' })
  const s0 = seeded([])
  const read = (why: unknown) => normalizeThreads({ ...s0.file, threads: [{ ...card(s0.file, s0.id), apartOut: [rec(why)] }] }, 'task-apart').threads[0]!.apartOut
  it('a short string is kept', () => expect(read('a separate job')?.[0]?.why).toBe('a separate job'))
  it('no string, or over 300 characters: dropped, the record kept', () => {
    expect(read(42)?.[0]).not.toHaveProperty('why')
    expect(read({ x: 1 })?.[0]).not.toHaveProperty('why')
    expect(read('x'.repeat(301))?.[0]).not.toHaveProperty('why')
    expect(read(42)?.[0]?.to).toBe('th-000000000002')
  })
  it('a `why` that is no string never throws where the line is matched (server and chat)', () => {
    expect(apartOutTo({ apartOut: [rec(42) as never] }, { apart: '42' }, () => true)).toBeNull()
  })
})

describe('review r23-B3 round 1', () => {
  it('M-a: a later message back on the first subject is still asked about on the new card', () => {
    const { file, id, ids } = seeded([{ text: 'Also the shed door wants paint.' }, { text: 'And make the carrots the early variety.' }])
    const r = splitApartFile(file, id, { title: 'Shed door paint', apart: 'painting the shed is its own job', sid: SID }, turn, 'task:task-apart', at(11))
    expect(joinedToAsk(card(r.file, r.out!), T0 + 11 * 60_000)?.messageId).toBe(ids[2])
  })
  it('L-e: a line the one-per-card rule drops is named, the same line twice is not', () => {
    const slot = (c: { thread: string }) => `state:${c.thread}`
    const before = [{ thread: 'th-new', state: 'working', summary: 'Painting' }, { thread: 'th-seed', title: 'Shed door paint', apart: 'own job', state: 'answered' }]
    const now = [before[0]!, { ...before[1]!, thread: 'th-new' }]
    expect(oneLinePerSlot(before, now, slot)).toEqual({ cards: [now[1]], dropped: [{ from: 'th-seed', to: 'th-new' }] })
    const twice = [now[1]!, now[1]!]
    expect(oneLinePerSlot([before[1]!, before[1]!], twice, slot)).toEqual({ cards: [now[1]], dropped: [] })
  })
})
