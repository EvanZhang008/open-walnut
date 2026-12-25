/**
 * A task asks the same question again, under the same id and with no pause, after he answered it: its place on the thread
 * is made anew (src/core/org/thread-report-ask.ts answeredPlace), so his next answer is kept with the question as it is
 * asked now. Through keepAskOnThread and the store, on both backends, with the switches of daily use. Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-place-again'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { pickNow } from '../../../src/core/org/thread-repick.js'
import { keepAskOnThread } from '../../../src/core/org/thread-report-ask.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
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
    ['the same choices, answered in words of his own', ['Oak', 'Ash'], NEITHER, true, undefined, [[['Oak', 'Ash'], 'choice']]],
    ['the same choices, answered in words of his own', ['Oak', 'Ash'], NEITHER, false, undefined, [[['Oak', 'Ash'], 'choice']]],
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
})
