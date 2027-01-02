/**
 * The decision id a thread stores (OrgThread.askId, a report's `ask-...` id; experiment
 * threads_reply_tag), on both stores (JSON files and threads_sqlite):
 *  - a thread an older build wrote (no id, or the pop-up's own `ak-` stamp) reads exactly as
 *    before, and counts as naming no decision: only its words do;
 *  - markThreadDecision names it on an open needs thread, the store keeps it through later writes,
 *    and a new stretch of needs leaves it behind; threads_pop_up's stamp keeps the id a write set;
 *  - every write that leaves a needs thread asking another question gives it a new id
 *    (N1), whichever writer it is: the rule runs in mutateThreads, the one place a
 *    threads file is written (tests/core/org/thread-needs-push-guard.test.ts holds that), and the
 *    writers here are each that can change a needs thread's question;
 *  - an id held only while the thread asks it in needs holds the task's ask item (thread-holds.ts, N3);
 *  - with the experiment off nothing names one, and a write moves no id.
 * The field is not new: older builds read and write it already (normalizeThread spreads it).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-decision-id'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { markThreadDecision } from '../../../src/core/org/thread-report-ask.js'
import { needsThreadOf, threadDecisionsOf } from '../../../src/core/org/card-decision.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { HELD_BY_THREAD } from '../../../src/core/org/thread-holds.js'
import { unnumbered } from '../../helpers/numbered-threads.js'
import fs from 'node:fs'
import path from 'node:path'

const T0 = '2026-11-25T09:00:00.000Z'
const ASK = 'Wood or plastic for the compost bin?'
const D = 'ask-c0b1d001'

function thread(id: string, extra: Partial<OrgThread>): OrgThread {
  // A stored thread holds at least its first message (threads-model.ts normalizeThread).
  return { id, title: 'Compost bin', state: 'working', messages: [{ id: `tm-${id.slice(3)}`, at: T0, text: 'Which bin should I buy?', via: 'chat' }], createdAt: T0, updatedAt: T0, ...extra } as OrgThread
}
/** A raw write, as an older build left the file. */
const put = (node: string, threads: OrgThread[]) => store.writeThreadsFor(node, (cur: ThreadsFile) => ({ file: { ...cur, threads }, out: undefined }))
const set = (node: string, id: string, patch: Partial<OrgThread>) => store.writeThreadsFor(node, (cur: ThreadsFile) => ({
  file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) }, out: undefined,
}))
const read = async (node: string, id: string) => (await store.readThreads(node)).threads.find((t) => t.id === id)!

