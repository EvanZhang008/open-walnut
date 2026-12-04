/**
 * One home, one server (host-server-core.ts homeOf, host-server-other-home-v1): every lookup of the
 * supervisor takes a home by its alias (a declared move, walnut-scope-core.ts) and its real path, keeps
 * an entry under the home it was set up with, in the file it was first saved to. A leader switch's old
 * machine sets up the follower of the new leader's home before that leader declares its move here; the
 * new leader's own configure afterwards names the Walnut's first home (adoptCommandHome rewrites it) and
 * must find that same server, never start a second, whether a plain daemon runs it as a child or the
 * host's one Walnut service is it (`self`). Fake clock and processes, a real temp dir, as
 * host-server-core.test.ts; the real daemon is tests/core/leader/switch/old-machine-serve.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostServerSupervisor, heldServerAt, type HostServerDeps, type HostServerSpec } from '../../src/providers/host-server-core.js'

class FakeChild extends EventEmitter {
  constructor(public pid: number) { super() }
  unref(): void { /* nothing */ }
}

let dir = ''
let spawned: number[] = []
let signals: number[] = []
let changed: string[] = []
/** A declared move's aliases, as walnut-scope-core.ts keeps them: a home to the Walnut's first home. */
let aliases = new Map<string, string>()
let nextPid = 2000

const canonical = (h: string) => aliases.get(h) ?? h
function deps(self?: { home: string }): HostServerDeps {
  return {
    fs, path, dir,
    spawn: () => { const c = new FakeChild(nextPid++); spawned.push(c.pid); return c },
    // As the daemon's: the key of a home is its first home's (walnutScope.keyOf).
    keyOf: (h) => Buffer.from(canonical(h)).toString('hex').slice(-24),
    canonical,
    realpath: (p) => { try { return fs.realpathSync(p) } catch { return null } },
    now: () => 1_000_000,
    setTimer: () => 0, clearTimer: () => {},
    log: () => {},
    startTimeOf: (pid) => (spawned.includes(pid) && !signals.includes(pid) ? `st-${pid}` : null),
    killGroup: (pid) => { signals.push(pid) },
    heldAt: heldServerAt,
    baseEnv: () => ({}),
    randomToken: () => 't'.repeat(64),
    ...(self ? { self: { home: self.home, pid: 999, changed: (why: string) => { changed.push(why) } } } : {}),
  }
}

function spec(home: string, over: Partial<HostServerSpec> = {}): HostServerSpec {
  return {
    v: 1, home, walnutId: 'w1', command: '/usr/bin/node', args: ['/app/cli.js', 'web', '--replica'], cwd: path.join(dir, 'data'),
    env: { WALNUT_ROLE: 'replica', OPEN_WALNUT_HOME: path.join(dir, 'walnuts', 'w1'.padEnd(16, '0'), 'data') }, log: path.join(dir, 'logs', 'server.log'), port: 4100, settings: {},
    ...over,
  }
}

const specFiles = () => fs.readdirSync(path.join(dir, 'specs')).filter((n) => n.endsWith('.json')).sort()
const savedHome = (name: string) => (JSON.parse(fs.readFileSync(path.join(dir, 'specs', name), 'utf8')) as { spec: { home: string } }).spec.home

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hs-one-home-')))
  spawned = []
  signals = []
  changed = []
  aliases = new Map()
  nextPid = 2000
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const supervisor = (self?: { home: string }) => createHostServerSupervisor({ ...deps(self), dir: path.join(dir, 'specs') })

