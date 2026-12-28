/**
 * The agent calls a card's words outdated where two questions stand on it, its own and the one of its task's report
 * (src/core/org/thread-owed.ts outdatedEnds; 2026-12-28: neither ended, and the agent was told nothing): the card's own ends, the
 * report's is the task's status and goes on, and the answer names what still asks him (asked-answer.ts stillAsksNote).
 * Invented garden data in a temp home, on both stores.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-outdated-report'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { stillAsksNote, waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, ID = 'th-00000000000a'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const LABELS = ['Yes', 'No'], choices = LABELS.map((label) => ({ label }))
const asks = (name: string, askId: string, ask: string, more: Raw = {}): Raw => ({ name, id: `rp-0000000000${askId}`, n: 9, at: ago(40), filedAt: ago(40), kind: 'ask', text: `${ask} It is old.`, ask, askId, options: LABELS, choices, from: 'ask', placed: true, by: BY, ...more })
const card = (replies: Raw[], more: Raw): Raw => ({ id: ID, title: 'Fence', titled: true, state: 'needs', by: BY, tno: 1, nextN: 40, createdAt: ago(200), updatedAt: ago(30), messages: [{ id: 'tm-000000000001', at: ago(100), text: 'How is the fence?', via: 'chat', req: 1, round: 'A', n: 1, replies }], ...more })
const own = { ask: 'Oak?', askId: 'a1', needsAt: ago(40), reply: 'Oak? It is old.', reply_by: BY, replyAt: ago(40), options: choices }
const report = (id: string, ask: string) => ({ reportAsk: { id, at: ago(35), ask, options: LABELS } })

/** Each card, and the questions left on it once its words are outdated. */
const CARDS: Record<string, [() => Raw, string[]]> = {
  'its own question alone': [() => card([asks('A1', 'a1', 'Oak?')], own), []],
  'its own, and another of the report': [() => card([asks('A1', 'a1', 'Oak?')], { ...own, ...report('r1', 'Paint it?') }), ['Paint it?']],
  'its own with no message, and another of the report': [() => card([], { ...own, ...report('r1', 'Paint it?') }), ['Paint it?']],
  'its own left open under later words, and another of the report': [() => card([asks('A1', 'a1', 'Oak?', { undecided: true, keptOpen: ago(30) })], { state: 'working', ask: 'Oak?', askId: 'a1', ...report('r1', 'Paint it?') }), ['Paint it?']],
  'the report\'s alone': [() => card([], { state: 'pending', ...report('r1', 'Paint it?') }), ['Paint it?']],
  'one question, which the report asks too, its id in other case': [() => card([asks('A1', 'ask-R1', 'Oak?')], { ...own, askId: 'ask-R1', ...report('ask-r1', 'Oak?') }), ['Oak?']],
  'one question, which the report asks too': [() => card([asks('A1', 'a1', 'Oak?')], { ...own, ...report('a1', 'Oak?') }), ['Oak?']],
}

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('outdated, on %s', (_store, onDb) => {
  it.each(Object.entries(CARDS))('%s', async (_how, [made, left]) => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads'), now = async () => (await readThreads(N)).threads.find((t) => t.id === ID)!
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [made()] }))
    if (onDb) _resetThreadsBackendForTesting(true)
    const before = (await now()).reportAsk
    await patchThread(N, ID, { outdated: 'The fence was sold.' } as never, BY, undefined, { author: true })
    const t = await now(), note = stillAsksNote(t) ?? ''
    expect(waitingOnCard(t).map((w) => w.ask)).toEqual(left)
    expect(t.reportAsk).toEqual(before)
    expect(t.outdated?.why).toBe('The fence was sold.')
    if (!left.length) expect(note).toBe('')
    expect(note).not.toContain('close_why')
    for (const ask of left) expect(note).toContain(`"${ask}" (the task's own question, which ends when its status report asks it no more`)
  })
})
