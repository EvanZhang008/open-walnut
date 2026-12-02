/**
 * The words of a setup from Settings > Remote Hosts (web/src/components/settings/sections/leader/setup-model.ts): the
 * picker's lines, the first pick, each check row in each state with no impossible value, and after the save the steps,
 * the first copy and "Standby ready", which needs both the witnesses read back and the copy whole; what the follow does
 * next, and Undo setup only while no witness is set up.
 */
import { describe, expect, it } from 'vitest'
import type { LeaderHostsFacts, SetupPlace, SetupRow, SetupView } from '../../web/src/api/leader-hosts'
import { checkSummary, defaultPicks, followWords, placeLine, READ_BACK_GRACE_MS, setupRowWords, setupSteps, standbyEntry, undoStep } from '../../web/src/components/settings/sections/leader/setup-model'
import { clock, rowBits, hostsLine, type Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model'

const names: Names = { local: 'This Mac', localWords: 'this Mac', host: (a) => a }
const places: SetupPlace[] = [
  { key: 'host:cloud-box', kind: 'host', label: 'cloud-box', host: 'cloud-box', machine: 'm-c', beforeLead: true, why: null },
  { key: 'host:spare-box', kind: 'host', label: 'spare-box', host: 'spare-box', machine: 'm-s', beforeLead: false, why: null },
  { key: 'host:home-pc', kind: 'host', label: 'home-pc', host: 'home-pc', machine: 'm-h', beforeLead: false, why: 'Walnut on this host is off: the witness is kept by that Walnut' },
  { key: 'companion', kind: 'companion', label: 'Cloud companion', url: 'https://box.example.test/leader-witness', beforeLead: true, why: null },
]
const GB = 1024 ** 3

describe('the picker', () => {
  it('starts with the standby host, the companion and one more host that can keep a witness', () => {
    expect(defaultPicks(places, 'cloud-box')).toEqual(['host:cloud-box', 'companion', 'host:spare-box'])
    expect(defaultPicks(places.filter((p) => p.kind === 'host'), 'cloud-box')).toEqual(['host:cloud-box', null, 'host:spare-box'])
  })

  it('a place picked in another slot or one that cannot keep a witness is disabled with why', () => {
    const picks = ['host:cloud-box', 'companion', null]
    expect(placeLine(places[0]!, 2, picks, names)).toEqual({ line: 'Unavailable: already witness 1.', disabled: true })
    expect(placeLine(places[2]!, 2, picks, names).line).toBe('Unavailable: Walnut on this host is off: the witness is kept by that Walnut.')
    expect(placeLine(places[1]!, 2, picks, names)).toEqual({ line: 'Keeps a witness in its Walnut service; it has not dialed this Mac.', disabled: false })
    expect(placeLine(places[0]!, 0, picks, names).disabled).toBe(false)
  })
})

describe('the check\'s rows', () => {
  const rows: SetupRow[] = [
    { key: 'walnut', state: 'ready', facts: { version: '0.6.40', ourVersion: '0.6.40' } },
    { key: 'room', state: 'ready', facts: { homeBytes: 20.5 * GB, needBytes: 41 * GB, freeBytes: 52 * GB } },
    { key: 'copy-link', state: 'ready' },
    { key: 'witnesses-there', state: 'ready', facts: { count: 2, of: 3, need: 2 } },
    { key: 'first-lead', state: 'refused', facts: { count: 2, of: 3, need: 3 }, why: 'spare-box has not dialed this computer\'s door for hosts' },
    { key: 'way-back', state: 'note', why: 'Remote Hosts has no row that is this computer, so a switch could not send the copy back here yet' },
  ]

  it('say the design\'s words', () => {
    const w = rows.map((r) => setupRowWords(r, 'cloud-box', names))
    expect(w[0]).toMatchObject({ title: 'Walnut on cloud-box', line: '0.6.40, the same as this Mac.', word: 'Ready' })
    expect(w[1]!.line).toBe('52.0 GB free where the copy goes; a first copy needs up to 41.0 GB, twice the 20.5 GB home.')
    expect(w[2]!.line).toBe('This Mac reaches cloud-box\'s Walnut service.')
    expect(w[3]).toMatchObject({ title: 'Witnesses cloud-box reaches without this Mac', line: '2 of 3 on its own (2 needed).' })
    expect(w[4]).toMatchObject({ title: 'Witnesses this Mac reaches before it leads', word: 'Not ready', tone: 'error' })
    expect(w[4]!.line).toBe('2 of 3 (3 needed). Spare-box has not dialed this computer\'s door for hosts.')
    expect(w[5]).toMatchObject({ title: 'A way back to this Mac', word: 'Not yet', tone: 'muted' })
    expect(w[5]!.line).toBe('Remote Hosts has no row that is this computer, so a switch could not send the copy back here yet. The setup goes ahead without it.')
    expect(setupRowWords({ key: 'way-back', state: 'ready', facts: { hostKey: 'my-mac' } }, 'cloud-box', names).line).toBe('After a switch, the copy comes back through my-mac\'s row.')
    const kept = setupRowWords({ key: 'first-lead', state: 'refused', facts: { count: 3, of: 3, need: 3, empty: 2, kept: ['host:spare-box'] }, why: 'spare-box keeps a witness of this Walnut from an earlier setup, and a setup starts only where none is kept' }, 'cloud-box', names)
    expect(kept.line).toBe('3 of 3 (3 needed). Spare-box keeps a witness of this Walnut from an earlier setup, and a setup starts only where none is kept.')
  })

  it('no row in any state says undefined or NaN, with or without its facts', () => {
    for (const r of rows) for (const state of ['ready', 'refused', 'checking', 'note'] as const) for (const facts of [r.facts, undefined, {}]) {
      const w = setupRowWords({ ...r, state, facts }, 'cloud-box', names)
      expect(`${w.title} ${w.line}`, `${r.key} ${state}`).not.toMatch(/undefined|NaN/)
    }
  })

  it('a small home is measured in MB or KB, never "0.0 GB"', () => {
    const small = setupRowWords({ key: 'room', state: 'ready', facts: { homeBytes: 288_011, needBytes: 576_022, freeBytes: 318 * GB } }, 'cloud-box', names)
    expect(small.line).toBe('318.0 GB free where the copy goes; a first copy needs up to 563 KB, twice the 281 KB home.')
    expect(setupRowWords({ key: 'room', state: 'ready', facts: { homeBytes: 300 * 1024 ** 2, needBytes: 600 * 1024 ** 2, freeBytes: GB } }, 'cloud-box', names).line)
      .toBe('1.0 GB free where the copy goes; a first copy needs up to 600 MB, twice the 300 MB home.')
  })

  it('the Save setup row says what is left', () => {
    expect(checkSummary(null, 2)).toBe('Runs once three witnesses are picked; changes nothing.')
    expect(checkSummary({ host: 'h', at: 1, rows, ready: false, problems: [] }, 3)).toBe('Not ready: the rows above say what to change.')
    expect(checkSummary({ host: 'h', at: 1, rows, ready: true, problems: [] }, 3)).toContain('restarts once')
    expect(checkSummary({ host: 'h', at: 1, rows: [], ready: false, problems: ['cloud-box is picked twice'] }, 3)).toBe('Cloud-box is picked twice.')
  })
})

describe('after the save', () => {
  const view = (over: Partial<SetupView> = {}): SetupView => ({
    record: { v: 1, host: 'cloud-box', machine: 'm-c', savedAt: Date.UTC(2026, 11, 2, 21, 40), witnesses: [{ id: 'w1', at: 'cloud-box' }, { id: 'w2', at: 'companion' }, { id: 'w3', at: 'spare-box' }] },
    permitLoaded: false, canRestart: true, startedAt: Date.UTC(2026, 11, 2, 21, 44), homeBytes: 20 * GB, ...over,
  })
  const facts = (v: SetupView, extra: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({
    on: true, canAct: true, here: { machine: 'mac-1', name: 'mac', leads: true, permit: v.permitLoaded ? { state: 'leading', mayAct: true, remainingMs: 50_000 } : null },
    section: { ok: true, relayCommit: false, takeover: null }, standby: { host: 'cloud-box', dir: '/home/me/.open-walnut-standby', behindS: null, underWay: { since: 1, sentBytes: 6 * GB } },
    setup: v, ...extra,
  })

  it('just saved: the restart waits for its key, the witnesses after it, the copy is sending', () => {
    const v = view()
    const s = setupSteps(facts(v), v, 'cloud-box', names)
    expect(s.steps.map((x) => x.word)).toEqual(['Done', '', 'Next'])
    expect(s.steps[1]!.action).toBe('restart')
    expect(s.copy).toMatchObject({ word: 'Sending', line: '6.0 GB of 20.0 GB sent. Verified once whole.' })
    expect(s.ready).toBe(false)
    expect(hostsLine(facts(v), names)).toMatchObject({ word: 'Restart needed' })
  })

  it('a server that cannot restart itself: no key, the words say to quit and open it', () => {
    const v = view({ canRestart: false })
    const s = setupSteps(facts(v), v, 'cloud-box', names)
    expect(s.steps[1]).toMatchObject({ word: 'Waiting' })
    expect(s.steps[1]!.action).toBeUndefined()
    expect(s.steps[1]!.line).toContain('quit Walnut on this Mac and open it again')
  })

  it('after the restart: 2 of 3 set up, Retry offered; all 3 and read back: done; with the copy whole: Standby ready', () => {
    const partial = view({ permitLoaded: true, record: { ...view().record!, init: { at: 1, ok: false, results: [{ witness: 'w1', ok: true }, { witness: 'w2', ok: true }, { witness: 'w3', ok: false, error: 'no answer from spare-box' }] } } })
    const p = setupSteps(facts(partial), partial, 'cloud-box', names)
    expect(p.steps[2]).toMatchObject({ word: '2 of 3', action: 'retry-witnesses' })
    expect(hostsLine(facts(partial), names)).toMatchObject({ word: 'Setting up', text: 'Setting up the witnesses: 2 of 3 set up. The first copy is sending: 6.0 GB so far.' })
    const done = view({ permitLoaded: true, record: { ...view().record!, init: { at: 1, ok: true, results: [{ witness: 'w1', ok: true }, { witness: 'w2', ok: true }, { witness: 'w3', ok: true, joined: true }] } } })
    const witnesses = { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: Date.UTC(2026, 11, 2, 21, 46) }
    const held = facts(done, { witnesses, standby: { host: 'cloud-box', dir: '/x', behindS: 3, held: { batch: 1, takenAt: '' }, landedAt: Date.UTC(2026, 11, 2, 22, 4) } })
    const d = setupSteps(held, done, 'cloud-box', names)
    expect(d.steps.map((x) => x.word)).toEqual(['Done', 'Done', 'Done'])
    expect(d.steps[2]!.line).toContain('3 of 3 set up, and this Mac holds its write permission at all 3')
    expect(d.copy.word).toBe('Done')
    expect(d.ready).toBe(true)
    // A copy whole before the witnesses' setup minted their keys: not ready until a batch after it lands.
    const early = setupSteps(facts(done, { witnesses, standby: { host: 'cloud-box', dir: '/x', behindS: 3, held: { batch: 1, takenAt: '' }, landedAt: 3 } }), { ...done, record: { ...done.record!, init: { ...done.record!.init!, at: 5 } } }, 'cloud-box', names)
    expect(early.copy).toMatchObject({ word: 'Sending', tone: 'live' })
    expect(early.copy.line).toContain('the next batch brings the witnesses\' keys')
    expect(early.ready).toBe(false)
  })

  it('all three set up but the page\'s read lags: "Reading back", no Retry; still unread after the grace: Retry, no retry promised', () => {
    const at = Date.UTC(2026, 11, 2, 21, 45)
    const all = view({ permitLoaded: true, record: { ...view().record!, init: { at, ok: true, results: [{ witness: 'w1', ok: true }, { witness: 'w2', ok: true }, { witness: 'w3', ok: true }] } } })
    const lag = facts(all, { witnesses: { answered: 3, of: 3, need: 2, naming: 0, unconfirmed: [], at } })
    const soon = setupSteps(lag, all, 'cloud-box', names, at + 20_000).steps[2]!
    expect(soon).toMatchObject({ word: 'Reading back', tone: 'live' })
    expect(soon.action).toBeUndefined()
    const late = setupSteps(lag, all, 'cloud-box', names, at + READ_BACK_GRACE_MS + 1).steps[2]!
    expect(late).toMatchObject({ word: '0 of 3', tone: 'warn', action: 'retry-witnesses' })
    expect(late.line).toContain('0 of 3 name this Mac')
    expect(late.line).not.toContain('tries again')
  })

  it('the copy stopped: its reason and Retry', () => {
    const v = view({ permitLoaded: true })
    const s = setupSteps(facts(v, { standby: { host: 'cloud-box', dir: '/x', behindS: null, lastFailure: { at: 1, reason: 'the copy link to cloud-box closed.' } } }), v, 'cloud-box', names)
    expect(s.copy).toMatchObject({ word: 'Stopped', action: 'retry-copy' })
    expect(s.copy.line).toContain('the copy link to cloud-box closed. Retry starts the copy again.')
  })
})

describe('where a setup starts', () => {
  const before: LeaderHostsFacts = {
    on: true, canAct: true, here: { machine: 'mac-1', name: 'mac', leads: true, permit: null }, standby: null,
    setup: { record: null, permitLoaded: false, canRestart: true, startedAt: 1, places },
  }

  it('the row menu offers "Keep a standby copy here..." on a host that can keep one, disabled with why on one that cannot', () => {
    expect(rowBits(before, { alias: 'cloud-box', local: false }, names)?.item).toEqual({ key: 'leader-setup', label: 'Keep a standby copy here...', disabled: false })
    expect(rowBits(before, { alias: 'home-pc', local: false }, names)?.item).toMatchObject({ key: 'leader-setup', disabled: true })
    expect(rowBits({ ...before, canAct: false }, { alias: 'cloud-box', local: false }, names)?.item).toBeNull()
  })

  it('the Details row: Set up... before any setup; Show setup on the host that keeps it; nothing for a window that reads only', () => {
    expect(standbyEntry(before, 'cloud-box', names)).toEqual({ help: 'Not kept here. With a copy, cloud-box can take over as your main Walnut.', button: 'Set up...' })
    expect(standbyEntry(before, 'home-pc', names)?.button).toBeNull()
    expect(standbyEntry({ ...before, canAct: false }, 'cloud-box', names)).toBeNull()
    const saved: LeaderHostsFacts = { ...before, standby: { host: 'cloud-box', dir: '/x', behindS: null }, setup: { ...before.setup!, places: undefined, record: { v: 1, host: 'cloud-box', machine: 'm-c', savedAt: 1, witnesses: [] } } }
    expect(standbyEntry(saved, 'cloud-box', names)?.button).toBe('Show setup')
    expect(standbyEntry(saved, 'spare-box', names)).toEqual({ help: 'Not kept here: your Walnut keeps its standby copy on cloud-box.', button: null })
  })
})

describe('the follow and the undo', () => {
  const rec = { v: 1 as const, host: 'cloud-box', machine: 'm-c', savedAt: Date.UTC(2026, 11, 2, 21, 40), witnesses: [{ id: 'w1', at: 'cloud-box' }, { id: 'w2', at: 'companion' }, { id: 'w3', at: 'spare-box' }] }
  const failed = { at: Date.UTC(2026, 11, 2, 21, 45), ok: false, results: [{ witness: 'w1', ok: false, error: 'not made: it did not answer' }] }
  const view = (over: Partial<SetupView> = {}): SetupView => ({ record: rec, permitLoaded: true, canRestart: true, startedAt: 1, homeBytes: GB, ...over })
  const facts = (v: SetupView, permit: string | null = 'waiting', extra: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({
    on: true, canAct: true, here: { machine: 'mac-1', name: 'mac', leads: true, permit: permit ? { state: permit, mayAct: permit === 'leading', remainingMs: 0 } : null },
    section: { ok: true, relayCommit: false, takeover: null }, standby: { host: 'cloud-box', dir: '/x', behindS: null }, setup: v, ...extra,
  })

  it('a missing witness says when Walnut tries again, or that it stopped trying', () => {
    const at = (h: number, m: number) => new Date(2026, 11, 2, h, m).getTime()
    expect(followWords({ state: 'waiting', tries: 3, nextAt: at(21, 47), stoppedAt: null })).toBe(`Walnut tries again at ${clock(at(21, 47))}; Retry tries now.`)
    expect(followWords({ state: 'running', tries: 3, nextAt: null, stoppedAt: null })).toBe('Walnut is trying again now.')
    expect(followWords({ state: 'stopped', tries: 30, nextAt: null, stoppedAt: at(23, 10) })).toBe(`Walnut stopped trying at ${clock(at(23, 10))}: Retry tries again.`)
    expect(followWords(undefined)).toBe('Retry tries again.')
    const stopped = view({ record: { ...rec, init: failed, follow: { state: 'stopped', tries: 30, nextAt: null, stoppedAt: at(23, 10) } } })
    const w = setupSteps(facts(stopped, 'leading'), stopped, 'cloud-box', names).steps[2]!
    expect(w.line).toBe(`0 of 3 set up, ${clock(failed.at)}. W1: not made: it did not answer. Walnut stopped trying at ${clock(at(23, 10))}: Retry tries again.`)
    expect(hostsLine(facts(stopped, 'leading'), names)).toMatchObject({ word: 'Needs a look', text: `Walnut stopped trying to set up the witnesses at ${clock(at(23, 10))}: 0 of 3 set up. Retry is in the setup under cloud-box.` })
  })

  it('Undo setup: offered before the restart and while no witness is set up; gone once one is, while leading, or while it runs', () => {
    const saved = view({ permitLoaded: false })
    expect(undoStep(facts(saved, null), saved, 'cloud-box')).toMatchObject({ action: 'undo', line: 'Takes the standby and witness settings out again, as before the save. What the first copy sent stays on cloud-box. Offered until a witness is set up.' })
    const none = view({ record: { ...rec, init: failed } })
    expect(undoStep(facts(none), none, 'cloud-box')!.line).toContain('as before the save, and restarts Walnut.')
    expect(setupSteps(facts(none), none, 'cloud-box', names).undo?.action).toBe('undo')
    const one = view({ record: { ...rec, init: { ...failed, results: [{ witness: 'w2', ok: true, made: true }] } } })
    expect(undoStep(facts(one), one, 'cloud-box')).toBeNull()
    expect(undoStep(facts(none, 'leading'), none, 'cloud-box')).toBeNull()
    const running = view({ record: { ...rec, initRunning: true } })
    expect(undoStep(facts(running), running, 'cloud-box')).toBeNull()
    expect(undoStep({ ...facts(none), canAct: false }, none, 'cloud-box')).toBeNull()
  })

  it('after an undo while the permission still runs: Restart needed, and no setup offered meanwhile', () => {
    const after = view({ record: null })
    const f = facts(after, 'waiting', { standby: null, section: { ok: false, problem: 'no leader_switch section', relayCommit: false, takeover: null } })
    expect(hostsLine(f, names)).toMatchObject({ word: 'Restart needed', text: 'The setup was undone. Restart Walnut on this Mac: it still runs the permission it loaded, and sends and routines wait until then.' })
  })
})
