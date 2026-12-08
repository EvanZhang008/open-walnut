/**
 * A turn end heard late, twice, or behind a newer one (src/core/org/turn-end-late.ts): its identity
 * reads it once, and an end older than one already read never writes over what was written on a
 * thread after it ended, while its words still go under his message. Pure rules here; the real
 * server walks them in tests/e2e/reply-card-late-host.test.ts. Invented garden data.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-end-late'))

import { endOutrun, heardAgain, noteEndWritten, olderEndLines, resetTurnEndsHeard, sameEnd, writtenSince } from '../../../src/core/org/turn-end-late.js'
import { SAME_END_MS } from '../../../src/core/sessions/turn-ends.js'
import { refusal } from '../../../src/core/org/reply-card-told.js'
import { cardLines, type ReplySaw } from '../../../src/core/org/reply-card.js'
import { noteRead, noteTurnRead, replyTurnOf, resetReadMarks, turnAgain } from '../../../src/core/org/reply-turn-read.js'
import { refusalText } from '../../../src/core/org/reply-card-told.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { NO_LINE_REPLY } from '../../../src/core/org/thread-known.js'

const SID = '5e55104a-0000-4000-8000-0000000a7e01'
const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 1, min)).toISOString()
const ms = (min: number) => Date.parse(at(min))
const ALL: ReplySaw = { queued: new Map() }

beforeEach(() => { resetTurnEndsHeard(); resetReadMarks() })

/** Two of his threads: "beds" he asked about at 28, "compost" answered by a line at 26. */
function garden(): { file: ThreadsFile; beds: string; compost: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the raised beds be?', via: 'chat', at: at(20) }).file
  const compost = f.threads[0].id
  f = updateThread(f, compost, { title: 'Compost bins', state: 'working', reply: 'Turning the compost.' }, 'task:lead-1', at(26), undefined, { line: true }).file
  f = fileMessage(f, { text: 'and what soil goes in the beds?', via: 'chat', at: at(28) }).file
  return { file: f, beds: f.threads[1].id, compost }
}

describe('one end, one hearing: by its messages, never by words or time alone', () => {
  const words = 'The beds are thirty centimetres deep.\n\n<walnut-card thread="th-0000000000c1" state="answered"/>'

  it('the same words with a chat message in common, heard twice: the second is a hearing again', () => {
    expect(heardAgain(SID, { words, ids: ['msg-a'], gen: 4, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words, ids: ['msg-a', 'msg-b'], gen: 4, endedMs: ms(47) })).toBe(true)
    // An hour later too: the same message is the same end, whenever it is heard again.
    expect(heardAgain(SID, { words, ids: ['msg-a'], endedMs: ms(35) + 3_600_000 })).toBe(true)
  })

  it('the same words and the same runner turn with no message ids are two ends (the turn number restarts with every process)', () => {
    expect(heardAgain(SID, { words, gen: 4, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words, gen: 4, endedMs: ms(36) })).toBe(false)
    expect(heardAgain(SID, { words, endedMs: ms(37) })).toBe(false)
  })

  it('a message in common but another runner turn: two ends; no message in common: two ends', () => {
    expect(heardAgain(SID, { words, ids: ['msg-a'], gen: 4, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words, ids: ['msg-a'], gen: 5, endedMs: ms(36) })).toBe(false)
    expect(heardAgain(SID, { words, ids: ['msg-z'], endedMs: ms(37) })).toBe(false)
  })

  it('other words are another end; another session is its own; an end with no words is never kept', () => {
    expect(heardAgain(SID, { words, ids: ['m1'], endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words: `${words} `, ids: ['m1'], endedMs: ms(35) })).toBe(false)
    expect(heardAgain(`${SID}-2`, { words, ids: ['m1'], endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words: '  ', ids: ['m9'], endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words: '  ', ids: ['m9'], endedMs: ms(35) })).toBe(false)
  })

  it('sameEnd: words and a message in common, never either alone', () => {
    const a = { key: 'k', ids: ['m1'], endedMs: 0 }
    expect(sameEnd(a, { ...a, endedMs: 99 * 3_600_000 })).toBe(true)
    expect(sameEnd({ ...a, ids: [] }, { ...a, ids: [] })).toBe(false)
    expect(sameEnd(a, { ...a, key: 'other' })).toBe(false)
    expect(sameEnd({ ...a, gen: 1 }, { ...a, gen: 2 })).toBe(false)
  })
})

