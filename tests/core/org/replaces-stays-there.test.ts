/**
 * A line that names a Request stays in it: `replaces="#1"` where nothing can be taken back files its words as a plain reply
 * under #1 and tells the agent why (2026-12-27: they went under his newest question). Every way a Request has no answer of
 * its own to replace, on the writer's own card and another task's, on both stores. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-replaces-stays'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import * as store from '../../../src/core/org/threads-store.js'

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const OLD = 'The pump runs, the seal is good for a year.', NEW = 'The pump stands still since noon.'
const ASKS = 'state="needs" ask="Order a spare seal?" options="Order it; Wait" kind="user_own" why="He asked to choose the seal himself"'
let n = 0

afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

type Reply = { text: string; name: string; kind: string; replaces?: string; for?: number[]; acted?: unknown }
type Card = { writer: string; holder: string; id: string }

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  describe.each([['the writer\'s own card', true], ['a card another task holds', false]] as const)('%s', (_whose, own) => {
    beforeEach(async () => {
      closeThreadsDb()
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
      _resetThreadsBackendForTesting(db); _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
      await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    })

    /** His card with three questions, #1 to #3. */
    async function card(): Promise<Card> {
      const writer = `writer-${++n}`, holder = own ? writer : `holder-${n}`
      let id = ''
      for (const [i, text] of ['Is the pond pump running?', 'And is its seal good?', 'What about the filter?'].entries()) {
        const { thread } = await store.fileThreadMessage(holder, { text, via: 'chat', at: ago(60 - i * 10) })
        if (id) await store.mergeThread(holder, thread.id, id, `task:${holder}`); else id = thread.id
      }
      return { writer, holder, id }
    }
    const AT = ago(1)
    /** One turn of the writer, ended at `at`, says each of `blocks` on the card, above its line; what it is told. */
    async function say(c: Card, blocks: ReadonlyArray<readonly string[]>, at: string): Promise<string> {
      const reply = blocks.map(([words, attrs]) => `<walnut-card open="${c.id}"/>\n${words}\n<walnut-card thread="${c.id}" ${attrs} latest="Pond pump: looked at"/>`).join('\n\n')
      const res = await applyReplyCards({ task: { id: c.writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${c.writer}`, reply, replies: [reply], endedAt: at, turn: { after: new Date(Date.parse(at) - 60_000).toISOString(), upTo: at } as never })
      return [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason).join('\n')
    }
    const turn = (c: Card, words: string, attrs: string, end: number) => say(c, [[words, attrs]], ago(end))
    /** Each Request's replies: its words, its name, and what it replaces. */
    const kept = async (c: Card) => (await store.readThreads(c.holder)).threads.find((t) => t.id === c.id)!.messages.map((m) => ((m as unknown as { replies?: Reply[] }).replies ?? []).map((r) => [r.text, r.name, ...(r.replaces ? [`replaces ${r.replaces}`] : [])]))
    /** The words his page asks him to read. */
    const toRead = async (c: Card) => {
      const t = (await store.readThreads(c.holder)).threads.find((x) => x.id === c.id)!, says = status5Of(t as never, Date.now()).messages as Record<string, string>
      return t.messages.flatMap((m) => ((m as unknown as { replies?: Array<Reply & { id: string }> }).replies ?? []).filter((r) => says[r.id] === 'read').map((r) => r.text))
    }
    const told = (text: string) => text.split('\n').filter((l) => l.includes('replaces='))

    it('nothing was ever answered there', async () => {
      const c = await card(), said = told(await turn(c, NEW, 'state="done" replaces="#1"', 1))
      expect(await kept(c)).toEqual([[[NEW, 'A1']], [], []])
      expect(said).toEqual([`${c.id}: its line's replaces="#1" was not applied (nothing of yours to replace under #1), so its reply was filed under #1.`])
    })

    it('its answer stands under a later Request and answers both: that one is not taken back, and the agent is told its name', async () => {
      const c = await card()
      await turn(c, OLD, 'state="done" continues="#1 #2"', 15)
      const before = (await kept(c))[1]
      expect(before).toHaveLength(1)
      const said = told(await turn(c, NEW, 'state="done" replaces="#1"', 1)), now = await kept(c)
      expect(now).toEqual([[[NEW, 'A1']], before, []])
      expect(said).toHaveLength(1)
      expect(said[0]).toContain(`the answer to it is ${before![0]![1]} under #2, which it answers too; to correct it for both, say replaces="#2 ${before![0]![1]}"`)
      expect(said[0]).toContain('so its reply was filed under #1.')
      // The name it was given corrects that answer.
      expect(told(await turn(c, 'The seal leaks too.', `state="done" replaces="#2 ${before![0]![1]}"`, 0))).toEqual([])
      expect((await kept(c))[1]!.at(-1)).toContain(`replaces ${before![0]![1]}`)
    })

    it('his words there got only "on it"', async () => {
      const c = await card()
      await turn(c, 'I am looking at it.', 'state="wip" continues="#1"', 15)
      const said = told(await turn(c, NEW, 'state="done" replaces="#1"', 1)), now = await kept(c)
      expect([now[0]!.at(-1)![0], now[0]!.at(-1)!.length, now[1], now[2]]).toEqual([NEW, 2, [], []])
      expect(said).toHaveLength(1)
      expect(said[0]).toContain('nothing of yours to replace under #1')
    })

    it('a decision waits there: it is not taken back, and the words stand beside it', async () => {
      const c = await card()
      await turn(c, 'One seal is left. Order a spare?', `${ASKS} continues="#1"`, 15)
      const said = told(await turn(c, NEW, 'state="answered" replaces="#1"', 1)), now = await kept(c)
      expect([now[0]!.map(([text]) => text), now[1], now[2]]).toEqual([['One seal is left. Order a spare?', NEW], [], []])
      expect(said).toHaveLength(1)
      expect(said[0]).toContain('is a decision')
    })

    it('one old answer in the slots of all three is no reply of the first: nothing is replaced, and the agent is told', async () => {
      const c = await card()
      await turn(c, OLD, 'state="done" continues="#1"', 15)
      await asOldRelease(c, 3)
      const said = told(await turn(c, NEW, 'state="done" replaces="#1"', 1)), now = await kept(c)
      expect(now[0]).toEqual([[NEW, 'A1']])
      expect(now.flat().filter(([text]) => text === OLD)).toHaveLength(1)
      expect(said).toHaveLength(1)
      expect(said[0]).toContain('nothing of yours to replace under #1')
    })

    it.each([['alone', []], ['before an answer to another', [['The filter is clean.', 'state="done" continues="#3"']]]] as const)('an answer, then two corrections of it in one turn, %s: the answer as it was, and one correction with both', async (_what, more) => {
      const c = await card(), LAST = 'No, the pump hums but moves no water.'
      const blocks = [[OLD, 'state="done" continues="#1"'], [NEW, 'state="done" replaces="#1"'], [LAST, 'state="done" replaces="#1"'], ...more]
      for (const again of [false, true]) {
        await say(c, blocks, AT)
        expect(await kept(c), again ? 'the same end read again' : 'read once').toEqual([[[OLD, 'A1'], [`${NEW}\n\n${LAST}`, 'A2', 'replaces A1']], [], more.length ? [[more[0]![0], 'A1']] : []])
      }
    })

    const FIX = 'The pump runs again, with a new seal.', CHAIN = [[OLD, 'A1'], [NEW, 'A2', 'replaces A1'], [FIX, 'A3', 'replaces A2']]
    it('an answer corrected twice, a turn each: only the newest is his to read, and with it gone the one before asks again', async () => {
      const c = await card()
      await turn(c, OLD, 'state="answered" continues="#1"', 15)
      expect(await toRead(c)).toEqual([OLD])
      await turn(c, NEW, 'state="answered" replaces="#1"', 10)
      expect(await toRead(c)).toEqual([NEW])
      await turn(c, FIX, 'state="answered" replaces="#1"', 5)
      expect(await kept(c)).toEqual([CHAIN, [], []])
      expect(await toRead(c)).toEqual([FIX])
      const t = (await store.readThreads(c.holder)).threads.find((x) => x.id === c.id)!
      const without = { ...t, messages: t.messages.map((m) => ({ ...m, replies: (m as unknown as { replies?: Reply[] }).replies?.filter((r) => r.text !== FIX) })) }, says = status5Of(without as never, Date.now()).messages as Record<string, string>
      expect((without.messages[0]!.replies as unknown as Array<Reply & { id: string }>).map((r) => says[r.id])).toEqual(['acknowledged', 'read'])
    })

    it('an old answer that stands only in his message\'s slot is kept as a reply and replaced', async () => {
      const c = await card()
      await turn(c, OLD, 'state="done" continues="#1"', 15)
      // As a release from before replies were stored left it.
      await asOldRelease(c, 1)
      expect(await kept(c)).toEqual([[], [], []])
      expect(told(await turn(c, NEW, 'state="done" replaces="#1"', 1))).toEqual([])
      expect(await kept(c)).toEqual([[[OLD, 'A1'], [NEW, 'A2', 'replaces A1']], [], []])
      // He is asked to read what he would be after any correction.
      const usual = await card()
      await turn(usual, OLD, 'state="done" continues="#1"', 15)
      await turn(usual, NEW, 'state="done" replaces="#1"', 1)
      expect(await kept(usual)).toEqual(await kept(c))
      expect(await toRead(c)).toEqual(await toRead(usual))
      expect(await toRead(c)).toContain(NEW)
    })
  })

  /** The card's first `slots` messages with one answer in their slots and no reply, written past the store's own rules. */
  async function asOldRelease(c: Card, slots: number): Promise<void> {
    const file = JSON.parse(JSON.stringify(await store.readThreads(c.holder))) as { threads: Array<{ id: string; messages: Array<Record<string, unknown>> }> }
    const answer = { text: OLD, at: ago(15) }
    for (const [i, m] of file.threads.find((t) => t.id === c.id)!.messages.entries()) { delete m.replies; delete m.answerFiled; delete m.answer; if (i < slots) m.answer = answer }
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    closeThreadsDb(); _resetThreadsBackendForTesting(db)
    if (db) await fsp.rm(path.join(WALNUT_HOME, 'org'), { recursive: true, force: true })
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${c.holder}.json`), JSON.stringify(file))
    _forgetNumberMarks(); _forgetThreadHoldersForTesting()
  }
})
