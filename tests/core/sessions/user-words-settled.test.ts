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
import { settledAsksOf, type SettleFacts } from '../../../src/core/sessions/settled-asks.js'
import {
  INDEX_OPENING_MAX, readWords, WORDS_PART_MAX, WORDS_WHOLE_NEWEST, wordsForMainHook, wordsIndexLine, wordsReadback, wordsReadbackText, type WordsRule,
} from '../../../src/core/sessions/user-words-readback.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'
import { ACKED, askOf, HIS_PRESS, realSizeWords, threadOf, wordsAt, wordsId } from '../../helpers/settled-words.js'

const HIS_CLOSE = { closed: { how: 'done', at: wordsAt(50_000), by: 'human' } }
const long = (i: number): string => `Message ${i}: ${'keep the hose on the north bed and leave the gate open. '.repeat(6)}The end of ${i}.`
const LATER = Date.parse(wordsAt(100_000))
const fileOf = (asks: UserAsk[]): UserAsksFile => ({ version: 1, taskId: 't1', asks })
/** `first` and then as many plain newer ones as always come whole. */
const withNewer = (...first: UserAsk[]): UserAsksFile => fileOf([...first, ...Array.from({ length: WORDS_WHOLE_NEWEST }, (_, i) => askOf(500 + i, long(500 + i)))])
/** An open task whose cards went to no task still running. */
const FACTS: SettleFacts = { complete: false, done: () => true }
const rule = (f: UserAsksFile, threads: OrgThread[], since = LATER, facts = FACTS): WordsRule => ({ settled: settledAsksOf(f.asks, threads, facts), since })
const readBack = (f: UserAsksFile, threads: OrgThread[], since?: number, facts?: SettleFacts): string => wordsReadback(f, { rule: rule(f, threads, since, facts) }).parts.join('\n\n')
/** Every read call the short lines of `text` end with, run as the op runs it. */
const followed = (f: UserAsksFile, text: string): string[] => [...text.matchAll(/^- .* open_items (\{.*\})$/gm)].map((m) => readWords(f, (JSON.parse(m[1]) as { words: string }).words))

afterEach(() => { vi.unstubAllEnvs(); threadsNow.list = []; threadsNow.fail = false })