describe('the order of ends of one session is judged when each one writes (M1)', () => {
  it('an end older than one already written is outrun, whichever arrived first; one written first is not', () => {
    // E2 (ended 45) was written first: E1 (ended 35), whose read was slower, is outrun.
    expect(endOutrun(SID, ms(35))).toBe(false)
    noteEndWritten(SID, ms(45))
    expect(endOutrun(SID, ms(35))).toBe(true)
    expect(endOutrun(SID, ms(45))).toBe(false)
    expect(endOutrun(SID, ms(45) - SAME_END_MS + 1)).toBe(false)
    // An older end written after it never moves the newest back.
    noteEndWritten(SID, ms(35))
    expect(endOutrun(SID, ms(40))).toBe(true)
    // The caller's own word stands: a newer end was known when it arrived.
    expect(endOutrun(`${SID}-x`, ms(35), true)).toBe(true)
  })

  it('the turn read mark never moves back: an older turn read after a newer one leaves the newer', () => {
    noteTurnRead(SID, { sid: SID, upTo: at(45), after: at(36) })
    noteTurnRead(SID, { sid: SID, upTo: at(35), after: at(20) })
    expect(turnAgain(SID, { sid: SID, upTo: at(50) })).toEqual({ turn: { sid: SID, upTo: at(50), after: at(36) }, filedAt: at(45) })
  })
})

describe('an end older than one already read keeps its hands off what was written since it ended', () => {
  it('writtenSince names a thread a line, an op, a decision or a done wrote after the end, and none written before', () => {
    const { file, beds, compost } = garden()
    expect([...writtenSince(file, at(30))]).toEqual([])
    expect([...writtenSince(file, at(25))]).toEqual([compost])
    // An op's summary after the end (lineReplyAt holds no line's time), and a decision.
    const op = updateThread(file, beds, { state: 'working', reply: 'Mixing the soil.' }, 'task:lead-1', at(40)).file
    expect(op.threads.find((t) => t.id === beds)!.lineReplyAt).toBe(NO_LINE_REPLY)
    expect([...writtenSince(op, at(35))]).toEqual([beds])
    // His own message after the end is no write: the fence by what the reply saw keeps that one (reply-card.ts sawMessage).
    const his = fileMessage(file, { text: 'also some sand?', via: 'chat', at: at(41), threadId: beds }).file
    expect([...writtenSince(his, at(35))]).toEqual([])
  })

  it('a state line, its latest and its title on such a thread are refused (newer) and told why; another thread takes its line', () => {
    const { file, beds, compost } = garden()
    const read = readCardTags(`The beds take loam.\n\n<walnut-card thread="${beds}" state="answered" summary="Loam for the beds." title="Raised beds"/>\n<walnut-card thread="${compost}" state="done" summary="Compost turned."/>`)
    const out = cardLines(file, read.cards, ALL, undefined, undefined, undefined, new Set([compost]))
    expect(out.fields.threads?.map((l) => l.id)).toEqual([beds])
    expect(out.fields.thread_titles?.map((l) => l.id)).toEqual([beds])
    expect(out.refused).toEqual([expect.objectContaining({ kind: 'newer', thread: compost })])
    expect(out.spoke.map((s) => s.id)).toEqual([beds])
    return refusalText(out.refused[0]!).then((text) => expect(text).toContain('was not applied (its words are filed). Nothing to redo.'))
  })

  it('with nothing newer known (an end heard late but in order) every line is written as at a live end', () => {
    const { file, beds, compost } = garden()
    const read = readCardTags(`Done.\n\n<walnut-card thread="${beds}" state="answered" summary="Loam."/>\n<walnut-card thread="${compost}" state="working" summary="Still turning."/>`)
    const live = cardLines(file, read.cards, ALL)
    expect(cardLines(file, read.cards, ALL, undefined, undefined, undefined, new Set())).toEqual(live)
    expect(live.refused).toEqual([])
  })
})

describe('the turn a late end reads starts where it began, never after its own end', () => {
  it('a mark a newer end left past this end: the start is unknown; one before it is the start', () => {
    const { file } = garden()
    // A newer end read his message of 28 (the mark), then an older end that ended at 25 is heard.
    noteRead(SID, { ...file, threads: file.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, sid: SID })) })) }, () => true)
    const task = { status_report: undefined }
    expect(replyTurnOf(SID, task, ms(25)).after).toBeUndefined()
    expect(replyTurnOf(SID, task, ms(35)).after).toBe(at(28))
  })
})

