/**
 * A message of his an earlier readback gave whole to this conversation comes as one line at the next
 * compaction, once it is answered and nothing on its thread is new; everything else comes whole
 * (user-words-readback.ts, settled-asks.ts mattersOf, words-told.ts). Two real compactions through the
 * routes: tests/e2e/user-words-settled.test.ts.
 * 2026-12-30: four fifths of a lead's readback of 21,000 characters was the readback before it, again.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-words-read-back'))
const threadsNow = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('../../../src/core/org/threads-store.js', async (original) => ({
  ...await original<object>(),
  readThreads: async (taskId: string) => ({ version: 1, taskId, threads: threadsNow.list }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, _resetForTesting } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, renameSessionId, stageAcpSessionIdMigration, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { deleteMessage, enqueueMessage, resetCache } from '../../../src/core/session-message-queue.js'
import { collectOpenItems } from '../../../src/core/sessions/open-items.js'
import { prepareHintedSend } from '../../../src/core/hints/hint-send.js'
import { mattersOf, settledAsksOf } from '../../../src/core/sessions/settled-asks.js'
import { withoutReadBack } from '../../../src/core/sessions/words-told.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { NOT_GIVEN, ONE_MESSAGE_MAX, READ_BACK_MAX, WORDS_PART_MAX, WORDS_WHOLE_NEWEST, wordsReadback, type WordsReadback, type WordsRule } from '../../../src/core/sessions/user-words-readback.js'
import type { UserAsk, UserAsksFile } from '../../../src/core/sessions/user-asks-model.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'
import type { SessionHintTold } from '../../../src/core/types.js'
import { ACKED, askOf, HIS_PRESS, threadOf, wordsAt, wordsId } from '../../helpers/settled-words.js'

const long = (i: number): string => `Message ${i}: ${'keep the hose on the north bed and leave the gate open. '.repeat(6)}The end of ${i}.`
const fileOf = (asks: UserAsk[]): UserAsksFile => ({ version: 1, taskId: 't1', asks })
const newer = Array.from({ length: WORDS_WHOLE_NEWEST }, (_, i) => askOf(500 + i, long(500 + i)))
const withNewer = (...first: UserAsk[]): UserAsksFile => fileOf([...first, ...newer])
/** How the sentence that explains the lines starts. */
const LEAD = 'Older messages with nothing new'
const lineOf = (text: string, a: UserAsk): string | undefined => text.split('\n').find((l) => l.startsWith('- ') && l.endsWith(` open_items {"words":"${a.id}"}`))

/** One compaction of a conversation that was given `before`; the first when it is absent. */
function compact(f: UserAsksFile, threads: OrgThread[], before?: Pick<WordsReadback, 'readBack'>): WordsReadback & { text: string } {
  const rule: WordsRule = {
    settled: settledAsksOf(f.asks, threads, { complete: false, done: () => true }), matters: mattersOf(f.asks, threads),
    ...(before?.readBack ? { readBack: before.readBack } : {}),
  }
  const r = wordsReadback(f, { rule })
  return { ...r, text: r.parts.join('\n\n') }
}

beforeEach(() => setRequestResponse(true))
afterEach(() => { vi.unstubAllEnvs(); setRequestResponse(false); threadsNow.list = [] })

