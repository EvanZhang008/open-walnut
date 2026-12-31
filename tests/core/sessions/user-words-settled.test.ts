/**
 * After a compaction an older message of a matter that is over comes back as one line with the call that
 * reads it whole; everything else comes whole (user-words-readback.ts, settled-asks.ts). The records his real
 * press, a session's and a completion leave: tests/e2e/user-words-settled.test.ts.
 * 2026-12-24: one readback of a lead was 43,703 characters, much of it on matters long over.
 */
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-words-settled'))
const threadsNow = vi.hoisted(() => ({ list: [] as unknown[], fail: false }))
vi.mock('../../../src/core/org/threads-store.js', async (original) => ({
  ...await original<object>(),
  readThreads: async (taskId: string) => {
    if (threadsNow.fail) throw new Error('unreadable')
    return { version: 1, taskId, threads: threadsNow.list }
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, _resetForTesting } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { collectOpenItems } from '../../../src/core/sessions/open-items.js'
import { prepareHintedSend } from '../../../src/core/hints/hint-send.js'
import { carryUserWords, readUserAsks } from '../../../src/core/sessions/user-asks.js'
import { OPEN_MAX, owedReadback, type UserAsk, type UserAsksFile } from '../../../src/core/sessions/user-asks-model.js'
import { mattersOf, settledAsksOf, type SettleFacts } from '../../../src/core/sessions/settled-asks.js'
import {
  INDEX_OPENING_MAX, readWords, WORDS_PAGE_MAX, WORDS_PART_MAX, WORDS_WHOLE_NEWEST, wordsForMainHook, wordsAtOnce, wordsIndexLine, wordsReadback, type WordsRule,
} from '../../../src/core/sessions/user-words-readback.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'
import { ACKED, askOf, HIS_PRESS, realSizeWords, threadOf, wordsAt, wordsId } from '../../helpers/settled-words.js'

const HIS_CLOSE = { closed: { how: 'done', at: wordsAt(50_000), by: 'human' } }
const long = (i: number): string => `Message ${i}: ${'keep the hose on the north bed and leave the gate open. '.repeat(6)}The end of ${i}.`
const fileOf = (asks: UserAsk[]): UserAsksFile => ({ version: 1, taskId: 't1', asks })
/** `first` and then as many plain newer ones as always come whole. */
const withNewer = (...first: UserAsk[]): UserAsksFile => fileOf([...first, ...Array.from({ length: WORDS_WHOLE_NEWEST }, (_, i) => askOf(500 + i, long(500 + i)))])
/** An open task whose cards went to no task still running. */
const FACTS: SettleFacts = { complete: false, done: () => true }
/** The rule for a conversation every message of `f` was read back to; with threads_request_response off, as here, only his acts and the completion make a line. */
const rule = (f: UserAsksFile, threads: OrgThread[], facts = FACTS): WordsRule => {
  const matters = mattersOf(f.asks, threads)
  return { settled: settledAsksOf(f.asks, threads, facts), matters, readBack: Object.fromEntries(f.asks.map((a) => [a.id, matters.get(a.id)?.key ?? '-'])) }
}
const readBack = (f: UserAsksFile, threads: OrgThread[], facts?: SettleFacts): string => wordsReadback(f, { rule: rule(f, threads, facts) }).parts.join('\n\n')
/** The one line that stands for `a` in `text`. */
const lineOf = (text: string, a: UserAsk): string | undefined => text.split('\n').find((l) => l.startsWith('- ') && l.endsWith(` open_items {"words":"${a.id}"}`))
/** Every read call the short lines of `text` end with, run as the op runs it. */
const followed = (f: UserAsksFile, text: string): string[] => [...text.matchAll(/^- .* open_items (\{.*\})$/gm)].map((m) => readWords(f, (JSON.parse(m[1]) as { words: string }).words))

afterEach(() => { vi.unstubAllEnvs(); setRequestResponse(false); threadsNow.list = []; threadsNow.fail = false })

describe('which messages come back as one line', () => {
  const expectShort = (f: UserAsksFile, threads: OrgThread[], facts?: SettleFacts) => {
    const text = readBack(f, threads, facts)
    expect(text).not.toContain(f.asks[0].text)
    expect(lineOf(text, f.asks[0])).toBeTruthy()
    expect(followed(f, text)).toHaveLength(1)
    expect(followed(f, text)[0]).toContain(f.asks[0].text)
    expect(text).toContain('read his words whole with the call at its end')
    expect(text).toContain('no longer on record: task_history with before')
  }
  const expectBothShort = (f: UserAsksFile, threads: OrgThread[]) => expect(wordsReadback(f, { rule: rule(f, threads) }).short.sort()).toEqual([wordsId(0), wordsId(1)])
  const expectWhole = (f: UserAsksFile, threads: OrgThread[], facts?: SettleFacts) => {
    const text = readBack(f, threads, facts)
    for (const a of f.asks) expect(text).toContain(a.text)
    expect(text).not.toContain('Older messages with nothing new')
  }

  it('one whose thread he closed, or whose result he acknowledged', () => {
    const f = withNewer(askOf(0, long(0)))
    const mine = [f.asks[0]]
    expectShort(f, [threadOf(7, mine, HIS_CLOSE)])
    expectShort(f, [threadOf(7, mine, {}, HIS_PRESS)])
    // His Acknowledge puts the card in pending; Walnut's close a while later takes nothing of it back.
    expectShort(f, [threadOf(7, mine, ACKED, HIS_PRESS)])
    expectShort(f, [threadOf(7, mine, { ...ACKED, closed: { how: 'acked', at: wordsAt(70_000), by: 'agent', reacted: true } }, HIS_PRESS)])
  })

  it('one that was open when the task completed, only while the task is complete', () => {
    const f = withNewer(askOf(0, long(0), { closedBy: 'complete' }))
    const complete = { ...FACTS, complete: true }
    expectShort(f, [], complete)
    expectShort(f, [threadOf(7, [f.asks[0]])], complete)
    expectWhole(f, [])
    expectWhole(f, [threadOf(7, [f.asks[0]])])
  })

  it('none that the session judged answered, that expired, or that Walnut or a session closed', () => {
    for (const closedBy of ['report', 'expired', undefined] as const) {
      const f = withNewer(askOf(0, long(0), { closedBy }))
      const mine = [f.asks[0]]
      expectWhole(f, [])
      expectWhole(f, [threadOf(7, mine)])
      expectWhole(f, [threadOf(7, mine, { doneAt: wordsAt(900) })])
      for (const settled of ['chat', 'day', 'complete', 'organize']) expectWhole(f, [threadOf(7, mine, { closed: { how: 'done', at: wordsAt(900), by: 'agent', settled } })])
      expectWhole(f, [threadOf(7, mine, { closed: { how: 'done', at: wordsAt(900), by: 'agent' } })])
      expectWhole(f, [threadOf(7, mine, { closed: { how: 'done', at: wordsAt(900), by: 'human', reacted: true } })])
      // A session's close that says it quotes him: nobody checked the quote.
      expectWhole(f, [threadOf(7, mine, { closed: { how: 'done', at: wordsAt(900), by: 'agent', onHisWord: true } })])
    }
  })

  it('none whose result he only answered with more, picked a choice on, thanked for, or that a session or nobody known read', () => {
    const f = withNewer(askOf(0, long(0)))
    for (const how of ['ack', 'reaction', 'done', 'legacy', 'reply', 'choice', 'close']) expectWhole(f, [threadOf(7, [f.asks[0]], {}, { how })])
    expectWhole(f, [threadOf(7, [f.asks[0]], ACKED, { how: 'ack', word: { at: wordsAt(50_000), text: 'read them all for me' } })])
    // Acknowledged, and the work goes on there.
    for (const state of ['working', 'new']) expectWhole(f, [threadOf(7, [f.asks[0]], { state }, HIS_PRESS)])
    // A task the card went to still runs, he watches it, or a decision letter hangs on it.
    expectShort(f, [threadOf(7, [f.asks[0]], { ...ACKED, tasks: ['t-9'] }, HIS_PRESS)])
    expectWhole(f, [threadOf(7, [f.asks[0]], { ...ACKED, tasks: ['t-9'] }, HIS_PRESS)], { ...FACTS, done: () => false })
    expectWhole(f, [threadOf(7, [f.asks[0]], { ...ACKED, letter: 'lt-1' }, HIS_PRESS)])
    const both = withNewer(askOf(0, long(0)), askOf(1, long(1)))
    expectBothShort(both, [threadOf(7, both.asks.slice(0, 2), ACKED, HIS_PRESS)])
  })

  it('one whose own request he acknowledged, though another request on the card is still open', () => {
    const f = withNewer(askOf(0, long(0)), askOf(1, long(1)))
    const card = (extra: Record<string, unknown> = {}, first: Record<string, unknown> = HIS_PRESS): OrgThread => {
      const t = threadOf(7, f.asks.slice(0, 2), extra, first)
      // The second request's result is still his to read.
      delete (t.messages[1].replies as Array<{ acted?: unknown }>)[0].acted
      return t
    }
    const short = (t: OrgThread, facts?: SettleFacts) => wordsReadback(f, { rule: rule(f, [t], facts) }).short
    expect(short(card())).toEqual([wordsId(0)])
    expect(short(card({ state: 'working' }))).toEqual([wordsId(0)])
    // Only his own act: a session's, one read from his words, or one nobody can tell whose it was settles nothing.
    for (const act of [{ how: 'ack' }, { how: 'ack', word: { at: wordsAt(50_000), text: 'read them for me' } }, { how: 'reaction', by: 'human' }, { how: 'done' }]) expect(short(card({}, act))).toEqual([])
    // A decision of his waits on the card, or he watches it.
    for (const held of [{ state: 'needs' }, { heldAsk: { id: 'ask-1', ask: 'Bamboo or metal?' } }, { letter: 'lt-1' }, { watched: { at: wordsAt(900), by: 'human' } }]) expect(short(card(held))).toEqual([])
    // A task of the card still runs: whose work it does is known only when the other request was handed to it.
    const runs = { ...FACTS, done: () => false }
    const other = card({ tasks: ['t-9'] })
    expect(short(other, runs)).toEqual([])
    ;(other.messages[1].answer as { handedTo?: string[] }).handedTo = ['t-9']
    expect(short(other, runs)).toEqual([wordsId(0)])
    // News came under his own request after he acknowledged it.
    const news = card()
    ;(news.messages[0].replies as unknown[]).push({ name: 'A2', at: wordsAt(60_100), filedAt: wordsAt(60_100), kind: 'answer', text: 'One more bed is in.', from: 'answer' })
    expect(short(news)).toEqual([])
  })

  it('none whose thread waits on a decision of his, whatever else is recorded', () => {
    for (const closedBy of ['report', 'complete'] as const) {
      const f = withNewer(askOf(0, long(0), { closedBy }))
      expectWhole(f, [threadOf(7, [f.asks[0]], { state: 'needs' }, HIS_PRESS)])
      // A decision his task asks there, or one asked in another task, as the served card says it.
      const complete = { ...FACTS, complete: true }
      for (const asked of [{ heldAsk: { id: 'ask-1', ask: 'Bamboo or metal?' } }, { reportAsk: { id: 'ask-1' } }, { askedIn: { task: 't-9' } }, { choice: { id: 'c-1' } }, { letter: 'lt-1' }]) {
        expectWhole(f, [threadOf(7, [f.asks[0]], { ...ACKED, ...asked }, HIS_PRESS)], complete)
      }
      // Held by two threads, one of them his closed one.
      expectWhole(f, [threadOf(7, [f.asks[0]], HIS_CLOSE), threadOf(8, [f.asks[0]], { state: 'needs' })])
    }
  })

  it('a decision holds whole the messages of its own request alone, and the whole card when no question on record is the one it waits on', () => {
    setRequestResponse(true)
    const f = withNewer(askOf(0, long(0)), askOf(1, long(1)), askOf(2, long(2)))
    const three = f.asks.slice(0, 3)
    const ask = (id?: string) => ({ name: 'A2', at: wordsAt(900), filedAt: wordsAt(900), kind: 'ask', text: 'Bamboo or metal?', from: 'ask', ask: 'Bamboo or metal?', ...(id ? { askId: id } : {}) })
    const card = (extra: Record<string, unknown>, on = 1, id: string | undefined = 'ask-1'): OrgThread => {
      const t = threadOf(7, three, { state: 'needs', ...extra })
      ;(t.messages[on].replies as unknown[]).push(ask(id))
      return t
    }
    const given = (t: OrgThread) => Object.fromEntries([...mattersOf(f.asks, [t])].map(([id, m]) => [id, m.key]))
    const second = (t: OrgThread, readBack = given(t)) => wordsReadback(f, { rule: { ...rule(f, [t]), readBack } })
    // Asked under the second message's request: over repeated readbacks that one stays whole, the others are lines.
    for (const extra of [{ askId: 'ask-1' }, { askId: 'ask-1', reportAsk: { id: 'ask-1', at: wordsAt(900) } }]) {
      let before: Record<string, string> | undefined
      for (let i = 0; i < 4; i++) {
        const r = second(card(extra), before)
        expect(r.short.sort(), JSON.stringify(extra)).toEqual([wordsId(0), wordsId(2)])
        expect(r.parts.join('\n')).toContain(three[1].text)
        before = r.readBack
      }
    }
    // Two messages an agent put in one request are held together.
    const joined = card({ askId: 'ask-1' })
    Object.assign(joined.messages[0], { asks: 'Stakes for the trees' })
    Object.assign(joined.messages[1], { sameAs: joined.messages[0].id })
    expect(second(joined).short).toEqual([wordsId(2)])
    // No question on record is the one the card waits on: words that ask, another id, a letter, a choice, a place in another task.
    const wordsOnly = threadOf(7, three, { state: 'needs' })
    for (const t of [wordsOnly, card({ askId: 'ask-2' }), card({ askId: 'ask-1', reportAsk: { id: 'ask-9', at: wordsAt(900) } }), card({ askId: 'ask-1', letter: 'lt-1' }), card({ askId: 'ask-1', choice: { id: 'c-1' } }),
      threadOf(7, three, { askedIn: { task: 't-9' } })]) expect(second(t).short, JSON.stringify([t.askId, t.reportAsk, t.letter])).toEqual([])
    // His own Acknowledge settles his request beside another one's decision.
    setRequestResponse(false)
    const acked = card({ askId: 'ask-1' })
    Object.assign((acked.messages[0].replies as object[])[0], { acted: { at: wordsAt(950), ...HIS_PRESS } })
    expect(wordsReadback(f, { rule: rule(f, [acked]) }).short).toEqual([wordsId(0)])
  })

  it('none with no thread or no record, or that is open', () => {
    expectWhole(withNewer(askOf(0, long(0))), [threadOf(7, [askOf(3, long(3))], HIS_CLOSE)])
    const open = withNewer(askOf(0, long(0), { state: 'open', closedAt: undefined, closedBy: undefined }))
    expectWhole(open, [threadOf(7, [open.asks[0]], HIS_CLOSE)])
    // The selector itself holds an open one back too, whatever it is told.
    expect(wordsReadback(open, { rule: { settled: new Map([[wordsId(0), { by: 'him' }]]), readBack: { [wordsId(0)]: '-' } } }).short).toEqual([])
  })

  it('none of the newest, nor one no readback to this conversation listed', () => {
    expect(WORDS_WHOLE_NEWEST).toBe(OPEN_MAX)
    const asks = Array.from({ length: 20 }, (_, i) => askOf(i, long(i)))
    const closed = [threadOf(7, asks, HIS_CLOSE)]
    const all = rule(fileOf(asks), closed)
    const short = (list: WordsRule['readBack']) => wordsReadback(fileOf(asks), { rule: { ...all, readBack: list } }).short.sort()
    expect(short(all.readBack)).toEqual([0, 1, 2, 3, 4].map(wordsId))
    expect(short(Object.fromEntries(Object.entries(all.readBack!).filter(([id]) => id < wordsId(2))))).toEqual([0, 1].map(wordsId))
    expect(short(undefined)).toEqual([])
  })

  it('a short one comes whole: its line would be longer', () => {
    const f = withNewer(askOf(0, 'Plant the beds.'))
    expectWhole(f, [threadOf(7, [f.asks[0]], HIS_CLOSE)])
  })

  it('the line: one for a request, with its dates, how many, the title and what done looks like, where it stands, length, pictures', () => {
    const f = withNewer(askOf(0, long(0), { images: ['/data/a.png'] }), askOf(1, long(1)), askOf(2, long(2)))
    const NAMED = { ...HIS_CLOSE, titled: true, title: 'The north bed', ask: 'Every row planted and watered' }
    const text = readBack(f, [threadOf(7, f.asks.slice(0, 2), NAMED), threadOf(8, [f.asks[2]], NAMED)])
    const n = long(0).length
    // Two cards of one name are two matters.
    expect(text).toContain(`\n- 12-20 08:00 to 12-20 08:30, 2 messages, "The north bed" (Every row planted and watered), closed, ${2 * n} characters and 1 picture: open_items {"words":"request:${wordsId(1)}"}`
      + `\n- 12-20 09:00, "The north bed" (Every row planted and watered), closed, ${n} characters: open_items {"words":"${wordsId(2)}"}\n`)
    // The request's own title goes before the card's, and parts the card's messages by request.
    const own = threadOf(7, f.asks.slice(0, 3), NAMED)
    Object.assign(own.messages[0], { asks: 'Move the hose', asksAbout: 'It reaches the gate' })
    Object.assign(own.messages[2], { asks: 'Count the trees' })
    const parted = readBack(f, [own])
    expect(parted).toContain('- 12-20 08:00, "Move the hose" (It reaches the gate), closed, ')
    expect(parted).toContain('- 12-20 09:00, "Count the trees", closed, ')
  })

  it('a request\'s line is read whole by its one call, a page at a time', () => {
    const asks = Array.from({ length: 40 }, (_, i) => askOf(i, `${long(i)} ${'More of the plan. '.repeat(60)}End.`))
    const f = withNewer(...asks, askOf(400, long(400)))
    const t = [threadOf(7, asks, { titled: true, title: 'The north bed' }), threadOf(8, [askOf(400, long(400))])]
    const m = mattersOf(f.asks, t)
    const seen: string[] = []
    let pages = 0
    for (let q: string | undefined = `request:${wordsId(39)}`; q; pages++) {
      const page: string = readWords(f, q, m)
      expect(page.length).toBeLessThanOrEqual(WORDS_PAGE_MAX)
      expect(page).toContain('What the user said on "The north bed", oldest first:')
      seen.push(...asks.filter((a) => page.includes(a.text)).map((a) => a.id))
      expect(page).not.toContain(long(400))
      q = /"words":"(request:ua-\d+)"/.exec(page)?.[1]
    }
    expect(pages).toBeGreaterThan(1)
    expect(seen.sort()).toEqual(asks.map((a) => a.id))
    // Only up to the message it names; one no request holds any more stands alone.
    expect(readWords(f, `request:${wordsId(0)}`, m)).toContain(asks[0].text)
    expect(readWords(f, `request:${wordsId(0)}`, m)).not.toContain(asks[1].text)
    expect(readWords(f, `request:${wordsId(5)}`)).toContain('No request holds this message now')
    expect(readWords(f, `request:${wordsId(5)}`, null)).toContain('Walnut could not read which request this message is of just now')
    // A line written before an agent moved a message to another request: every answer says where the rest is.
    for (const map of [m, new Map([[wordsId(5), m.get(wordsId(5))!]]), undefined, null]) expect(readWords(f, `request:${wordsId(5)}`, map)).toContain(`open_items '{"words":"before:${wordsId(5)}"}' reads all he wrote before this one`)
    expect(readWords(f, `request:${wordsId(5)}`)).toContain(asks[5].text)
    expect(readWords(f, 'request:ua-9999', m)).toContain('No message ua-9999')
  })

  it('with no title an agent wrote, his opening cut at a word stands in its place', () => {
    const f = withNewer(askOf(0, long(0)))
    const text = readBack(f, [threadOf(7, [f.asks[0]], HIS_CLOSE)])
    expect(text).not.toContain('Garden matter 7')
    const opening = /, he wrote "(.*)", closed, \d+ characters: open_items/.exec(lineOf(text, f.asks[0])!)![1]
    expect(opening.length).toBeLessThanOrEqual(INDEX_OPENING_MAX)
    expect(opening).toMatch(/\.\.\.$/)
    expect(long(0).startsWith(`${opening.slice(0, -3)} `)).toBe(true)
    // No word to cut at, and a character made of two at the cut.
    const wide = wordsIndexLine([askOf(3, '\u{1F33F}'.repeat(200))])
    expect(wide.isWellFormed()).toBe(true)
  })

  it('a message the record itself does not hold whole says so in its line', () => {
    expect(wordsIndexLine([askOf(0, long(0), { cut: 25 })])).toContain(`, ${long(0).length + 25} characters (the last 25 only in task_history): open_items`)
    expect(wordsIndexLine([askOf(0, 'x'.repeat(2_000))])).toContain(', 2000 characters (perhaps more in task_history): open_items')
    expect(wordsIndexLine([askOf(0, long(0))])).toContain(`, ${long(0).length} characters: open_items`)
  })

  it('a password in a settled message is hidden in its line too', () => {
    const line = wordsIndexLine([askOf(0, `the password: Hunter2-made-up-77 ${long(0)}`)])
    expect(line).not.toContain('Hunter2-made-up-77')
    expect(wordsIndexLine([askOf(0, long(0))], { title: 'Open the shed', about: 'the password: Hunter2-made-up-77' })).not.toContain('Hunter2-made-up-77')
  })
})

describe('a record the size of a real lead\'s', () => {
  it('gives the 40 settled as lines and the rest whole, in fewer bytes; every line reads the whole message', () => {
    const { file, threads } = realSizeWords()
    const before = wordsReadback(file)
    const after = wordsReadback(file, { rule: rule(file, threads) })
    const bytes = (r: { parts: string[] }) => r.parts.reduce((n, p) => n + Buffer.byteLength(p), 0)
    console.log(`his words after a compaction: ${bytes(before)} bytes in ${before.parts.length} parts before, ${bytes(after)} in ${after.parts.length} after (${after.short.length} of ${file.asks.length} as one line)`)
    const text = after.parts.join('\n\n')
    for (const p of after.parts) expect(p.length).toBeLessThanOrEqual(WORDS_PART_MAX)
    expect(after.count).toBe(60)
    expect(after.left).toBe(0)
    file.asks.forEach((a, i) => {
      if (i >= 40) expect(text).toContain(a.text)
      else expect(text.includes(a.text) || !!lineOf(text, a)).toBe(true)
    })
    const whole = followed(file, text)
    expect(whole).toHaveLength(after.short.length)
    for (const id of after.short) expect(whole.some((w) => w.includes(file.asks.find((a) => a.id === id)!.text))).toBe(true)
    expect(bytes(after)).toBeLessThan(bytes(before) * 0.75)
    // A line is no cut of the main hook's: with every message whole or a line, nothing is left due.
    expect(wordsForMainHook(file, 40_000, rule(file, threads)).whole).toBe(true)
    expect(wordsForMainHook(file, 4_500, rule(file, threads)).whole).toBe(false)
  })

  it('with the prompt rollback on, every text is the old one, byte for byte', () => {
    vi.stubEnv('WALNUT_PROMPT_CAPS', '0')
    const { file, threads } = realSizeWords()
    const of = (s: string) => `${s.length}:${createHash('sha256').update(s).digest('hex').slice(0, 16)}`
    const r = rule(file, threads)
    // Taken from the code of 2026-12-24, before any message came as a line.
    expect(wordsReadback(file, { rule: r }).parts.map(of)).toEqual(['8686:92bb7c4bcbb49e95', '8686:0d4eba1539dc2b47', '8727:c2de096c61715e72'])
    expect(of(wordsAtOnce(file, { rule: r }).parts[0])).toBe('25381:840bda210611abc1')
    expect(of(wordsForMainHook(file, 4_500, r).text)).toBe('4394:a5d81c4b93ed06ce')
    const open = file.asks.slice(-3).map((a): UserAsk => ({ ...a, state: 'open' }))
    expect(of(owedReadback(open, Date.parse(wordsAt(1_900)), 2_000, 200))).toBe('1111:df0bfc4b4e9c27b5')
  })
})

describe('the hooks of one compaction', () => {
  const PARTS = 3
  let sid = ''
  let taskId = ''
  let asks: UserAsk[] = []
  /** Told at `at`, of every message he had written by then, each whole. */
  const told = (at: string) => ({ sends: 3, told: { 'user-words': { send: 1, hash: 'words', at, compact: 'c-1', readBack: { sid, ids: listed(at) } } } })
  const listed = (at: string): Record<string, string> => { const by = rule(fileOf(asks), threadsNow.list as OrgThread[]).readBack!; return Object.fromEntries(asks.filter((a) => a.at <= at).map((a) => [a.id, by[a.id]])) }
  const hook = (extra: Record<string, unknown> = {}) => collectOpenItems(sid, Date.now(), { afterCompaction: true, ...extra })
  const parts = async () => Promise.all(Array.from({ length: PARTS }, (_, i) => hook({ wordsPart: i + 1, wordsOf: PARTS })))
  const main = () => hook({ parts: 4, wordsParts: PARTS })

  beforeEach(async () => {
    _resetForTesting()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    sid = randomUUID()
    const { task } = await addTask({ title: 'Plant the beds', project: 'garden' } as never)
    taskId = task.id
    await createSessionRecord(sid, taskId, 'garden', WALNUT_HOME)
    const real = realSizeWords()
    // The last three wait for an answer.
    asks = real.file.asks.map((a, i) => (i < 57 ? a : { ...a, state: 'open' as const, closedAt: undefined, closedBy: undefined }))
    threadsNow.list = real.threads
    await fs.writeFile(path.join(WALNUT_HOME, 'user-asks', `${taskId}.json`), JSON.stringify(fileOf(asks)))
    await updateSessionRecord(sid, { lastCompactUuid: 'c-1', lastCompactAt: wordsAt(1_500), hintState: told(wordsAt(1_501)) } as never)
  })

  it('give each message once and in full or as a line, even when a thread and the boundary move between two of them', async () => {
    const first = await hook({ wordsPart: 1, wordsOf: PARTS })
    threadsNow.list = []
    await updateSessionRecord(sid, { lastCompactUuid: 'c-2', lastCompactAt: new Date().toISOString() } as never)
    const all = [first, await hook({ wordsPart: 2, wordsOf: PARTS }), await hook({ wordsPart: 3, wordsOf: PARTS })]
    const text = all.map((p) => p.text).join('\n\n')
    for (const a of asks) expect((text.includes(a.text) ? 1 : 0) + (lineOf(text, a) ? 1 : 0)).toBe(1)
    for (const p of all) if (p.text) await p.delivered!()
    // Every part left: told, so the next message carries none of it.
    const next = await prepareHintedSend(sid, await getSessionByClaudeId(sid), 'go on', { sentBy: 'person' })
    expect(next.enqueueText).not.toContain('What the user said in this task')
  })

  it('asked side by side, the parts are the ones one reading makes', async () => {
    const got = (await parts()).map((p) => p.text).filter(Boolean)
    const f = await readUserAsks(taskId)
    expect(got).toEqual(wordsReadback(f, { rule: { ...rule(f, threadsNow.list as OrgThread[]), readBack: listed(wordsAt(1_501)) } }).parts)
    expect(got.join('\n')).toContain('Older messages with nothing new')
  })

  it('name an unanswered message by id where its words stand in the parts; no message stands twice', async () => {
    const [m, ps] = await Promise.all([main(), parts()])
    const words = ps.map((p) => p.text).join('\n\n')
    for (const a of asks.slice(57)) {
      expect(words).toContain(a.text)
      expect(m.text).toMatch(new RegExp(`UTC\\): ${a.id}$`, 'm'))
      expect(m.text).not.toContain(a.text.slice(0, 25))
    }
    expect(m.text).toContain('that you have not answered yet')
    // The full read: his words once, in the text, and the rows name them.
    const full = await hook({ full: true })
    for (const a of asks.slice(57)) expect(full.text.split(a.text)).toHaveLength(2)
    expect(JSON.stringify(full.owedUser)).not.toContain('about the garden')
  })

  it('an unanswered message the parts cut keeps its words\' start in the block', async () => {
    const huge = { ...asks[59], text: `Start here. ${'x '.repeat(9_000)}` }
    await fs.writeFile(path.join(WALNUT_HOME, 'user-asks', `${taskId}.json`), JSON.stringify(fileOf([...asks.slice(0, 59), huge])))
    expect((await main()).text).toContain('Start here.')
  })

  it('a conversation his words were never read back to, or threads that cannot be read: every message whole', async () => {
    threadsNow.fail = true
    expect((await parts()).map((p) => p.text).join('\n')).not.toContain('Older messages with nothing new')
    threadsNow.fail = false
    await updateSessionRecord(sid, { hintState: { sends: 0, told: {} } } as never)
    const text = (await parts()).map((p) => p.text).join('\n')
    expect(text).not.toContain('Older messages with nothing new')
    for (const a of asks) expect(text).toContain(a.text)
  })

  it('the message that carries what the hooks missed uses the same lines, and holds what he wrote since the readback before', async () => {
    await updateSessionRecord(sid, { lastCompactUuid: 'c-2', lastCompactAt: wordsAt(1_800) } as never)
    const carried = (await prepareHintedSend(sid, await getSessionByClaudeId(sid), 'go on', { sentBy: 'person' })).enqueueText
    expect(carried).toContain('Older messages with nothing new')
    for (const a of asks.slice(40)) expect(carried).toContain(a.text)
    // Told again a minute ago by this compaction's own hooks: what stood before it still counts.
    const at = new Date().toISOString()
    const before = told(wordsAt(599)).told['user-words']
    await updateSessionRecord(sid, { lastCompactUuid: 'c-3', lastCompactAt: at, hintState: { sends: 4, told: { 'user-words': { ...before, at, compact: 'c-3', byHookAt: at, prior: before } } } } as never)
    const text = (await parts()).map((p) => p.text).join('\n')
    for (const a of asks.slice(20)) expect(text).toContain(a.text)
    expect(lineOf(text, asks[2])).toBeTruthy()
  })

  it('with the prompt rollback on, the parts and the unanswered block are the old ones', async () => {
    vi.stubEnv('WALNUT_PROMPT_CAPS', '0')
    const [m, ps] = await Promise.all([main(), parts()])
    expect(ps.map((p) => p.text).filter(Boolean)).toEqual(wordsReadback(await readUserAsks(taskId)).parts)
    expect(m.text).toContain(owedReadback(asks.slice(57), Date.now(), 2_000, 200))
    expect(m.text).toContain(asks[57].text.slice(0, 25))
  })

  it('a copy of the conversation goes on with what the task it came from completed', async () => {
    await fs.writeFile(path.join(WALNUT_HOME, 'user-asks', `${taskId}.json`), JSON.stringify(fileOf(asks.map((a) => ({ ...a, closedBy: 'complete' })))))
    const { task } = await addTask({ title: 'Plant the beds again', project: 'garden' } as never)
    await carryUserWords(taskId, task.id)
    const copied = (await readUserAsks(task.id)).asks
    expect(copied).toHaveLength(60)
    expect(settledAsksOf(copied, [], { ...FACTS, complete: true }).size).toBe(0)
  })
})
