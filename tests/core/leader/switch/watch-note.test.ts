/**
 * The standby watch's note (src/core/leader/switch/watch-note.ts): what one round leaves at the witnesses, when it
 * leaves it (on a change, else every WATCH_NOTE_EVERY_MS), one write at a time, a write no witness took said once in
 * the log and never tried again before the next change or turn, and nothing once the watch stopped. Its wire shape
 * (witness-wire.ts parseSwitchNote) and the readers that must never take it for a switch's note are checked here too;
 * the round trip through real witnesses is switch-notes.test.ts's, the watch's own rounds takeover.test.ts's.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { COUNT_EVERY_MS, createWatchNoter, OFF_HERE_WHY, TAKEOVER_OFF_WHY, watchNoteOf, WATCH_NOTE_EVERY_MS, type WatchSeen } from '../../../../src/core/leader/switch/watch-note.js'
import { parseSwitchNote, WATCH_NOTE_ID, WATCH_NOTE_STEPS, WATCH_WHY_MAX, NOTE_WHY_MAX, type SwitchNote } from '../../../../src/core/leader/switch/witness-wire.js'
import { forgetLocalWitnesses, serveSwitchNote, setUpLocalWitnesses, NOTES_FILE } from '../../../../src/core/leader/switch/local-witnesses.js'
import type { NotesAccess } from '../../../../src/core/leader/switch/switch-notes.js'
import type { TakeoverWatchStatus } from '../../../../src/core/leader/switch/takeover-watch.js'

const AT = '2026-12-03T10:00:00.000Z'
const status = (state: TakeoverWatchStatus['state'], more: Partial<TakeoverWatchStatus> = {}): TakeoverWatchStatus => ({ state, at: AT, ...more })
const seen = (gone: boolean, answered = 3, of = 3, from = 'machine-b'): WatchSeen => ({ reading: { answered, of }, verdict: { gone, from } })
const ACCESS = { places: [], here: { machineId: 'machine-a', root: '/nowhere', walnutId: () => 'w' }, walnutId: 'w' } as NotesAccess

describe('watchNoteOf', () => {
  it('names the watch\'s state, the leader the witnesses name, whether it is gone, and how many answered of how many', () => {
    expect(watchNoteOf('machine-a', status('gone', { leader: 'machine-b', goneForMs: 12_000, why: 'counting' }), seen(true, 2, 3), false)).toEqual({
      switchId: WATCH_NOTE_ID, machine: 'machine-a', step: 'gone', why: 'counting', leader: 'machine-b', gone: true, answered: 2, of: 3, needed: 2, goneForMs: 12_000,
    })
    // Five witnesses: a majority is three.
    expect(watchNoteOf('machine-a', status('watching'), seen(false, 4, 5), false)).toMatchObject({ step: 'watching', leader: 'machine-b', gone: false, needed: 3 })
    // No reading this round (a takeover under way, a config that names another standby dir): only the state.
    expect(watchNoteOf('machine-a', status('started', { why: 'takeover t-1 runs' }), null, false)).toEqual({ switchId: WATCH_NOTE_ID, machine: 'machine-a', step: 'started', why: 'takeover t-1 runs' })
  })

  it('with the takeover off it says so as an observation: state off, its own reason, the leader and the answers, no count', () => {
    const n = watchNoteOf('machine-a', status('off', { why: 'leader_switch.takeover is off', goneForMs: 5 }), seen(true), true)
    expect(n).toEqual({ switchId: WATCH_NOTE_ID, machine: 'machine-a', step: 'off', why: TAKEOVER_OFF_WHY, leader: 'machine-b', gone: true, answered: 3, of: 3, needed: 2 })
  })

  it('carries no folder of this machine: an off in fixed words, any path in a reason cut', () => {
    const misplaced = watchNoteOf('machine-a', status('off', { why: 'the leader\'s config names /Users/someone/walnut/standby as this machine\'s standby_dir, not /srv/standby' }), null, false)
    expect(misplaced.why).toBe(OFF_HERE_WHY)
    const given = watchNoteOf('machine-a', status('given-up', { why: 'the copy at /var/lib/walnut/standby/copy moved, and ~/x/y too; a person decides' }), seen(true), false)
    expect(given.why).toBe('the copy at <a folder> moved, and <a folder> too; a person decides')
    expect(watchNoteOf('machine-a', status('watching', { why: 'machine machine-b still holds the write permission: record 4 and/or 5' }), seen(false), false).why)
      .toBe('machine machine-b still holds the write permission: record 4 and/or 5')
  })

  it('a reason past the watch\'s bound is cut to it, and every note it makes parses at a witness', () => {
    const n = watchNoteOf('machine-a', status('given-up', { why: 'y'.repeat(WATCH_WHY_MAX * 2) }), seen(true), false)
    expect(n.why).toHaveLength(WATCH_WHY_MAX)
    for (const step of WATCH_NOTE_STEPS) {
      const note = { ...watchNoteOf('machine-a', status(step as TakeoverWatchStatus['state'], { leader: 'machine-b', goneForMs: 1 }), seen(true), false), at: AT }
      expect(parseSwitchNote(note)).toEqual(note)
    }
  })
})

describe('parseSwitchNote with watch notes', () => {
  const watch = { switchId: WATCH_NOTE_ID, machine: 'machine-a', step: 'gone', at: AT }
  it('takes the watch\'s fields only under its id, and under its id only a watch\'s state', () => {
    expect(parseSwitchNote({ ...watch, leader: 'machine-b', gone: true, goneForMs: 0, answered: 0, of: 64, needed: 33 })).not.toBeNull()
    expect(parseSwitchNote({ ...watch, step: 'handed-over' })).toBeNull()
    expect(parseSwitchNote({ switchId: 'S1', machine: 'machine-a', step: 'gone', at: AT, gone: true })).toBeNull()
    expect(parseSwitchNote({ switchId: 'S1', machine: 'machine-a', step: 'handed-over', at: AT, why: 'x'.repeat(NOTE_WHY_MAX) })).not.toBeNull()
  })
  it('refuses a field out of its bounds', () => {
    for (const bad of [
      { why: 'x'.repeat(WATCH_WHY_MAX + 1) }, { leader: 'has space' }, { leader: 7 }, { gone: 'yes' }, { goneForMs: -1 }, { goneForMs: 1.5 },
      { goneForMs: 366 * 86_400_000 }, { answered: 65 }, { of: -1 }, { needed: '2' }, { extra: 1 },
    ]) expect(parseSwitchNote({ ...watch, ...bad }), JSON.stringify(bad)).toBeNull()
  })
  it('way a refuses what the door refuses, before it writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-note-a-'))
    try {
      setUpLocalWitnesses([{ id: 'd1', dir }])
      expect(await serveSwitchNote(dir, { op: 'write', note: { ...watch, step: 'handed-over' } as SwitchNote })).toBeNull()
      expect(fs.existsSync(path.join(dir, NOTES_FILE))).toBe(false)
      expect(await serveSwitchNote(dir, { op: 'write', note: { ...watch, leader: 'machine-b' } as SwitchNote })).toHaveLength(1)
    } finally { forgetLocalWitnesses(); fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('createWatchNoter', () => {
  const THREE = { ...ACCESS, places: [{ id: 'w1', dir: '/w1' }, { id: 'w2', dir: '/w2' }, { id: 'w3', dir: '/w3' }] } as NotesAccess
  function noter(o: { took?: number | (() => Promise<number>); access?: NotesAccess | null; live?: () => boolean } = {}) {
    let t = 0
    const writes: Array<Omit<SwitchNote, 'at'>> = []
    const logs: string[] = []
    const n = createWatchNoter({
      me: 'machine-a', now: () => t, live: o.live ?? (() => true), log: (_l, msg) => logs.push(msg),
      access: async () => o.access === undefined ? ACCESS : o.access,
      write: async (_a, note) => { writes.push(note); return typeof o.took === 'function' ? o.took() : o.took ?? 3 },
    })
    return { n, writes, logs, at: (ms: number) => { t = ms } }
  }
  const settle = async (n: { pending(): Promise<void> | null }) => { await n.pending() }

  it('leaves a note when it changes, not again while it stays the same, and again once WATCH_NOTE_EVERY_MS passed', async () => {
    const { n, writes, at } = noter()
    n.leave(status('watching', { leader: 'machine-b' }), seen(false), false); await settle(n)
    n.leave(status('watching', { leader: 'machine-b' }), seen(false), false); await settle(n)
    expect(writes).toHaveLength(1)
    // How long it has been gone grows each round: not a change.
    n.leave(status('gone', { goneForMs: 1_000 }), seen(true), false); await settle(n)
    n.leave(status('gone', { goneForMs: 6_000 }), seen(true), false); await settle(n)
    expect(writes.map((w) => w.step)).toEqual(['watching', 'gone'])
    at(WATCH_NOTE_EVERY_MS - 1)
    n.leave(status('gone', { goneForMs: 9_000 }), seen(true), false); await settle(n)
    expect(writes).toHaveLength(2)
    at(WATCH_NOTE_EVERY_MS)
    n.leave(status('gone', { goneForMs: 12_000 }), seen(true), false); await settle(n)
    expect(writes).toHaveLength(3)
    expect(writes[2]).toMatchObject({ step: 'gone', goneForMs: 12_000 })
  })

  it('a write some witness did not take is tried once more at the next round, then not before the next change or turn', async () => {
    let took = 2
    const { n, writes, at } = noter({ access: THREE, took: () => Promise.resolve(took) })
    n.leave(status('gone'), seen(true), false); await settle(n)
    n.leave(status('gone'), seen(true), false); await settle(n)
    n.leave(status('gone'), seen(true), false); await settle(n)
    expect(writes).toHaveLength(2)
    // The turn: written, and once more after it when a witness still did not take it.
    at(WATCH_NOTE_EVERY_MS)
    n.leave(status('gone'), seen(true), false); await settle(n)
    n.leave(status('gone'), seen(true), false); await settle(n)
    expect(writes).toHaveLength(4)
    // All took it: no retry.
    took = 3
    n.leave(status('started'), seen(true), false); await settle(n)
    n.leave(status('started'), seen(true), false); await settle(n)
    expect(writes).toHaveLength(5)
  })

  it('a change of the answer count alone is left at most every COUNT_EVERY_MS', async () => {
    const { n, writes, at } = noter()
    n.leave(status('watching'), seen(false, 3, 3), false); await settle(n)
    n.leave(status('watching'), seen(false, 2, 3), false); await settle(n)
    expect(writes).toHaveLength(1)
    at(COUNT_EVERY_MS)
    n.leave(status('watching'), seen(false, 2, 3), false); await settle(n)
    expect(writes.map((w) => w.answered)).toEqual([3, 2])
    // Any other change goes at once.
    n.leave(status('gone'), seen(true, 2, 3), false); await settle(n)
    expect(writes).toHaveLength(3)
  })

  it('one write at a time: a round that ends while the last note is still on its way leaves none', async () => {
    let release = (_n: number) => {}
    let held = true
    // The first write waits until released; the ones after it are taken at once.
    const { n, writes } = noter({ took: () => held ? new Promise<number>((r) => { release = r; held = false }) : Promise.resolve(3) })
    n.leave(status('watching'), seen(false), false)
    await new Promise((r) => setImmediate(r))
    n.leave(status('gone'), seen(true), false)
    expect(writes).toHaveLength(1)
    release(3); await settle(n)
    n.leave(status('gone'), seen(true), false); await settle(n)
    expect(writes.map((w) => w.step)).toEqual(['watching', 'gone'])
  })

  it('a note no witness took (an older door refuses its fields, none reached) is said once, and tried again only at the next change or turn', async () => {
    const { n, writes, logs, at } = noter({ took: 0 })
    n.leave(status('gone'), seen(true), false); await settle(n)
    n.leave(status('gone'), seen(true), false); await settle(n)
    expect(writes).toHaveLength(1)
    at(WATCH_NOTE_EVERY_MS)
    n.leave(status('gone'), seen(true), false); await settle(n)
    expect(writes).toHaveLength(2)
    expect(logs.filter((l) => /no witness took the watch's note/.test(l))).toHaveLength(1)
    // A write that throws counts as none taken: the round never sees it.
    const thrown = noter({ took: () => Promise.reject(new Error('door down')) })
    expect(() => thrown.n.leave(status('gone'), seen(true), false)).not.toThrow()
    await settle(thrown.n)
    expect(thrown.logs).toHaveLength(1)
  })

  it('nothing without the notes access (the experiment off in the copy), and nothing once the watch stopped', async () => {
    const off = noter({ access: null })
    off.n.leave(status('off'), null, false); await settle(off.n)
    expect(off.writes).toEqual([])
    expect(off.logs).toEqual([])
    let live = true
    const stopped = noter({ live: () => live })
    live = false
    stopped.n.leave(status('gone'), seen(true), false); await settle(stopped.n)
    expect(stopped.writes).toEqual([])
  })
})

describe('the readers of switch notes', () => {
  // Every reader asks for one switch's id (readSwitchNotes, the door's read op), so a watch note is never taken for a
  // switch's; only watch-view.ts reads the notes file whole, and keeps only WATCH_NOTE_ID's. A new reader joins here.
  const SRC = path.resolve(__dirname, '../../../../src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [])
  const all = files(SRC).map((f) => ({ f: path.relative(SRC, f), text: fs.readFileSync(f, 'utf8') }))
  it('the notes file is read whole only by the witness itself and watch-view.ts', () => {
    expect(all.filter((x) => /\bNOTES_FILE\b|WITNESS_NOTES_FILE|switch-notes\.json/.test(x.text)).map((x) => x.f).sort()).toEqual([
      // witness-wire.ts names it in a comment; team-note.ts's NOTES_FILE is another file (org/team-notes.json).
      'core/leader/switch/local-witnesses.ts', 'core/leader/switch/watch-view.ts', 'core/leader/switch/witness-wire.ts', 'core/org/team-note.ts', 'lib/witness-record-files.ts',
    ])
    expect(fs.readFileSync(path.join(SRC, 'core/leader/switch/watch-view.ts'), 'utf8')).toMatch(/n\.switchId === WATCH_NOTE_ID/)
  })
  it('each call of readSwitchNotes asks for a switch\'s own id, or the watch\'s own', () => {
    const calls = all.flatMap((x) => [...x.text.matchAll(/readSwitchNotes\(\s*\w+\s*,\s*([^)]+?)\s*\)/g)].map((m) => `${x.f}: ${m[1]}`))
    expect(calls.sort()).toEqual([
      'core/leader/switch/source-job.ts: s.id',
      // The stop of the standby copy reads back the standby's watch: the watch's own id, never a switch's.
      'core/leader/switch/standby-stop.ts: WATCH_NOTE_ID',
      'core/leader/switch/switch-command.ts: switchId',
    ])
  })
})
