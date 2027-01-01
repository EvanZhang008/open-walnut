/**
 * Words of the node a card keeps outside a message name the message they are by id (src/core/org/which-message.ts), and every reader goes by that. What a
 * card asks of him is what it was while the texts were compared (tests/helpers/which-message-old-rules.ts): on cards of before once they are named, by his
 * acts and by the older marks, and after each later act. A version that knows nothing of it may write the card in between. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-which-message'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { setThreadsOn } from '../../../src/core/org/keeps-threads.js'
import { setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads } from '../../../src/core/org/reads-nothing.js'
import { setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { settleVerdict } from '../../../src/core/org/thread-settle.js'
import { messageStatus, status5Of, statusItemsOf, summaryUnsaid } from '../../../src/core/org/thread-status5.js'
import { undoThreadChange } from '../../../src/core/org/thread-change-undo.js'
import { opened } from '../../../src/core/org/thread-step-check.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { unrecordedOf } from '../../../src/core/org/thread-unrecorded.js'
import { armOldReads, disarmOldReads } from '../../../src/core/org/threads-boot-arm.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { fileThreadMessage, giveOldReadsEverywhere, mergeThread, patchThread, readThreads, splitThread, storedThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { isOfMessage, whichMessageOf, SUMMARY_PLACE } from '../../../src/core/org/which-message.js'
import { isNamed, named, oldRulesAsked } from '../../../src/core/org/which-message-name.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import { at, card, his, readOne, said, th, tm, type Raw } from '../../helpers/marked-cards.js'
import { ACK, FENCE, GATE, LONG, madeUpKept, QUIET, summary, UNREAD } from '../../helpers/which-message-cards.js'
import { oldSummaryUnsaid, oldUnrecorded } from '../../helpers/which-message-old-rules.js'

const N = 'bed-a', ME = `task:${N}`
const switches = (on: boolean) => { for (const set of [setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads]) set(() => on) }
const bare = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (k, v) => (k === 'whichMessage' ? undefined : v)))
const MODES = [['by his acts on each message', true], ['by the older marks', false]] as const

/** What of the open card he has not read: each message, and words kept without one. */
const unread = (t: OrgThread, now = Date.now()): string[] => statusItemsOf(t as never).flatMap((i) => (i.item.author === 'node' && messageStatus(i.item, now) === 'read' ? [i.reply ? i.reply.r.id ?? i.reply.r.name : `words of ${i.boxes?.[0]}`] : []))
/** What the readers of today say of the three places, and what the comparing ones said. */
const byRecord = (t: OrgThread) => ({ places: unrecordedOf(t as never).map(({ under, read }) => ({ under, read })), summary: summaryUnsaid(t as never) })
const byWords = (t: OrgThread) => ({ places: oldUnrecorded(t), summary: oldSummaryUnsaid(t) })
const settles = (t: OrgThread, now: number) => settleVerdict(t, { version: 1, taskId: N, threads: [t] }, { now })

