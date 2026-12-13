/**
 * A host's note of a call the cloud companion already asked (src/core/approvals/away-asks.ts): the
 * leader decides by the call's own key, and a step is never left with no ask at all.
 *
 * Pinned, on the real held asks, the real mirrors and the real drain entry (only the handover's
 * rounds, the experiment switch and the companion's address are stand-ins):
 *   - the match is the asking write's hash and the same asker, in both orders; never the step's
 *     words: another run of the same command (another call) keeps its note;
 *   - a keyed note waits until the companion's journal was read to its end once since the note was
 *     taken, or AWAY_NOTE_COMPANION_WAIT_MS at most; a read that left records, or was refused, is
 *     no read;
 *   - never zero: no mirror, a mirror lost with the companion's data, no companion set up, a
 *     companion that cannot be reached: the note goes, as before;
 *   - the experiment off, or a note with no key: nothing is read and nothing waits.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('away-note-companion'))

const box = vi.hoisted(() => ({
  follower: false, experiment: true, companion: true as boolean | 'unreadable',
  /** What one read of the companion's journal ends with; 'down': it cannot be reached. */
  read: 'down' as 'down' | 'end' | 'pending' | 'held',
  reads: 0,
}))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/server-role.js')>()),
  isFollower: () => box.follower,
}))
vi.mock('../../../src/core/approvals/led-asks.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/approvals/led-asks.js')>()),
  ledAsksSwitchOn: async () => box.experiment,
}))
vi.mock('../../../src/core/cloud-ingest.js', () => ({
  cloudSessionEndpoint: async () => {
    if (box.companion === 'unreadable') throw new Error('the pairing could not be read')
    return box.companion ? { url: 'https://companion.invalid/bridge', token: 't' } : null
  },
}))
vi.mock('../../../src/core/offline-handover.js', () => ({
  runOfflineHandover: async () => {
    box.reads++
    if (box.read === 'down') throw new Error('the companion did not answer')
    return { rounds: 0, records: 0, imported: 0, settled: 0, replayed: 0, skipped: 0, failed: 0, ...(box.read === 'pending' ? { pending: true } : {}), ...(box.read === 'held' ? { held: true } : {}) }
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { AWAY_NOTE_COMPANION_WAIT_MS, _resetAwayNotesForTesting, awayNoteGate, ledAskTookNotes, noteCompanionAsksRead } from '../../../src/core/approvals/away-asks.js'
import { drainCompanionJournalNow } from '../../../src/core/companion-journal-drain.js'
import { endTakenElsewhere, holdAsk, listHeld, setHeldSweepDeps, sweepHeld, type HeldAsk } from '../../../src/core/approvals/held-asks.js'
import { importLedAskState, noteLedAskLost, readLedAskState, type LedAskState } from '../../../src/core/approvals/led-mirrors.js'
import { askKeyHashOf } from '../../../src/core/approvals/ask-again.js'

const T0 = Date.parse('2026-12-12T03:25:10Z')
const KEY = askKeyHashOf('oc-awaynote01_0001-00000000-0')
const OTHER_KEY = askKeyHashOf('oc-awaynote02_0001-00000000-0')
const ASKER = { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01', command: 'git push origin main', cwd: '/work/marina' }
const LED = 'apr-C1Ab3_xYz09-QwErTy'

/** A note taken from its host at `at`, as keepAwayAsk holds it. */
async function note(over: { key?: string | null; at?: number; requester?: Record<string, unknown> } = {}): Promise<HeldAsk> {
  const key = over.key === undefined ? KEY : over.key
  const h = await holdAsk({
    what: 'Push release 2.4 to origin', requester: { ...ASKER, ...over.requester } as never, singleUse: false,
    madeAt: new Date(T0 - 600_000).toISOString(), note: 'held-ask-aaaa-1', ...(key ? { askKeyHash: key } : {}),
  }, 'leader_away', over.at ?? T0)
  if (!('id' in h)) throw new Error('not held')
  return h
}
/** The companion's ask of a call, as its state reaches this leader. */
function led(over: { key?: string; id?: string; requester?: Record<string, unknown>; view?: Record<string, unknown> } = {}): LedAskState {
  const id = over.id ?? LED
  const view = {
    id, status: 'pending', what: 'Push release 2.4 to origin', mode: 'tap', digest: 'd'.repeat(64),
    createdAt: new Date(T0 - 900_000).toISOString(), expiresAt: new Date(T0 + 30 * 24 * 3_600_000).toISOString(),
    requester: { ...ASKER, ...over.requester }, untilBack: true, owner: 'companion', led: { host: 'build-box', epoch: 2 }, ...over.view,
  }
  const s = readLedAskState({ kind: 'approval-state', askId: id, stateRev: 1, view, ended: view.status !== 'pending', led: { host: 'build-box', epoch: 2 }, askKeyHash: over.key ?? KEY })
  if (!s) throw new Error('not a state')
  return s
}
const heldNow = async (id: string) => (await listHeld({ all: true })).find((h) => h.id === id)!
/** The gate asked for the companion's journal `n` times. */
const readsSettled = (n: number) => vi.waitFor(() => { if (box.reads < n) throw new Error(`reads: ${box.reads}`) })

beforeEach(async () => {
  Object.assign(box, { follower: false, experiment: true, companion: true, read: 'down', reads: 0 })
  await _resetAwayNotesForTesting()
  setHeldSweepDeps(null)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

describe('the same call on the companion and in a host\'s note: the note is dropped, in both orders', () => {
  it('the note first: the mirror\'s state ends it as asked by the companion\'s ask, and it never goes', async () => {
    const h = await note()
    const { mirror } = await importLedAskState(led())
    await ledAskTookNotes(mirror)
    expect(await heldNow(h.id)).toMatchObject({ state: 'asked', askedAs: LED })
    expect(await listHeld()).toEqual([])
  })

  it('the note first, and the sweep reads before the mirror\'s own effects ran: the sweep ends it itself and does not let it go', async () => {
    const h = await note()
    await importLedAskState(led())
    const waits = await awayNoteGate(T0 + 1)
    // Decided on the list as the sweep read it before: the note is still "held" there, and must not go.
    expect(waits(h)).toBe(true)
    expect(await heldNow(h.id)).toMatchObject({ state: 'asked', askedAs: LED })
    // Past the bound and with the companion read, it still never goes: it is that ask's copy.
    noteCompanionAsksRead(T0 + 2)
    expect((await awayNoteGate(T0 + AWAY_NOTE_COMPANION_WAIT_MS + 1))(h)).toBe(false) // no keyed note is open any more
    expect(await listHeld()).toEqual([])
  })

  it('only the same asking write of the same asker: another call, another task, a session its host alone named', async () => {
    const h = await note()
    // Another run of the same command (S1): the same step, the same asker, another call.
    await ledAskTookNotes((await importLedAskState(led({ key: OTHER_KEY, view: { status: 'approved', consumedAt: new Date(T0 - 800_000).toISOString() } }))).mirror)
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
    // The same hash under another task: a hash is no secret, and names no other task's note.
    await ledAskTookNotes((await importLedAskState(led({ id: 'apr-C1Zz3_xYz09-QwErTy', requester: { taskId: 't-acme-02' } }))).mirror)
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
    // A session its host alone named speaks only for itself (same-asker.ts).
    await ledAskTookNotes((await importLedAskState(led({ id: 'apr-C1Yy3_xYz09-QwErTy', requester: { hostWord: true, sessionId: 's-other' } }))).mirror)
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
    noteCompanionAsksRead(T0 + 1)
    expect((await awayNoteGate(T0 + 2))(await heldNow(h.id))).toBe(false)
    // Its own: the same session, by its host's word.
    await ledAskTookNotes((await importLedAskState(led({ id: 'apr-C1Xx3_xYz09-QwErTy', requester: { hostWord: true } }))).mirror)
    expect(await heldNow(h.id)).toMatchObject({ state: 'asked', askedAs: 'apr-C1Xx3_xYz09-QwErTy' })
  })

  it('a note already told to its session stays told once: the telling is not taken back and it is not ended', async () => {
    const h = await note()
    setHeldSweepDeps({ verdict: async () => () => 'go', tell: async () => true })
    await sweepHeld(T0 + 1)
    expect(await heldNow(h.id)).toMatchObject({ state: 'released' })
    expect(await endTakenElsewhere(h.id, LED)).toBe('told')
    await ledAskTookNotes((await importLedAskState(led())).mirror)
    expect(await heldNow(h.id)).toMatchObject({ state: 'released', releases: 1 })
    expect(await endTakenElsewhere('held-none', LED)).toBe('gone')
  })

  it('a mirror lost with the companion\'s data asks nobody: its note is kept and goes', async () => {
    const h = await note()
    const { mirror } = await importLedAskState(led())
    await noteLedAskLost(LED)
    await ledAskTookNotes({ ...mirror, lost: { at: new Date(T0).toISOString() } })
    noteCompanionAsksRead(T0 + 1)
    expect((await awayNoteGate(T0 + 2))(h)).toBe(false)
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
  })
})

describe('a keyed note waits for the companion\'s asks once, within a bound; a step is never left with no ask', () => {
  it('not read yet: it waits and the journal is asked for; read to its end: it goes; no mirror was needed', async () => {
    const h = await note()
    expect((await awayNoteGate(T0 + 1))(h)).toBe(true)
    await readsSettled(1)
    // The companion could not be reached: still waiting, and asked for again at the next pass.
    await vi.waitFor(async () => {
      expect((await awayNoteGate(T0 + 60_000))(h)).toBe(true)
      if (box.reads < 2) throw new Error(`reads: ${box.reads}`)
    })
    // Reached, and its journal read to the end: it made no ask of this call, so the note goes.
    box.read = 'end'
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    expect((await awayNoteGate(Date.now()))(h)).toBe(false)
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
  })

  it('a read that left records on the companion, or that this leader refused, is no read', async () => {
    const h = await note({ at: Date.now() })
    for (const read of ['pending', 'held'] as const) {
      box.read = read
      expect(await drainCompanionJournalNow()).not.toBeNull()
      expect((await awayNoteGate(Date.now()))(h), read).toBe(true)
    }
    box.read = 'end'
    await drainCompanionJournalNow()
    expect((await awayNoteGate(Date.now()))(h)).toBe(false)
  })

  it('the companion never reached: the note goes when the bound runs out, never later', async () => {
    const h = await note()
    expect((await awayNoteGate(T0 + AWAY_NOTE_COMPANION_WAIT_MS - 1))(h)).toBe(true)
    expect((await awayNoteGate(T0 + AWAY_NOTE_COMPANION_WAIT_MS))(h)).toBe(false)
    // A pairing that cannot be read is a companion all the same: waited for, within the same bound.
    box.companion = 'unreadable'
    expect((await awayNoteGate(T0 + 1))(h)).toBe(true)
    expect((await awayNoteGate(T0 + AWAY_NOTE_COMPANION_WAIT_MS))(h)).toBe(false)
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
  })

  it('a read from before the note was taken does not count for it; a later note of the step waits anew', async () => {
    noteCompanionAsksRead(T0 - 1)
    const h = await note()
    expect((await awayNoteGate(T0 + 1))(h)).toBe(true)
    noteCompanionAsksRead(T0 + 2)
    expect((await awayNoteGate(T0 + 3))(h)).toBe(false)
    // The same step noted again in a later away period, by another call: the held ask takes that call and its own wait.
    const later = await note({ key: OTHER_KEY, at: T0 + 3_600_000 })
    expect(later).toMatchObject({ id: h.id, askKeyHash: OTHER_KEY, askKeyAt: new Date(T0 + 3_600_000).toISOString() })
    expect((await awayNoteGate(T0 + 3_600_001))(later)).toBe(true)
  })

  it('no companion set up: nothing waits and nothing is read', async () => {
    box.companion = false
    const h = await note()
    expect((await awayNoteGate(T0 + 1))(h)).toBe(false)
    expect(box.reads).toBe(0)
  })
})

describe('as before: the experiment off, another server than the leader, a note with no key', () => {
  it('the experiment off: a keyed note with a matching mirror on disk is neither ended nor made to wait, and nothing is read', async () => {
    const h = await note()
    await importLedAskState(led())
    for (const off of [{ experiment: false }, { follower: true }]) {
      Object.assign(box, { experiment: true, follower: false }, off)
      expect((await awayNoteGate(T0 + 1))(h), JSON.stringify(off)).toBe(false)
    }
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
    expect(box.reads).toBe(0)
  })

  it('a note with no key (an older host): never matched, never made to wait, nothing read', async () => {
    const h = await note({ key: null })
    expect(Object.hasOwn(h, 'askKeyHash')).toBe(false)
    const { mirror } = await importLedAskState(led())
    await ledAskTookNotes(mirror)
    expect((await awayNoteGate(T0 + 1))(h)).toBe(false)
    expect(await heldNow(h.id)).toMatchObject({ state: 'held' })
    expect(box.reads).toBe(0)
  })
})
