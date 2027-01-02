/**
 * A machine that still runs what an earlier setup left on it finds it by itself (src/providers/old-programs-core.ts).
 * Two real misses are replayed with made-up dirs: a companion whose session program stayed beside the server that had
 * taken its work in, and a shared computer whose own server, rightly another Walnut's, still dialled the companion
 * and the relay for the Walnut that had moved out.
 *
 * The guards below fail when a new member of the class is not looked for: a new leaving duty, a new dir a
 * production process manager runs from, a new way one is started.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createOldPrograms, etimeMs, managerPlaces, managerProgram, netStillOurs, type OldProgramsDeps, type ProcessLine } from '../../src/providers/old-programs-core.js'
import type { DaemonLockOwnerInfo } from '../../src/providers/daemon-instance-lock.js'
import { LEAVING_DUTIES, type LeavingDutyId } from '../../src/providers/daemon-leave.js'
import { walnutKeyOf } from '../../src/providers/daemon-serves.js'
import { DAEMON_BINARY_NAMES } from '../../src/providers/daemon-live-sh.js'
import { daemonLaunch } from '../../src/providers/local-daemon-replace.js'
import { tunnelDaemonDir } from '../../src/providers/cloud-tunnel-daemon.js'
import { isProductionDaemonDir } from '../../src/lib/daemon-dir.js'
import { serviceSet, serviceSetRuntimeDir } from '../../src/providers/service-set.js'

const MIN = 60_000
const NOW = 1_900_000_000_000
const OURS = '/Users/robin/.open-walnut'
const THEIRS = '/Users/kim/.open-walnut'
const OUR_ID = 'aaaabbbbccccdddd0000111122223333'
const SET = OUR_ID.slice(0, 16)
const keys = [walnutKeyOf(OURS)]
const root = fs.realpathSync(fs.mkdtempSync('/tmp/wou-'))
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

let home = ''
let n = 0
/** The account has a set of this Walnut's own; a short root, so the set's runtime dir stays inside it. */
beforeEach(() => { home = path.join(root, `h${n++}`); fs.mkdirSync(path.join(home, '.open-walnut-host/walnuts', SET), { recursive: true }); expect(setDir().startsWith(home)).toBe(true) })

const put = (file: string, body: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(body)) }
const cache = () => path.join(home, '.cache/open-walnut')
const tunnel = () => path.join(home, '.local/state/open-walnut/primary-daemon')
const setDir = (id = SET) => serviceSetRuntimeDir(home, id, 501)
const serves = (dir: string, ...homes: string[]) => put(path.join(dir, 'daemon.serves.json'), { v: 1, version: 'b', twin: 'binary', capabilities: [], walnuts: Object.fromEntries(homes.map((h) => [walnutKeyOf(h), servedAt])) })
let servedAt = NOW

interface Runs { pid: number; dir: string; inServer?: boolean; service?: boolean; args?: string; age?: number; mute?: boolean }
/** The look of the server `self`, on a machine that runs `runs` too. */
function machine(self: Runs & { setId?: string }, runs: Runs[], more: Partial<OldProgramsDeps> = {}) {
  const all = [self, ...runs]
  for (const r of all) fs.mkdirSync(r.dir, { recursive: true })
  const lines: ProcessLine[] = all.map((r) => ({ pid: r.pid, args: r.args ?? `/opt/walnut/walnut ${r.inServer ? 'web --port 3456' : '__daemon --start'}`, startedAt: NOW - (r.age ?? 60) * MIN }))
  return createOldPrograms({
    home, uid: 501, platform: 'linux', env: {}, now: () => NOW, shared: async () => false,
    self: { pid: self.pid, dir: self.dir, setId: self.setId ?? '', startedAt: NOW - (self.age ?? 60) * MIN, inServer: self.inServer === true },
    execFile: () => { throw new Error('no ps in this test') },
    processes: async () => lines,
    holder: async (dir) => {
      const r = all.find((x) => x.dir === dir && !x.mute)
      return r ? { uid: 501, dir, pid: r.pid, instanceId: 'i', wsPort: 1, ...(r.inServer ? { inProcess: true } : {}), ...(r.service ? { service: true } : {}) } as DaemonLockOwnerInfo : null
    },
    ...more,
  })
}
const ask = { keys, walnutId: OUR_ID }

