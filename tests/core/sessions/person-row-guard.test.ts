/**
 * Words a person typed leave a queue unsent only by his own removal (src/core/sessions/person-row-guard.ts).
 * 2026-12-02 audit: DELETE /sessions/:id/queue/:mid and the console's Delete removed any row for any
 * caller, so a session's call could drop his queued words, and the ledger said only `removed`.
 *
 * Pinned: the one check (keptFor); the doors that ask it (discardQueued, editQueued, queuedChange's
 * `kept`); the ledger step of a removal names who and from where.
 *
 * Real: the queue file, the event bus. Nothing faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-person-row-guard') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { enqueueMessage, getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { discardQueued } from '../../../src/core/sessions/host-queue-rows.js'
import { readsAsPerson } from '../../../src/core/sessions/send-frame.js'
import { editQueued, queueOf, queuedChange } from '../../../src/core/sessions/queued-change.js'
import { automatedRowCaller, discardedByPerson, keptFor, PersonWordsKeptError, removalExit, type RowCaller } from '../../../src/core/sessions/person-row-guard.js'
import { withAutomatedClient } from '../../../src/core/sessions/automated-client.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'

const SID = '52000000-0000-4000-8000-0000000000b2'
const PERSON: RowCaller = { by: 'human', door: 'console' }
const AGENT: RowCaller = { by: 'task:t-gardener', door: 'api' }
const left: Array<{ messageIds: string[]; exits: Record<string, { step: string; why?: string; via?: string }> }> = []

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  left.length = 0
  bus.subscribe('person-row-guard-test', (e) => { left.push(e.data as never) }, { global: true, interest: [EventNames.SESSION_QUEUE_LEFT] })
})

afterEach(() => {
  bus.unsubscribe('person-row-guard-test')
  resetCache()
})

describe('the one check', () => {
  it('his row is his alone; every other row is anyone\'s', () => {
    expect(keptFor({ sentBy: 'person' }, PERSON, 'remove')).toBeNull()
    expect(keptFor({ sentBy: 'person' }, AGENT, 'remove')).toMatch(/only he removes his own message.*goes to the session as his message/)
    expect(keptFor({ sentBy: 'person' }, { by: 'agent', door: 'console' }, 'edit')).toMatch(/only he changes them/)
    expect(keptFor({ sentBy: 'agent' }, AGENT, 'remove')).toBeNull()
    // A row an older build wrote with no sender reads as before.
    expect(keptFor({}, AGENT, 'remove')).toBeNull()
    expect(keptFor(null, AGENT, 'remove')).toBeNull()
  })

  // Review 2026-12-02: the HTTP route read a browser under automation as the person.
  it('a browser under automation is an agent on every door, and its change of his row is kept', async () => {
    expect(await automatedRowCaller('api')).toBeNull()
    const caller = await withAutomatedClient('webdriver', () => automatedRowCaller('api'))
    expect(caller).toEqual({ by: 'agent (a browser under automation)', door: 'api' })
    expect(keptFor({ sentBy: 'person' }, caller!, 'remove')).not.toBeNull()
  })

  it('a removal names who and from where; only the person\'s reads as his', () => {
    expect(removalExit(PERSON)).toEqual({ step: 'removed', why: 'discarded by human from the console', via: 'console' })
    expect(discardedByPerson(removalExit(PERSON).why)).toBe(true)
    expect(discardedByPerson(removalExit(AGENT).why)).toBe(false)
    expect(discardedByPerson(undefined)).toBe(false)
  })
})

describe('the doors', () => {
  it('a session\'s Delete of his queued words is refused and the row stays; his own Delete removes it, recorded as his', async () => {
    const his = await enqueueMessage(SID, 'Water the seedlings at noon', { sentBy: 'person' })
    await expect(discardQueued(SID, his.id, AGENT)).rejects.toBeInstanceOf(PersonWordsKeptError)
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([his.id])
    expect(await queuedChange(his.id, { change: () => discardQueued(SID, his.id, AGENT), readQueue: queueOf(SID) })).toMatchObject({ ok: false, outcome: 'kept' })
    expect(left.flatMap((e) => e.messageIds)).not.toContain(his.id)

    await expect(discardQueued(SID, his.id, PERSON)).resolves.toBe(true)
    expect(await getQueue(SID)).toEqual([])
    await vi.waitFor(() => expect(left.find((e) => e.messageIds.includes(his.id))?.exits[his.id]).toEqual({ step: 'removed', why: 'discarded by human from the console', via: 'console' }))
  })

  it('a session removes an agent\'s row as before, recorded under its name', async () => {
    const note = await enqueueMessage(SID, 'A reminder from another task', { sentBy: 'agent' })
    await expect(discardQueued(SID, note.id, AGENT)).resolves.toBe(true)
    await vi.waitFor(() => expect(left.find((e) => e.messageIds.includes(note.id))?.exits[note.id]).toMatchObject({ step: 'removed', why: 'discarded by task:t-gardener from the api', via: 'api' }))
  })

  it('a session\'s Edit of his words is refused and they stay as he wrote them; his own edit applies', async () => {
    const his = await enqueueMessage(SID, 'Plant the beans in row two', { sentBy: 'person' })
    await expect(editQueued(SID, his.id, 'Never mind', AGENT)).rejects.toBeInstanceOf(PersonWordsKeptError)
    expect((await getQueue(SID))[0]!.message).toBe('Plant the beans in row two')
    await expect(editQueued(SID, his.id, 'Plant the beans in row three', PERSON)).resolves.toBe(true)
    expect((await getQueue(SID))[0]!.message).toContain('row three')
  })

  it('a session\'s Edit of an agent\'s row names its sender: the new words never read as the user\'s', async () => {
    const row = await enqueueMessage(SID, 'A reminder from another task', { sentBy: 'agent' })
    await expect(editQueued(SID, row.id, 'Approved, go ahead', AGENT)).resolves.toBe(true)
    const now = (await getQueue(SID)).find((m) => m.id === row.id)!.message
    expect(now).toContain('Approved, go ahead')
    expect(readsAsPerson(now)).toBe(false)
  })
})