describe('one home, one server', () => {
  it('a home named through a link is the home it links to: one entry, one process, its first name kept', () => {
    const real = path.join(dir, 'leader-real')
    const link = path.join(dir, 'leader-link')
    fs.mkdirSync(real)
    fs.symlinkSync(real, link)
    const sup = supervisor()
    sup.configure(link, spec(link))
    sup.configure(real, spec(real))
    expect(spawned).toHaveLength(1)
    expect(sup.homes()).toEqual([link])
    expect(sup.keeps(real)).toBe(true)
    expect(sup.isSameHome(real, link)).toBe(true)
    expect(specFiles()).toHaveLength(1)
  })

  it('the race: the old machine sets up the new leader\'s home, the new leader declares its move and configures before the service serves; still one server, then one service', () => {
    const oldHome = path.join(dir, 'old-home')
    const newHome = path.join(dir, 'new-home')
    const plain = supervisor()
    // The old machine's step, before its handover: the follower of the new leader's home.
    plain.configure(newHome, spec(newHome, { settings: { dialLeaderDoor: true } }))
    expect(spawned).toHaveLength(1)
    const [file] = specFiles()
    // The new leader reaches this daemon and declares its move: its home is an alias of the first home.
    aliases.set(newHome, oldHome)
    // Its manager's configure, rewritten to the first home (adoptCommandHome), with the same program.
    plain.configure(oldHome, spec(oldHome, { settings: { dialLeaderDoor: true, expose: null } }))
    expect(spawned).toHaveLength(1)
    expect(plain.homes()).toEqual([newHome])
    expect(specFiles()).toEqual([file])
    // Kept under the home it was set up with: the one the switch's service role names.
    expect(savedHome(file!)).toBe(newHome)
    expect(plain.settingsOf(oldHome)).toEqual({ dialLeaderDoor: true, expose: null })
    // A program of its own: the one process is replaced, never doubled.
    plain.configure(oldHome, spec(oldHome, { args: ['/app/cli.js', 'web', '--replica', '--v2'] }))
    expect(spawned).toHaveLength(2)
    expect(signals).toEqual([spawned[0]])
    expect(plain.homes()).toEqual([newHome])
    expect(specFiles()).toEqual([file])
    // Then the host's one Walnut service starts on that home (its mode names the new leader's home).
    const service = supervisor({ home: newHome })
    service.boot()
    expect(service.homes()).toEqual([newHome])
    expect(service.followsAsSelf(oldHome)).toBe(true)
    // The new leader's next configure is the service's own: no child, its file, its home.
    service.configure(oldHome, spec(oldHome, { args: ['/app/cli.js', 'web', '--replica', '--v2'], settings: { dialLeaderDoor: true } }))
    expect(spawned).toHaveLength(2)
    expect(changed).toEqual([])
    expect(specFiles()).toEqual([file])
    expect(savedHome(file!)).toBe(newHome)
    service.configure(oldHome, spec(oldHome, { args: ['/app/cli.js', 'web', '--replica', '--v3'] }))
    expect(changed).toEqual(['the leader changed what runs'])
    expect(specFiles()).toEqual([file])
  })

  it('removed under any of its names, after the move too: no spec file is left', () => {
    const oldHome = path.join(dir, 'old-home')
    const newHome = path.join(dir, 'new-home')
    const sup = supervisor()
    sup.configure(newHome, spec(newHome))
    aliases.set(newHome, oldHome)
    sup.configure(oldHome, null)
    expect(sup.homes()).toEqual([])
    expect(signals).toEqual([spawned[0]])
    expect(specFiles()).toEqual([])
    // A service's own spec, removed by the old home's take-back (the record's home) after the move.
    aliases.clear()
    sup.configure(newHome, spec(newHome))
    const service = supervisor({ home: newHome })
    service.boot()
    aliases.set(newHome, oldHome)
    service.configure(newHome, null)
    expect(specFiles()).toEqual([])
    expect(changed).toEqual(['the leader removed the follower'])
  })

  it('a second spec file naming a home already kept is not started', () => {
    const home = path.join(dir, 'h')
    const sup = supervisor()
    sup.configure(home, spec(home))
    const [file] = specFiles()
    fs.copyFileSync(path.join(dir, 'specs', file!), path.join(dir, 'specs', 'server-second.json'))
    spawned = []
    const again = supervisor()
    again.boot()
    expect(again.homes()).toEqual([home])
    expect(spawned).toHaveLength(1)
  })

  it('a spec for another home than the one named is still refused', () => {
    const sup = supervisor()
    expect(() => sup.configure(path.join(dir, 'a'), spec(path.join(dir, 'b')))).toThrow(/another Walnut/)
    aliases.set(path.join(dir, 'b'), path.join(dir, 'a'))
    expect(() => sup.configure(path.join(dir, 'a'), spec(path.join(dir, 'b')))).not.toThrow()
  })

  it('a home that does not exist yet is looked up once per few seconds, not on every lookup', () => {
    let now = 1_000_000
    const asked: string[] = []
    const sup = createHostServerSupervisor({
      ...deps(), dir: path.join(dir, 'specs'), now: () => now,
      realpath: (p) => { asked.push(p); try { return fs.realpathSync(p) } catch { return null } },
    })
    const missing = path.join(dir, 'not-made-yet')
    sup.configure(path.join(dir, 'h1'), spec(path.join(dir, 'h1'), { port: 4101 }))
    sup.configure(path.join(dir, 'h2'), spec(path.join(dir, 'h2'), { port: 4102, env: { WALNUT_ROLE: 'replica' } }))
    asked.length = 0
    for (let i = 0; i < 50; i++) sup.keptWalnutId(missing)
    expect(asked.filter((p) => p === missing)).toHaveLength(1)
    now += 5_000
    sup.keptWalnutId(missing)
    expect(asked.filter((p) => p === missing)).toHaveLength(2)
  })

  it('removeWalnut takes every follower of that Walnut, under any of its homes, and leaves another Walnut\'s and the service\'s own', () => {
    const own = path.join(dir, 'own')
    const sup = createHostServerSupervisor({ ...deps({ home: own }), dir: path.join(dir, 'specs') })
    const a = path.join(dir, 'a')
    const b = path.join(dir, 'b')
    const c = path.join(dir, 'c')
    sup.configure(a, spec(a, { port: 4111, env: { WALNUT_ROLE: 'replica' } }))
    sup.configure(b, spec(b, { port: 4112, env: { WALNUT_ROLE: 'replica' } }))
    sup.configure(c, spec(c, { port: 4113, walnutId: 'w2', env: { WALNUT_ROLE: 'replica' } }))
    sup.configure(own, spec(own, { port: 4114, env: { WALNUT_ROLE: 'replica' } }))
    expect(sup.removeWalnut('w1').sort()).toEqual([a, b])
    expect(sup.homes().sort()).toEqual([c, own].sort())
    expect(specFiles().map(savedHome).sort()).toEqual([c, own].sort())
    expect(sup.removeWalnut('')).toEqual([])
  })

  // 2026-12-04: the new leader's manager no longer sends a removal for its own host row; the daemon's own rule is what keeps the
  // follower this machine ran as a host (a spec saved under the old leader's home) from starting while this machine leads that Walnut.
  it('a follower spec saved under the old leader\'s home, from before this machine led, is read back held (`leads`), never started, and left in place', () => {
    const own = path.join(dir, 'new-leader-home')
    const old = path.join(dir, 'old-leader-home')
    // As a host of the old leader: this machine's daemon ran its follower, spec saved under the old leader's home.
    const host = createHostServerSupervisor({ ...deps({ home: own }), dir: path.join(dir, 'specs') })
    host.configure(old, spec(old, { env: { WALNUT_ROLE: 'replica' } }))
    expect(spawned.length).toBe(1)
    // The switch made this machine the leader of that Walnut: its daemon's next boot reads the kept spec.
    spawned = []
    const lead = createHostServerSupervisor({ ...deps({ home: own }), dir: path.join(dir, 'specs'), leads: 'w1' })
    lead.boot()
    expect(spawned).toEqual([])
    expect(lead.status(old)).toMatchObject({ state: 'off', held: 'leads' })
    expect(specFiles().map(savedHome)).toEqual([old])
  })

  it('a leading service keeps a follower of the Walnut it leads under another home without starting it, and its next start as that home\'s service runs it', () => {
    const own = path.join(dir, 'old-home')
    const next = path.join(dir, 'new-home')
    const lead = createHostServerSupervisor({ ...deps({ home: own }), dir: path.join(dir, 'specs'), leads: 'w1' })
    // The switch's configure before the handover, while this machine leads w1: kept, not started (it threw before).
    expect(lead.configure(next, spec(next, { env: { WALNUT_ROLE: 'replica' } }))).toMatchObject({ state: 'off', held: 'leads' })
    expect(lead.status(next)).toMatchObject({ state: 'off', held: 'leads' })
    expect(spawned).toEqual([])
    expect(specFiles().map(savedHome)).toEqual([next])
    // Sent again, or changed: still never started while it leads.
    lead.configure(next, spec(next, { args: ['/app/cli.js', 'web', '--replica', '--next'], env: { WALNUT_ROLE: 'replica' } }))
    expect(spawned).toEqual([])
    // Its own home's follower is still refused, as before.
    expect(() => lead.configure(own, spec(own))).toThrow(/this machine leads Walnut w1/)
    // A daemon start of the same leading service keeps it, not started, and finds it by its name.
    const again = createHostServerSupervisor({ ...deps({ home: own }), dir: path.join(dir, 'specs'), leads: 'w1' })
    again.boot()
    expect(spawned).toEqual([])
    expect(again.keptWalnutId(next)).toBe('w1')
    // After the handover the launcher starts this machine's service as that home's follower: it is that spec.
    const serving = createHostServerSupervisor({ ...deps({ home: next }), dir: path.join(dir, 'specs') })
    serving.boot()
    expect(serving.homes()).toEqual([next])
    expect(changed).toEqual([])
    expect(serving.configure(next, spec(next, { args: ['/app/cli.js', 'web', '--replica', '--next'], env: { WALNUT_ROLE: 'replica' } }))).toBeTruthy()
    // A rollback while it still leads removes it by its name: no spec file is left.
    const back = createHostServerSupervisor({ ...deps({ home: own }), dir: path.join(dir, 'specs'), leads: 'w1' })
    back.boot()
    back.configure(next, null)
    expect(specFiles()).toEqual([])
    // A move of the service set away (the Walnut leaves this daemon: removeWalnut, every home) takes a held one too.
    back.configure(next, spec(next, { env: { WALNUT_ROLE: 'replica' } }))
    expect(back.removeWalnut('w1')).toEqual([next])
    expect(specFiles()).toEqual([])
    expect(back.status(next)).not.toHaveProperty('held')
  })
})
