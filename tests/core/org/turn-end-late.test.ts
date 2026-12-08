/**
 * A turn end heard late, twice, or behind a newer one (src/core/org/turn-end-late.ts): its identity
 * reads it once, and an end older than one already read never writes over what was written on a
 * thread after it ended, while its words still go under his message. Pure rules here; the real
 * server walks them in tests/e2e/reply-card-late-host.test.ts. Invented garden data.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-end-late'))

import { heardAgain, resetTurnEndsHeard, sameEnd, SAME_END_WINDOW_MS, writtenSince } from '../../../src/core/org/turn-end-late.js'
import { cardLines, type ReplySaw } from '../../../src/core/org/reply-card.js'
import { noteRead, replyTurnOf, resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { refusalText } from '../../../src/core/org/reply-card-told.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { NO_LINE_REPLY } from '../../../src/core/org/thread-known.js'
import { turnRows } from '../../../src/core/org/turn-lines-durable.js'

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

describe('one end, one hearing: by its identity, never by time alone', () => {
  const words = 'The beds are thirty centimetres deep.\n\n<walnut-card thread="th-0000000000c1" state="answered"/>'

  it('the same words of the same runner turn, heard twice: the second is a hearing again', () => {
    expect(heardAgain(SID, { words, gen: 4, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words, gen: 4, endedMs: ms(47) })).toBe(true)
  })

  it('the same words in another runner turn, or with no message in common, are another end', () => {
    expect(heardAgain(SID, { words, gen: 4, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words, gen: 5, endedMs: ms(36) })).toBe(false)
    // Told apart by their messages (a session whose ends name no runner turn).
    const other = `${SID}-ids`
    expect(heardAgain(other, { words, ids: ['msg-a'], endedMs: ms(40) })).toBe(false)
    expect(heardAgain(other, { words, ids: ['msg-b'], endedMs: ms(41) })).toBe(false)
    expect(heardAgain(other, { words, ids: ['msg-b', 'msg-c'], endedMs: ms(42) })).toBe(true)
  })

  it('a hearing that names neither (a settle after the result that took the messages) is the same end', () => {
    expect(heardAgain(SID, { words, ids: ['msg-a'], gen: 4, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words, endedMs: ms(36) })).toBe(true)
  })

  it('other words are another end, whatever the time; another session is its own', () => {
    expect(heardAgain(SID, { words, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words: `${words} `, endedMs: ms(35) })).toBe(false)
    expect(heardAgain(`${SID}-2`, { words, endedMs: ms(35) })).toBe(false)
  })

  it('an end with no words is never kept (it reads no line)', () => {
    expect(heardAgain(SID, { words: '  ', endedMs: ms(35) })).toBe(false)
    expect(heardAgain(SID, { words: '  ', endedMs: ms(35) })).toBe(false)
  })

  it('the same words far apart in time, with nothing else known, are two ends', () => {
    const a = { key: 'k', ids: [], endedMs: 0 }
    expect(sameEnd(a, { ...a, endedMs: SAME_END_WINDOW_MS })).toBe(true)
    expect(sameEnd(a, { ...a, endedMs: SAME_END_WINDOW_MS + 1 })).toBe(false)
    expect(sameEnd({ ...a, gen: 2 }, { ...a, gen: 2, endedMs: SAME_END_WINDOW_MS + 1 })).toBe(false)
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
    return refusalText(out.refused[0]!).then((text) => expect(text).toContain('its words are still filed under his message'))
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

describe('a late end\'s messages from the transcript: its own rows, as written', () => {
  it('assistant rows after the end before it and up to its own end, each with its lines in place, oldest first', () => {
    const line = '<walnut-card thread="th-0000000000c2" state="answered"/>'
    const rows = [
      { role: 'assistant', text: 'An older turn.', timestamp: at(20), msgId: 'm0' },
      { role: 'user', text: 'and the beds?', timestamp: at(28) },
      { role: 'assistant', text: 'Thirty centimetres.', rawTail: `\n\n${line}`, timestamp: at(29), msgId: 'm1' },
      { role: 'user', text: 'Stop hook feedback: a line is owed', timestamp: at(30) },
      { role: 'assistant', text: 'Claude Code could not answer.', cliError: true as const, timestamp: at(31) },
      { role: 'assistant', text: 'Checking the compost too.', timestamp: at(34), msgId: 'm2' },
      { role: 'assistant', text: 'The next turn.', timestamp: at(40), msgId: 'm3' },
    ]
    expect(turnRows(rows, ms(25), ms(35))).toEqual({ texts: [`Thirty centimetres.\n\n${line}`, 'Checking the compost too.'], ids: ['m1', 'm2'] })
    expect(turnRows(rows, ms(35), ms(36))).toEqual({ texts: [], ids: [] })
  })
})

