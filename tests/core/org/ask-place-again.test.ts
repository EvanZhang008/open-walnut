/**
 * A task asks the same question again, under the same id and with no pause, after he answered it: its place on the thread
 * is made anew (src/core/org/thread-report-ask.ts answeredPlace), so his next answer is kept with the question as it is
 * asked now; and a question he answered stays over while its report has not asked it again (overByHisAct). Through keepAskOnThread and the store, on both backends, with the switches of daily use. Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-place-again'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { answerSaid } from '../../../src/core/org/answer-said.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { DECISION_ACK_TEXT } from '../../../src/core/org/decision-ack.js'
import { pickNow } from '../../../src/core/org/thread-repick.js'
import { askScopeOf } from '../../../src/core/org/ask-threads.js'
import { keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { askThreadsPlaced, fileThreadMessage, noteWordsTakenBack, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const ASK = 'Oak or ash for the gate?', ID = 'ask-garden1', T0 = Date.parse('2026-12-24T09:00:00.000Z')
const NEITHER = 'Neither, leave the old gate in.'
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
let n = 0

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  let id = '', T = ''
  const now = (min: number) => vi.setSystemTime(T0 + min * 60_000)
  const task = (state: 'needs' | 'working', labels: readonly string[], reported: number): Any => {
    const options = labels.map((label) => ({ label }))
    return {
      id, phase: state === 'needs' ? 'AGENT_COMPLETE' : 'IN_PROGRESS', status: 'in_progress', threads_on: true,
      status_report: { at: at(reported), session_id: 's-1', state: 'needs', ask: ASK, ask_id: ID, ask_options: options, options, text: 'The gate.' },
      user_status: state === 'needs'
        ? { state, source: 'session', at: at(reported), ask: ASK, decision: { id: ID, key: ID }, actions: [{ id: ID, kind: 'ask', summary: ASK, options: labels.map((label, i) => ({ id: `o${i}`, label })) }] }
        : { state, source: 'session', at: at(reported), actions: [] },
    }
  }
  const thread = async (): Promise<Any> => (await readThreads(id)).threads.find((t) => t.id === T)
  const place = async () => { const p = (await thread()).reportAsk; return [p.at, p.options] }
  const says = (text: string, min: number) => { now(min); return fileThreadMessage(id, { text, via: 'follow-up', threadId: T, at: at(min), key: `k${n}-${min}`, answers: { ask_id: ID } } as Any) }
  /** The cards that ask him, as the page is served them. */
  const served = async (t: Any): Promise<string[]> => withHeldAsk(t, (await readThreads(id)).threads).filter((c) => c.heldAsk || c.state === 'needs').map((c) => c.id)
  const kept = async () => (await thread()).messages.flatMap((m: Any) => m.replies ?? []).filter((r: Any) => r.kind === 'ask').map((r: Any) => [r.options, r.acted?.pick?.label ?? r.acted?.how])

  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
  /** Asked [Oak, Ash], he picks Oak, the task works on. */
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); id = `garden0${++n}-aaaa`
    now(0); T = (await fileThreadMessage(id, { text: 'How is the gate?', via: 'chat', at: at(0) } as Any)).thread.id
    now(1); await patchThread(id, T, { state: 'working', reply: 'Nearly done.' } as Any, `task:${id}` as Any)
    now(3); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 2))
    await says('Oak', 5)
    now(6); await keepAskOnThread(task('working', ['Oak', 'Ash'], 2))
  })
  afterEach(() => { vi.useRealTimers() })

  it.each([
    ['the same choices, answered in words of his own', ['Oak', 'Ash'], NEITHER, true, undefined, [[['Oak', 'Ash'], 'reply']]],
    ['the same choices, answered in words of his own', ['Oak', 'Ash'], NEITHER, false, undefined, [[['Oak', 'Ash'], 'reply']]],
    ['other choices, one of them picked', ['Oak', 'Elm'], 'Elm', true, 'Elm', [[['Oak', 'Ash'], 'Oak'], [['Oak', 'Elm'], 'Elm']]],
    ['other choices, one of them picked', ['Oak', 'Elm'], 'Elm', false, 'Elm', [[['Oak', 'Ash'], 'Oak'], [['Oak', 'Elm'], 'Elm']]],
  ] as const)('%s (%j, %s; the agent wrote in between: %s)', async (_what, options, words, wrote, stands, record) => {
    expect([await place(), pickNow(await thread(), ID)?.label]).toEqual([[at(3), ['Oak', 'Ash']], 'Oak'])
    now(8); if (wrote) await patchThread(id, T, { state: 'working', reply: 'I looked again.' } as Any, `task:${id}` as Any)
    now(11); expect(await keepAskOnThread(task('needs', options, 10))).toBe(true)
    expect(await place()).toEqual([at(11), options])
    // Once: the same report read again makes nothing anew.
    now(12); expect(await keepAskOnThread(task('needs', options, 10))).toBe(false)
    await says(words, 14)
    expect([pickNow(await thread(), ID)?.label, await kept()]).toEqual([stands, record])
  })

  it('the report he answered, read again later, keeps the place as it was', async () => {
    now(9); expect(await keepAskOnThread(task('needs', ['Oak', 'Ash'], 2))).toBe(false)
    expect(await place()).toEqual([at(3), ['Oak', 'Ash']])
  })

  /** A status check that falls between his answer and the agent's own reply reads the act on the question: found over there, it stays over once the reply is written. */
  it.each([
    ['an option he picked', () => says('Oak', 25), []],
    ['his Acknowledge of it', () => says(DECISION_ACK_TEXT, 25), []],
    ['words of his the agent said answer it', async () => {
      now(25); await fileThreadMessage(id, { text: 'The one that lasts longer', via: 'chat', at: at(25), key: `k${n}-25` } as Any)
      now(26); expect(await answerSaid(id, T, 'The one that lasts longer', { writer: id })).toBeNull()
    }, []],
    ['a question back, written on the card', () => says('Which of them lasts longer?', 25), []],
    // No act on the question: it never left the card.
    ['words in the chat that nobody said answer it', () => { now(25); return fileThreadMessage(id, { text: 'Which of them lasts longer?', via: 'chat', at: at(25), key: `k${n}-25` } as Any) }, ['report']],
  ] as const)('checked before the agent writes, then after: %s', async (_what, answer, waits) => {
    id = `garden1${n}-aaaa`
    now(20); T = (await fileThreadMessage(id, { text: 'How is the gate?', via: 'chat', at: at(20) } as Any)).thread.id
    now(21); await patchThread(id, T, { state: 'working', reply: 'Nearly done.' } as Any, `task:${id}` as Any)
    now(23); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 22))
    expect(waitingOnCard(await thread()).map((w) => w.kind)).toEqual(['report'])
    await answer()
    now(27); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 22))
    expect(waitingOnCard(await thread()).map((w) => w.kind)).toEqual(waits)
    now(28); await patchThread(id, T, { state: 'working', reply: 'I have written that down.' } as Any, `task:${id}` as Any)
    now(29); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 22))
    expect(waitingOnCard(await thread()).map((w) => w.kind)).toEqual(waits)
    // The end of the turn that asked it keeps the report the task wrote, with a time of its own: nothing is asked anew.
    const own = task('needs', ['Oak', 'Ash'], 30); own.status_report.own_write_at = at(22)
    now(30); await keepAskOnThread(own)
    expect(waitingOnCard(await thread()).map((w) => w.kind)).toEqual(waits)
    // The card as he is served it reads the status, whose time is the turn's end by then.
    expect(await served(own)).toEqual(waits.length ? [T] : [])
    // A later report that asks it again is a new asking, whatever ended the one before.
    now(32); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 31))
    expect(waitingOnCard(await thread()).map((w) => w.kind)).toEqual(['report'])
    expect(await served(task('needs', ['Oak', 'Ash'], 31))).toEqual([T])
  })

  it.each([['an older question', 'ask-garden0'], ['the same question', ID]])('his answer leaves the place on its card alone: one of %s on another card goes', async (_what, other) => {
    id = `garden1${n}-aaaa`
    now(20); T = (await fileThreadMessage(id, { text: 'How is the gate?', via: 'chat', at: at(20) } as Any)).thread.id
    now(21); await patchThread(id, T, { state: 'working', reply: 'Nearly done.' } as Any, `task:${id}` as Any)
    now(23); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 22))
    await says('Oak', 25)
    const file = await readThreads(id), its = file.threads.find((t) => t.id === T)!
    const second = { ...its, id: 'th-00000000be02', title: 'The fence', messages: [], reportAsk: { ...its.reportAsk!, id: other } } as Any
    const own = task('needs', ['Oak', 'Ash'], 30); own.status_report.own_write_at = at(22)
    const made = askThreadsPlaced(id, { ...file, threads: [second, its] } as Any, { id: ID, ask: ASK, reported: at(22) } as Any, at(30), undefined, askScopeOf(own, own.status_report))
    expect(made.threads.filter((t) => t.reportAsk).map((t) => [t.id, t.reportAsk!.id])).toEqual([[T, ID]])
    expect(withHeldAsk(own, made.threads).filter((t) => t.heldAsk || t.state === 'needs')).toEqual([])
  })

  it.each(['Oak', 'Which of them lasts longer?'])('an answer he took back before the agent had it is no answer, and the question waits as before: %s', async (text) => {
    id = `garden1${n}-aaaa`
    now(20); T = (await fileThreadMessage(id, { text: 'How is the gate?', via: 'chat', at: at(20) } as Any)).thread.id
    now(21); await patchThread(id, T, { state: 'working', reply: 'Nearly done.' } as Any, `task:${id}` as Any)
    now(23); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 22))
    await says(text, 25)
    now(26); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 22))
    expect(waitingOnCard(await thread())).toEqual([])
    now(27); await noteWordsTakenBack(id, `k${n}-25`)
    now(28); await keepAskOnThread(task('needs', ['Oak', 'Ash'], 22))
    expect(waitingOnCard(await thread()).map((w) => w.kind)).toEqual(['report'])
  })
})