describe('the two real misses', () => {
  it('a companion: the session program left beside the server that took its work in is found, whichever of the two answers', async () => {
    const server = { pid: 10, dir: cache(), inServer: true }
    const old = { pid: 20, dir: tunnel(), age: 50_000 }
    const a = await machine(old, [server]).look(ask)
    expect(a).toMatchObject({ checked: true, found: [{ kind: 'program', pid: 20, self: true, dir: tunnel(), togetherMs: 60 * MIN }] })
    const b = await machine(server, [old]).look({ keys: [walnutKeyOf('/srv/companion/.open-walnut')] })
    expect(b).toMatchObject({ checked: true, found: [{ kind: 'program', pid: 20, dir: tunnel() }] })
  })

  it('a companion whose runtimes are in its server: a program in any of its dirs is left over', async () => {
    const server = { pid: 10, dir: tunnel(), inServer: true }
    expect(await machine(server, [{ pid: 20, dir: cache() }]).look(ask)).toMatchObject({ found: [{ kind: 'program', pid: 20, dir: cache() }] })
    const other = tunnelDaemonDir({}, home, 'mac-1')
    fs.mkdirSync(other, { recursive: true })
    expect(await machine(server, [{ pid: 21, dir: other }]).look(ask)).toMatchObject({ found: [{ kind: 'program', pid: 21, dir: other }] })
  })

  it('a shared computer: the other Walnut\'s server is no leftover, and what it still does for this one is', async () => {
    const at = { pid: 30, dir: setDir(), setId: SET, inServer: true, service: true }
    const theirs = { pid: 40, dir: cache() }
    serves(cache(), THEIRS)
    expect(await machine(at, [theirs]).look(ask)).toEqual({ checked: true, found: [], others: [{ pid: 40, dir: cache() }], elsewhere: 0 })
    put(path.join(cache(), 'walnuts', keys[0]!, 'bridge.json'), { home: OURS, enabled: true })
    put(path.join(home, '.local/state/open-walnut/net/config.json'), { members: [], relays: ['https://relay.example.test/'] })
    put(path.join(home, '.open-walnut-host/walnuts', SET, 'net/config.json'), { members: [{ id: 'f'.repeat(64), accept: true }], relays: ['https://relay.example.test'] })
    const a = await machine(at, [theirs]).look(ask)
    expect(a.checked && a.found.map((f) => [f.kind, f.duty, f.pid])).toEqual([['duty', 'bridge', 40], ['duty', 'net', 40]])
    // Turned off, as the move does it: nothing is left to say.
    put(path.join(cache(), 'walnuts', keys[0]!, 'bridge.json'), { home: OURS, enabled: false })
    fs.rmSync(path.join(home, '.local/state/open-walnut/net/config.json'))
    expect(await machine(at, [theirs]).look(ask)).toMatchObject({ found: [] })
  })
})

describe('a shared computer reached under a second name, on the server this Walnut moved off', () => {
  it('the other Walnut\'s program is never called ours; what it still does for us is told', async () => {
    const theirs = { pid: 40, dir: cache() }
    const set = { pid: 30, dir: setDir(), inServer: true, service: true }
    serves(cache(), THEIRS)
    expect(await machine(theirs, [set]).look(ask)).toMatchObject({ checked: true, found: [] })
    put(path.join(cache(), 'walnuts', keys[0]!, 'bridge.json'), { home: OURS, enabled: true })
    expect(await machine(theirs, [set]).look(ask)).toMatchObject({ found: [{ kind: 'duty', duty: 'bridge', pid: 40 }] })
    // The other Walnut not seen for months (its person away) changes nothing of that.
    servedAt = NOW - 90 * 86_400_000
    try { serves(cache(), THEIRS) } finally { servedAt = NOW }
    expect(await machine(theirs, [set]).look(ask)).toMatchObject({ found: [{ kind: 'duty', pid: 40 }] })
    // The machine's own server is this Walnut's by its install record: the set is the one left over.
    put(path.join(serviceSet('linux', home).installRoot, 'set-owner.json'), { v: 1, walnutId: OUR_ID })
    expect(await machine({ ...theirs, inServer: true }, [{ ...set, inServer: false }]).look(ask)).toMatchObject({ found: [{ kind: 'program', pid: 30 }] })
  })
})

describe('what is no leftover', () => {
  it('a machine on two programs, never changed over: its one session program is the one in use', async () => {
    expect(await machine({ pid: 1, dir: cache() }, []).look(ask)).toEqual({ checked: true, found: [], others: [], elsewhere: 0 })
  })
  it('a companion that keeps both runtimes as programs, or both in its server', async () => {
    expect(await machine({ pid: 1, dir: tunnel() }, [{ pid: 2, dir: cache() }]).look(ask)).toMatchObject({ found: [] })
    expect(await machine({ pid: 1, dir: tunnel(), inServer: true }, [{ pid: 1, dir: cache(), inServer: true }]).look(ask)).toMatchObject({ found: [] })
  })
  it('a test\'s or a sandbox\'s program is counted, never reported; and such a server does not judge the machine', async () => {
    const sandbox = path.join(root, 'sandbox')
    expect(await machine({ pid: 1, dir: cache(), inServer: true }, [{ pid: 2, dir: sandbox }]).look(ask)).toMatchObject({ found: [], elsewhere: 1 })
    expect(await machine({ pid: 2, dir: sandbox }, [{ pid: 1, dir: cache() }]).look(ask)).toMatchObject({ checked: false })
  })
  it('a version change under way says how short the two have run together', async () => {
    const a = await machine({ pid: 1, dir: cache(), inServer: true, age: 1 }, [{ pid: 2, dir: setDir(), age: 9_000 }]).look(ask)
    expect(a).toMatchObject({ found: [{ pid: 2, togetherMs: MIN }] })
  })
})

