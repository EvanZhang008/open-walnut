/**
 * What a server where the leader is away reads of the standby watch (src/core/leader/switch/watch-view.ts): the newest
 * watch note across the witnesses it keeps of this Walnut, read only; a switch's notes and a witness dir with no record
 * never count; past WATCH_NOTE_STALE_MS (more than the clock-skew bound it allows) the note is stale; a read that fails
 * or takes too long answers `unread`, never a guess.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { awayFacts, readWatchNotes, WATCH_NOTE_AHEAD_MS, WATCH_NOTE_STALE_MS } from '../../../../src/core/leader/switch/watch-view.js'
import { WATCH_NOTE_EVERY_MS } from '../../../../src/core/leader/switch/watch-note.js'
import { WATCH_NOTE_ID } from '../../../../src/core/leader/switch/witness-wire.js'

let root = ''
const WALNUT = 'walnut-away-1'
const T = Date.parse('2026-12-03T10:00:00.000Z')
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-view-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function witness(id: string, notes: unknown[] | string | null, o: { walnut?: string; record?: boolean } = {}): string {
  const dir = path.join(root, o.walnut ?? WALNUT, id)
  fs.mkdirSync(dir, { recursive: true })
  if (o.record !== false) fs.writeFileSync(path.join(dir, 'permit-record.json'), '{}')
  if (notes !== null) fs.writeFileSync(path.join(dir, 'switch-notes.json'), typeof notes === 'string' ? notes : JSON.stringify({ notes }))
  return dir
}
const note = (at: number, more: Record<string, unknown> = {}) => ({ switchId: WATCH_NOTE_ID, machine: 'machine-a', step: 'gone', at: new Date(at).toISOString(), leader: 'machine-b', gone: true, answered: 2, of: 3, needed: 2, ...more })

describe('readWatchNotes', () => {
  it('the newest watch note across the witnesses kept, never a switch\'s note', async () => {
    witness('w1', [note(T - 60_000), { switchId: '2026-12-03T10-00-00-ab12', machine: 'machine-a', step: 'handed-over', at: new Date(T + 5_000).toISOString() }])
    witness('w2', [note(T, { step: 'watching', gone: false })])
    const r = await readWatchNotes(root, WALNUT)
    expect(r.keeps).toBe(true)
    expect(r.watch).toEqual({ machine: 'machine-a', state: 'watching', at: T, leader: 'machine-b', gone: false, answered: 2, of: 3, needed: 2 })
  })

  it('a witness dir without its record, another Walnut\'s witness, a torn file and a note that does not parse are passed over', async () => {
    witness('w1', [note(T + 10_000)], { record: false })
    witness('w2', [note(T + 20_000)], { walnut: 'another-walnut' })
    witness('w3', '{"notes": [')
    witness('w4', [{ ...note(T + 30_000), step: 'handed-over' }, note(T)])
    const r = await readWatchNotes(root, WALNUT)
    expect(r.keeps).toBe(true)
    expect(r.watch?.at).toBe(T)
  })

  it('with no Walnut named: the one Walnut kept here; of two, none (never another Walnut\'s note)', async () => {
    witness('w1', [note(T)])
    expect((await readWatchNotes(root, null)).watch?.at).toBe(T)
    // Another Walnut's dir with no record is no witness kept.
    witness('w9', [note(T + 5_000)], { walnut: 'set-up-never', record: false })
    expect((await readWatchNotes(root, null)).watch?.at).toBe(T)
    witness('w2', [note(T + 20_000)], { walnut: 'another-walnut' })
    expect(await readWatchNotes(root, null)).toEqual({ keeps: true, watch: null, walnuts: 2 })
    expect((await readWatchNotes(root, WALNUT)).watch?.at).toBe(T)
    expect((await readWatchNotes(root, 'another-walnut')).watch?.at).toBe(T + 20_000)
    expect(await awayFacts({ root, walnutId: null, now: () => T })).toEqual({
      readAt: T, keeps: true, watch: null, stale: true, unread: 'it keeps witnesses of 2 Walnuts and cannot tell which one is yours',
    })
  })

  it('no witness kept here: nothing to read, and it says so', async () => {
    expect(await readWatchNotes(path.join(root, 'none'), WALNUT)).toEqual({ keeps: false, watch: null })
    witness('w1', null)
    expect(await readWatchNotes(root, WALNUT)).toEqual({ keeps: true, watch: null })
  })
})

describe('awayFacts', () => {
  it('a note is fresh up to WATCH_NOTE_STALE_MS, and stale after: more than two unchanged turns of the watch and its clock skew', async () => {
    expect(WATCH_NOTE_STALE_MS).toBeGreaterThan(2 * WATCH_NOTE_EVERY_MS + 60_000)
    witness('w1', [note(T)])
    const at = (ms: number) => awayFacts({ root, walnutId: WALNUT, now: () => T + ms })
    expect(await at(WATCH_NOTE_STALE_MS)).toMatchObject({ keeps: true, stale: false, watch: { at: T } })
    expect(await at(WATCH_NOTE_STALE_MS + 1)).toMatchObject({ keeps: true, stale: true, watch: { at: T } })
    // No note at all is never fresh.
    expect(await awayFacts({ root: path.join(root, 'none'), walnutId: WALNUT, now: () => T })).toMatchObject({ keeps: false, stale: true, watch: null })
  })

  it('a note dated ahead of this clock past WATCH_NOTE_AHEAD_MS is never fresh, and never the newest beside one on a right clock', async () => {
    witness('w1', [note(T + WATCH_NOTE_AHEAD_MS + 30 * 60_000, { machine: 'fast-clock' })])
    const at = (ms: number) => awayFacts({ root, walnutId: WALNUT, now: () => T + ms })
    expect(await at(0)).toMatchObject({ stale: true, watch: { machine: 'fast-clock' } })
    // A second standby's note on a right clock wins, and is fresh.
    witness('w2', [note(T - 60_000, { machine: 'right-clock' })])
    expect(await at(0)).toMatchObject({ stale: false, watch: { machine: 'right-clock' } })
    // Ahead by the bound or less is fresh.
    witness('w3', [note(T + WATCH_NOTE_AHEAD_MS, { machine: 'a-little-ahead' })])
    expect(await at(0)).toMatchObject({ stale: false, watch: { machine: 'a-little-ahead' } })
  })

  it('a read that fails or does not end in time answers unread, with no note', async () => {
    const failed = await awayFacts({ root, walnutId: WALNUT, now: () => T, read: async () => { throw new Error('EACCES: permission denied') } })
    expect(failed).toEqual({ readAt: T, keeps: false, watch: null, stale: true, unread: 'EACCES: permission denied' })
    const late = await awayFacts({ root, walnutId: WALNUT, now: () => T, read: () => new Promise(() => {}) })
    expect(late).toMatchObject({ keeps: false, watch: null, stale: true, unread: expect.stringMatching(/did not read within 2 s/) })
  })
})
