/**
 * The rules of a setup from Settings (core/leader/switch/setup-plan.ts): which places a witness may be kept, a pick of
 * three judged by what this server reaches before its first lead and what the standby's machine reaches without it,
 * and the two sections a setup writes, which the switch's own parser reads back.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { hereHostKey, buildSections, hostWalnutLauncher, judgePicks, placesFor, type PlaceFacts } from '../../../../src/core/leader/switch/setup-plan.js'
import { parseSwitchSettings } from '../../../../src/core/leader/switch/settings.js'

const facts = (over: Partial<PlaceFacts> = {}): PlaceFacts => ({
  me: 'mac-1',
  hosts: [
    { alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: true },
    { alias: 'spare-box', label: 'spare-box', machine: 'm-spare', service: 'running', dialed: true },
    { alias: 'home-pc', label: 'home-pc', machine: 'm-home', service: 'off', dialed: false },
  ],
  companion: { url: 'https://box.example.test/leader-witness' },
  ...over,
})

describe('the places a witness may be kept', () => {
  it('each host once by its machine id, never this computer, the companion last', () => {
    const p = placesFor(facts({
      hosts: [
        { alias: 'cloud-box', label: 'cloud-box', machine: 'm-cloud', service: 'running', dialed: true },
        { alias: 'cloud-box-2', label: 'cloud box again', machine: 'm-cloud', service: 'running', dialed: false },
        { alias: 'this-mac', label: 'this mac', machine: 'mac-1', service: 'running', dialed: false },
        { alias: 'new-box', label: 'new-box', machine: null, service: 'running', dialed: false },
      ],
    }))
    expect(p.map((x) => x.key)).toEqual(['host:cloud-box', 'host:cloud-box-2', 'host:new-box', 'companion'])
    expect(p[0]!.why).toBeNull()
    expect(p[1]!.why).toContain('the same machine as cloud-box')
    expect(p[2]!.why).toContain('not known yet')
    expect(p[3]).toMatchObject({ kind: 'companion', url: 'https://box.example.test/leader-witness', beforeLead: true, why: null })
  })

  it('a host whose Walnut is off or not running, and a companion not paired, cannot be picked', () => {
    const p = placesFor(facts({ companion: { why: 'not paired' } }))
    expect(p.find((x) => x.key === 'host:home-pc')!.why).toContain('Walnut on this host is off')
    expect(placesFor(facts({ hosts: [{ alias: 'a', label: 'a', machine: 'm-a', service: 'not-running', dialed: false }] }))[0]!.why).toContain('not running now')
    expect(p.find((x) => x.key === 'companion')).toMatchObject({ beforeLead: false, why: 'not paired' })
  })
})

describe('a pick of three', () => {
  const places = placesFor(facts())

  it('the design\'s pick: cloud-box and spare-box (both dialed in), the companion: the first setup reaches all 3, the standby 2 of 3', () => {
    const j = judgePicks(places, ['host:cloud-box', 'companion', 'host:spare-box'], 'cloud-box')
    expect(j.problems).toEqual([])
    expect(j.firstLead).toEqual({ count: 3, need: 3, missing: [] })
    expect(j.targetReach).toEqual({ count: 2, need: 2 })
  })

  it('one host not dialed in: 2 of 3 is not enough, a first setup reads every witness before the first lead', () => {
    const one = placesFor(facts({ hosts: facts().hosts.map((h) => (h.alias === 'spare-box' ? { ...h, dialed: false } : h)) }))
    const j = judgePicks(one, ['host:cloud-box', 'companion', 'host:spare-box'], 'cloud-box')
    expect(j.firstLead).toMatchObject({ count: 2, need: 3 })
    expect(j.firstLead.missing.map((m) => m.label)).toEqual(['spare-box'])
    expect(j.firstLead.missing[0]!.why).toContain('reads every witness')
  })

  it('no host dialed this computer\'s door: the companion alone before the first lead, 1 of 3, and the reason names the door', () => {
    const none = placesFor(facts({ hosts: facts().hosts.map((h) => ({ ...h, dialed: false })) }))
    const j = judgePicks(none, ['host:cloud-box', 'companion', 'host:spare-box'], 'cloud-box')
    expect(j.firstLead.count).toBe(1)
    expect(j.firstLead.missing.map((m) => m.why).join(' ')).toContain('door for hosts')
  })

  it('the standby\'s own machine left out: it reaches only the companion without this computer', () => {
    const j = judgePicks(places, ['companion', 'host:spare-box', 'host:home-pc'], 'cloud-box')
    expect(j.targetReach.count).toBe(1)
    expect(j.problems.join(' ')).toContain('home-pc: Walnut on this host is off')
  })

  it('two picks, a place twice, a place that is none: each a problem', () => {
    expect(judgePicks(places, ['companion', 'host:cloud-box'], 'cloud-box').problems[0]).toContain('pick 3 witnesses (2 picked)')
    expect(judgePicks(places, ['companion', 'companion', 'host:cloud-box'], 'cloud-box').problems).toContain('Cloud companion is picked twice')
    expect(judgePicks(places, ['companion', 'host:nope', 'host:cloud-box'], 'cloud-box').problems).toContain('host:nope is not a place a witness can be kept')
  })
})

describe('the two sections', () => {
  const places = placesFor(facts())
  const j = judgePicks(places, ['host:cloud-box', 'companion', 'host:spare-box'], 'cloud-box')
  const s = buildSections({
    target: { alias: 'cloud-box', machine: 'm-cloud', home: '/home/me' },
    here: { machine: 'mac-1', home: '/Users/me/.open-walnut', standbyDir: '/Users/me/.open-walnut-standby' },
    port: 3456, picked: j.picked, walnut: hostWalnutLauncher('$HOME/.open-walnut-host'),
  })

  it('the standby on the host, outside the home a switch makes there; the witnesses keyless, by machine and host or by url', () => {
    expect(s.standby).toMatchObject({ host: 'cloud-box', dir: '/home/me/.open-walnut-standby' })
    expect(s.leader_switch.witnesses).toEqual([
      { id: 'w1', machine: 'm-cloud', host: 'cloud-box' },
      { id: 'w2', url: 'https://box.example.test/leader-witness' },
      { id: 'w3', machine: 'm-spare', host: 'spare-box' },
    ])
    expect(s.leader_switch.machines).toEqual([
      { id: 'mac-1', home: '/Users/me/.open-walnut', standby_dir: '/Users/me/.open-walnut-standby', port: 3456 },
      { id: 'm-cloud', home: '/home/me/.open-walnut-main', standby_dir: '/home/me/.open-walnut-standby', port: 3456, host_key: 'cloud-box' },
    ])
  })

  it('this computer\'s own host row, found by its machine id, is its host_key (a switch sends the copy back through it); none, none written', () => {
    expect(hereHostKey(facts())).toBeNull()
    const own = facts({ hosts: [...facts().hosts, { alias: 'this-mac', label: 'this mac', machine: 'mac-1', service: 'running', dialed: false }] })
    expect(hereHostKey(own)).toBe('this-mac')
    const withKey = buildSections({
      target: { alias: 'cloud-box', machine: 'm-cloud', home: '/home/me' },
      here: { machine: 'mac-1', home: '/Users/me/.open-walnut', standbyDir: '/Users/me/.open-walnut-standby', hostKey: hereHostKey(own) },
      port: 3456, picked: j.picked, walnut: hostWalnutLauncher('$HOME/.open-walnut-host'),
    })
    expect(withKey.leader_switch.machines[0]).toEqual({ id: 'mac-1', home: '/Users/me/.open-walnut', standby_dir: '/Users/me/.open-walnut-standby', port: 3456, host_key: 'this-mac' })
    expect(parseSwitchSettings(withKey.leader_switch).problem).toBeUndefined()
  })

  it('the switch reads them back as written', () => {
    const parsed = parseSwitchSettings(s.leader_switch)
    expect(parsed.problem).toBeUndefined()
    expect(parsed.settings!.witnesses.map((w) => w.id)).toEqual(['w1', 'w2', 'w3'])
    expect(parsed.settings!.machines.map((m) => m.id)).toEqual(['mac-1', 'm-cloud'])
  })
})

describe('the program on the host', () => {
  it('runs the newest finished build under the install root, its arguments passed on', () => {
    const argv = hostWalnutLauncher('$HOME/.open-walnut-host')
    expect(argv.slice(0, 2)).toEqual(['sh', '-c'])
    expect(argv[3]).toBe('walnut')
    expect(argv[2]).toContain('R="$HOME/.open-walnut-host"')
    expect(argv[2]).toContain('exec "${a}walnut" "$@"')
  })

  it('picks the newest build that finished installing, and says so when there is none', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-launcher-'))
    try {
      const build = (id: string, ready: boolean, mtime: number) => {
        const dir = path.join(root, 'app', id)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'walnut'), `#!/bin/sh\necho "${id} $*"\n`, { mode: 0o755 })
        if (ready) fs.writeFileSync(path.join(dir, '.ready'), '')
        fs.utimesSync(dir, mtime, mtime)
      }
      const run = async () => {
        const [cmd, ...args] = hostWalnutLauncher(root)
        return promisify(execFile)(cmd!, [...args, 'standby', 'receive', 'x'], {}).then((r) => r.stdout.trim(), (e: { code?: number; stderr?: string }) => `exit ${e.code}: ${e.stderr?.trim()}`)
      }
      expect(await run()).toMatch(/^exit 127: no installed Walnut under/)
      build('b1', true, 1_000)
      build('b2', false, 2_000)
      expect(await run()).toBe('b1 standby receive x')
      build('b3', true, 3_000)
      expect(await run()).toBe('b3 standby receive x')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('a root a shell would expand otherwise is refused', () => {
    expect(() => hostWalnutLauncher('$(rm -rf /)')).toThrow(/plain characters/)
    expect(() => hostWalnutLauncher('/x/../y')).toThrow(/plain characters/)
  })
})
