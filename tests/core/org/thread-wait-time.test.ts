/**
 * A session's waiting is a snooze (src/core/org/thread-wait-time.ts, 2026-12-24): a thread a session leaves
 * waiting has a time, whatever door it wrote through, and one that waited from before has none until such a
 * write. What is no wait of the session's gets none, and its own wait hides nothing he has not read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('thread-wait-time'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads, writeOwnThreads } from '../../../src/core/org/threads-store.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { shownToHim, snoozedNow } from '../../../src/core/org/thread-view.js'
import { WAIT_HOURS, waitNote } from '../../../src/core/org/thread-wait-time.js'
import type { ThreadPatch } from '../../../src/core/org/threads-model.js'

/** What makes his reading of each reply his own (a reply is the card's words). */
const SWITCHES = [setReplyTag, setOneMatter, setReplyIsCard]
const NODE = 'garden'
const ME = `task:${NODE}` as const
const T0 = Date.UTC(2026, 11, 24, 8, 0)
const HOUR = 3_600_000
const at = (h: number) => vi.setSystemTime(T0 + h * HOUR)
const iso = (h: number) => new Date(T0 + h * HOUR).toISOString()
const thread = async (id: string) => (await readThreads(NODE)).threads.find((t) => t.id === id)!
const asked = async () => (await fileThreadMessage(NODE, { text: 'paint the shed when it is dry', via: 'chat', at: new Date().toISOString() })).thread.id
const mine = (id: string, patch: ThreadPatch) => patchThread(NODE, id, patch, ME, undefined, { author: true })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); at(0) })
afterEach(async () => { vi.useRealTimers(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a thread a session leaves waiting has a time', () => {
  it.each([
    ['its thread_update', async () => { const id = await asked(); await mine(id, { state: 'pending' }); return id }],
    ['a thread it opens', async () => (await openNodeThread(NODE, { title: 'Shed', text: 'The shed waits for paint.', from: 'node', state: 'pending' }, ME, undefined, { author: true })).id],
    ['a line of its own', async () => { const id = await asked(); await writeOwnThreads(NODE, () => ({ writes: [{ id, patch: { state: 'pending' } }], opens: [] }), ME); return id }],
  ])('%s with none given: four hours', async (_door, wait) => {
    const t = await thread(await wait())
    expect(t).toMatchObject({ state: 'pending', snoozed: { until: iso(WAIT_HOURS), at: iso(0), by: ME } })
    expect(waitNote(t, {}, ME)).toContain(`woken in ${WAIT_HOURS} h`)
  })

  it('the time it gave stands, and so does one that still runs, his too', async () => {
    const id = await asked()
    expect(waitNote(await mine(id, { state: 'pending', snooze: '2d' }), { snooze: '2d' }, ME)).toBeUndefined()
    at(1)
    await mine(id, { state: 'pending', latest: 'Still drying' })
    expect((await thread(id)).snoozed?.until).toBe(iso(48))
    await patchThread(NODE, id, { snooze: '3d' }, 'human')
    const kept = await mine(id, { state: 'pending' })
    expect(kept.snoozed).toMatchObject({ until: iso(73), by: 'human' })
    expect(waitNote(kept, {}, ME)).toBeUndefined()
  })

  it('one that waited from before has none until the session writes on it', async () => {
    const id = await asked()
    await patchThread(NODE, id, { state: 'pending' }, ME)
    expect((await thread(id)).snoozed).toBeUndefined()
    at(100)
    await patchThread(NODE, id, { known: 'all' }, 'human')
    expect((await thread(id)).snoozed).toBeUndefined()
    await mine(id, { latest: 'Still drying' })
    expect((await thread(id)).snoozed?.until).toBe(iso(100 + WAIT_HOURS))
  })

  it('back at work its wait is over, and his own snooze is not', async () => {
    const id = await asked()
    await mine(id, { state: 'pending' })
    at(1)
    expect((await mine(id, { latest: 'Still drying' })).snoozed?.until).toBe(iso(WAIT_HOURS))
    expect((await mine(id, { state: 'working' })).snoozed).toBeUndefined()
    await mine(id, { state: 'pending' })
    await writeOwnThreads(NODE, () => ({ writes: [{ id, patch: { state: 'working' } }], opens: [] }), ME)
    expect((await thread(id)).snoozed).toBeUndefined()
    await mine(id, { state: 'pending' })
    await patchThread(NODE, id, { snooze: '3d' }, 'human')
    expect((await mine(id, { state: 'working' })).snoozed?.by).toBe('human')
  })

  it('what is no wait of the session gets none: Walnut sets it aside, he does, or another task asks him', async () => {
    for (const by of ['agent', 'human'] as const) {
      const id = await asked()
      await patchThread(NODE, id, { state: 'pending' }, by)
      expect((await thread(id)).snoozed, by).toBeUndefined()
    }
    const id = await asked()
    await mine(id, { state: 'working' })
    expect((await thread(id)).snoozed).toBeUndefined()
  })
})

it('its wait hides nothing he has not read: the card stands until he does, and then it is put aside', async () => {
  for (const on of SWITCHES) on(true)
  try {
    const id = await asked()
    at(1)
    await mine(id, { state: 'answered', reply: 'The first coat is on. The second goes on when it is dry, in about four hours, and then the shed is done.' })
    expect(shownToHim(await thread(id))).toBe(true)
    at(2)
    const t = await mine(id, { state: 'pending', snooze: '4h' })
    const unread = shownToHim({ ...t, snoozed: undefined })
    expect(shownToHim(t)).toBe(unread)
    expect(snoozedNow(t)).toBe(!unread)
    at(3)
    const read = await patchThread(NODE, id, { known: 'all' }, 'human')
    expect(shownToHim(read)).toBe(false)
    // His own press puts it aside read or not.
    expect(snoozedNow({ ...t, snoozed: { ...t.snoozed!, by: 'human' } })).toBe(true)
  } finally { for (const on of SWITCHES) on(false) }
})