describe('which messages come back as one line', () => {
  const expectShort = (f: UserAsksFile, threads: OrgThread[], facts?: SettleFacts) => {
    const text = readBack(f, threads, undefined, facts)
    expect(text).not.toContain(f.asks[0].text)
    expect(text).toContain(wordsIndexLine(f.asks[0]))
    expect(followed(f, text)).toHaveLength(1)
    expect(followed(f, text)[0]).toContain(f.asks[0].text)
    expect(text).toContain('read it whole with the call at its end')
    expect(text).toContain('an id no longer on record: task_history with before')
  }
  const expectBothShort = (f: UserAsksFile, threads: OrgThread[]) => expect(wordsReadback(f, { rule: rule(f, threads) }).short.sort()).toEqual([wordsId(0), wordsId(1)])
  const expectWhole = (f: UserAsksFile, threads: OrgThread[], since?: number, facts?: SettleFacts) => {
    const text = readBack(f, threads, since, facts)
    for (const a of f.asks) expect(text).toContain(a.text)
    expect(text).not.toContain('The short lines')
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
    expectWhole(f, [threadOf(7, [f.asks[0]], { ...ACKED, tasks: ['t-9'] }, HIS_PRESS)], undefined, { ...FACTS, done: () => false })
    expectWhole(f, [threadOf(7, [f.asks[0]], { ...ACKED, letter: 'lt-1' }, HIS_PRESS)])
    // A later message on the thread still has its result to acknowledge.
    const both = withNewer(askOf(0, long(0)), askOf(1, long(1)))
    expectBothShort(both, [threadOf(7, both.asks.slice(0, 2), ACKED, HIS_PRESS)])
    const t = threadOf(7, both.asks.slice(0, 2), {}, HIS_PRESS)
    delete (t.messages[1].replies as Array<{ acted?: unknown }>)[0].acted
    expectWhole(both, [t])
  })

  it('none whose thread waits on a decision of his, whatever else is recorded', () => {
    for (const closedBy of ['report', 'complete'] as const) {
      const f = withNewer(askOf(0, long(0), { closedBy }))
      expectWhole(f, [threadOf(7, [f.asks[0]], { state: 'needs' }, HIS_PRESS)])
      // A decision his task asks there, or one asked in another task, as the served card says it.
      const complete = { ...FACTS, complete: true }
      for (const asked of [{ heldAsk: { id: 'ask-1', ask: 'Bamboo or metal?' } }, { reportAsk: { id: 'ask-1' } }, { askedIn: { task: 't-9' } }, { choice: { id: 'c-1' } }, { letter: 'lt-1' }]) {
        expectWhole(f, [threadOf(7, [f.asks[0]], { ...ACKED, ...asked }, HIS_PRESS)], undefined, complete)
      }
      // Held by two threads, one of them his closed one.
      expectWhole(f, [threadOf(7, [f.asks[0]], HIS_CLOSE), threadOf(8, [f.asks[0]], { state: 'needs' })])
    }
  })

  it('none with no thread or no record, or that is open', () => {
    expectWhole(withNewer(askOf(0, long(0))), [threadOf(7, [askOf(3, long(3))], HIS_CLOSE)])
    const open = withNewer(askOf(0, long(0), { state: 'open', closedAt: undefined, closedBy: undefined }))
    expectWhole(open, [threadOf(7, [open.asks[0]], HIS_CLOSE)])
    // The selector itself holds an open one back too, whatever it is told.
    expect(wordsReadback(open, { rule: { settled: new Map([[wordsId(0), { by: 'him' }]]), since: LATER } }).short).toEqual([])
  })

  it('none of the newest, nor one written since the last readback', () => {
    expect(WORDS_WHOLE_NEWEST).toBe(OPEN_MAX)
    const asks = Array.from({ length: 20 }, (_, i) => askOf(i, long(i)))
    const closed = [threadOf(7, asks, HIS_CLOSE)]
    const short = (since: number) => wordsReadback(fileOf(asks), { rule: rule(fileOf(asks), closed, since) }).short.sort()
    expect(short(LATER)).toEqual([0, 1, 2, 3, 4].map(wordsId))
    expect(short(Date.parse(asks[2].at))).toEqual([0, 1].map(wordsId))
  })

  it('a short one comes whole: its line would be longer', () => {
    const f = withNewer(askOf(0, 'Plant the beds.'))
    expectWhole(f, [threadOf(7, [f.asks[0]], HIS_CLOSE)])
  })

  it('the line: date, length, pictures, an opening cut at a word, and the thread named once for several', () => {
    const f = withNewer(askOf(0, long(0), { images: ['/data/a.png'] }), askOf(1, long(1)), askOf(2, long(2)))
    const text = readBack(f, [threadOf(7, f.asks.slice(0, 2), HIS_CLOSE), threadOf(8, [f.asks[2]], HIS_CLOSE)])
    const line = wordsIndexLine(f.asks[0])
    expect(line).toContain(`- 2026-12-20 08:00 UTC, ${long(0).length} characters, 1 picture: "`)
    const opening = /: "(.*)" open_items/.exec(line)![1]
    expect(opening.length).toBeLessThanOrEqual(INDEX_OPENING_MAX)
    expect(opening).toMatch(/\.\.\.$/)
    expect(long(0).startsWith(`${opening.slice(0, -3)} `)).toBe(true)
    expect(text).toContain(`Thread #7 "Garden matter 7":\n${line}\n${wordsIndexLine(f.asks[1])}\n\n${wordsIndexLine(f.asks[2])}`)
    // No word to cut at, and a character made of two at the cut.
    const wide = wordsIndexLine(askOf(3, '\u{1F33F}'.repeat(200)))
    expect(wide.isWellFormed()).toBe(true)
  })

  it('a password in a settled message is hidden in its line too', () => {
    const line = wordsIndexLine(askOf(0, `the password: Hunter2-made-up-77 ${long(0)}`))
    expect(line).not.toContain('Hunter2-made-up-77')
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
      else expect(text.includes(a.text) || text.includes(wordsIndexLine(a))).toBe(true)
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
    expect(of(wordsReadbackText(file, { rule: r }))).toBe('25381:840bda210611abc1')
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
  const told = (at: string) => ({ sends: 3, told: { 'user-words': { send: 1, hash: 'words', at, compact: 'c-1' } } })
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
    for (const a of asks) expect((text.includes(a.text) ? 1 : 0) + (text.includes(wordsIndexLine(a)) ? 1 : 0)).toBe(1)
    for (const p of all) if (p.text) await p.delivered!()
    // Every part left: told, so the next message carries none of it.
    const next = await prepareHintedSend(sid, await getSessionByClaudeId(sid), 'go on', { sentBy: 'person' })
    expect(next.enqueueText).not.toContain('What the user said in this task')
  })

  it('asked side by side, the parts are the ones one reading makes', async () => {
    const got = (await parts()).map((p) => p.text).filter(Boolean)
    const f = await readUserAsks(taskId)
    expect(got).toEqual(wordsReadback(f, { rule: rule(f, threadsNow.list as OrgThread[], Date.parse(wordsAt(1_500)) - 600_000) }).parts)
    expect(got.join('\n')).toContain('The short lines are the exception')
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
    expect((await parts()).map((p) => p.text).join('\n')).not.toContain('The short lines')
    threadsNow.fail = false
    await updateSessionRecord(sid, { hintState: { sends: 0, told: {} } } as never)
    const text = (await parts()).map((p) => p.text).join('\n')
    expect(text).not.toContain('The short lines')
    for (const a of asks) expect(text).toContain(a.text)
  })

  it('the message that carries what the hooks missed uses the same lines, and holds what he wrote since the readback before', async () => {
    await updateSessionRecord(sid, { lastCompactUuid: 'c-2', lastCompactAt: wordsAt(1_800) } as never)
    const carried = (await prepareHintedSend(sid, await getSessionByClaudeId(sid), 'go on', { sentBy: 'person' })).enqueueText
    expect(carried).toContain('The short lines are the exception')
    for (const a of asks.slice(40)) expect(carried).toContain(a.text)
    // Told again a minute ago by this compaction's own hooks: what stood before it still counts.
    const at = new Date().toISOString()
    const before = told(wordsAt(600)).told['user-words']
    await updateSessionRecord(sid, { lastCompactUuid: 'c-3', lastCompactAt: at, hintState: { sends: 4, told: { 'user-words': { ...before, at, compact: 'c-3', byHookAt: at, prior: before } } } } as never)
    const text = (await parts()).map((p) => p.text).join('\n')
    for (const a of asks.slice(20)) expect(text).toContain(a.text)
    expect(text).toContain(wordsIndexLine(asks[2]))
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