describe('a second one of this Walnut', () => {
  const twoDirs = () => ({ pid: 2, dir: setDir() })
  it('is found; one that hangs and answers no lock is found by where it was started from or its pid file', async () => {
    expect(await machine({ pid: 1, dir: cache() }, [twoDirs()]).look(ask)).toMatchObject({ found: [{ kind: 'program', pid: 2 }] })
    const mute = { ...twoDirs(), mute: true }
    expect(await machine({ pid: 1, dir: cache() }, [{ ...mute, args: `${mute.dir}/daemon-linux-x64 --start` }]).look(ask)).toMatchObject({ found: [{ pid: 2 }] })
    fs.writeFileSync(path.join(mute.dir, 'daemon.pid'), '2\n')
    expect(await machine({ pid: 1, dir: cache() }, [mute]).look(ask)).toMatchObject({ found: [{ pid: 2 }], elsewhere: 0 })
  })
  it('is found beside a service too, whose owner record names its follower\'s data dir, not the Walnut', async () => {
    const at = { pid: 1, dir: cache(), inServer: true, service: true }
    put(path.join(cache(), 'daemon.home'), { home: path.join(home, '.open-walnut-host/data'), service: true })
    serves(cache(), OURS)
    expect(await machine(at, [twoDirs()]).look(ask)).toMatchObject({ found: [{ kind: 'program', pid: 2 }] })
    // The same where the old one holds the machine's other dir.
    const shared = '/tmp/open-walnut'
    const m = createOldPrograms({
      home, uid: 501, platform: 'linux', env: {}, now: () => NOW, shared: async () => true, execFile: () => { throw new Error('no ps') },
      self: { pid: 9, dir: shared, setId: '', startedAt: NOW - 60 * MIN, inServer: true },
      processes: async () => [{ pid: 2, args: '/opt/walnut/walnut __daemon --start', startedAt: NOW - 60 * MIN }],
      holder: async (dir) => (dir === shared ? { uid: 501, dir, pid: 9, instanceId: 'i', wsPort: 1, inProcess: true } : dir === cache() ? { uid: 501, dir, pid: 2, instanceId: 'j', wsPort: 2 } : null),
    })
    expect(await m.look(ask)).toMatchObject({ found: [{ kind: 'program', pid: 2, dir: cache() }] })
    // Another data dir it served months ago does not hide it; one served now makes it that Walnut's.
    fs.rmSync(path.join(cache(), 'daemon.home'))
    servedAt = NOW - 90 * 86_400_000
    try { serves(cache(), THEIRS) } finally { servedAt = NOW }
    expect(await m.look(ask)).toMatchObject({ found: [{ pid: 2 }] })
    serves(cache(), THEIRS)
    expect(await m.look(ask)).toMatchObject({ found: [], others: [{ pid: 2 }] })
  })
  it('the process list that cannot be read is an error, never a clean machine', async () => {
    await expect(machine({ pid: 1, dir: cache() }, [], { processes: async () => { throw new Error('ps: denied') } }).look(ask)).rejects.toThrow('denied')
  })
})

