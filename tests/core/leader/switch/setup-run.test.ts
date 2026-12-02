/**
 * A setup of the leader switch from Settings (core/leader/switch/setup-run.ts), with stand-in facts: the check's rows
 * (the host's Walnut, the room for the first copy, the copy link, what the standby and this server's first lead reach,
 * what each picked witness holds, the way back), the save's refusals and what it writes, in what order. The witnesses
 * after the restart: setup-follow.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-setup-run'))

import { SetupRefused, saveSetup, setupCheck, type SetupDeps } from '../../../../src/core/leader/switch/setup-run.js'
import { readSetupRecord } from '../../../../src/core/leader/switch/setup-record.js'
import { parseSwitchSettings } from '../../../../src/core/leader/switch/settings.js'
import type { PlaceFacts, SetupSections } from '../../../../src/core/leader/switch/setup-plan.js'

const GB = 1e9
let home = ''
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-run-')) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

const PICK = ['host:cloud-box', 'companion', 'host:spare-box']

function deps(over: Partial<SetupDeps> = {}, place: Partial<PlaceFacts> = {}) {
  const written: SetupSections[] = []
  const d: SetupDeps & { written: SetupSections[]; copies: number; reads: number } = {
    written, copies: 0, reads: 0,
    home, now: () => 1_000, me: () => 'mac-1', port: () => 3456, hereStandbyDir: () => '/Users/me/.open-walnut-standby',
    placeFacts: async () => ({
      me: 'mac-1',
      hosts: [
        { alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: true },
        { alias: 'spare-box', label: 'spare-box', machine: 'm-spare', service: 'running', dialed: true },
        { alias: 'my-mac', label: 'my-mac', machine: 'mac-1', service: 'off', dialed: false },
      ],
      companion: { url: 'https://box.example.test/leader-witness' },
      ...place,
    }),
    hostHome: async () => '/home/me',
    hostFree: () => ({ freeBytes: 52 * GB, at: 900 }),
    homeBytes: async () => 20.5 * GB,
    hostWalnut: async () => ({ version: '0.6.40' }),
    ourVersion: () => '0.6.40',
    launcher: () => ['sh', '-c', 'exec walnut "$@"', 'walnut'],
    linkUp: () => true,
    readWitnesses: async (ws) => { d.reads++; return ws.map((w) => ({ id: w.id, seen: 'absent' as const })) },
    configState: () => ({ flag: true, hasSwitch: false, hasStandby: false }),
    writeSections: async (s) => { written.push(s); return true },
    startCopy: async () => { d.copies++ },
    leads: () => true,
    ...over,
  }
  return d
}

const row = (c: Awaited<ReturnType<typeof setupCheck>>, key: string) => c.rows.find((r) => r.key === key)!

describe('the setup\'s check', () => {
  it('the design\'s pick on a host with room, the same Walnut and a link: every row ready', async () => {
    const c = await setupCheck('cloud-box', PICK, deps())
    expect(c.ready).toBe(true)
    expect(c.rows.map((r) => `${r.key}:${r.state}`)).toEqual(['walnut:ready', 'room:ready', 'copy-link:ready', 'witnesses-there:ready', 'first-lead:ready', 'way-back:ready'])
    expect(row(c, 'way-back').facts).toEqual({ hostKey: 'my-mac' })
    expect(row(c, 'room').facts).toMatchObject({ homeBytes: 20.5 * GB, needBytes: 41 * GB, freeBytes: 52 * GB })
  })

  it('another Walnut on the host, or one that does not answer: refused, with what to do', async () => {
    const older = await setupCheck('cloud-box', PICK, deps({ hostWalnut: async () => ({ version: '0.6.39' }) }))
    expect(row(older, 'walnut')).toMatchObject({ state: 'refused', facts: { version: '0.6.39', ourVersion: '0.6.40' } })
    expect(row(older, 'walnut').why).toContain('Update to this build')
    const silent = await setupCheck('cloud-box', PICK, deps({ hostWalnut: async () => ({ why: 'no answer within 20 s' }) }))
    expect(row(silent, 'walnut').why).toBe('Walnut on cloud-box did not answer: no answer within 20 s')
    expect(silent.ready).toBe(false)
  })

  it('the room: still measured, not known, too little, enough', async () => {
    expect(row(await setupCheck('cloud-box', PICK, deps({ homeBytes: async () => null })), 'room').state).toBe('checking')
    expect(row(await setupCheck('cloud-box', PICK, deps({ hostFree: () => null })), 'room').why).toContain('not known yet')
    expect(row(await setupCheck('cloud-box', PICK, deps({ hostFree: () => ({ freeBytes: 40 * GB, at: 1 }) })), 'room').state).toBe('refused')
    expect(row(await setupCheck('cloud-box', PICK, deps({ hostFree: () => ({ freeBytes: 41 * GB, at: 1 }) })), 'room').state).toBe('ready')
  })

  it('no host dialed this computer\'s door: the first lead reaches 1 of 3, refused with the reason', async () => {
    const c = await setupCheck('cloud-box', PICK, deps({}, { hosts: [
      { alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: false },
      { alias: 'spare-box', label: 'spare-box', machine: 'm-spare', service: 'running', dialed: false },
    ] }))
    expect(row(c, 'first-lead')).toMatchObject({ state: 'refused', facts: { count: 1, of: 3, need: 3 } })
    expect(row(c, 'first-lead').why).toContain('door for hosts')
  })

  it('each picked witness is read once all are reached, and only one that holds nothing passes', async () => {
    const read = (seen: Record<string, string>) => async (ws: readonly { id: string }[]) => ws.map((w) => ({ id: w.id, seen: (seen[w.id] ?? 'absent') as 'absent' }))
    const blank = await setupCheck('cloud-box', PICK, deps({ readWitnesses: read({ w3: 'blank' }) }))
    expect(row(blank, 'first-lead')).toMatchObject({ state: 'refused', facts: { count: 3, empty: 2, kept: ['host:spare-box'] } })
    expect(row(blank, 'first-lead').why).toBe('spare-box keeps a witness of this Walnut from an earlier setup, and a setup starts only where none is kept')
    expect(blank.ready).toBe(false)
    const record = await setupCheck('cloud-box', PICK, deps({ readWitnesses: read({ w2: 'record' }) }))
    expect(row(record, 'first-lead').why).toContain('Cloud companion keeps a witness of this Walnut')
    const silent = await setupCheck('cloud-box', PICK, deps({ readWitnesses: read({ w1: 'unreached' }) }))
    expect(row(silent, 'first-lead').why).toBe('cloud-box did not answer the read, or keeps a witness of this Walnut from an earlier setup')
    const broke = await setupCheck('cloud-box', PICK, deps({ readWitnesses: async () => { throw new Error('link gone') } }))
    expect(row(broke, 'first-lead')).toMatchObject({ state: 'refused', why: 'the witnesses could not be read: link gone' })
    // A pick not all reached before the first lead is refused on that alone: nothing is read.
    const notAll = deps({}, { hosts: [{ alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: true }, { alias: 'spare-box', label: 'spare-box', machine: 'm-spare', service: 'running', dialed: false }] })
    await setupCheck('cloud-box', PICK, notAll)
    expect(notAll.reads).toBe(0)
  })

  it('no host row that is this computer: the way back is said, and does not stop the setup', async () => {
    const c = await setupCheck('cloud-box', PICK, deps({}, { hosts: [
      { alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: true },
      { alias: 'spare-box', label: 'spare-box', machine: 'm-spare', service: 'running', dialed: true },
    ] }))
    expect(row(c, 'way-back')).toMatchObject({ state: 'note' })
    expect(row(c, 'way-back').why).toContain('no row that is this computer')
    expect(c.ready).toBe(true)
  })

  it('the copy link down, the standby\'s machine left out of the witnesses: refused', async () => {
    expect(row(await setupCheck('cloud-box', PICK, deps({ linkUp: () => false })), 'copy-link').state).toBe('refused')
    const c = await setupCheck('spare-box', ['host:cloud-box', 'companion', 'host:cloud-box'], deps())
    expect(c.problems).toContain('cloud-box is picked twice')
    expect(row(c, 'witnesses-there').facts).toMatchObject({ count: 1 })
  })

  it('a host that is none, or cannot keep a copy now, is refused before anything is asked of it', async () => {
    const ask = vi.fn(async () => ({ version: '0.6.40' }))
    await expect(setupCheck('nope', PICK, deps({ hostWalnut: ask }))).rejects.toMatchObject({ code: 'not_a_host', status: 404 })
    await expect(setupCheck('cloud-box', PICK, deps({ hostWalnut: ask }, { hosts: [{ alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'off', dialed: true }] })))
      .rejects.toMatchObject({ code: 'host_not_ready' })
    expect(ask).not.toHaveBeenCalled()
  })
})

describe('saving the setup', () => {
  it('writes both sections, a record of the witnesses, and starts the first copy; the switch reads the section back', async () => {
    const d = deps()
    const rec = await saveSetup('cloud-box', PICK, d)
    expect(d.written).toHaveLength(1)
    expect(d.written[0]!.standby).toMatchObject({ host: 'cloud-box', dir: '/home/me/.open-walnut-standby' })
    expect(parseSwitchSettings(d.written[0]!.leader_switch).settings).not.toBeNull()
    expect(rec).toEqual({ v: 1, host: 'cloud-box', machine: 'm-cloud', savedAt: 1_000, witnesses: [{ id: 'w1', at: 'cloud-box' }, { id: 'w2', at: 'companion' }, { id: 'w3', at: 'spare-box' }] })
    expect(readSetupRecord(home)).toEqual(rec)
    expect(d.copies).toBe(1)
    expect(d.written[0]!.leader_switch.machines[0]).toMatchObject({ id: 'mac-1', host_key: 'my-mac' })
  })

  it('builds the sections from the facts it judged: a host that stops dialing after the check reads is never written', async () => {
    let reads = 0
    const facts = deps().placeFacts
    const d = deps({
      placeFacts: async () => {
        const f = await facts()
        // The second read (none should happen) sees spare-box gone from the door.
        return ++reads === 1 ? f : { ...f, hosts: f.hosts.map((h) => (h.alias === 'spare-box' ? { ...h, dialed: false, machine: null } : h)) }
      },
    })
    await saveSetup('cloud-box', PICK, d)
    expect(reads).toBe(1)
    expect(d.written[0]!.leader_switch.witnesses[2]).toEqual({ id: 'w3', machine: 'm-spare', host: 'spare-box' })
  })

  it('the record goes first, and is taken away when the sections are not written', async () => {
    let recAtWrite: unknown = 'unread'
    const d = deps({ writeSections: async () => { recAtWrite = readSetupRecord(home); return true } })
    await saveSetup('cloud-box', PICK, d)
    expect(recAtWrite).toMatchObject({ host: 'cloud-box' })
    // Sections that came in meanwhile (judged under the config's lock): refused, no record left.
    await expect(saveSetup('cloud-box', PICK, deps({ writeSections: async () => false }))).rejects.toMatchObject({ code: 'already_set_up' })
    expect(readSetupRecord(home)).toBeNull()
    // A write that throws: no record left either.
    await expect(saveSetup('cloud-box', PICK, deps({ writeSections: async () => { throw new Error('disk full') } }))).rejects.toThrow('disk full')
    expect(readSetupRecord(home)).toBeNull()
  })

  it('refuses with the experiment off, on a follower, beside sections already there, and when a check row is not ready', async () => {
    const codes = async (d: SetupDeps) => saveSetup('cloud-box', PICK, d).then(() => 'saved', (e: SetupRefused) => e.code)
    expect(await codes(deps({ configState: () => ({ flag: false, hasSwitch: false, hasStandby: false }) }))).toBe('flag_off')
    expect(await codes(deps({ leads: () => false }))).toBe('not_the_leader')
    expect(await codes(deps({ configState: () => ({ flag: true, hasSwitch: false, hasStandby: true }) }))).toBe('already_set_up')
    expect(await codes(deps({ configState: () => ({ flag: true, hasSwitch: true, hasStandby: false }) }))).toBe('already_set_up')
    const notReady = await saveSetup('cloud-box', PICK, deps({ linkUp: () => false })).catch((e: SetupRefused) => e)
    expect(notReady).toMatchObject({ code: 'not_ready' })
    expect((notReady as SetupRefused).check?.rows.find((r) => r.key === 'copy-link')?.state).toBe('refused')
    expect(await codes(deps({ hostHome: async () => null }))).toBe('host_home_unknown')
    expect(readSetupRecord(home)).toBeNull()
  })

  it('a second save while one is under way is refused, and nothing is written twice', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let entered = false
    const d = deps({ writeSections: async (s) => { entered = true; await gate; d.written.push(s); return true } })
    const first = saveSetup('cloud-box', PICK, d)
    await vi.waitFor(() => expect(entered).toBe(true))
    await expect(saveSetup('cloud-box', PICK, d)).rejects.toMatchObject({ code: 'setup_running' })
    release()
    await first
    expect(d.written).toHaveLength(1)
  })
})
