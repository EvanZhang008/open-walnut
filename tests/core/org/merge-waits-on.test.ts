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
import { noteLeft } from '../../../src/core/org/thread-merge-left.js'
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
/** Takes the merge into `into` back, as his Undo does. */
async function undo(into: string): Promise<void> {
  const f = (await file()).threads, c = (await undoableOf(f as never, f as never, Date.now())).get(into)?.find((x: { kind: string }) => /merge/.test(x.kind)) as { kind: string; at: string; thread?: string }
  await undoThreadChange(writer, into, { kind: c.kind, at: c.at, ...(c.thread ? { thread: c.thread } : {}) } as never, 'human' as never)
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
    await undo(into)
    expect([await now(c.waits), await now(c.done)]).toEqual(was)
  })

  it.each([['its wip line above the question', true], ['its wip line below the question', false]])('a card with two results, newer than his question, into the one he waits on, %s: his question still waits', async (_what, before) => {
    const waits = await asks('How is the birch?')
    await turn(`The birch is fine.\n\n${line(waits, 'done')}`)
    if (before) await turn(line(waits, 'wip'))
    await asks('How old is the birch?', waits)
    if (!before) await turn(line(waits, 'wip'))
    const other = await asks('How is the ash?')
    await turn(`The ash is fine.\n\n${line(other, 'done')}`)
    await turn(`The ash was cut.\n\n${line(other, 'done')}`)
    expect(await now(waits)).toEqual({ stored: 'working', waits: 1 })
    const was = (await file()).threads.find((x) => x.id === waits)!.messages
    await store.mergeThread(writer, other, waits, `task:${writer}` as never, {} as never)
    expect(await now(waits)).toEqual({ stored: 'working', waits: 1 })
    await undo(waits)
    const back = (await file()).threads.find((x) => x.id === waits)!.messages
    expect([back.map((m) => m.text), await now(waits)]).toEqual([was.map((m) => m.text), { stored: 'working', waits: 1 }])
    // Merged once more after the Undo, and with a third card: what was written before is still no answer to it.
    const third = await asks('How is the cedar?')
    await turn(`The cedar is fine.\n\n${line(third, 'done')}`)
    await store.mergeThread(writer, third, waits, `task:${writer}` as never, {} as never)
    await undo(waits)
    for (const id of [third, other]) await store.mergeThread(writer, id, waits, `task:${writer}` as never, {} as never)
    expect(await now(waits)).toEqual({ stored: 'working', waits: 1 })
    await turn(`The birch is nine years old.\n\n${line(waits, 'done')}`)
    expect((await now(waits)).waits).toBe(0)
  })

  /** The merge with its line on what is left open, and that line as it is stored. */
  const says = async (from: string, into: string): Promise<{ notes: Array<{ kind: string; noAnswer?: true }> }> => {
    const moving = (await file()).threads.find((x) => x.id === from)!
    await store.mergeThread(writer, from, into, `task:${writer}` as never, { sameDecision: true } as never)
    expect((await noteLeft({ node: writer, into, from: moving, left: 'How old the birch is waits on an answer.', by: `task:${writer}` })).unsaid).toBeUndefined()
    const held = (await file()).threads.find((x) => x.id === into)!
    return { notes: [held.opener, ...held.messages].flatMap((m) => ((m as { replies?: Array<{ text: string; kind: string; noAnswer?: true }> })?.replies ?? []).filter((r) => r.text.startsWith('How old the birch is waits')).map(({ kind, noAnswer }) => ({ kind, ...(noAnswer ? { noAnswer } : {}) }))) }
  }

  it.each([['the card he waits on into the done one', 'waits'], ['the done one into the card he waits on', 'done']] as const)('a line on what is left open answers none of his messages: %s', async (_what, from) => {
    const c = await two(), into = from === 'done' ? c.waits : c.done, was = [await now(c.waits), await now(c.done)]
    expect((await says(c[from], into)).notes).toEqual([{ kind: 'update', noAnswer: true }])
    expect((await now(into)).waits).toBe(1)
    await undo(into)
    expect([await now(c.waits), await now(c.done)]).toEqual(was)
  })

  it.each([['the decision on the other card', false], ['the decision on the card of his question', true]] as const)('nor does it beside a decision that waits, %s: his question waits on once he has picked', async (_what, together) => {
    const c = await two(), into = together ? c.waits : c.done, from = together ? c.done : c.waits
    const ask = `<walnut-card thread="${into}" needs="you" ask="Cut it again?" options="Yes; No" kind="user_own" why="it is his tree" latest="Looked at"/>`
    await turn(ask)
    if (together) await asks('And how tall is the birch?', into)
    const was = [await now(from), await now(into)]
    expect(was).toEqual(together ? [{ stored: 'answered', waits: 0 }, { stored: 'needs', waits: 1 }] : [{ stored: 'working', waits: 1 }, { stored: 'needs', waits: 0 }])
    expect((await says(from, into)).notes).toEqual([{ kind: 'update', noAnswer: true }])
    expect(await now(into)).toEqual({ stored: 'needs', waits: 1 })
    const held = (await file()).threads.find((x) => x.id === into)!
    const his = held.messages.find((m) => m.text === (together ? 'And how tall is the birch?' : 'How old is the birch?'))!.id
    await store.fileThreadMessage(writer, { text: 'Yes', via: 'follow-up', at: new Date().toISOString(), threadId: into, press: { ask: held.askId, pick: 'Yes', drewTo: new Date().toISOString() } } as never)
    const after = (await file()).threads.find((x) => x.id === into)!
    expect([after.state, status5Of(after as never, Date.now()).unanswered]).toEqual(['working', expect.arrayContaining([his])])
  })
})
