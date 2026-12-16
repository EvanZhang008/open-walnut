/**
 * How a card's decision id was given is stored beside it (src/core/org/ask-id-words.ts,
 * OrgThread.askIdByWords), on both stores (JSON files and threads_sqlite):
 *  - a card line given the task's decision id because its words look alike (cardDecision) is marked;
 *    its own id asked again keeps how it was given; a minted one is certain;
 *  - markThreadDecision stores the mark with `words` and takes it off when the same id is given for
 *    certain; an id already held for certain stays certain;
 *  - a mark the card's id no longer equals (a new id minted, or an older release that rewrote the
 *    thread with another id and kept the field) says nothing and is dropped on read;
 *  - a thread file with no mark reads as before: certain.
 * Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-id-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { markThreadDecision } from '../../../src/core/org/thread-report-ask.js'
import { cardDecision } from '../../../src/core/org/card-decision.js'
import { askIdByWords, askIdHow, certainAskId, holdsDecisionId, shownAskId, withAskId, wordsOnlyAskId, WORDS_APART } from '../../../src/core/org/ask-id-words.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const T0 = '2026-12-15T09:00:00.000Z'
const APPLE = 'Which day should the apple trees be pruned?'
const HEDGE = 'Which day should the hedge be trimmed?'
const DAYS = ['Monday', 'Tuesday']
const D = 'ask-apple1'

/** The task's report asking the apple question, as a status answer leaves it. */
const report = { state: 'needs', at: T0, ask: APPLE, ask_id: D, ask_kind: 'single', ask_options: DAYS.map((label, i) => ({ id: `o${i}`, label })) } as unknown as StatusReport

function thread(id: string, extra: Partial<OrgThread>): OrgThread {
  return { id, title: 'Trimming the hedge', state: 'working', messages: [{ id: `tm-${id.slice(3)}`, at: T0, text: 'The hedge needs trimming.', via: 'chat' }], createdAt: T0, updatedAt: T0, ...extra } as OrgThread
}
const put = (node: string, threads: OrgThread[]) => store.writeThreadsFor(node, (cur: ThreadsFile) => ({ file: { ...cur, threads }, out: undefined }))
const set = (node: string, id: string, patch: Partial<OrgThread>) => store.writeThreadsFor(node, (cur: ThreadsFile) => ({
  file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) }, out: undefined,
}))
const read = async (node: string, id: string) => (await store.readThreads(node)).threads.find((t) => t.id === id)!

describe('cardDecision says how the id was given', () => {
  it('the hedge line gets the apple question\'s id by its words: marked words', () => {
    // The likeness the rule forbids a merge to rest on: two decisions, one id.
    expect(cardDecision(undefined, { ask: HEDGE, options: DAYS }, report)).toEqual({ id: D, how: 'words' })
  })

  it('a line asking something else gets a new id, for certain', () => {
    const got = cardDecision(undefined, { ask: 'Should the pond be fenced?', options: ['Yes', 'No'] }, report)
    expect(got.how).toBe('certain')
    expect(got.id).not.toBe(D)
  })

  it('a card asking its own question again keeps its id as it was given', () => {
    const mine = 'ask-hedge01'
    const asked = thread('th-a1000001', { state: 'needs', ask: HEDGE, options: DAYS.map((label, i) => ({ id: `o${i}`, label })) as OrgThread['options'], askId: mine })
    expect(cardDecision(asked, { ask: HEDGE, options: DAYS }, null)).toEqual({ id: mine, how: 'certain' })
    expect(cardDecision({ ...asked, askIdByWords: mine }, { ask: HEDGE, options: DAYS }, null)).toEqual({ id: mine, how: 'words' })
  })
})

describe('the mark reads only while it names the id the card holds', () => {
  it('absent, stale or matching', () => {
    expect(askIdByWords({ askId: D })).toBe(false)
    expect(certainAskId({ askId: D })).toBe(D)
    expect(askIdByWords({ askId: D, askIdByWords: D })).toBe(true)
    expect(certainAskId({ askId: D, askIdByWords: D })).toBeUndefined()
    expect(askIdByWords({ askId: 'ask-n3w0ne', askIdByWords: D })).toBe(false)
    expect(askIdByWords({ askIdByWords: D })).toBe(false)
  })

  it('two forms (2026-12-15): the bare id written before the screen read it still holds on screen; apart:<id> holds nothing; neither is certain for a merge', () => {
    const old = { askId: D, askIdByWords: D }
    const now = { askId: D, askIdByWords: `${WORDS_APART}${D}` }
    expect(withAskId(thread('th-a1000009', { state: 'needs', ask: HEDGE }), D, 'words').askIdByWords).toBe(`apart:${D}`)
    for (const t of [old, now]) { expect(askIdByWords(t)).toBe(true); expect(certainAskId(t)).toBeUndefined(); expect(askIdHow(t)).toBe('words') }
    expect(holdsDecisionId(old, D)).toBe(true)
    expect(shownAskId(old)).toBe(D)
    expect(wordsOnlyAskId(old)).toBeUndefined()
    expect(holdsDecisionId(now, D)).toBe(false)
    expect(shownAskId(now)).toBeUndefined()
    expect(wordsOnlyAskId(now)).toBe(D)
    // A stale mark of either form says nothing.
    expect(askIdByWords({ askId: 'ask-n3w0ne', askIdByWords: `apart:${D}` })).toBe(false)
    expect(holdsDecisionId({ askId: 'ask-n3w0ne', askIdByWords: `apart:${D}` }, 'ask-n3w0ne')).toBe(true)
  })

  it('the id rule: a report\'s id (ask-) matches in any case, any other id only as written', () => {
    expect(holdsDecisionId({ askId: 'ASK-A991E001' }, 'ask-a991e001')).toBe(true)
    expect(holdsDecisionId({ askId: 'ak-0123456789' }, 'ak-0123456789')).toBe(true)
    expect(holdsDecisionId({ askId: 'AK-0123456789' }, 'ak-0123456789')).toBe(false)
    expect(holdsDecisionId({ askId: 'ask-a991e001' }, 'ask-a991e002')).toBe(false)
    expect(holdsDecisionId({ askId: 'ask-a991e001' }, undefined)).toBe(false)
  })
})

