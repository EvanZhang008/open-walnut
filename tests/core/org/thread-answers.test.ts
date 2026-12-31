/**
 * The node's answer to each of the user's thread messages, read from its own chat
 * (src/core/org/thread-answers.ts answersFromRows). The rows cover the shapes a busy lead's
 * chat can take: Walnut notices between the user's messages, acknowledgement-only replies, a notice
 * delivered into a running turn after a tool call, a message batched behind a notice, two
 * messages answered by one reply, a reply still being written.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('thread-answers-unit'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { answersFromRows, letterAnswerOf, loadRowsReach, messagesReadFrom, noteRowsReach, pendingBySession, rowsFromFor, _resetRowsReachForTesting, type AnswerRow, type LetterTurn } from '../../../src/core/org/thread-answers.js'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'
import { RESEND_WAIT_MS, turnsOver } from '../../../src/core/org/thread-answer-rows.js'
import { buildLetterDeliveryText } from '../../../src/core/human-inbox/letter-ops.js'

const at = (min: number, sec = 0) => new Date(Date.UTC(2026, 10, 1, 4, min, sec)).toISOString()
const person = (min: number, text: string): AnswerRow => ({ role: 'user', sentBy: 'person', text, timestamp: at(min) })
const notice = (min: number, body = 'A task you follow changed its status.'): AnswerRow => ({
  role: 'user', sentBy: 'agent', timestamp: at(min),
  text: `<walnut-message kind="notification" from="Walnut" outcome="status" note="status changes of tasks you follow, not a work request">\n${body}\n</walnut-message>`,
})
const says = (min: number, text: string, about?: string[]): AnswerRow => ({ role: 'assistant', text, timestamp: at(min), ...(about ? { about } : {}) })
const tool = (min: number): AnswerRow => ({ role: 'assistant', kind: 'tool', text: 'Bash', timestamp: at(min) })
const thinks = (min: number): AnswerRow => ({ role: 'assistant', kind: 'thinking', text: 'Looking', timestamp: at(min) })
const ACK = '<walnut-turn status="agent-ack"/>'
/** The chat is finished up to here (its turn ended). */
const END = at(59)
const m = (id: string, min: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'chat', ...extra })