describe('a message read back whole before', () => {
  const his = askOf(0, long(0))
  const f = withNewer(his)
  const card = (extra: Record<string, unknown> = {}) => threadOf(7, [his], extra)

  it('is a line at the next compaction and every one after it, while nothing on its thread is new', () => {
    const first = compact(f, [card()])
    expect(first.text).toContain(his.text)
    expect(first.short).toEqual([])
    let before = first
    for (let i = 0; i < 3; i++) {
      const next = compact(f, [card()], before)
      expect(next.short).toEqual([his.id])
      expect(next.text).not.toContain(his.text)
      expect(lineOf(next.text, his)).toContain(', answered, ')
      expect(next.text.length).toBeLessThan(first.text.length + 700)
      before = next
    }
  })

  it('is whole when no record says what was read back', () => {
    expect(compact(f, [card()], {}).text).toContain(his.text)
  })

  it('is a line from the start when an earlier readback had no room for it, or cut it: a line never takes the place of what was given whole', () => {
    expect(compact(f, [card()], { readBack: { [his.id]: NOT_GIVEN } }).short).toEqual([his.id])
    // One no readback was made from is no such message: he wrote it since, here or to another session of the task.
    expect(compact(f, [card()], { readBack: {} }).short).toEqual([])
    const huge = askOf(0, 'keep the old hose. '.repeat(600))
    const g = withNewer(huge)
    const cut = compact(g, [threadOf(7, [huge])])
    expect(huge.text.length).toBeGreaterThan(ONE_MESSAGE_MAX)
    expect(cut.whole.has(huge.id)).toBe(false)
    expect(compact(g, [threadOf(7, [huge])], cut).short).toEqual([huge.id])
  })

  it('is whole however often it was read back while it is not answered', () => {
    const open = { ...his, state: 'open' as const, closedAt: undefined, closedBy: undefined }
    const waits = threadOf(7, [his])
    delete (waits.messages[0] as { answer?: unknown }).answer
    delete (waits.messages[0] as { replies?: unknown }).replies
    // Holding words are no answer.
    const held = threadOf(7, [his])
    Object.assign(held.messages[0].answer!, { interim: true, part: true, text: 'On it.' })
    // Open in the record; closed by the session's own verdict with no answer on the card; one that only holds.
    for (const [ask, t] of [[open, card()], [his, waits], [his, held]] as const) {
      let before: WordsReadback | undefined
      for (let i = 0; i < 4; i++) {
        before = compact(withNewer(ask), [t], before)
        expect(before.short, `readback ${i + 1}`).toEqual([])
        expect(before.parts.join('\n')).toContain(his.text)
      }
    }
  })

  it('is whole while its card waits on a decision of his, and when no thread holds it', () => {
    for (const threads of [[card({ state: 'needs' })], [card({ letter: 'lt-1' })], [card({ heldAsk: { id: 'ask-1', ask: 'Bamboo or metal?' } })], [card(), threadOf(8, [his], { state: 'needs' })], []]) {
      const before = compact(f, threads)
      expect(compact(f, threads, before).short).toEqual([])
    }
  })

  it('is whole once more when he wrote there again or the matter moved, then a line again', () => {
    const more = askOf(3, long(3))
    const g = withNewer(his, more)
    const wrote = threadOf(7, [his, more])
    const acknowledged = threadOf(7, [his], {}, { how: 'ack' })
    for (const [file, moved] of [[g, wrote], [f, card({ state: 'pending' })], [f, card({ closed: { how: 'done', at: wordsAt(900), by: 'agent' } })], [f, acknowledged]] as const) {
      const first = compact(f, [card()])
      const second = compact(file, [moved], first)
      expect(second.short).not.toContain(his.id)
      expect(second.text).toContain(his.text)
      expect(compact(file, [moved], second).short).toContain(his.id)
    }
    // Another card's news is none of this one's.
    const other = threadOf(8, [more])
    expect(compact(g, [card(), { ...other, state: 'working' } as OrgThread], compact(g, [card(), other])).short).toEqual([his.id])
  })

  it('is as he wrote it when its own line would be no shorter, whatever length that is', () => {
    const f2 = (text: string) => withNewer(askOf(0, text))
    const shortAt = (text: string, title: string): boolean => {
      // Enough others for the sentence that explains a line to pay.
      const file = fileOf([...f2(text).asks, ...Array.from({ length: 30 }, (_, i) => askOf(600 + i, long(600 + i)))])
      const t = [threadOf(7, [file.asks[0]], { titled: true, title })]
      const next = compact(file, t, compact(file, t))
      if (!next.short.length) expect(next.text).toContain(text)
      return next.short.length > 0
    }
    const text = 'Plant the beds. '.repeat(9).trim()
    expect(shortAt('Plant the beds.', 'Beds')).toBe(false)
    expect(shortAt(text, 'Beds')).toBe(true)
    // The same words under a long title: the line that would replace them is longer than they are.
    expect(shortAt(text, 'The beds along the wall, '.repeat(6).trim())).toBe(false)
  })

  it('is whole among the newest, and when he wrote it since the last readback', () => {
    const asks = Array.from({ length: 20 }, (_, i) => askOf(i, long(i)))
    const t = [threadOf(7, asks)]
    const first = compact(fileOf(asks), t)
    expect(compact(fileOf(asks), t, first).short.sort()).toEqual([0, 1, 2, 3, 4].map(wordsId))
    const known = Object.fromEntries(Object.entries(first.readBack!).filter(([id]) => id < wordsId(2)))
    expect(compact(fileOf(asks), t, { readBack: known }).short.sort()).toEqual([0, 1].map(wordsId))
  })

  it('the record keeps the newest READ_BACK_MAX, and one past them is whole each time, over or not', () => {
    const asks = Array.from({ length: READ_BACK_MAX + 40 }, (_, i) => askOf(i, long(i)))
    const t = [threadOf(7, asks)]
    const all: WordsRule = { settled: new Map([[asks[0].id, { by: 'him' }]]), matters: mattersOf(asks, t) }
    const readBack = wordsReadback(fileOf(asks), { maxParts: 100, rule: all }).readBack!
    const kept = Object.keys(readBack)
    const next = wordsReadback(fileOf(asks), { maxParts: 100, rule: { ...all, readBack } })
    expect(next.whole.size).toBe(40 + WORDS_WHOLE_NEWEST)
    for (const a of asks.slice(0, 40)) expect(next.whole.has(a.id)).toBe(true)
    expect(kept).toHaveLength(READ_BACK_MAX)
    expect(kept).toContain(asks.at(-1)!.id)
    expect(kept).not.toContain(asks[0].id)
  })

  it('one given whole before it was answered, or before a thread held it, is whole once more when that changed', () => {
    const open = { ...his, state: 'open' as const, closedAt: undefined, closedBy: undefined }
    for (const first of [compact(withNewer(open), [card()]), compact(f, [])]) {
      const second = compact(f, [card()], first)
      expect(second.short).toEqual([])
      expect(second.text).toContain(his.text)
      expect(compact(f, [card()], second).short).toEqual([his.id])
    }
  })
})