afterAll(async () => { disarmOldReads(); switches(false); await flushThreadsExports(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each(MODES)('a card of before once it is named, %s', (_mode, on) => {
  beforeEach(() => switches(on))

  it.each(QUIET)('%s: nothing new for him', (_what, raw) => {
    const t = readOne(raw)
    expect(byRecord(t)).toEqual(byWords(t))
    if (on) expect(unread(opened(t))).toEqual([])
    if (t.closed) expect([sweepUnseen(t, Date.now()), settles(t, Date.now())?.closes ?? false]).toEqual([[], false])
  })

  it.each(UNREAD)('%s: it is still his to read', (_what, raw, want) => {
    const t = readOne(raw)
    expect(byRecord(t)).toEqual(byWords(t))
    if (on) expect(unread(t)).toEqual(want)
  })

  it('made-up cards, short and long, numbered and not', () => {
    const random = seeded(77)
    for (let i = 0; i < 500; i++) {
      const raw = bare(madeUpThread(random, i, i % 2 === 0)) as Raw
      if (i % 3 === 0) for (const h of [raw.opener, ...raw.messages]) for (const r of h?.replies ?? []) if (r.kind !== 'ask' && random() < 0.7) r.acted = { at: new Date(MADE_UP_NOW - 1000).toISOString(), how: 'ack', by: 'human' }
      const t = readOne(raw)
      expect(byRecord(t), String(i)).toEqual(byWords(t))
    }
  }, 60_000)
})

it('naming a card changes nothing else of it, marks nothing read, and a second look finds nothing to do', () => {
  for (const [what, raw] of madeUpKept()) {
    const was = normalizeThreads({ version: 1, taskId: N, threads: [structuredClone(raw)] } as never, N).threads[0]!, is = named(was)
    expect(bare(is), what).toEqual(bare(was))
    expect(named(is), what).toBe(is)
    if (was.tno !== undefined) expect(isNamed(is), what).toBe(true)
  }
})

describe('which message they are', () => {
  const names = (t: OrgThread) => whichMessageOf(t as never, SUMMARY_PLACE)?.ids
  it('one, several joined, none: words a message says only a part of are their own', () => {
    expect(names(readOne(QUIET[0]![1]))).toEqual(['rp-000000000001'])
    expect(names(readOne(QUIET[2]![1]))).toEqual(['rp-000000000001', 'rp-000000000002'])
    expect(names(readOne(card(1, [his(1, 1, said(1, 2, GATE, ACK))], summary(LONG))))).toEqual([])
    expect(names(readOne(card(1, [his(1, 1, said(1, 2, FENCE, ACK))], summary(LONG))))).toEqual([])
  })
  it('ids are of the words they were written with: other words there have none until they are named', () => {
    const t = readOne(QUIET[0]![1]), other = { ...t, reply: 'The hedge is cut.' } as OrgThread
    expect(whichMessageOf(other as never, SUMMARY_PLACE)).toBeUndefined()
    expect([isNamed(other), summaryUnsaid(other as never), names(named(other))]).toEqual([false, true, []])
  })
  it('a message that left the card says nothing on it, and its words are it again once it is back', () => {
    const t = readOne(QUIET[0]![1]), gone = { ...t, messages: [] } as OrgThread
    expect([summaryUnsaid(t as never), summaryUnsaid(gone as never), summaryUnsaid({ ...gone, messages: t.messages } as never)]).toEqual([false, true, false])
  })
  it('a message that took another in answers for it', () => {
    expect(isOfMessage({ text: FENCE, whichMessage: { of: whichMessageOf(readOne(QUIET[0]![1]) as never, SUMMARY_PLACE)!.of, ids: ['rp-000000000001'] } }, { id: 'rp-000000000009', tookIds: ['rp-000000000001'] })).toBe(true)
  })
})

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  const reopen = async () => { closeThreadsDb(); _resetThreadsBackendForTesting(onDb); expect(await useThreadsDb()).toBe(onDb) }
  const start = async () => { disarmOldReads(); await reopen(); armOldReads() }
  const put = async (threads: Raw[]) => {
    disarmOldReads(); await flushThreadsExports(); closeThreadsDb(); setThreadsOn(true)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    await reopen()
  }
  const stored = async () => (JSON.parse(JSON.stringify((await storedThreads(N)).stored)) as ThreadsFile).threads
  beforeEach(() => switches(true))

  it('a start names every card before anyone reads it, and what an older version wrote since at the next', async () => {
    const cards = madeUpKept().map(([, raw]) => raw)
    await put(cards)
    await start()
    const first = (await readThreads(N)).threads
    expect(first.map((t) => [t.id, unread(t)])).toEqual(cards.map((c) => [c.id, unread(readOne(c))]))
    await giveOldReadsEverywhere()
    const kept = await stored()
    expect(kept.filter((t) => t.tno !== undefined && !isNamed(t)).map((t) => t.id)).toEqual([])
    // An older version drops the field on one card, and on another keeps it under new words.
    const older = kept.map((t) => (t.id === th(1) ? bare(t) : t.id === th(2) ? { ...t, reply: GATE, replyAt: at(58) } : t))
    await put(older as Raw[])
    await start()
    const again = (await readThreads(N)).threads, one = (n: number) => again.find((t) => t.id === th(n))!
    expect([unread(one(1)), unread(one(2)), isNamed(one(1)), isNamed(one(2))]).toEqual([[], ['words of description'], true, true])
    expect(again.map((t) => !!t.closed)).toEqual(first.map((t) => !!t.closed))
  })

  it('a write of today names what it writes, with no text compared', async () => {
    await put([card(1, [his(1, 1)], { state: 'working' }), card(2, [his(2, 1)], { state: 'working' })])
    await start(); await readThreads(N); await giveOldReadsEverywhere()
    const was = oldRulesAsked(), now = async (n = 1) => (await readThreads(N)).threads.find((t) => t.id === th(n))!
    await patchThread(N, th(1), { state: 'answered', reply: GATE }, ME)
    expect(whichMessageOf((await now()) as never, SUMMARY_PLACE)!.ids).toHaveLength(1)
    await writeThreadsFor(N, (cur) => ({ file: setAnswers(cur, new Map([[tm(2), { text: FENCE, at: new Date().toISOString() }]])).file ?? cur, out: null }))
    expect(whichMessageOf((await now(2)) as never, tm(2))!.ids).toHaveLength(1)
    expect(unread(await now(2))).toHaveLength(1)
    await fileThreadMessage(N, { text: 'And the hedge?', via: 'follow-up', threadId: th(1) })
    await patchThread(N, th(1), { state: 'answered', reply: LONG }, ME)
    await mergeThread(N, th(2), th(1), 'human')
    expect(oldRulesAsked()).toBe(was)
    for (const t of (await readThreads(N)).threads) if (!t.mergedInto) { expect(isNamed(t)).toBe(true); expect(byRecord(t)).toEqual(byWords(t)) }
  })

  it.each(MODES)('after each later act a card asks what it asked while texts were compared, %s', async (_mode, on) => {
    switches(on)
    const random = seeded(on ? 11 : 12), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!, kept = madeUpKept().map(([, raw]) => raw), WORDS = [GATE, FENCE, LONG, 'The compost is turned.']
    let acts = 0
    for (let n = 0; n < 12; n++) {
      // One message is on one card: each card's ids are its own.
      const own = [0, 1, 2].map((i) => JSON.parse(JSON.stringify({ ...pick(kept), id: 'ID', title: `Bed ${i}` }).replace(/(tm|rp)-.([0-9a-f]{11})/g, (_m, k, r) => `${k}-${i}${r}`).replace('"ID"', `"${th(100 + i)}"`)) as Raw)
      await put(own)
      await start()
      let merged: string | undefined
      for (let k = 0; k < 7; k++) {
        const all = (await readThreads(N)).threads.filter((t) => !t.mergedInto), t = pick(all), other = all.find((x) => x.id !== t.id), m = pick(t.messages), what = random(), w = pick(WORDS)
        const act = async (): Promise<unknown> => {
          if (what < 0.2) return patchThread(N, t.id, { state: 'answered', reply: random() < 0.3 && t.reply ? `${t.reply}\n\n${w}` : w }, ME)
          if (what < 0.35 && m) return writeThreadsFor(N, (cur) => ({ file: setAnswers(cur, new Map([[m.id, { text: w, at: new Date().toISOString() }]])).file ?? cur, out: null }))
          if (what < 0.5) return patchThread(N, t.id, { ack_answers: statusItemsOf(t as never).flatMap((i) => (i.item.author === 'node' && messageStatus(i.item, Date.now()) === 'read' ? [{ id: i.key ?? i.boxes![0]!, at: i.reply?.r.at }] : [])) } as never, 'human')
          if (what < 0.65) return fileThreadMessage(N, { text: random() < 0.5 ? 'Thanks.' : 'How high is it?', via: 'follow-up', threadId: t.id })
          if (what < 0.8 && other) { merged = t.id; return mergeThread(N, other.id, t.id, 'human') }
          if (what < 0.87 && m && t.messages.length > 1) return splitThread(N, t.id, m.id, 'human')
          if (what < 0.94 && merged) {
            const into = merged, from = (await readThreads(N)).threads.find((x) => x.mergedInto?.id === into)
            merged = undefined
            return from && undoThreadChange(N, into, { kind: 'merge', at: from.mergedInto!.at, thread: from.id }, 'human')
          }
          return patchThread(N, t.id, { state: t.closed ? 'answered' : 'done' } as never, 'human')
        }
        // An act the store refuses, or one that fails, changes nothing.
        try { await act(); acts++ } catch { continue }
        for (const x of (await readThreads(N)).threads) if (!x.mergedInto) expect({ id: x.id, n, k, ...byRecord(x) }).toEqual({ id: x.id, n, k, ...byWords(x) })
      }
    }
    expect(acts).toBeGreaterThan(40)
  }, 120_000)
})