describe('the answer to each message', () => {
  const rows: AnswerRow[] = [
    notice(20), says(20.2, ACK),
    person(24, 'what is the small model?'),
    notice(24.3), says(25, 'It is the fast model in the local config.'),
    person(26, 'which bed was watered first?'),
    person(26.2, 'and which one came second?'),
    notice(26.5), thinks(27), tool(27), says(27.5, 'Let me check the watering list.'), tool(27.6),
    // A notice delivered into the running turn after a tool call: the turn goes on.
    notice(27.7), tool(27.8),
    says(28, 'The north bed, then the south bed. I noted both of them.\n\n<walnut-about tasks="task-1"/>'),
    notice(28.5), says(28.6, ACK),
  ]

  it('the last words of the turn that first spoke after it; two messages before a reply share it', () => {
    const msgs = [m('tm-1', 24, 'what is the small model?'), m('tm-2', 26, 'which bed was watered first?'), m('tm-3', 26.2, 'and which one came second?')]
    const got = answersFromRows(msgs, rows, { wholeUntil: END })
    expect(got.get('tm-1')).toEqual({ text: 'It is the fast model in the local config.', at: at(25) })
    expect(got.get('tm-2')?.text).toMatch(/^The north bed, then the south bed/)
    expect(got.get('tm-3')).toEqual(got.get('tm-2'))
    expect(got.get('tm-2')?.about).toEqual(['task-1'])
  })

  // 2026-12-28: two voice messages in one step. What was said aloud to the first beside the step ends no turn.
  it('what was said aloud beside a running step is nobody\'s answer: both wait for the reply, and get it', () => {
    const aside: AnswerRow = { role: 'aside', text: 'Still on part two.', timestamp: at(30.6) }
    const running = [person(30, 'run all parts'), tool(30.1), person(30.5, 'where are you?'), aside, person(30.7, 'and the last part?'), tool(31)]
    const msgs = [m('tm-1', 30.5, 'where are you?'), m('tm-2', 30.7, 'and the last part?')]
    expect(answersFromRows(msgs, running, { wholeUntil: END }).size).toBe(0)
    const got = answersFromRows(msgs, [...running, says(32, 'All parts passed.')], { wholeUntil: END })
    expect([got.get('tm-1')?.text, got.get('tm-2')?.text]).toEqual(['All parts passed.', 'All parts passed.'])
  })

  it('a reply still being written is not kept: no finish time, a run past it, or a run ending on a tool call', () => {
    const msgs = [m('tm-2', 26, 'which bed was watered first?')]
    // The turn is still going (nothing after its last words yet): its words so far are not the answer.
    expect(answersFromRows(msgs, rows.slice(0, 15), { wholeUntil: null }).size).toBe(0)
    // A turn ended at 27.9, and its rows after that are the next turn's, still talking.
    expect(answersFromRows(msgs, rows.slice(0, 15), { wholeUntil: at(27, 54) }).size).toBe(0)
    // Read before the last words reached the transcript: it ends on a tool call.
    expect(answersFromRows(msgs, rows.slice(0, 13), { wholeUntil: END }).size).toBe(0)
    expect(answersFromRows(msgs, rows, { wholeUntil: END }).get('tm-2')?.text).toMatch(/^The north bed, then the south bed/)
    // A run a later message of his closed is whole whatever the finish time.
    const closed = [...rows.slice(0, 15), person(29, 'next'), says(30, 'Next answer.')]
    expect(answersFromRows(msgs, closed, { wholeUntil: null }).get('tm-2')?.text).toMatch(/^The north bed, then the south bed/)
  })

  it('an answered message holds its row: the second "yes" is not given the first one\'s answer', () => {
    const r = [person(1, 'yes'), says(2, 'First yes noted.'), person(5, 'yes'), says(6, 'Second yes noted.')]
    const first = m('tm-c', 1, 'yes', { answer: { text: 'First yes noted.', at: at(2) } })
    const got = answersFromRows([first, m('tm-d', 4.5, 'yes')], r, { wholeUntil: END })
    expect([...got.keys()]).toEqual(['tm-d'])
    expect(got.get('tm-d')?.text).toBe('Second yes noted.')
  })

  it('a message batched behind a Walnut notice in one row still match', () => {
    const batched = [{ ...notice(1), sentBy: 'person', text: `${notice(1).text}\n\nuse the blue shelf labels instead` }, says(2, 'Switched to it.')]
    expect(answersFromRows([m('tm-1', 1, 'use the blue shelf labels instead')], batched, { wholeUntil: END }).get('tm-1')?.text).toBe('Switched to it.')
  })

  it('only the exact words match: "this" is not "this shelf has labels", and "yes" twice is two rows', () => {
    const r = [person(1, 'this shelf has labels but shows one color'), says(2, 'Color per label, handed on.'), person(3, 'this'), says(4, 'Forwarded the screenshot.'),
      person(5, 'yes'), says(6, 'First yes noted.'), person(7, 'yes'), says(8, 'Second yes noted.')]
    const got = answersFromRows([m('tm-a', 3, 'this'), m('tm-b', 1, 'this shelf has labels but shows one color'), m('tm-c', 5, 'yes'), m('tm-d', 7, 'yes')], r, { wholeUntil: END })
    expect(got.get('tm-a')?.text).toBe('Forwarded the screenshot.')
    expect(got.get('tm-b')?.text).toBe('Color per label, handed on.')
    expect(got.get('tm-c')?.text).toBe('First yes noted.')
    expect(got.get('tm-d')?.text).toBe('Second yes noted.')
  })

  it('pictures and a picture alone match by their path; a letter answer holds its row but takes no chat words', () => {
    const header = '[Images attached — use the Read tool to view them]\n- /tmp/open-walnut/images/1-a.jpg\n\n'
    const letter = buildLetterDeliveryText({ id: 'lt-1', subject: 'Website: ten designs' }, { choice: 'Pick', text: 'combine 1 and 10' })
    const r = [person(1, `${header}it should say which is built in`), says(2, 'Labels added.'), person(3, header), says(4, 'Got the picture.'),
      { role: 'user', sentBy: 'agent', text: letter, timestamp: at(5) }, says(6, 'The task menu redesign is live.'),
      { role: 'user', sentBy: 'agent', text: letter, timestamp: at(7) }, says(8, 'Combining them.')]
    const got = answersFromRows([
      m('tm-1', 1, 'it should say which is built in', { images: ['/tmp/open-walnut/images/1-a.jpg'] }),
      m('tm-2', 3, '', { images: ['/tmp/open-walnut/images/1-a.jpg'] }),
      // 2026-11-03: the node answered his letter note in the letter's own thread; its next chat words
      // were about another task, and both notes wore them.
      m('tm-3', 5, 'combine 1 and 10', { via: 'letter', about: 'Website: ten designs', letter: 'lt-1' }),
    ], r, { wholeUntil: END })
    expect([...got.entries()].map(([id, a]) => `${id}:${a.text}`)).toEqual(['tm-1:Labels added.', 'tm-2:Got the picture.'])
  })

  it('a letter note is answered by the node\'s next turn in that letter\'s thread, near his own turn', () => {
    const ms = (min: number) => Date.parse(at(min))
    const turns: LetterTurn[] = [
      { from: 'agent', text: 'Ten designs: which?', at: ms(0) },
      { from: 'human', text: 'combine 1 and 10', at: ms(5) },
      { from: 'agent', text: 'Combining 1 and 10 now.', at: ms(6) },
      { from: 'human', text: 'and the colors of 3', at: ms(20) },
    ]
    expect(letterAnswerOf(m('tm-1', 5, 'combine 1 and 10', { via: 'letter' }), turns)).toEqual({ text: 'Combining 1 and 10 now.', at: at(6), from: 'letter' })
    // His second note has no answer there yet: none, never the chat's.
    expect(letterAnswerOf(m('tm-2', 20, 'and the colors of 3', { via: 'letter' }), turns)).toBeNull()
    // A note far from every turn of his is not this letter's.
    expect(letterAnswerOf(m('tm-3', 40, 'x', { via: 'letter' }), turns)).toBeNull()
  })

  it('a message with no row (or no reply after it) gets nothing; a row far off in time is not his', () => {
    expect(answersFromRows([m('tm-1', 1, 'never sent')], rows, { wholeUntil: END }).size).toBe(0)
    expect(answersFromRows([m('tm-1', 30, 'what is the small model?')], [person(30, 'what is the small model?'), notice(31)], { wholeUntil: END }).size).toBe(0)
    const late = [{ ...person(0, 'old words'), timestamp: new Date(Date.UTC(2026, 9, 1)).toISOString() }, says(1, 'old reply')]
    expect(answersFromRows([m('tm-1', 0, 'old words')], late, { wholeUntil: END }).size).toBe(0)
  })
})