describe('an older end\'s structural lines on a thread a newer turn wrote: told, never written (S5, S6)', () => {
  const Y = 'th-0000000000a1'
  const Z = 'th-0000000000a2'
  const lines = (text: string) => {
    const read = readCardTags(`Edges and beds.\n\n${text}`, { under: true, reply: true })
    expect(read.errors).toEqual([])
    return read.cards
  }

  it('a merge, a close and a decision line there are refused and told; its state line goes on to the state lines\' own refusal', () => {
    // One line per thread in a reply: each kind is its own end's line here.
    const merge = lines(`<walnut-card thread="${Y}" merge="${Z}"/>`)
    const close = lines(`<walnut-card thread="${Y}" state="done" words="close the bed thread" latest="Closed"/>`)
    const needs = lines(`<walnut-card thread="${Y}" state="needs" ask="Larch or oak for the bed edges?" options="Larch; Oak" kind="choice" why="his garden" latest="Larch or oak?"/>`)
    const other = lines(`<walnut-card thread="${Z}" state="answered" latest="Edges in larch"/>`)
    const out = olderEndLines([...merge, ...close, ...needs, ...other], new Set([Y]))
    expect(out.cards.map((c) => c.thread)).toEqual([Z])
    expect(out.refused.map((r) => [r.kind, r.thread, r.key])).toEqual([['newer', Y, `newer:merge:${Y}`], ['newer', Y, `newer:close:${Y}`], ['newer', Y, `newer:needs:${Y}`]])
  })

  it('a line\'s under="..." there is dropped and told, its state kept for the state lines', () => {
    const cards = lines(`<walnut-card thread="${Y}" state="working" under="${Z}" latest="Edging"/>`)
    const out = olderEndLines(cards, new Set([Y]))
    expect(out.cards).toHaveLength(1)
    expect(out.cards[0]!.under).toBeUndefined()
    expect(out.cards[0]!.state).toBe('working')
    expect(out.refused.map((r) => r.key)).toEqual([`newer:under:${Y}`])
  })

  it('nothing written since: every line as it is', () => {
    const cards = lines(`<walnut-card thread="${Y}" merge="${Z}"/>`)
    expect(olderEndLines(cards, new Set())).toEqual({ cards, refused: [] })
    expect(olderEndLines(cards, undefined)).toEqual({ cards, refused: [] })
  })

  it('the told words of a refused decision line say it was not put to him, and how to ask it again (its thread and its ask)', async () => {
    const ask = 'Larch or oak for the bed edges?'
    const text = await refusalText(refusal.newer(Y, { ask }))
    expect(text).toContain(Y)
    expect(text).toContain(ask)
    expect(text).toMatch(/NOT put to him/)
    expect(text).toMatch(/next reply/)
    expect(text).toContain(`needs line again in your next reply, on ${Y}, asking: "${ask}"`)
    // Each told message is what the session must do, in two sentences at most (review round 2, T4).
    for (const r of [refusal.newer(Y, { ask }), refusal.newer(Y), refusal.newer(Y, { what: 'merge' }), refusal.turnUnread(at(35))]) {
      const words = (await refusalText(r)).replace(`"${ask}"`, '"ask"')
      expect(words.split(/(?<=[.:])\s+(?=[A-Z])/).filter((x) => /\.$/.test(x.trim())).length, words).toBeLessThanOrEqual(2)
    }
    expect(await refusalText(refusal.turnUnread(at(35)))).toContain(at(35))
    // A state line's own words say its words are filed and nothing is to redo.
    expect(await refusalText(refusal.newer(Y))).toContain('was not applied (its words are filed). Nothing to redo.')
  })

  it('writtenSince names a thread whose place moved after the end: split out, merged into, moved here, given a parent, closed', () => {
    const { file, beds } = garden()
    const set = (patch: Partial<ThreadsFile['threads'][number]>) => ({ ...file, threads: file.threads.map((t) => (t.id === beds ? { ...t, ...patch } : t)) })
    expect([...writtenSince(set({ splitOut: at(40) }), at(35))]).toEqual([beds])
    expect([...writtenSince(set({ wasBy: { 'th-0000000000ff': { by: 'task:lead-1', at: at(41) } } }), at(35))]).toEqual([beds])
    expect([...writtenSince(set({ movedFrom: { task: 'lead-2', at: at(42) } as never }), at(35))]).toEqual([beds])
    expect([...writtenSince(set({ branchOf: { id: 'th-0000000000fe', at: at(43) } as never }), at(35))]).toEqual([beds])
    expect([...writtenSince(set({ splitOut: at(30) }), at(35))]).toEqual([])
  })
})
