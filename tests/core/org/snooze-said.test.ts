/**
 * A snooze an agent sets on the user's own words is the user's (src/core/org/snooze-said.ts): stored and undone as his
 * press on the card's Snooze, once per saying, on both stores. Through the op, the chat and a real turn:
 * tests/e2e/thread-answered-in-chat.test.ts. Garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-snooze-said'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { snoozeSaid, SNOOZE_WORDS_MS } from '../../../src/core/org/snooze-said.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const N = 'node-garden', BY = `task:${N}` as const, T0 = Date.parse('2026-12-26T08:00:00.000Z'), HOUR = 60
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const clock = (min: number) => { vi.setSystemTime(T0 + min * 60_000) }
const card = async (id: string) => (await readThreads(N)).threads.find((t) => t.id === id)!
/** The agent's snooze until `until` on words he wrote at `said`. */
const onHisWords = async (id: string, until: number, said: number) => (await patchThread(N, id, { snooze: at(until) }, BY, undefined, { snoozeSaidAt: at(said) })).snoozed
const press = (id: string, patch: object) => patchThread(N, id, patch as never, 'human')

describe.each([['the JSON files', false], ['the database', true]] as const)('a snooze on his words, on %s', (_store, onDb) => {
  let id = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    clock(0); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig(LIVE_THREADS_FLAGS as never); await refreshPromptInputs()
    _resetThreadsBackendForTesting(onDb)
    id = (await fileThreadMessage(N, { text: 'How are the beds?', via: 'chat', at: at(0) } as never)).thread.id
    clock(1); await patchThread(N, id, { state: 'answered', title: 'Beds', reply: 'Both beds are dug, and the peas can go in.' }, BY)
    clock(10)
  })
  afterEach(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); vi.useRealTimers(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })

  it('is his: no other time of the agent moves it, his newer press does, and words older than his press do not', async () => {
    expect(await onHisWords(id, 300, 5)).toEqual({ until: at(300), at: at(10), by: 'human', wordsAt: at(5) })
    clock(11); await patchThread(N, id, { snooze: at(100) }, BY)
    expect((await card(id)).snoozed!.until, 'the agent alone').toBe(at(300))
    clock(12); expect((await onHisWords(id, 400, 5))!.until, 'the same words, read again').toBe(at(400))
    clock(13); await press(id, { snooze: at(500) })
    clock(14); expect((await onHisWords(id, 600, 5))!.until, 'words from before his press').toBe(at(500))
    clock(20); expect((await onHisWords(id, 600, 15))!.until, 'words from after it').toBe(at(600))
  })

  it('his Undo takes it back to what stood before', async () => {
    await patchThread(N, id, { snooze: at(200) }, BY)
    clock(12); await onHisWords(id, 300, 11)
    clock(13); await press(id, { snooze: '', snooze_undo: at(300) })
    expect((await card(id)).snoozed).toMatchObject({ until: at(200), by: BY })
  })

  it('the words are his, of the last 24 hours, and put a card aside once', async () => {
    const said = 'leave the beds until monday'
    clock(15); await fileThreadMessage('node-pond', { text: `${said}, please`, via: 'chat', at: at(15) } as never)
    const read = (min: number, words = said) => { clock(min); return card(id).then((t) => snoozeSaid(t, words, [N, 'node-pond'])) }
    expect(await read(20)).toBe(at(15))
    await expect(read(20, 'leave them until friday')).rejects.toThrow('no message of his says')
    await expect(read(15 + SNOOZE_WORDS_MS / 60_000)).rejects.toThrow('more than 24 hours ago')
    clock(20); await onHisWords(id, 2 * HOUR, 15)
    expect(await read(30), 'while it runs, to set the time right').toBe(at(15))
    await expect(read(3 * HOUR)).rejects.toThrow('he said nothing newer about it')
    clock(3 * HOUR); await fileThreadMessage('node-pond', { text: `${said} after all`, via: 'chat', at: at(3 * HOUR) } as never)
    expect(await read(3 * HOUR + 1)).toBe(at(3 * HOUR))
  })
})
