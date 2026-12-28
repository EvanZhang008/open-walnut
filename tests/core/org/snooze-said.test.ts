/**
 * A snooze an agent sets on the user's own words is the user's (src/core/org/snooze-said.ts): stored and undone as his
 * press on the card's Snooze, for what he had seen when he wrote them, on both stores. Through the op, the chat and a real turn:
 * tests/e2e/thread-answered-in-chat.test.ts. Garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-snooze-said'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { snoozedNow, staysToRead } from '../../../src/core/org/thread-view.js'
import { snoozeSaid, snoozeStandsNote, SNOOZE_WORDS_MS } from '../../../src/core/org/snooze-said.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const N = 'node-garden', BY = `task:${N}` as const, T0 = Date.parse('2026-12-26T08:00:00.000Z')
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

  it('is his: the agent alone moves it no more, and the same words set its time right while it runs', async () => {
    expect(await onHisWords(id, 300, 5)).toEqual({ until: at(300), at: at(10), by: 'human', wordsAt: at(5) })
    clock(11); await patchThread(N, id, { snooze: at(100) }, BY)
    expect((await card(id)).snoozed!.until).toBe(at(300))
    clock(12); expect((await onHisWords(id, 400, 5))!.until).toBe(at(400))
  })

  it('words from before his press of Snooze, Unsnooze or Undo change nothing after it; newer ones do', async () => {
    const spent = (said: number) => expect(onHisWords(id, 900, said)).rejects.toThrow('he set its snooze himself since')
    await onHisWords(id, 300, 5)
    clock(13); await press(id, { snooze: '' }); clock(14); await spent(5)
    expect((await card(id)).snoozed).toBeUndefined()
    clock(20); expect((await onHisWords(id, 400, 18))!.until).toBe(at(400))
    clock(21); await press(id, { snooze: '', snooze_undo: at(400) }); clock(22); await spent(18)
    clock(23); await press(id, { snooze: at(500) }); clock(24); await spent(22)
    expect((await card(id)).snoozed!.until).toBe(at(500))
    clock(31); expect((await onHisWords(id, 600, 30))!.until).toBe(at(600))
    // Its time came: the same words are over.
    clock(601); await spent(30)
  })

  it('an agent\'s own snooze hides no decision on a card with nothing else for him to read; it still stands to wake the agent', async () => {
    // A card of its own: an answer he has not read would keep it in his sight by itself.
    id = (await fileThreadMessage(N, { text: 'Which wood for the posts?', via: 'chat', at: at(10) } as never)).thread.id
    clock(11); await patchThread(N, id, { state: 'needs', title: 'Posts', ask: 'Oak or pine?', reply: 'Oak or pine for the posts?', options: [{ label: 'Oak' }, { label: 'Pine' }], user_kind: 'user_own', user_kind_why: 'He asked to choose the wood himself.' } as never, BY)
    expect(staysToRead(await card(id), Date.now()), 'only the question is left').toBe(false)
    clock(12); const t = await patchThread(N, id, { snooze: at(300) }, BY)
    expect([t.snoozed!.by, snoozedNow(t, Date.now()), snoozeStandsNote(t, { snooze: at(300) }, BY)]).toEqual([BY, false, expect.stringContaining('stays under Needs you')])
    clock(13); await press(id, { snooze: at(300) })
    expect(snoozedNow(await card(id), Date.now()), 'his own does').toBe(true)
  })

  it('his Undo takes it back to what stood before', async () => {
    await patchThread(N, id, { snooze: at(200) }, BY)
    clock(12); await onHisWords(id, 300, 11)
    clock(13); await press(id, { snooze: '', snooze_undo: at(300) })
    expect((await card(id)).snoozed).toMatchObject({ until: at(200), by: BY })
  })

  it('puts away nothing that came after the words: a question, or a result', async () => {
    const unseen = (said: number, what: string) => expect(onHisWords(id, 900, said)).rejects.toThrow(`${what} came after his words of ${at(said)}`)
    clock(20); await patchThread(N, id, { reply: 'The frost killed all the peas last night.' }, BY)
    clock(21); await unseen(15, `a reply he has not read of ${at(20)}`)
    clock(30); await patchThread(N, id, { state: 'needs', ask: 'Pay 400 for new peas?', reply: 'Pay 400 for new peas? The old ones are lost.', options: [{ label: 'Pay' }, { label: 'Wait' }], user_kind: 'user_own', user_kind_why: 'He asked to decide this himself.' } as never, BY)
    clock(31); await unseen(25, `the question of ${at(30)}`)
    expect((await card(id)).snoozed).toBeUndefined()
    // A second question on a card that asks him already.
    clock(40); await patchThread(N, id, { state: 'needs', ask: 'Pay 900 for a fence, or drop the bed?', reply: 'Pay 900 for a fence, or drop the bed? Rabbits ate the rest.', options: [{ label: 'Fence' }, { label: 'Drop it' }], user_kind: 'user_own', user_kind_why: 'He asked to decide this himself.', decision: 'new' } as never, BY)
    clock(41); await unseen(35, `the question of ${at(40)}`)
    clock(50); expect((await onHisWords(id, 900, 45))!.by).toBe('human')
  })

  it('the words are his, of the last 24 hours', async () => {
    const said = 'leave the beds until monday'
    clock(15); await fileThreadMessage('node-pond', { text: `${said}, please`, via: 'chat', at: at(15) } as never)
    const read = (min: number, words = said) => { clock(min); return snoozeSaid(words, [N, 'node-pond']) }
    expect(await read(20)).toBe(at(15))
    await expect(read(20, 'leave them until friday')).rejects.toThrow('no message of his says')
    await expect(read(15 + SNOOZE_WORDS_MS / 60_000)).rejects.toThrow('more than 24 hours ago')
  })
})
