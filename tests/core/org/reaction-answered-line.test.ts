/**
 * His "Yes", or his press on a choice, is a word on the decision before it: it has no request number of its own, so no
 * reply is stored under it (src/core/org/thread-requests-edit.ts HeadRef.set). 2026-12-26: the answer of the turn that
 * read it was filed by its card line, and the turn's end then put it under that "Yes": the write threw half way, and the
 * session was told its lines may be missing. Every kind of line after every such word, on both stores. Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reaction-answered-line'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { Edit } from '../../../src/core/org/thread-requests-edit.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000a5c06', NOW = Date.parse('2026-12-26T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ANSWER = 'Done as you said, the clay is broken up.'
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!

afterAll(async () => {
  vi.useRealTimers()
  setThreadsRequests(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-reaction-${++n}`
    closeThreadsDb(); resetHeldCards()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
    setThreadsRequests(true); setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
    vi.setSystemTime(NOW - 60 * 60_000)
    id = (await store.fileThreadMessage(NODE, { text: 'How is the pear bed?', via: 'chat', at: ago(60) })).thread.id
    vi.setSystemTime(NOW - 5 * 60_000)
    await store.patchThread(NODE, id, { state: 'needs', ask: 'Shall I break up the clay?', reply: 'The clay holds water.', options: [{ label: 'Yes' }, { label: 'No' }], user_kind: 'user_own', user_kind_why: 'He asked to decide.' } as never, `task:${NODE}`, { sid: SID } as never)
    vi.setSystemTime(NOW - 4 * 60_000)
  })

  describe.each(['Yes', 'yes', 'No', 'ok'])('he says %s', (his) => {
    it.each([
      ['done', 'state="done" latest="Dug"'],
      ['wip with news', 'state="wip" needs="you" latest="Dug"'],
      ['the next decision', 'needs="you" options="Sow now; In spring" kind="user_own" why="He asked to choose the day himself." latest="When to sow?"'],
    ])('the turn that answers it with a line of %s is written whole, its words once', async (_name, line) => {
      await store.fileThreadMessage(NODE, { text: his, via: 'chat', at: ago(4), threadId: id })
      vi.setSystemTime(NOW - 60_000)
      const r = await applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply: `${ANSWER}\n\n<walnut-card thread="${id}" ${line}/>`, replies: [`${ANSWER}\n\n<walnut-card thread="${id}" ${line}/>`], endedAt: ago(1), prevEndedAt: ago(4.5), turn: { after: ago(4.5), upTo: ago(1) } as never })
      expect(r.refused).toEqual([])
      const t = await read(id)
      expect(requestsOf(t).flatMap((q) => q.replies).filter((x) => x.text === ANSWER)).toHaveLength(1)
      expect(t.messages.at(-1)!.answer?.text).toBe(ANSWER)
    })
  })
})

it('a reply named for a message the request does not hold stays where it stands, and a new one goes to its last message', () => {
  const at = ago(9), reply = (name: string) => ({ name, at, filedAt: at, kind: 'answer', from: 'answer', text: `Bed ${name} is dug.`, placed: true })
  const e = new Edit({ id: 'th-00000000000a', title: 'Bed', state: 'answered', createdAt: at, updatedAt: at, messages: [
    { id: 'tm-1', at, text: 'How is it?', via: 'chat', req: 1, round: 'A', replies: [reply('A1')] },
    { id: 'tm-2', at, text: 'And now?', via: 'chat', req: 1, round: 'A' },
    { id: 'tm-3', at, text: 'Yes', via: 'chat', reactsTo: { req: 1 } },
  ] } as never)
  const head = e.head(e.keys()[0]!)!
  head.set({ replies: [...head.replies(), reply('A2') as never] }, new Map([['A1', 2], ['A2', 2]]))
  expect(e.msgs.map((m) => (m.replies ?? []).map((r) => r.name))).toEqual([['A1'], ['A2'], []])
})