describe('what counts as answered', () => {
  const [q1, q2] = [askOf(0, long(0)), askOf(1, long(1))]
  const bare = (t: OrgThread, i = 0): OrgThread => { delete (t.messages[i] as { answer?: unknown }).answer; delete (t.messages[i] as { replies?: unknown }).replies; return t }
  const twice = (f: UserAsksFile, t: OrgThread[]) => compact(f, t, compact(f, t))
  const f = withNewer(q1, q2)

  it('is not an answer to a later message of the card, nor a summary the node wrote', () => {
    for (const state of ['answered', 'working', 'pending']) {
      const card = () => bare(threadOf(7, [q1, q2], { state }))
      for (const on of [true, false]) {
        setRequestResponse(on)
        const r = twice(f, [card()])
        expect(r.text, `${state} ${on}`).toContain(q1.text)
        expect(r.short, `${state} ${on}`).toEqual(on ? [q2.id] : [])
      }
      setRequestResponse(true)
      const summary = bare(threadOf(7, [q1], { state, reply: 'The crew is on it, more by noon.', replyAt: wordsAt(900) }))
      expect(twice(withNewer(q1), [summary]).text, state).toContain(q1.text)
    }
  })

  it('is not a holding sentence under it, on a card at work, and with the switch off nothing is known to be answered', () => {
    const held = threadOf(7, [q1], { state: 'working', reply: 'The crew has it.', replyAt: wordsAt(900) })
    Object.assign(held.messages[0].answer!, { interim: true, part: true, text: 'The crew has it.' })
    Object.assign(held.messages[0].replies![0], { kind: 'update', text: 'The crew has it.' })
    for (const on of [true, false]) {
      setRequestResponse(on)
      expect(twice(withNewer(q1), [held]).text).toContain(q1.text)
      expect(twice(withNewer(q1), [threadOf(7, [q1])]).short).toEqual(on ? [q1.id] : [])
    }
  })
})

