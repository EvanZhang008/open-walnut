/**
 * The page and the server read the same messages by one press of his. He answered a decision in his own words, which have no
 * request number of their own; the agent's reply stands in the answer slot of those words and is filed under the request. The older
 * card names a press on it by his message, the newer one by the reply. The page says at the press whether the whole card is dealt with
 * (web/src/components/org/thread-pressed.ts leftOnPress); where the server then says otherwise the card leaves under him with no Undo,
 * or stands grey over something unread (2026-12-30). Each row is made and pressed through the store, on both backends. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-press-by-his-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { status5Of, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { leftOnPress } from '../../../web/src/components/org/thread-pressed.js'

type Raw = Record<string, any>
const N = 'my0garden02-lead', SID = '5e55104a-0000-4000-8000-0000000ca5e3', ID = 'th-0d0000000031', ASKED = 'tm-0d0000000031'
const OAK = 'Oak is ordered.', NEWS = 'The boards came in today.'
const dir = path.join(WALNUT_HOME, 'org', 'threads'), file = path.join(dir, `${N}.json`)
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** What the agent wrote after his words, and before the reply that stands in their slot. */
const BEFORE: Record<string, (node: (p: Raw) => Promise<unknown>) => Promise<unknown>> = {
  'the reply alone': async () => {},
  'news before it': (node) => node({ state: 'working', reply: NEWS, reply_kind: 'update' }),
  'news before it, and the reply filed first by the line of its turn': async (node) => { await node({ state: 'working', reply: NEWS, reply_kind: 'update' }); await later(); await node({ state: 'answered', reply: OAK }) },
}
const later = async () => { const was = Date.now(); await vi.waitUntil(() => Date.now() > was + 2, { interval: 1 }) }

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const thread = async (): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === ID) as Raw
  const node = (patch: Raw) => patchThread(N, ID, patch as never, SID, { sid: SID, host: '__local__' } as never, { author: true } as never)
  /** Edits the stored row by hand, as an older writer left it. */
  const stored = async (edit: (t: Raw) => void) => {
    const t = JSON.parse(JSON.stringify(await thread())) as Raw
    edit(t)
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(dir, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: N, threads: [t] }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: N, threads: [{ id: ID, title: 'Raised bed', titled: true, state: 'working', by: SID, tno: 1, createdAt: ago(90), updatedAt: ago(80),
      messages: [{ id: ASKED, at: ago(90), text: 'Which wood for the bed?', via: 'chat', req: 1, round: 'A' }] }] }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  })

  describe.each(Object.keys(BEFORE))('%s', (before) => {
    it.each(['his message', 'the reply'] as const)('a press named by %s leaves on the page what it leaves on the server', async (by) => {
      await node({ state: 'needs', ask: 'Larch or oak?', reply: 'Both are dry.', options: ['Larch', 'Oak'], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
      const ask = (await thread()).messages[0].replies.find((r: Raw) => r.kind === 'ask')
      await later()
      await fileThreadMessage(N, { text: 'The one that lasts, please', at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: SID, re: ASKED, reReplies: [ask.name] } as never)
      await later(); await BEFORE[before]!(node); await later()
      await stored((t) => { t.state = 'answered'; t.messages.at(-1).answer = { text: OAK, at: new Date().toISOString(), part: true } })
      await later(); await node({ latest: 'Oak it is' })

      const t = await thread(), his = t.messages.at(-1), said = t.messages[0].replies.find((r: Raw) => r.text === OAK)
      expect([his.req, his.answerFiled], 'his words have no number, and their slot is filed').toEqual([undefined, answerMark(his.answer)])
      const press = by === 'his message' ? { id: his.id, at: his.answer.at } : { id: `#1 ${said.name}`, at: said.at }
      const page = leftOnPress(t as never, [press])

      await patchThread(N, ID, { ack_answers: [press] } as never, 'human')
      const now = await thread(), head = status5Of(now as never, Date.now()).thread
      expect(now.messages[0].replies.find((r: Raw) => r.text === OAK).acted?.how, 'the server took the press').toBe('ack')
      expect(page, 'the page said it at the press').toEqual({ status: head, his: head === 'read' || head === 'decide' })
      // One message, one box he reads it in: the box of his words names it too, and is none it waits in.
      expect(statusItemsOf(t as never).find((x) => x.key === said.id)).toMatchObject({ boxes: [ASKED, his.id], elsewhere: [his.id] })
    })
  })
})
