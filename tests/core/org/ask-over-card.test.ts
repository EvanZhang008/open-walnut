/**
 * How a question to him ended is said on its card, in `closed.why` (src/core/org/ask-threads.ts closeEndedAskThreads), or as
 * a message of the card that only showed it (thread-requests-write.ts fileAskOver); a letter's and a Board choice's card says
 * it in the same field (held-thread-model.ts). On both stores, with the switches of daily use. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-over-card'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { ASK_OVER } from '../../../src/core/ask-decision.js'
import { letterOutcome } from '../../../src/core/human-inbox/letter-threads.js'
import { settleLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { askScopeOf, setAskThreadsSwitch } from '../../../src/core/org/ask-threads.js'
import { takenOff } from '../../../src/core/org/ask-taken-report.js'
import { endAskOnCompletion } from '../../../src/core/org/thread-report-ask.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, placeTaskAsk, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import type { StatusReport } from '../../../src/core/user-status.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-c', BY = `task:${N}` as const, T = 'th-00000000000d', ASK = 'Peat or bark for the beds?', ID = 'ask-garden01'
const T0 = Date.now() - 3_600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), task = { id: N, threads_on: true } as Raw
const asked = { id: ID, ask: ASK, options: [{ id: 'o1', label: 'Peat' }, { id: 'o2', label: 'Bark' }] } as never
const report = (over?: { why: string; by?: string }): StatusReport => ({ state: 'working', at: at(30), last_ask: { id: ID, ask: ASK, at: at(5), ...(over ? { over: { ...over, at: at(30) } } : {}) } }) as StatusReport
const scope = (over?: { why: string; by?: string }) => askScopeOf(task as never, report(over))!
/** A card about something else that is his newest, so a question of the task goes on it. */
const beds = (): Raw => ({ id: T, title: 'Beds', titled: true, state: 'working', by: BY, tno: 1, nextN: 9, createdAt: at(0), updatedAt: at(2), messages: [{ id: 'tm-000000000001', at: at(1), text: 'Dig the beds.', via: 'chat', req: 1, round: 'A', n: 1 }] })

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, ask_threads: true } } as never); await refreshPromptInputs(); setAskThreadsSwitch(true)
  })
  const put = async (...threads: Raw[]) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }
  const all = async () => (await readThreads(N)).threads as unknown as Raw[]

  it('one left beside the next question keeps its card until the write that puts it there: a look in between ends nothing', async () => {
    await put(beds())
    await placeTaskAsk(N, asked, scope())
    const was: StatusReport = { state: 'needs', ask: ASK, ask_id: ID, at: at(5) }, next: StatusReport = { state: 'needs', ask: 'Who waters them?', ask_id: 'ask-garden02', at: at(30) }
    const between = askScopeOf(task as never, takenOff(next, was, '', at(30)))!
    expect([between.over, between.kept]).toEqual([undefined, [ID]])
    await placeTaskAsk(N, { id: next.ask_id!, ask: next.ask!, reported: next.at } as never, between)
    const on = (await all()).find((t) => t.id === T)!
    expect([on.reportAsk?.id, JSON.stringify(on).includes(ASK_OVER.beside)]).toEqual([ID, false])
    // On a card by now, it is asked there.
    expect(askScopeOf(task as never, takenOff(next, was, T, at(30)))!.over).toMatchObject({ id: ID, card: T, why: ASK_OVER.elsewhere })
  })

  it.each([
    ['the task said why', { why: 'Bark came.', by: BY }, { by: BY, why: 'Bark came.' }],
    ['he wrote in the chat', { why: ASK_OVER.chat }, { by: 'agent', why: ASK_OVER.chat }],
    ['a report from before this rule', undefined, { by: 'agent', why: ASK_OVER.unasked }],
  ])('the card opened for the question closes saying how it ended: %s', async (_what, over, closed) => {
    await put()
    await placeTaskAsk(N, asked, scope())
    const [card] = await all()
    expect([card!.reportAsk.id, card!.closed]).toEqual([ID, undefined])
    await placeTaskAsk(N, null, scope(over))
    expect((await all())[0]!.closed).toMatchObject({ how: 'dropped', told: true, ...closed })
    // Asked again, it is before him again.
    await placeTaskAsk(N, asked, scope())
    expect(await all()).toMatchObject([{ id: card!.id, reportAsk: { id: ID } }])
    expect((await all())[0]!.closed).toBeUndefined()
  })

  it('another question in its place, or a completed task, says so', async () => {
    await put()
    await placeTaskAsk(N, asked, scope())
    await placeTaskAsk(N, { id: 'ask-garden02', ask: 'Which fence do you want painted green?' } as never, scope())
    const [one, two] = await all()
    expect([one!.closed.why, two!.closed]).toEqual([ASK_OVER.replaced, undefined])
    expect(await endAskOnCompletion({ ...task, status_report: { state: 'needs', ask: 'Which fence do you want painted green?', ask_id: 'ask-garden02', at: at(20) } } as never)).toBe(true)
    expect((await all())[1]!.closed).toMatchObject({ by: 'agent', why: 'Its task was completed.' })
  })

  it('a card that only showed it says why in a message he need not press, once', async () => {
    await put(beds())
    await placeTaskAsk(N, asked, scope())
    expect((await all())[0]!.reportAsk.id).toBe(ID)
    await placeTaskAsk(N, null, scope({ why: 'Bark came.', by: BY }))
    await patchThread(N, T, { title: 'The beds' }, BY)
    const [card] = await all(), said = card!.messages.flatMap((m: Raw) => m.replies ?? [])
    expect([card!.closed, card!.reportAsk]).toEqual([undefined, undefined])
    expect(said).toMatchObject([{ text: `${ASK}\n\nNo longer asked: Bark came.`, by: BY, acted: { how: 'done' } }])
    expect(Object.values(status5Of(card as never, Date.now()).messages)).not.toContain('read')
  })

  it.each([['answered there', ASK_OVER.card], ['asked on another card', ASK_OVER.elsewhere]])('%s: that card gets no such message', async (_what, why) => {
    await put(beds())
    await placeTaskAsk(N, asked, scope())
    await placeTaskAsk(N, null, scope({ why }))
    expect((await all())[0]!.messages.flatMap((m: Raw) => m.replies ?? [])).toEqual([])
  })
})

it('a letter\'s card says how the letter ended in the same field', () => {
  const card = (): Raw => ({ version: 1, taskId: N, threads: [{ id: T, title: 'Peat or bark?', state: 'needs', by: 'agent', createdAt: at(0), updatedAt: at(0), needsAt: at(0), messages: [], letter: { id: 'lt-1', task: N, options: [] } }] })
  const ends = (l: Raw) => (settleLetterThread(card() as never, T, letterOutcome({ thread: [], ...l } as never, 'withdrawn')!, at(9))!.file.threads[0] as unknown as Raw).closed
  expect(ends({ answered: { actionId: 'withdrawn', label: 'Withdrawn', at: 1, freeText: 'Bark came.' } })).toMatchObject({ how: 'dropped', by: 'agent', why: 'Withdrawn by the task that asked: Bark came.' })
  expect(ends({ settled: { reason: 'Its task was completed.', at: 1 } })).toMatchObject({ how: 'dropped', why: 'Settled: Its task was completed.' })
  expect(ends({ answered: { actionId: 'o2', label: 'Bark', at: 1 } })).toMatchObject({ how: 'acked', by: 'human', why: 'You answered: Bark' })
})