describe('which messages are still looked for', () => {
  it('the recent ones of every session with one still waiting (answered ones hold their rows), else the node\'s own session', () => {
    const now = Date.parse(at(60))
    const t = (messages: ThreadMessage[]): OrgThread => ({ id: 'th-aaaaaaaaaaaa', title: 'x', state: 'new', messages, createdAt: at(0), updatedAt: at(0) })
    const got = pendingBySession([t([
      m('tm-1', 1, 'a', { sid: 's-old' }), m('tm-2', 2, 'b'), m('tm-3', 3, 'c', { answer: { text: 'C', at: at(4) } }),
      { ...m('tm-4', 0, 'd'), at: new Date(now - 15 * 24 * 3600_000).toISOString() },
    ])], 's-now', now, 'turn')
    expect([...got.entries()].map(([sid, ms]) => [sid, ms.map((x) => x.id)])).toEqual([['s-old', ['tm-1']], ['s-now', ['tm-2', 'tm-3']]])
    // A session whose messages are all answered is not read.
    const done = pendingBySession([t([m('tm-5', 3, 'c', { answer: { text: 'C', at: at(4) } })])], 's-now', now, 'turn')
    expect(done.size).toBe(0)
  })
})

// 2026-11-16 review: a message sent from a Tree Mode page is filed with the composer's line in
// front, and the transcript row's `textWithoutContext` (walnut-added.ts) leaves it out: the two
// still match.
describe('a message sent from a Tree Mode page', () => {
  it('matches its row with the line on either side', () => {
    const sent = '(Back to the earlier question thread="6" about “Restart order”)\n\nAnd on restart?'
    for (const row of [
      { ...person(24, sent), textWithoutContext: 'And on restart?' },
      person(24, sent),
    ]) {
      const got = answersFromRows([m('tm-9', 24, sent)], [row, says(25, 'It replays the log first.')], { wholeUntil: END })
      expect(got.get('tm-9')?.text).toBe('It replays the log first.')
    }
  })
})