describe('every member of the class is looked for', () => {
  /** What the daemon keeps while the duty is on: a new duty fails here until its kept form is written down. */
  const ON: Record<LeavingDutyId, unknown> = {
    triggers: { version: 1, home: OURS, triggers: [{ id: 't1' }] },
    jobs: { v: 1, home: OURS, jobs: [{ plugin: 'p', job: 'j' }] },
    follower: { spec: { v: 1, home: OURS }, token: 't' },
    bridge: { home: OURS, enabled: true },
  }
  for (const id of Object.keys(LEAVING_DUTIES) as LeavingDutyId[]) {
    for (const service of [false, true]) {
      it(`the duty ${id}, left on in another Walnut's ${service ? 'service' : 'program'}`, async () => {
        const duty = LEAVING_DUTIES[id]
        const state = service ? serviceSet('linux', home).installRoot : ''
        const base = { dir: cache(), state: state || cache(), tmp: state || path.join(home, '.open-walnut/tmp') }[duty.kept.base]
        put(path.join(base, duty.kept.file(keys[0]!)), ON[id])
        serves(cache(), THEIRS)
        const a = await machine({ pid: 1, dir: setDir(), setId: SET, inServer: true }, [{ pid: 2, dir: cache(), inServer: service, service }]).look(ask)
        expect(a.checked && a.found.map((f) => f.duty)).toEqual(['follower', 'triggers', 'jobs', 'bridge'].filter((d) => d === id))
        // Its own off setting, as the daemon keeps it, reads as off.
        const off = duty.off(OURS, OUR_ID) as Record<string, unknown>
        expect(duty.kept.on({ ...off, ...(off.config as object ?? {}), ...(typeof off.spec === 'object' && off.spec && id === 'jobs' ? off.spec : {}) })).toBe(false)
      })
    }
  }

  it('every dir a production process manager runs from', () => {
    fs.mkdirSync(`${tunnel()}.by-device/mac-1`, { recursive: true })
    const dirs = managerPlaces({ home, uid: process.getuid!(), platform: 'linux', shared: true }).map((p) => p.dir)
    for (const dir of ['/tmp/open-walnut', cache(), serviceSetRuntimeDir(home, SET, process.getuid!())]) {
      expect(isProductionDaemonDir(dir, { HOME: home }), dir).toBe(true)
      expect(dirs).toContain(dir)
    }
    expect(dirs).toContain(tunnelDaemonDir({}, home))
    expect(dirs).toContain(tunnelDaemonDir({}, home, 'mac-1'))
    // isProductionDaemonDir names its dirs in this many places; a new one must be added to managerPlaces too.
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/lib/daemon-dir.ts'), 'utf8')
    const body = src.slice(src.indexOf('export function isProductionDaemonDir('), src.indexOf('\n}\n', src.indexOf('export function isProductionDaemonDir(')))
    expect(body.match(/SHARED_DAEMON_DIR|userDaemonDir\(|accountDaemonDir\(|isServiceSetRuntimeDir\(|return /g), 'a new production dir: add it to old-programs-core.ts managerPlaces').toHaveLength(7)
  })

  it('every way a process manager is started, and nothing that only names one', () => {
    for (const name of DAEMON_BINARY_NAMES) expect(managerProgram(`/tmp/open-walnut/${name} --start`)).toEqual({ from: '/tmp/open-walnut', service: false })
    for (const [file, compiled] of [['/opt/w/daemon-linux-x64', false], ['/opt/w/daemon-standalone.ts', false], ['/opt/w/daemon-runtime/daemon-standalone.js', false]] as const) {
      const l = daemonLaunch(file, compiled)
      expect(managerProgram([l.cmd.replace(/^.*\//, '/usr/bin/').replace(/node$|bun$/, 'bun'), ...l.args].join(' ')), file).not.toBeNull()
    }
    expect(managerProgram(`/opt/walnut/walnut ${daemonLaunch('/x', true).args.join(' ')}`)).toEqual({ from: '/opt/walnut', service: false })
    expect(managerProgram('/Users/kim/Library/Application Support/Open Walnut/Daemon/versions/ab12/daemon --service')).toEqual({ from: '/Users/kim/Library/Application Support/Open Walnut/Daemon/versions/ab12', service: true })
    expect(managerProgram('/usr/bin/node /tmp/open-walnut/daemon.cjs --start')).toMatchObject({ from: '/tmp/open-walnut' })
    for (const other of ['/bin/bash -c /opt/walnut/walnut __daemon --start', 'grep walnut __daemon --start', 'vim /tmp/open-walnut/daemon.cjs --start', '/opt/walnut/walnut web --port 3456', '/opt/walnut/walnut __daemon --version', '/opt/walnut/walnut mcp-server']) {
      expect(managerProgram(other), other).toBeNull()
    }
  })
})

describe('small readings', () => {
  it('ps etime', () => {
    expect([etimeMs('05:03'), etimeMs('01:00:00'), etimeMs('2-01:00:00'), etimeMs('-')]).toEqual([303_000, 3_600_000, 49 * 3_600_000, null])
  })
  it('a host network is this Walnut\'s only when it lets it in, or is left with nobody and its relays alone', () => {
    const ours = { members: [{ id: 'a', accept: true }], relays: ['https://r.example.test'] }
    expect(netStillOurs({ members: [{ id: 'a', accept: true }], relays: [] }, ours)).toBe(true)
    expect(netStillOurs({ members: [{ id: 'b', accept: true }], relays: ['https://r.example.test'] }, ours)).toBe(false)
    expect(netStillOurs({ members: [], relays: ['https://other.example.test'] }, ours)).toBe(false)
    expect(netStillOurs({ members: [], relays: [] }, ours)).toBe(false)
  })
})
