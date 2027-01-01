/**
 * Two cards made one, a question of his on one of them with no answer: the card never reads done, whichever went into which
 * (threads-model.ts mergeThreads). A merge has no direction for him. On both stores, and back with its Undo. Made-up garden cards.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-waits-on'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { undoableOf, undoThreadChange } from '../../../src/core/org/thread-change-undo.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

let n = 0, writer = '', clock = 0, lastEnd = ''
const START = Date.now() - 5 * 3600_000
const tick = (): string => new Date(START + ++clock * 60_000).toISOString()

afterAll(async () => {
  await updateConfig({ experimental: {} } as never); setRequestResponse(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
const file = async () => store.readThreads(writer)
const now = async (id: string) => {
  const t = (await file()).threads.find((x) => x.id === id)!, s = status5Of(t as never, Date.now())
  return { stored: t.state, waits: (s.unanswered ?? []).length }
}
const asks = async (text: string, threadId?: string) => (await store.fileThreadMessage(writer, { text, via: 'chat', at: tick(), ...(threadId ? { threadId } : {}) } as never)).thread.id
async function turn(reply: string): Promise<void> {
  const endedAt = tick()
  await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
  lastEnd = endedAt
}
const line = (id: string, state: string) => `<walnut-card thread="${id}" state="${state}" latest="Looked at"/>`

describe.each([['the files', false], ['the database', true]])('on %s', (_name, db) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db); _forgetNumberMarks(); resetHeldCards()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
    writer = `writer-${++n}`; clock = 0; lastEnd = tick()
  })

  /** `waits`: at work, a question of his with no answer. `done`: done by a line newer than that question. */
  async function two(): Promise<{ waits: string; done: string }> {
    const done = await asks('How is the ash?')
    await turn(`The ash is fine.\n\n${line(done, 'done')}`)
    const waits = await asks('How is the birch?')
    await turn(`The birch is fine.\n\n${line(waits, 'done')}`)
    await turn(line(waits, 'wip'))
    await asks('How old is the birch?', waits)
    await turn(`The ash was cut.\n\n${line(done, 'done')}`)
    return { waits, done }
  }

  it.each([['the done one into the one he waits on', 'done'], ['the one he waits on into the done one', 'waits']] as const)('%s: at work, his question still waits; its Undo gives both back as they were', async (_what, from) => {
    const c = await two(), into = from === 'done' ? c.waits : c.done, was = [await now(c.waits), await now(c.done)]
    expect(was).toEqual([{ stored: 'working', waits: 1 }, { stored: 'answered', waits: 0 }])
    await store.mergeThread(writer, c[from], into, `task:${writer}` as never, {} as never)
    expect(await now(into)).toEqual({ stored: 'working', waits: 1 })
    const f = (await file()).threads, undo = (await undoableOf(f as never, f as never, Date.now())).get(into)?.find((x: { kind: string }) => /merge/.test(x.kind)) as { kind: string; at: string; thread?: string }
    await undoThreadChange(writer, into, { kind: undo.kind, at: undo.at, ...(undo.thread ? { thread: undo.thread } : {}) } as never, 'human' as never)
    expect([await now(c.waits), await now(c.done)]).toEqual(was)
  })
})