beforeEach(() => closeThreadsDb())
afterEach(() => { setReplyTag(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb() })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

for (const [name, onDb] of [['JSON files', false], ['threads_sqlite', true]] as const) {
  describe(`the mark on ${name}`, () => {
    const node = `node-${onDb ? 'db' : 'json'}`
    beforeEach(() => _resetThreadsBackendForTesting(onDb))

    it('stored with words, taken off when the same id is given for certain, kept certain when held so', async () => {
      setReplyTag(true)
      await put(node, [thread('th-a1000002', { state: 'needs', ask: HEDGE })])
      expect(await markThreadDecision(node, 'th-a1000002', D, 'words')).toBe(true)
      expect(await read(node, 'th-a1000002')).toMatchObject({ askId: D, askIdByWords: `apart:${D}` })
      // A later write keeps it with its id.
      await set(node, 'th-a1000002', { reply: 'Monday is dry.' })
      expect(await read(node, 'th-a1000002')).toMatchObject({ askId: D, askIdByWords: `apart:${D}` })
      expect(await markThreadDecision(node, 'th-a1000002', D, 'words')).toBe(false)
      expect(await markThreadDecision(node, 'th-a1000002', D, 'certain')).toBe(true)
      expect((await read(node, 'th-a1000002')).askIdByWords).toBeUndefined()
      // Held for certain: a later id by words of the same value changes nothing.
      expect(await markThreadDecision(node, 'th-a1000002', D, 'words')).toBe(false)
      expect((await read(node, 'th-a1000002')).askIdByWords).toBeUndefined()
    })

    it('a new id given another way leaves the mark stale: dropped on read, the new id certain', async () => {
      setReplyTag(true)
      await put(`${node}-new`, [thread('th-a1000003', { state: 'needs', ask: HEDGE })])
      expect(await markThreadDecision(`${node}-new`, 'th-a1000003', D, 'words')).toBe(true)
      // Asking another question in needs: a new id is minted (thread-popup-rules.ts keepThreadDecisions).
      await set(`${node}-new`, 'th-a1000003', { ask: 'Should the pond be fenced?' })
      const after = await read(`${node}-new`, 'th-a1000003')
      expect(after.askId).toMatch(/^ask-/)
      expect(after.askId).not.toBe(D)
      expect(after.askIdByWords).toBeUndefined()
      // An older release rewriting the card with another id spreads the field along: stale, dropped.
      await put(`${node}-old`, [thread('th-a1000004', { state: 'needs', ask: HEDGE, askId: 'ask-0lder1', askIdByWords: D })])
      const old = await read(`${node}-old`, 'th-a1000004')
      expect(old.askId).toBe('ask-0lder1')
      expect(old.askIdByWords).toBeUndefined()
    })

    it('an old-shaped thread (the bare mark, written before this release) reads back as it was: held on screen, no match for a merge', async () => {
      await put(`${node}-bare`, [thread('th-a1000006', { state: 'needs', ask: HEDGE, askId: D, askIdByWords: D })])
      const back = await read(`${node}-bare`, 'th-a1000006')
      expect(back).toMatchObject({ askId: D, askIdByWords: D })
      expect(holdsDecisionId(back, D)).toBe(true)
      expect(certainAskId(back)).toBeUndefined()
      // The newer form is kept as written too, and holds nothing.
      await put(`${node}-apart`, [thread('th-a1000007', { state: 'needs', ask: HEDGE, askId: D, askIdByWords: `apart:${D}` })])
      const apart = await read(`${node}-apart`, 'th-a1000007')
      expect(apart.askIdByWords).toBe(`apart:${D}`)
      expect(holdsDecisionId(apart, D)).toBe(false)
    })

    it('a thread with no mark reads as written: its id certain', async () => {
      const older = [thread('th-a1000005', { state: 'needs', ask: APPLE, askId: D })]
      await put(`${node}-plain`, older)
      const back = await read(`${node}-plain`, 'th-a1000005')
      expect('askIdByWords' in back).toBe(false)
      expect(certainAskId(back)).toBe(D)
    })
  })
}