beforeEach(() => closeThreadsDb())
afterEach(() => { setThreadsPopUp(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb() })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

for (const [name, onDb] of [['JSON files', false], ['threads_sqlite', true]] as const) {
  describe(`a thread's decision id on ${name}`, () => {
    const node = `node-${onDb ? 'db' : 'json'}`
    beforeEach(() => _resetThreadsBackendForTesting(onDb))

    it('a thread written without one, or with the pop-up\'s stamp, reads as before and names no decision', async () => {
      const older = [thread('th-c0b1d001', { state: 'needs', ask: ASK }), thread('th-c0b1d002', { state: 'needs', ask: 'Lid or no lid for the bin?', askId: 'ak-0123456789' })]
      await put(`${node}-old`, older)
      const back = (await store.readThreads(`${node}-old`)).threads
      // Every write numbers a thread; the rest reads as written.
      expect(back.map((t) => unnumbered(t))).toEqual(older)
      expect(threadDecisionsOf({ threads_on: true }, back).map((d) => [d.thread, d.id])).toEqual([['th-c0b1d001', undefined], ['th-c0b1d002', undefined]])
      // Word for word it is the same decision (H2a); reworded, its words find nothing (only an id a card holds for certain does).
      expect(needsThreadOf(back, { id: D, ask: ASK })?.id).toBe('th-c0b1d001')
      expect(needsThreadOf(back, { id: D, ask: 'Should the compost bin have a lid?' })).toBeNull()
    })

    it('named on an open needs thread, kept through later writes, left behind by a new stretch of needs', async () => {
      await put(node, [thread('th-c0b1d003', { state: 'needs', ask: ASK })])
      expect((await read(node, 'th-c0b1d003')).askId).toBeUndefined()
      expect(await markThreadDecision(node, 'th-c0b1d003', 'ak-0123456789')).toBe(false)
      expect(await markThreadDecision(node, 'th-c0b1d003', D)).toBe(true)
      expect(await markThreadDecision(node, 'th-c0b1d003', D)).toBe(false)
      expect((await read(node, 'th-c0b1d003')).askId).toBe(D)
      // A later write while it still asks keeps it; it stays on the thread after it leaves needs (the answer there is read by it).
      await set(node, 'th-c0b1d003', { reply: 'Wood lasts longer.' })
      expect((await read(node, 'th-c0b1d003')).askId).toBe(D)
      await set(node, 'th-c0b1d003', { state: 'working' })
      expect((await read(node, 'th-c0b1d003')).askId).toBe(D)
      expect(await markThreadDecision(node, 'th-c0b1d003', 'ask-c0b1d002')).toBe(false)
      // In needs again: a new decision until a write names it.
      await set(node, 'th-c0b1d003', { state: 'needs', ask: 'Should the compost bin have a lid?' })
      expect((await read(node, 'th-c0b1d003')).askId).toBeUndefined()
    })

    it('threads_pop_up\'s stamp keeps the decision id a write set, and stamps its own when it enters needs', async () => {
      setThreadsPopUp(true)
      await put(`${node}-pop`, [thread('th-c0b1d004', { state: 'working', ask: ASK })])
      await set(`${node}-pop`, 'th-c0b1d004', { state: 'needs' })
      expect((await read(`${node}-pop`, 'th-c0b1d004')).askId).toMatch(/^ak-/)
      expect(await markThreadDecision(`${node}-pop`, 'th-c0b1d004', D)).toBe(true)
      expect((await read(`${node}-pop`, 'th-c0b1d004')).askId).toBe(D)
      await set(`${node}-pop`, 'th-c0b1d004', { reply: 'Wood lasts longer.' })
      expect((await read(`${node}-pop`, 'th-c0b1d004')).askId).toBe(D)
    })
  })
}

const FENCE = 'Should the orchard fence be two metres tall or three?'
const GATE = 'Should the orchard fence gate be painted green or brown?'
const KIND = { user_kind: 'spending', user_kind_why: 'the taller fence takes twice as many boards as the plan lists' } as const
const BG = 'The fence posts arrive Friday; the taller fence needs a permit, the gate needs paint ordered.'

for (const [name, onDb] of [['JSON files', false], ['threads_sqlite', true]] as const) {
  describe(`a needs thread that asks another question gets another decision id, on ${name} (N1)`, () => {
    const node = `node-n1-${onDb ? 'db' : 'json'}`
    beforeEach(() => _resetThreadsBackendForTesting(onDb))

    /** A needs thread carrying the fence decision under D. */
    async function fence(id: string, extra: Partial<OrgThread> = {}): Promise<void> {
      await put(`${node}-${id}`, [thread(id, { state: 'needs', ask: FENCE, ...extra })])
      expect(await markThreadDecision(`${node}-${id}`, id, D)).toBe(true)
    }

    it('thread_update (patchThread): another question, a new id; the same question put in other words with decision="same", or a new summary only, the same id', async () => {
      await fence('th-c0b1d011')
      const n = `${node}-th-c0b1d011`
      await store.patchThread(n, 'th-c0b1d011', { reply: `${BG} Still waiting.` }, 'task:t-1')
      expect((await read(n, 'th-c0b1d011')).askId).toBe(D)
      await store.patchThread(n, 'th-c0b1d011', { ask: 'Orchard fence: two metres tall, or three?', decision: 'same', ...KIND }, 'task:t-1')
      expect((await read(n, 'th-c0b1d011')).askId).toBe(D)
      await store.patchThread(n, 'th-c0b1d011', { ask: GATE, reply: BG, ...KIND }, 'task:t-1')
      const after = await read(n, 'th-c0b1d011')
      expect(after).toMatchObject({ state: 'needs', ask: GATE })
      expect(after.askId).toMatch(/^ask-[a-z0-9]+$/)
      expect(after.askId).not.toBe(D)
    })

    it('decision "same" keeps the id whatever the new words, under both stamps, unless the card points at another item now', async () => {
      const WORDED_ANEW = 'How high do we build it round the apple trees?'
      await fence('th-c0b1d021')
      const n = `${node}-th-c0b1d021`
      await store.patchThread(n, 'th-c0b1d021', { ask: WORDED_ANEW, reply: BG, decision: 'same', ...KIND }, 'task:t-1')
      expect(await read(n, 'th-c0b1d021')).toMatchObject({ state: 'needs', ask: WORDED_ANEW, askId: D })
      setThreadsPopUp(true)
      const p = `${node}-same-pop`
      await put(p, [thread('th-c0b1d022', { state: 'working', ask: FENCE })])
      await set(p, 'th-c0b1d022', { state: 'needs' })
      const { askId } = await read(p, 'th-c0b1d022')
      expect(askId).toMatch(/^ak-/)
      await store.patchThread(p, 'th-c0b1d022', { ask: WORDED_ANEW, reply: BG, decision: 'same', ...KIND }, 'task:t-1')
      expect((await read(p, 'th-c0b1d022')).askId).toBe(askId)
      // Another item under the same buttons: his Approve of the first never approves this one.
      await store.patchThread(p, 'th-c0b1d022', { ask: 'Approve https://example.com/fence/101?', reply: BG, decision: 'same', ...KIND }, 'task:t-1')
      const first = (await read(p, 'th-c0b1d022')).askId
      await store.patchThread(p, 'th-c0b1d022', { ask: 'Approve https://example.com/fence/202?', reply: BG, decision: 'same', ...KIND }, 'task:t-1')
      expect((await read(p, 'th-c0b1d022')).askId).not.toBe(first)
    })

    it('the very words keep the id, letter case and spaces aside; a question in other words gets an id of its own, under the same choices too', async () => {
      const options = [{ label: 'Two metres', recommended: true }, { label: 'Three metres' }]
      await fence('th-c0b1d012', { options })
      const n = `${node}-th-c0b1d012`
      await set(n, 'th-c0b1d012', { ask: `${FENCE} ` })
      expect((await read(n, 'th-c0b1d012')).askId).toBe(D)
      await set(n, 'th-c0b1d012', { ask: `${FENCE.toUpperCase()} ` })
      expect((await read(n, 'th-c0b1d012')).askId).toBe(D)
      await set(n, 'th-c0b1d012', { ask: 'Orchard fence: two metres tall, or three?' })
      expect((await read(n, 'th-c0b1d012')).askId).not.toBe(D)
      await set(n, 'th-c0b1d012', { ask: GATE, options: [{ label: 'Green', recommended: true }, { label: 'Brown' }] })
      expect((await read(n, 'th-c0b1d012')).askId).not.toBe(D)
    })

    it('a card whose question was only in its summary: a first ask on another matter gets a new id under the same buttons, the same question keeps it', async () => {
      const options = [{ label: 'Approve', recommended: true }, { label: 'Not now' }]
      for (const [id, ask, kept] of [
        ['th-c0b1d015', GATE, false],
        ['th-c0b1d016', FENCE, true],
      ] as const) {
        const n = `${node}-${id}`
        await put(n, [thread(id, { state: 'needs', reply: `${FENCE} The posts arrive Friday.`, options })])
        expect(await markThreadDecision(n, id, D)).toBe(true)
        await set(n, id, { ask })
        expect((await read(n, id)).askId === D).toBe(kept)
      }
      // The pop-up's own stamp follows the same rule.
      setThreadsPopUp(true)
      const n = `${node}-own`
      await put(n, [thread('th-c0b1d017', { state: 'needs', reply: FENCE, options })])
      const first = (await read(n, 'th-c0b1d017')).askId
      expect(first).toMatch(/^ak-/)
      await set(n, 'th-c0b1d017', { ask: GATE })
      expect((await read(n, 'th-c0b1d017')).askId).not.toBe(first)
    })

    it('two questions that share words and buttons are two decisions: Approve under the first never answers the second', async () => {
      await fence('th-c0b1d018', { options: [{ label: 'Approve', recommended: true }, { label: 'Not now' }] })
      const n = `${node}-th-c0b1d018`
      await set(n, 'th-c0b1d018', { ask: GATE })
      expect((await read(n, 'th-c0b1d018')).askId).not.toBe(D)
    })

    it('Walnut\'s own writes (writeThreadsFor) and a merge into it are held to the same rule', async () => {
      await fence('th-c0b1d013')
      const n = `${node}-th-c0b1d013`
      // A merge of another subject into it changes no question: the id stays.
      await store.writeThreadsFor(n, (cur: ThreadsFile) => ({ file: { ...cur, threads: [...cur.threads, thread('th-c0b1d014', { title: 'Orchard gate' })] }, out: undefined }))
      await store.mergeThread(n, 'th-c0b1d014', 'th-c0b1d013', 'human')
      expect((await read(n, 'th-c0b1d013')).askId).toBe(D)
      await set(n, 'th-c0b1d013', { ask: GATE })
      expect((await read(n, 'th-c0b1d013')).askId).not.toBe(D)
    })
  })
}

describe('the rule sits in the one write of a threads file (N1: no writer goes around it)', () => {
  it('mutateThreads runs keepThreadDecisions on every write, before the pop-up stamp', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/core/org/threads-store.ts'), 'utf8')
    // Only the id a write gives its own decision (underItsId) is named after it: the card may have had that very id before.
    expect(src).toMatch(/async function mutateThreads[\s\S]*?const step = \(read: ThreadsFile\): ThreadsFile => \{[\s\S]*?const res = mutate\(cur\);[\s\S]*?giveOwnCardsDecisions\(cur, underItsId\(cur, keepThreadDecisions\(cur, res\.file, mint, decides\), opts\.decision\), mint\);[\s\S]*?stampAskIds\(cur, file, decides, one\)/)
    // Every function of the store that writes goes through it (no other updateJsonFile or db write), but
    // rewriteThreads: the stored shape changed by hand and taken back, where nothing was said to the user. And
    // OLD_READS, the read marks older cards get once (thread-old-reads.ts): it asks nothing of the user.
    const marks = src.slice(src.indexOf('const OLD_READS: StepStore = {'), src.indexOf('\n};\n', src.indexOf('const OLD_READS: StepStore = {')))
    expect(marks.match(/updateJsonFile</g)?.length).toBe(1)
    expect(marks.match(/\bput\(/g)?.length).toBe(1)
    const bodies = src.replace(marks, '').split(/^(?=(?:export )?(?:async )?function )/m).filter((f) => /updateJsonFile<|dbMutateThreads\(|dbRewriteNode\(/.test(f))
    expect(bodies.map((f) => /function (\w+)/.exec(f)![1]).sort()).toEqual(['mutateThreads', 'rewriteThreads'])
    expect(src.match(/updateJsonFile</g)?.length).toBe(3)
    expect(src.match(/dbMutateThreads\(/g)?.length).toBe(1)
    const srcDir = path.join(process.cwd(), 'src')
    const callers = (fs.readdirSync(srcDir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && /(?<!function )\brewriteThreads\(/.test(fs.readFileSync(path.join(srcDir, f), 'utf8')))
    expect(callers.sort()).toEqual(['core/org/thread-one-shape-run.ts', 'core/org/thread-swept-back.ts'])
  })
})

describe('a decision id holds the task\'s ask item only while its thread asks it in needs (N3)', () => {
  const holds = HELD_BY_THREAD.ask!
  const item = { id: D }
  it('needs and open: holds; answered, working or closed: holds nothing; the read view\'s heldAsk still holds', () => {
    expect(holds(item, { id: 't', title: 'x', askId: D, state: 'needs' })).toBe(true)
    for (const state of ['answered', 'working', 'pending']) expect(holds(item, { id: 't', title: 'x', askId: D, state }), state).toBe(false)
    expect(holds(item, { id: 't', title: 'x', askId: D, state: 'needs', closed: { how: 'acked' } })).toBe(false)
    expect(holds(item, { id: 't', title: 'x', heldAsk: { id: D }, state: 'answered' })).toBe(true)
  })
})

