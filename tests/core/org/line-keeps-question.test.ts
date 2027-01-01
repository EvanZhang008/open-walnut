/**
 * A card waits on the user with a question he has not answered. A later turn ends with a line for that card that says where the work
 * stands and has no words of its own: it takes the question off in no state, with threads_request_response on or off. Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-keeps-question'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf, standingAsk } from '../../../src/core/org/thread-requests.js'
import { eachMessageRead } from '../../../src/core/org/reads-nothing.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const SID = '5e55104a-0000-4000-8000-0000000a5c07', NOW = Date.parse('2026-12-28T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ASK = 'Which way does the gate swing?', PICKS = ['Inward', 'Outward']
let node = '', n = 0
const read = async (id: string) => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const ends = (reply: string, prev: number, min: number) => {
  vi.setSystemTime(NOW - min * 60_000)
  return applyReplyCards({ task: { id: node, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(min), prevEndedAt: ago(prev), turn: { after: ago(prev), upTo: ago(min) } as never })
}
const op = (id: string, min: number, patch: object) => { vi.setSystemTime(NOW - min * 60_000); return store.patchThread(node, id, patch as never, `task:${node}`, { sid: SID } as never, { author: true }) }
const asks = (id: string) => op(id, 40, { state: 'needs', ask: ASK, reply: 'Both ways fit the post.', options: PICKS.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'It is a matter of taste.' })

afterAll(async () => {
  vi.useRealTimers(); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['on', true], ['off', false]] as const)('threads_request_response %s', (_name, on) => {
  let id = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    node = `node-line-keeps-${++n}`
    closeThreadsDb(); resetHeldCards(); resetToldRefusals(); _forgetNumberMarks(); _resetThreadsBackendForTesting(true)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_request_response: on } } as never); await refreshPromptInputs()
    expect(eachMessageRead()).toBe(on)
    vi.setSystemTime(NOW - 60 * 60_000)
    id = (await store.fileThreadMessage(node, { text: 'How is the garden gate?', via: 'chat', at: ago(60) })).thread.id
    await ends(`The gate hangs on one post.\n\n<walnut-card thread="${id}" state="answered" latest="One post"/>`, 70, 50)
  })

  it.each([['done'], ['answered'], ['working'], ['waiting'], ['wip']])('a line with state="%s" and no words leaves it waiting, with its choices, and writes its latest', async (state) => {
    await asks(id)
    for (const [i, min] of [30, 20].entries()) {
      await ends(`<walnut-card thread="${id}" state="${state}" latest="The hinge is oiled ${i}"/>`, min + 9, min)
      const t = await read(id)
      expect([t.closed, waitingOnCard(t).map((w) => [w.ask, w.labels])], `after line ${i + 1}`).toEqual([undefined, [[ASK, PICKS]]])
      expect(t.latest).toBe(`The hinge is oiled ${i}`)
    }
  })

  it.each([['done'], ['answered']])('he wrote about something else on the card since: a line with state="%s" and no words still leaves it waiting', async (state) => {
    await asks(id)
    vi.setSystemTime(NOW - 35 * 60_000)
    await store.fileThreadMessage(node, { text: 'And the hinge?', via: 'chat', at: ago(35), threadId: id } as never)
    const waits = async () => { const t = await read(id); return requestsOf(t as never).flatMap((v) => standingAsk(v.replies, t as never) ?? []).map((r) => r.ask) }
    expect(await waits(), 'it waits on').toEqual([ASK])
    await ends(`<walnut-card thread="${id}" state="${state}" latest="The hinge is oiled"/>`, 39, 30)
    expect(await waits()).toEqual([ASK])
  })

  it('the same line once he has answered takes nothing back and asks nothing', async () => {
    await asks(id)
    vi.setSystemTime(NOW - 35 * 60_000)
    await store.fileThreadMessage(node, { text: 'Inward', via: 'follow-up', at: ago(35), threadId: id, press: { ask: (await read(id)).askId!, pick: 'Inward' } } as never)
    await ends(`<walnut-card thread="${id}" state="done" latest="It swings inward"/>`, 39, 30)
    expect(waitingOnCard(await read(id))).toEqual([])
  })
})
