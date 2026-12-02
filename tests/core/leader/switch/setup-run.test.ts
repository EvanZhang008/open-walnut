/**
 * A setup of the leader switch from Settings (core/leader/switch/setup-run.ts), with stand-in facts: the check's rows
 * (the host's Walnut, the room for the first copy, the copy link, what the standby and this server's first lead reach),
 * the save's refusals and what it writes, and the witnesses' setup after the restart, again each minute while one is
 * missing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-setup-run'))

import { INIT_RETRY_MS, INIT_TRIES, SetupRefused, followSetupAtBoot, runSetupInit, saveSetup, setupCheck, stopSetupFollow, type InitDeps, type SetupDeps } from '../../../../src/core/leader/switch/setup-run.js'
import { readSetupRecord, writeSetupRecord } from '../../../../src/core/leader/switch/setup-record.js'
import { parseSwitchSettings } from '../../../../src/core/leader/switch/settings.js'
import type { PlaceFacts, SetupSections } from '../../../../src/core/leader/switch/setup-plan.js'

const GB = 1e9
let home = ''
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-run-')) })
afterEach(() => { stopSetupFollow(); vi.useRealTimers(); fs.rmSync(home, { recursive: true, force: true }) })

const PICK = ['host:cloud-box', 'companion', 'host:spare-box']

function deps(over: Partial<SetupDeps> = {}, place: Partial<PlaceFacts> = {}) {
  const written: SetupSections[] = []
  const d: SetupDeps & { written: SetupSections[]; copies: number } = {
    written, copies: 0,
    home, now: () => 1_000, me: () => 'mac-1', port: () => 3456, hereStandbyDir: () => '/Users/me/.open-walnut-standby',
    placeFacts: async () => ({
      me: 'mac-1',
      hosts: [
        { alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: true },
        { alias: 'spare-box', label: 'spare-box', machine: 'm-spare', service: 'running', dialed: true },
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
    configState: () => ({ flag: true, hasSwitch: false, hasStandby: false }),
    writeSections: async (s) => { written.push(s) },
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
    expect(c.rows.map((r) => `${r.key}:${r.state}`)).toEqual(['walnut:ready', 'room:ready', 'copy-link:ready', 'witnesses-there:ready', 'first-lead:ready'])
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
    const d = deps({ writeSections: async (s) => { entered = true; await gate; d.written.push(s) } })
    const first = saveSetup('cloud-box', PICK, d)
    await vi.waitFor(() => expect(entered).toBe(true))
    await expect(saveSetup('cloud-box', PICK, d)).rejects.toMatchObject({ code: 'setup_running' })
    release()
    await first
    expect(d.written).toHaveLength(1)
  })
})

describe('the witnesses\' setup after the restart', () => {
  const saved = () => writeSetupRecord(home, { v: 1, host: 'cloud-box', machine: 'm-cloud', savedAt: 1, witnesses: [{ id: 'w1', at: 'cloud-box' }] })
  const initDeps = (init: InitDeps['init'], permit: string | null = 'waiting'): InitDeps => ({ home, now: () => 5_000, permitState: () => permit, init })

  it('writes what it did into the record; with no permission loaded it asks nothing', async () => {
    saved()
    const none = vi.fn(async () => ({ ok: true, results: [] }))
    expect((await runSetupInit(initDeps(none, null)))?.init).toBeUndefined()
    expect(none).not.toHaveBeenCalled()
    const r = await runSetupInit(initDeps(async () => ({ ok: false, results: [{ witness: 'w1', ok: true, made: true }, { witness: 'w3', ok: false, error: 'no answer from spare-box' }] })))
    expect(r?.init).toEqual({ at: 5_000, ok: false, results: [{ witness: 'w1', ok: true, made: true }, { witness: 'w3', ok: false, error: 'no answer from spare-box' }] })
    expect(readSetupRecord(home)?.init?.ok).toBe(false)
  })

  it('a setup that throws is recorded with its reason; two asks at once share one run', async () => {
    saved()
    expect((await runSetupInit(initDeps(async () => { throw new Error('link gone') })))?.init).toMatchObject({ ok: false, why: 'link gone' })
    const init = vi.fn(async () => ({ ok: true, results: [] }))
    const [a, b] = await Promise.all([runSetupInit(initDeps(init)), runSetupInit(initDeps(init))])
    expect(init).toHaveBeenCalledTimes(1)
    expect(a).toEqual(b)
  })

  it('at boot: again each minute while a witness is missing, stopped once all are set up', async () => {
    vi.useFakeTimers()
    saved()
    let n = 0
    const init = vi.fn(async () => ({ ok: ++n >= 3, results: [] }))
    followSetupAtBoot(initDeps(init), 3_000)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(init).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    expect(init).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS * 3)
    expect(init).toHaveBeenCalledTimes(3)
    expect(readSetupRecord(home)?.init?.ok).toBe(true)
  })

  it('at boot: nothing with no record or with every witness set up; at most INIT_TRIES tries', async () => {
    vi.useFakeTimers()
    const init = vi.fn(async () => ({ ok: false, results: [] }))
    followSetupAtBoot(initDeps(init), 0)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    expect(init).not.toHaveBeenCalled()
    saved()
    followSetupAtBoot(initDeps(init), 0)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS * (INIT_TRIES + 5))
    expect(init).toHaveBeenCalledTimes(INIT_TRIES)
    writeSetupRecord(home, { ...readSetupRecord(home)!, init: { at: 1, ok: true, results: [] } })
    init.mockClear()
    followSetupAtBoot(initDeps(init), 0)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    expect(init).not.toHaveBeenCalled()
  })
})