// 2026-12-07, the Mac: each turn end of a lead read its chat back from its oldest message of two
// weeks (answered ones too), eight pages of up to 16 MB of a 1.3 GB transcript. The class: a read
// that goes further back than any waiting message's answer can be.
describe('how far back a turn end reads the chat', () => {
  const HOUR = 60
  it('reads from the oldest waiting message, never from an answered one days before it', () => {
    _resetRowsReachForTesting()
    const msgs = [
      m('tm-old', 0, 'what is the small model?', { answer: { text: 'It is the fast one.', at: at(1) } as never }),
      m('tm-new', 72 * HOUR, 'and the big one?'),
    ]
    const since = rowsFromFor('s-1', msgs)!
    expect(Date.parse(at(72 * HOUR)) - Date.parse(since)).toBe(12 * 3600_000 + 4 * 60_000)
    // Nothing waiting: no read.
    expect(rowsFromFor('s-1', [msgs[0]])).toBeNull()
  })

  it('finds the same answers in the rows it reads as in the whole chat (duplicate words, answered neighbours)', () => {
    _resetRowsReachForTesting()
    const rows: AnswerRow[] = []
    const msgs = []
    // Two days of a lead's chat: his "yes" again and again, some answered, some still waiting.
    for (let i = 0; i < 48; i++) {
      const t = i * HOUR
      const words = i % 3 === 0 ? 'yes' : `question ${i}`
      rows.push(person(t, words), notice(t + 1), says(t + 2, `Answer ${i}.`))
      const answered = i < 30 || (i < 40 && i % 5 !== 0)
      msgs.push(m(`tm-${i}`, t, words, answered ? { answer: { text: `Answer ${i}.`, at: at(t + 2) } as never } : {}))
    }
    const end = at(48 * HOUR)
    const whole = answersFromRows(msgs, rows, { wholeUntil: end })
    const since = rowsFromFor('s-2', msgs)!
    const read = rows.filter((r) => r.timestamp >= since)
    expect(read.length).toBeLessThan(rows.length)
    expect(answersFromRows(messagesReadFrom(msgs, since), read, { wholeUntil: end })).toEqual(whole)
    expect(whole.size).toBeGreaterThan(0)
  })

  it('an answered message whose row came hours late keeps it: the newer one waiting takes its own', () => {
    _resetRowsReachForTesting()
    // An answered "yes" filed at 0 reached the chat 11 hours late (the node was away); a waiting
    // "yes" filed at 11 h sits 4 minutes later; an older answered message keeps the span long.
    const rows: AnswerRow[] = [person(-24 * HOUR, 'older'), says(-24 * HOUR + 1, 'Older answer.'),
      person(11 * HOUR + 1, 'yes'), says(11 * HOUR + 2, 'Late answer.'), person(11 * HOUR + 5, 'yes'), says(11 * HOUR + 6, 'New answer.')]
    const done = (text: string, min: number) => ({ answer: { text, at: at(min) } as never })
    const msgs = [m('tm-o', -24 * HOUR, 'older', done('Older answer.', -24 * HOUR + 1)), m('tm-d', 0, 'yes', done('Late answer.', 11 * HOUR + 2)), m('tm-w', 11 * HOUR, 'yes')]
    const end = at(12 * HOUR)
    const since = rowsFromFor('s-4', msgs)!
    const read = rows.filter((r) => r.timestamp >= since)
    expect(read.length).toBeLessThan(rows.length)
    const got = answersFromRows(messagesReadFrom(msgs, since), read, { wholeUntil: end })
    expect(got).toEqual(answersFromRows(msgs, rows, { wholeUntil: end }))
    expect(got.get('tm-w')?.text).toBe('New answer.')
  })

  it('a letter note waiting pulls no read back; a read its page limit cut leaves out answered ones whose row it missed', () => {
    _resetRowsReachForTesting()
    expect(rowsFromFor('s-5', [m('tm-l', 0, 'a note', { via: 'letter' })])).toBeNull()
    const msgs = [m('tm-a', 0, 'yes', { answer: { text: 'A.', at: at(1) } as never }), m('tm-w', 30, 'yes')]
    expect(messagesReadFrom(msgs, at(-5)).map((x) => x.id)).toEqual(['tm-a', 'tm-w'])
    expect(messagesReadFrom(msgs, at(-5), at(10)).map((x) => x.id)).toEqual(['tm-w'])
  })

  it('a read that stopped short leaves out what it could not reach, for six hours', () => {
    _resetRowsReachForTesting()
    const msgs = [m('tm-a', 0, 'first?'), m('tm-b', 30 * HOUR, 'second?')]
    const since = rowsFromFor('s-3', msgs, Date.parse(at(31 * HOUR)))!
    // Its eight pages reached back to hour 20 only.
    noteRowsReach('s-3', since, [person(20 * HOUR, 'older words'), says(31 * HOUR, 'x')], { nowMs: Date.parse(at(31 * HOUR)) })
    const next = rowsFromFor('s-3', msgs, Date.parse(at(31 * HOUR + 1)))!
    expect(Date.parse(next)).toBeGreaterThan(Date.parse(at(17 * HOUR)))
    // Only the unreachable one waits: no read at all.
    expect(rowsFromFor('s-3', [msgs[0]], Date.parse(at(31 * HOUR + 1)))).toBeNull()
    // Six hours on, the whole span is read once more.
    expect(rowsFromFor('s-3', [msgs[0]], Date.parse(at(36 * HOUR)))).toBeNull()
    expect(rowsFromFor('s-3', [msgs[0]], Date.parse(at(37 * HOUR + 1)))).toBe(new Date(Date.parse(at(0)) - 2 * 60_000).toISOString())
    // A read that reached what it asked for marks only what had passed by then.
    _resetRowsReachForTesting()
    noteRowsReach('s-3', at(-5), [person(5, 'w')], { reached: true, settles: true, nowMs: Date.parse(at(10)) })
    expect(rowsFromFor('s-3', [msgs[0]], Date.parse(at(11)))).not.toBeNull()
  })

  // 2026-12-07, the Mac: a lead's one message waiting since 12-01 sat just inside the floor of its
  // reads, so each of the lead's turn ends read eight pages back again (about 120 pages a process).
  it('a message whose whole row span had passed at the last read back is not read for again', () => {
    _resetRowsReachForTesting()
    const msgs = [m('tm-old', 0, 'still there?'), m('tm-new', 50 * HOUR, 'and now?')]
    const readAt = Date.parse(at(51 * HOUR))
    const since = rowsFromFor('s-7', msgs, readAt)!
    // Its eight pages stopped at hour 6: inside the old message's span, which ended at hour 12.
    noteRowsReach('s-7', since, [person(6 * HOUR, 'w'), says(51 * HOUR, 'x')], { settles: true, nowMs: readAt })
    // The open one still reads 12 hours back for its own span; the settled one pulls nothing back.
    const next = rowsFromFor('s-7', msgs, readAt + 60_000)!
    expect(Date.parse(at(50 * HOUR)) - Date.parse(next)).toBe(12 * 3600_000 + 4 * 60_000)
    expect(rowsFromFor('s-7', [msgs[0]], readAt + 60_000)).toBeNull()
    // A read just after a span ended waits for a row a host wrote late.
    _resetRowsReachForTesting()
    noteRowsReach('s-8', at(-5), [person(0, 'w'), says(12 * HOUR + 10, 'x')], { reached: true, settles: true, nowMs: Date.parse(at(12 * HOUR + 10)) })
    expect(rowsFromFor('s-8', [msgs[0]], Date.parse(at(12 * HOUR + 11)))).not.toBeNull()
    // A read that paged back without its limit stopping it settles the same way.
    _resetRowsReachForTesting()
    noteRowsReach('s-9', at(-5), [person(0, 'w'), says(20 * HOUR, 'x')], { reached: true, settles: true, nowMs: Date.parse(at(20 * HOUR)) })
    expect(rowsFromFor('s-9', [msgs[0]], Date.parse(at(20 * HOUR + 1)))).toBeNull()
    // Exactly on the margin it still waits; a minute past it, it is settled.
    _resetRowsReachForTesting()
    noteRowsReach('s-9', at(-5), [person(0, 'w')], { reached: true, settles: true, nowMs: Date.parse(at(12 * HOUR + 30)) })
    expect(rowsFromFor('s-9', [msgs[0]], Date.parse(at(12 * HOUR + 31)))).not.toBeNull()
    noteRowsReach('s-9', at(-5), [person(0, 'w')], { reached: true, settles: true, nowMs: Date.parse(at(12 * HOUR + 31)) })
    expect(rowsFromFor('s-9', [msgs[0]], Date.parse(at(12 * HOUR + 32)))).toBeNull()
  })

  it('a read while a turn runs, or one that stalled, settles nothing it did not hold', () => {
    const old = m('tm-old', 0, 'still there?')
    // The chat ran a turn through the read: its reply may still come, so the span is not settled.
    _resetRowsReachForTesting()
    noteRowsReach('s-11', at(-5), [person(0, 'w'), says(20 * HOUR, 'x')], { reached: true, settles: false, nowMs: Date.parse(at(20 * HOUR)) })
    expect(rowsFromFor('s-11', [old], Date.parse(at(20 * HOUR + 1)))).not.toBeNull()
    // A read whose paging stopped making progress at hour 6 held only from there: no claim back to since.
    _resetRowsReachForTesting()
    noteRowsReach('s-12', at(-5), [person(6 * HOUR, 'w'), says(20 * HOUR, 'x')], { reached: false, settles: true, nowMs: Date.parse(at(20 * HOUR)) })
    const early = m('tm-early', -11 * HOUR, 'before?')
    // Its span ends at hour 1, before the floor: out of reach; one whose span crosses the floor and has ended is settled.
    expect(rowsFromFor('s-12', [early], Date.parse(at(20 * HOUR + 1)))).toBeNull()
    expect(rowsFromFor('s-12', [old], Date.parse(at(20 * HOUR + 1)))).toBeNull()
    _resetRowsReachForTesting()
  })

  it('a reach file written before the read time was kept reads it as the first read', async () => {
    _resetRowsReachForTesting()
    const file = path.join(WALNUT_HOME, 'cache', 'thread-answer-reach.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const readAt = Date.parse(at(51 * HOUR))
    fs.writeFileSync(file, JSON.stringify({ 's-10': { floor: at(6 * HOUR), atMs: readAt } }))
    _resetRowsReachForTesting(true)
    await loadRowsReach()
    expect(rowsFromFor('s-10', [m('tm-old', 0, 'still there?')], readAt + 60_000)).toBeNull()
    fs.rmSync(file, { force: true })
    _resetRowsReachForTesting()
  })

  it('what a read reached outlives a restart: the next process reads no deeper', async () => {
    _resetRowsReachForTesting()
    const file = path.join(WALNUT_HOME, 'cache', 'thread-answer-reach.json')
    fs.rmSync(file, { force: true })
    const now = Date.now()
    const old = new Date(now - 13 * 24 * 3600_000).toISOString()
    const msgs = [m('tm-x', 0, 'first?', { at: old })]
    const since = rowsFromFor('s-6', msgs, now)!
    noteRowsReach('s-6', since, [person(0, 'w'), says(1, 'x')].map((r, i) => ({ ...r, timestamp: new Date(now - (2 - i) * 24 * 3600_000).toISOString() })), { nowMs: now })
    // This read's own write: an earlier test's cache write may still land and make the file exist first.
    await vi.waitFor(() => { expect(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('"s-6"')).toBe(true) })
    // A restart: nothing in memory, the file read once.
    _resetRowsReachForTesting(true)
    await loadRowsReach()
    expect(rowsFromFor('s-6', msgs, now + 60_000)).toBeNull()
    fs.rmSync(file, { force: true })
  })
})

// 2026-12-10 review round 2 (R2, R3 and the mismatch read): where a message's own turn stands, the
// count a turn's end gives up by (thread-answer-rows.ts turnsOver), on rows of an engine error and
// Walnut's resend of his message.
describe('where a message\'s own turn stands after an engine error and its resends', () => {
  const err = (min: number): AnswerRow => ({ role: 'assistant', text: 'Claude Code: API Error: Prompt is too long', timestamp: at(min), cliError: true })
  /** Walnut's note that hands the session these messages again (context-full-recovery.ts resendNoteText). */
  const resent = (min: number, ...words: string[]): AnswerRow => ({
    role: 'user', timestamp: at(min),
    text: ['Walnut resends what got no answer.', ...words.map((w, i) => `--- Message ${i + 1} of ${words.length}, from the user, at 04:00 ---\n${w}`)].join('\n\n'),
  })
  const report = (min: number): AnswerRow => ({ role: 'user', sentBy: 'agent', text: `report ${min} from a subtask`, timestamp: at(min) })
  const gate = m('tm-gate', 1, 'Is the gate latched?')
  const state = (rows: readonly AnswerRow[], msg: ThreadMessage = gate) => {
    const t = turnsOver([msg], rows)
    return t.over.has(msg.id) ? 'over' : t.resend.has(msg.id) ? 'resend' : 'open'
  }
  const later = (row: AnswerRow, ms: number): AnswerRow => ({ ...row, timestamp: new Date(Date.parse(row.timestamp) + ms).toISOString() })

  it('a second engine error in the resent turn waits for a second resend, whose turn answers him', () => {
    const rows = [person(1, gate.text), err(2), resent(3, gate.text), tool(4), err(5), report(6), says(7, 'Filed the report.')]
    expect(state(rows)).toBe('resend')
    rows.push(resent(8, gate.text), says(9, 'Yes, the gate is latched.'))
    expect(state(rows)).toBe('open')
    expect(answersFromRows([gate], rows, { wholeUntil: END }).get('tm-gate')?.text).toBe('Yes, the gate is latched.')
    rows.push(report(10))
    expect(state(rows)).toBe('over')
  })

  it('a resend note that names only another message leaves his waiting for its own', () => {
    const rows = [person(1, gate.text), err(2), resent(3, 'Where did the rake go?'), says(4, 'The rake is in the shed.'), report(5), says(6, 'Filed.')]
    expect(state(rows)).toBe('resend')
    expect(answersFromRows([gate], rows, { wholeUntil: END }).size).toBe(0)
  })

  it('a resent turn still running is not over while rows come in after its tool call', () => {
    const rows = [person(1, gate.text), err(2), resent(3, gate.text), tool(4), report(5), tool(6)]
    expect(state(rows)).toBe('open')
    rows.push(says(7, 'Yes, the gate is latched.'))
    expect(state(rows)).toBe('open')
    rows.push(report(8))
    expect(state(rows)).toBe('over')
  })

  it('an engine error nothing resent waits RESEND_WAIT_MS against the newest row, then the usual rule decides', () => {
    const rows = [person(1, gate.text), err(2), report(3), says(4, 'Filed.')]
    expect(state(rows)).toBe('resend')
    // The rows' own clock: just inside the wait it still waits; at the wait a later turn start makes it over.
    expect(state([...rows, later(err(2), RESEND_WAIT_MS - 1)])).toBe('resend')
    expect(state([...rows, later(says(2, 'Done.'), RESEND_WAIT_MS)])).toBe('over')
    // No turn start after the error: still open.
    expect(state([person(1, gate.text), err(2), later(says(2, 'Back.'), RESEND_WAIT_MS)])).toBe('open')
    // A resend that comes later is still followed.
    expect(state([...rows, later(resent(2, gate.text), RESEND_WAIT_MS), later(tool(2), RESEND_WAIT_MS + 1)])).toBe('open')
  })

  it('a row with no words and no tool call before any reply is no turn\'s end: the count agrees with the answer read', () => {
    const rows = [person(1, gate.text), says(2, ''), report(3)]
    // answerAfter reads on past it, so the reply still to come is his answer: not over.
    expect(state(rows)).toBe('open')
    rows.push(says(4, 'Yes, the gate is latched.'))
    expect(answersFromRows([gate], rows, { wholeUntil: END }).get('tm-gate')?.text).toBe('Yes, the gate is latched.')
    rows.push(report(5))
    expect(state(rows)).toBe('over')
  })
})