describe('the room of a readback', () => {
  const total = (r: { parts: string[] }): number => r.parts.reduce((n, p) => n + p.length, 0)
  /** The same record as the code of before 2026-12-30 gave it. */
  const before = (f: UserAsksFile, threads: OrgThread[]): { size: number; count: number } => {
    vi.stubEnv('WALNUT_PROMPT_CAPS', '0')
    const r = compact(f, threads)
    vi.unstubAllEnvs()
    return { size: total(r), count: r.count }
  }
  // Ten requests of twelve messages: far past what the hooks hold whole.
  const asks = Array.from({ length: 120 }, (_, i) => askOf(i, long(i)))
  const cards = Array.from({ length: 10 }, (_, k) => threadOf(k + 1, asks.slice(k * 12, k * 12 + 12), { titled: true, title: `Bed ${k}`, ask: 'Planted and watered' }))
  const big = fileOf(asks)

  it('is not filled up again: what had no room before is a line, and the next readback has fewer parts', () => {
    const first = compact(big, cards)
    expect(first.parts).toHaveLength(3)
    expect(first.left).toBeGreaterThan(0)
    const second = compact(big, cards, first)
    expect(second.parts).toHaveLength(1)
    expect(second.left).toBe(0)
    expect([...second.whole].sort()).toEqual(asks.slice(-WORDS_WHOLE_NEWEST).map((a) => a.id).sort())
    expect(total(second)).toBeLessThan(total(first) / 2)
    // One line for each request, the one of the newest messages for what is older than those.
    expect(second.text.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(9)
    expect(total(compact(big, cards, second))).toBe(total(second))
  })

  it('what is due whole goes first and past the room it gives way at its old end, said with the call that reads it', () => {
    // The oldest two requests are answered; the rest waits for an answer.
    const waits = cards.map((t, k) => (k < 2 ? t : { ...t, messages: t.messages.map(({ answer: _a, replies: _r, ...m }) => m) }) as OrgThread)
    const first = compact(big, waits)
    const second = compact(big, waits, first)
    expect(second.parts.length).toBe(3)
    for (const p of second.parts) expect(p.length).toBeLessThanOrEqual(WORDS_PART_MAX)
    const whole = [...second.whole].sort()
    expect(whole).toEqual(asks.slice(-whole.length).map((a) => a.id))
    expect(second.whole.size + second.short.length + second.left).toBe(120)
    expect(second.left).toBeGreaterThan(0)
    expect(second.text).toContain(`(${second.left} older messages of his did not fit here: walnut tools call open_items '{"words":"before:${whole[0]}"}')`)
  })

  it('says once what the lines are, only when there is one, however many parts hold them', () => {
    const many = Array.from({ length: 150 }, (_, i) => askOf(i, long(i)))
    const each = many.map((a, i) => threadOf(i + 1, [a], { titled: true, title: `Bed ${i}` }))
    const first = compact(fileOf(many), each)
    expect(first.text).not.toContain(LEAD)
    const second = compact(fileOf(many), each, first)
    expect(second.parts.filter((p) => /^- /m.test(p)).length).toBeGreaterThan(1)
    expect(second.text.split(LEAD)).toHaveLength(2)
  })

  it('leaves no message that is due whole out for its length, though the old readback stopped early at a long one that is a line now', () => {
    // From the newest: 15, then twelve nobody answered, then the long one he closed, then twelve more nobody answered.
    const at = Array.from({ length: 40 }, (_, i) => askOf(i, i === 12 ? 'Move the old hose. '.repeat(384).trim() : long(i)))
    const [closed, waits] = [threadOf(1, [at[12]], { closed: { how: 'done', at: wordsAt(2_000), by: 'human' } }), threadOf(2, at.filter((_, i) => i !== 12), { state: 'working' })]
    for (const m of waits.messages as Array<{ answer?: unknown; replies?: unknown }>) { delete m.answer; delete m.replies }
    const list = Object.fromEntries(at.map((a) => [a.id, '-']))
    const read = (old: boolean) => {
      if (old) vi.stubEnv('WALNUT_PROMPT_CAPS', '0')
      const r = wordsReadback(fileOf(at), { maxParts: 2, rule: { settled: settledAsksOf(at, [closed, waits], { complete: false, done: () => true }), matters: mattersOf(at, [closed, waits]), readBack: list } })
      vi.unstubAllEnvs()
      return r
    }
    const old = read(true)
    expect(old.left).toBe(13)
    const now = read(false)
    expect(total(now)).toBeGreaterThan(total(old))
    expect(now.short).toEqual([at[12].id])
    expect(now.left).toBe(0)
    for (const [i, a] of at.entries()) if (i !== 12) expect(now.whole.has(a.id), a.id).toBe(true)
  })

  it('is never longer than the old readback of the same record, but where more of his messages fit whole: with one or two lines, a few words or a full record', () => {
    const short = (n: number, len: number) => Array.from({ length: n }, (_, i) => askOf(i, long(i).slice(0, len)))
    for (const len of [12, 160, 200, 260, 380]) for (const n of [1, 2, 5, 16, 17, 20, 60, 120]) {
      const f = fileOf(short(n, len))
      const t = [threadOf(7, f.asks.slice(0, Math.ceil(n / 2)), { titled: true, title: 'The beds' }), threadOf(8, f.asks.slice(Math.ceil(n / 2)))]
      const { size: old, count } = before(f, t)
      let r = compact(f, t)
      for (let i = 0; i < 3; i++) {
        if (r.whole.size <= count) expect(total(r), `${n} messages of ${len}, readback ${i + 1}`).toBeLessThanOrEqual(old)
        expect(r.whole.size + r.short.length + r.left).toBe(n)
        // A message the old one had room for is whole or a line here.
        if (old < 20_000) expect(r.left).toBe(0)
        r = compact(f, t, r)
      }
    }
    // One line that would make it longer than the old one, with the sentence that explains it: every message whole.
    const one = fileOf(short(16, 130))
    const t = [threadOf(7, one.asks, { titled: true, title: 'The beds' })]
    const second = compact(one, t, compact(one, t))
    expect(second.short).toEqual([])
    expect(second.text).toContain(one.asks[0].text)
  })
})

describe('on a session\'s record', () => {
  const PARTS = 3
  let sid = ''
  let taskId = ''
  const asks = Array.from({ length: 24 }, (_, i) => askOf(i, long(i)))
  const old = asks[0]
  const told = async () => (await getSessionByClaudeId(sid))?.hintState?.told['user-words']
  const hooks = () => Promise.all(Array.from({ length: PARTS }, (_, i) => collectOpenItems(sid, Date.now(), { afterCompaction: true, wordsPart: i + 1, wordsOf: PARTS })))
  /** The compaction hooks' text; `out`: how many of their answers left the server. */
  async function compaction(out = PARTS): Promise<string> {
    const parts = await hooks()
    for (const p of parts.slice(0, out)) await p.delivered?.()
    return parts.map((p) => p.text).filter(Boolean).join('\n\n')
  }
  /** That compaction's boundary is read, and it lies a while back when the next one comes. */
  async function later(): Promise<void> {
    const cur = (await getSessionByClaudeId(sid))!
    const at = wordsAt(1_500)
    const t = cur.hintState?.told['user-words']
    const back = (x: SessionHintTold): SessionHintTold => ({ ...x, at, compact: 'c-2', ...(x.byHookAt ? { byHookAt: at } : {}) })
    await updateSessionRecord(sid, { lastCompactUuid: 'c-2', lastCompactAt: at, ...(t ? { hintState: { ...cur.hintState!, told: { ...cur.hintState!.told, 'user-words': back(t) } } } : {}) } as never)
  }
  const expectWhole = async () => {
    const text = await compaction()
    expect(text).not.toContain(LEAD)
    for (const a of asks) expect(text).toContain(a.text)
  }
  const expectLine = async () => {
    const text = await compaction()
    expect(lineOf(text, old)).toBeTruthy()
    expect(text).not.toContain(old.text)
  }

  beforeEach(async () => {
    _resetForTesting()
    resetCache()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    sid = randomUUID()
    taskId = (await addTask({ title: 'Plant the beds', project: 'garden' } as never)).task.id
    await createSessionRecord(sid, taskId, 'garden', WALNUT_HOME)
    threadsNow.list = [threadOf(7, asks)]
    await fs.writeFile(path.join(WALNUT_HOME, 'user-asks', `${taskId}.json`), JSON.stringify(fileOf(asks)))
    await updateSessionRecord(sid, { lastCompactUuid: 'c-1', lastCompactAt: new Date().toISOString() } as never)
  })

  it('the second of two compactions gives as lines what the first gave whole', async () => {
    await expectWhole()
    expect(Object.keys((await told())!.readBack!.ids)).toHaveLength(asks.length)
    await later()
    await expectLine()
  })

  it('a readback one part of which never left the server does not count', async () => {
    expect(await compaction(1)).toContain(old.text)
    expect(await told()).toBeUndefined()
    await later()
    await expectWhole()
  })

  it('a record from before the list, or told by an older release since: whole', async () => {
    await compaction()
    await later()
    const cur = (await getSessionByClaudeId(sid))!
    await updateSessionRecord(sid, { hintState: withoutReadBack(cur.hintState) } as never)
    expect(await told()).toMatchObject({ compact: 'c-2' })
    await expectWhole()
  })

  it('what the next message carried counts once it is queued, and no more once that message is taken back', async () => {
    await updateSessionRecord(sid, { lastCompactAt: wordsAt(1_500) } as never)
    const send = await prepareHintedSend(sid, await getSessionByClaudeId(sid), 'go on', { sentBy: 'person' })
    expect(send.enqueueText).toContain(old.text)
    expect(await told()).toBeUndefined()
    const row = await enqueueMessage(sid, send.enqueueText)
    await send.commit()
    expect((await told())!.readBack!.ids[old.id]).toBeTruthy()
    await later()
    await expectLine()
    await later()
    expect(await deleteMessage(sid, row.id)).toBe(true)
    expect((await told())!.readBack).toBeUndefined()
    await expectWhole()
  })

  it('a new conversation under the same record, by a new id or an engine\'s migration: whole', async () => {
    for (const move of [renameSessionId, stageAcpSessionIdMigration]) {
      await compaction()
      await later()
      const to = randomUUID()
      expect(await move(sid, to)).toBeTruthy()
      sid = to
      expect(await told()).toMatchObject({ compact: 'c-2' })
      expect((await told())!.readBack).toBeUndefined()
      await expectWhole()
      await later()
    }
  })

  it.each([
    ['one he closed', { closed: { how: 'done', at: wordsAt(1_400), by: 'human' } }, undefined],
    ['one whose result he acknowledged', ACKED, HIS_PRESS],
  ])('no list, no line, for %s too: a new id, one an older release gave, a rewind, a removed row, an old record', async (_name, extra, acted) => {
    threadsNow.list = [threadOf(7, asks, extra, acted)]
    const doors: Record<string, () => Promise<void>> = {
      rename: async () => { const to = randomUUID(); expect(await renameSessionId(sid, to)).toBeTruthy(); sid = to },
      // The older release moved the record with its list as it was.
      'rename by an older release': async () => {
        const kept = (await getSessionByClaudeId(sid))!.hintState
        const to = randomUUID()
        expect(await renameSessionId(sid, to)).toBeTruthy()
        sid = to
        await updateSessionRecord(sid, { hintState: kept } as never)
        expect((await told())!.readBack!.sid).not.toBe(sid)
      },
      rewind: async () => { await updateSessionRecord(sid, { inPlaceRewinds: [{ uuid: 'u-1', lastUuidAtCommit: 'u-2', at: wordsAt(1_600) }] } as never) },
      'removed row': async () => { const row = await enqueueMessage(sid, 'go on'); expect(await deleteMessage(sid, row.id)).toBe(true) },
      'old record': async () => { await updateSessionRecord(sid, { hintState: withoutReadBack((await getSessionByClaudeId(sid))!.hintState) } as never) },
    }
    await expectWhole()
    for (const [door, go] of Object.entries(doors)) {
      await later()
      await expectLine()
      await later()
      await go()
      const text = await compaction()
      expect(text, door).not.toContain(LEAD)
      for (const a of asks) expect(text, door).toContain(a.text)
    }
  })

  it('what he wrote to another session of the task before the readback after next is whole here: this one\'s list never held it', async () => {
    await compaction()
    const there = askOf(3, 'Written elsewhere: move the bench to the south wall and leave the gate open. '.repeat(5).trim(), { id: 'ua-9000', at: wordsAt(95) })
    await fs.writeFile(path.join(WALNUT_HOME, 'user-asks', `${taskId}.json`), JSON.stringify(fileOf([...asks, there])))
    threadsNow.list = [threadOf(7, asks), threadOf(8, [there], { closed: { how: 'done', at: wordsAt(1_400), by: 'human' } })]
    await later()
    const text = await compaction()
    expect(text).toContain(there.text)
    expect(lineOf(text, old)).toBeTruthy()
    await later()
    expect(lineOf(await compaction(), there)).toBeTruthy()
  })

  it('an in-place rewind since: whole, then a line again', async () => {
    await compaction()
    await later()
    await updateSessionRecord(sid, { inPlaceRewinds: [{ uuid: 'u-1', lastUuidAtCommit: 'u-2', at: wordsAt(1_600) }] } as never)
    await expectWhole()
    await later()
    await expectLine()
  })

  it('with the prompt rollback on: whole, and the readback after it is off again too', async () => {
    await compaction()
    await later()
    vi.stubEnv('WALNUT_PROMPT_CAPS', '0')
    await expectWhole()
    vi.unstubAllEnvs()
    await later()
    await expectWhole()
  })

  it('a fork\'s compaction leaves what this conversation was given', async () => {
    await compaction()
    await later()
    // A side question compacted: its hooks told a fork, and no boundary of this session's own came near.
    await compaction()
    const cur = (await getSessionByClaudeId(sid))!
    const noted = cur.hintState!.told['user-words']
    expect(noted.prior?.readBack?.ids[old.id]).toBeTruthy()
    const long_ago = wordsAt(1_700)
    await updateSessionRecord(sid, { hintState: { ...cur.hintState!, told: { ...cur.hintState!.told, 'user-words': { ...noted, at: long_ago, byHookAt: long_ago, readBack: undefined } } } } as never)
    await expectLine()
  })
})
