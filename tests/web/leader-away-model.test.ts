/**
 * The Hosts line where the page cannot ask the main Walnut itself (web/src/components/settings/sections/leader/
 * away-model.ts): on a server where the leader is away it says only what the standby watch read, with its source and
 * time; "No leader" only from a fresh reading of a majority, else "Can't verify the leader". After an automatic takeover
 * the new leader's page says "Taken over", from which moment changes may be missing, and where the recovery details are.
 */
import { describe, expect, it } from 'vitest'
import type { AwayFacts, AwayWatch, LeaderHostsFacts } from '../../web/src/api/leader-hosts'
import { awayLine, takenOverLine } from '../../web/src/components/settings/sections/leader/away-model'
import { clock, type Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model'

const names: Names = { local: 'This Mac', localWords: 'this Mac', host: (a) => a }
const NOW = Date.parse('2026-12-03T10:00:00.000Z')
const AT = NOW - 120_000
const watch = (more: Partial<AwayWatch> = {}): AwayWatch => ({ machine: 'cloud-box', state: 'gone', at: AT, leader: 'home-mac', gone: true, answered: 3, of: 3, needed: 2, ...more })
const away = (w: AwayWatch | null, more: Partial<AwayFacts> = {}): LeaderHostsFacts => ({ on: true, canAct: false, at: NOW, away: { readAt: NOW, keeps: true, watch: w, stale: false, ...more } })
const line = (f: LeaderHostsFacts) => awayLine(f, names, NOW)!

describe('awayLine', () => {
  it('none where the page reads the main Walnut itself', () => {
    expect(awayLine({ on: true, canAct: true, at: NOW }, names, NOW)).toBeNull()
  })

  it('No leader only from a fresh reading of a majority whose leader\'s permission ran out, said as the watch\'s reading', () => {
    const off = line(away(watch({ state: 'off', why: 'the automatic takeover is off' })))
    expect(off).toMatchObject({ word: 'No leader', tone: 'error', action: 'check-again' })
    expect(off.text).toBe(`No leader confirmed as of ${clock(AT)}, from cloud-box's standby watch: home-mac's permission ran out; the automatic takeover is off.`)
    const gone = line(away(watch({ goneForMs: 90_000 })))
    expect(gone.text).toBe(`No leader confirmed as of ${clock(AT)}, from cloud-box's standby watch: home-mac's permission ran out 2 min ago.`)
    expect(gone.help).toBe('The standby takes over once the leader has been gone long enough, if its copy is close enough.')
    // The watch's first gone round: no age yet.
    expect(line(away(watch({ goneForMs: 0 }))).text).toBe(`No leader confirmed as of ${clock(AT)}, from cloud-box's standby watch: home-mac's permission ran out.`)
    const gaveUp = line(away(watch({ state: 'given-up', why: 'not tried again on this record; a person decides' })))
    expect(gaveUp.text).toMatch(/permission ran out and cloud-box did not take over\.$/)
    expect(gaveUp.help).toBe('Automatic takeover did not start: not tried again on this record; a person decides.')
  })

  it('a leader the witnesses still name reads Not reached; a takeover under way reads Switching, with or without its leader', () => {
    expect(line(away(watch({ state: 'watching', gone: false })))).toMatchObject({ word: 'Not reached', tone: 'muted', text: `Your main Walnut runs on home-mac, as of ${clock(AT)}, from cloud-box's standby watch. This page cannot read it directly right now.` })
    expect(line(away(watch({ state: 'started' }))).text).toBe(`As of ${clock(AT)}, cloud-box's standby watch says it is taking over from home-mac.`)
    const bare: AwayWatch = { machine: 'cloud-box', state: 'started', at: AT }
    expect(line(away(bare))).toMatchObject({ word: 'Switching', text: `As of ${clock(AT)}, cloud-box's standby watch says it is taking over.` })
  })

  it('Can\'t verify the leader, with the time of the last reading: stale, short of a majority, no leader named, nothing read', () => {
    const stale = line(away(watch(), { stale: true }))
    expect(stale).toMatchObject({ word: 'Can\'t verify the leader', tone: 'warn', block: true, action: 'check-again' })
    expect(stale.text).toBe(`Last read ${clock(AT)}, 2 min ago, from cloud-box's standby watch; no newer reading has reached this server.`)
    expect(line(away(watch({ answered: 1 }))).text).toBe(`Last read ${clock(AT)}, 2 min ago: only 1 of 3 witnesses answered cloud-box's standby watch.`)
    // A short reading is never No leader, even when the note says gone.
    expect(line(away(watch({ answered: 1, gone: true }))).word).toBe('Can\'t verify the leader')
    expect(line(away(watch({ leader: undefined, state: 'off' }))).word).toBe('Can\'t verify the leader')
    expect(line(away(null)).text).toBe('No reading from a standby watch has reached this server yet.')
    expect(line(away(null, { keeps: false, stale: true })).text).toMatch(/keeps no witness of your Walnut/)
    expect(line(away(null, { keeps: false, stale: true, unread: 'the witness notes here did not read within 2 s' })).text)
      .toBe('This server could not read the standby watch\'s reading: the witness notes here did not read within 2 s.')
  })

  it('a machine id names no one on a phone: the line says the role', () => {
    const ids = { machine: 'a'.repeat(32), leader: 'b'.repeat(32) }
    expect(line(away(watch({ ...ids, state: 'off' }))).text).toBe(`No leader confirmed as of ${clock(AT)}, from the standby's watch: your main Walnut's permission ran out; the automatic takeover is off.`)
    expect(line(away(watch({ ...ids, state: 'watching', gone: false }))).text).toMatch(/^Your main Walnut still leads, as of .+, from the standby's watch\./)
    expect(line(away(watch({ ...ids, state: 'started' }))).text).toMatch(/^As of .+, the standby's watch says it is taking over from your main Walnut\.$/)
  })
})

describe('takenOverLine', () => {
  const t = { id: 'takeover-1', from: 'b'.repeat(32), to: 'a'.repeat(32), ledAt: '2026-12-03T09:00:00.000Z', takenAt: '2026-12-03T08:59:30.000Z', byHand: false }
  const leads = (more: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({
    on: true, canAct: true, at: NOW, takenOver: t,
    here: { machine: 'a'.repeat(32), name: 'cloud-box', leads: true, permit: null }, ...more,
  } as LeaderHostsFacts)
  it('the new leader says it took over, when, and from which moment changes may be missing; the key opens the recovery details', () => {
    const l = takenOverLine(leads(), names)!
    expect(l).toMatchObject({ word: 'Taken over', tone: 'warn', action: 'recovery' })
    expect(l.text).toBe(`This Mac took over from the old leader at ${clock(Date.parse(t.ledAt))}. Changes after ${clock(Date.parse(t.takenAt))} may be missing.`)
    // The old leader as a host row of this page names it.
    const named = takenOverLine(leads({ hosts: { 'home-mac': { machine: 'b'.repeat(32), role: null, switchTarget: true } } }), names)!
    expect(named.text).toMatch(/^This Mac took over from home-mac at /)
  })
  it('none on a page that does not lead, or with no takeover', () => {
    expect(takenOverLine(leads({ here: { machine: 'a'.repeat(32), name: 'x', leads: false, permit: null } } as Partial<LeaderHostsFacts>), names)).toBeNull()
    expect(takenOverLine(leads({ takenOver: null }), names)).toBeNull()
  })
})
