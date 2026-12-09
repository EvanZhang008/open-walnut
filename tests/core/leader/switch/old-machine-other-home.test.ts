/**
 * The old machine's host service kept under the new leader's home (F1; host-follow.ts
 * configureOldMachineHostService, daemon-standalone.ts otherHomeRefusal, host-server-other-home-v1),
 * against a REAL daemon twin over the link a server has (leader.configure first):
 *
 *   kept there        the old leader's socket sets up the follower of the new leader's data dir (the
 *                     home the switch's service role names), the follower names that home in its
 *                     hello, and no leader record is made for it: the new leader's declared move later
 *                     is taken as for any moved home (an alias, no Walnut Health item) and its own
 *                     configure finds that same server (one spec file, one process)
 *   refused           another Walnut's home, a spec of another Walnut, a socket that named no Walnut
 *   taken back        by the home the record names: after a rollback, the old home's next lead boot
 *                     removes it, also after the daemon restarted, and no spec file is left; a handover
 *                     undone while the server runs on (undoHandoverHostSteps) the same way; a record
 *                     that cannot be read takes nothing back and says so
 *   an older daemon   (no host-server-other-home-v1 in its hello, or a link that cannot say): the spec
 *                     stays under the old home as before, and the service role says the daemon is too old
 *   left              a Walnut that leaves the daemon (a service set move's stopFollowerThere) takes its
 *                     follower under the other home with it, and another Walnut's stays
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-other-home'))

import { configureOldMachineHostService, hostServiceRecordFile, OTHER_HOME_CAPABILITY, removeSwitchHostService, undoHandoverHostSteps, type OwnDaemon } from '../../../../src/core/leader/switch/host-follow.js'
import { setServiceRole } from '../../../../src/binary/service-mode.js'
import { stopFollowerThere, type MoveCheckLink } from '../../../../src/providers/service-set-move-checks.js'
import { bootStandbyTwin, type StandbyTwin } from '../../standby/twin-link.js'
import { findNotification } from '../../../../src/core/notifications/store.js'
import { HOST_SERVICE_RECORD_KEY } from '../../../../src/core/leader/home-busy-health.js'
import { testBun } from '../../../helpers/bun-runtime.js'

const BUN = testBun()
const WALNUT = 'feedbeef'.repeat(4)
const OTHER = 'c0ffee00'.repeat(4)

describe.skipIf(!BUN)('the old machine\'s host service under the new leader\'s home (a real daemon twin)', () => {
  let dir = ''
  let twin: StandbyTwin
  let oldHome = ''
  let newHome = ''
  let daemon: OwnDaemon & { hasCapability(name: string): boolean }
  /** More homes of this test whose spec files specsOf reads (another Walnut's). */
  let alsoHomes: string[] = []

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-other-home-'))
    twin = await bootStandbyTwin(dir, BUN!)
  }, 90_000)
  afterAll(async () => {
    await twin?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A fresh server socket that speaks for `home` (as a server's link does at connect). */
  async function socketFor(home: string, walnutId = WALNUT, extra: Record<string, unknown> = {}): Promise<OwnDaemon & { hasCapability(name: string): boolean; said: Record<string, unknown> }> {
    twin.drop()
    const link = await twin.connect()
    const said = await link.send('leader.configure', { home, walnutId, backup: false, ...extra }, 10_000) as Record<string, unknown>
    expect(said.ok, String(said.error ?? '')).toBe(true)
    return { send: (cmd, payload, ms) => link.send(cmd, payload, ms) as Promise<Record<string, unknown>>, hasCapability: (n) => link.hasCapability!(n), said }
  }

  beforeEach(async () => {
    oldHome = fs.mkdtempSync(path.join(dir, 'old-home-'))
    newHome = path.join(dir, `new-home-${path.basename(oldHome).slice(-6)}`)
    daemon = await socketFor(oldHome)
    alsoHomes = []
  })

  const specDir = () => path.join(dir, 'daemon', 'host-server')
  /** What the daemon twin logged (its daemon dir's logs). */
  const daemonLog = () => fs.readdirSync(path.join(dir, 'daemon')).filter((n) => n.endsWith('.log')).map((n) => fs.readFileSync(path.join(dir, 'daemon', n), 'utf8')).join('\n')
  /** The spec files in the daemon's host server dir of this test's two homes (any Walnut's), each with the home it keeps. */
  const specsOf = (walnutId?: string) => (fs.existsSync(specDir()) ? fs.readdirSync(specDir()) : [])
    .filter((n) => n.endsWith('.json'))
    .map((n) => ({ name: n, ...(JSON.parse(fs.readFileSync(path.join(specDir(), n), 'utf8')) as { spec: { home: string; walnutId: string; env: Record<string, string> }; token: string }) }))
    .filter((s) => [oldHome, newHome, ...alsoHomes].includes(s.spec.home) && (!walnutId || s.spec.walnutId === walnutId))
  const program = (out: string) => ({ command: '/bin/sh', prefix: ['-c', `env > ${out}; exec sleep 600`, 'walnut'] })
  const dirsFor = (name: string) => ({ dataDir: path.join(dir, name, 'data'), logFile: path.join(dir, name, 'logs', 'server.log'), runDir: path.join(dir, name, 'run') })
  const stateOf = async (d: OwnDaemon, home: string) => ((await d.send('server.status', { home }, 10_000)).status as { state: string; pid?: number })
  /** A plain spec of `walnutId` for `home`, running a sleeping shell. */
  const plainSpec = (home: string, walnutId: string, name: string, port: number, env: Record<string, string> = {}) => ({
    v: 1, home, walnutId, command: '/bin/sh', args: ['-c', 'exec sleep 600'], cwd: path.join(dir, name, 'data'), env, log: path.join(dir, name, 'server.log'), port, settings: {},
  })

  it('kept under the new leader\'s home, found by its follower, and the new leader\'s own declared move and configure find that same server', async () => {
    expect(daemon.hasCapability(OTHER_HOME_CAPABILITY)).toBe(true)
    const out = path.join(dir, `env-${path.basename(oldHome)}`)
    const r = await configureOldMachineHostService({ daemon, home: oldHome, leaderHome: newHome, walnutId: WALNUT, hostKey: 'mac', port: 41_301, dirs: dirsFor('svc1'), program: program(out), switchId: 'sw-1', dialLeaderDoor: true })
    expect(r.ok, r.ok ? '' : r.why).toBe(true)
    expect(JSON.parse(fs.readFileSync(hostServiceRecordFile(oldHome), 'utf8'))).toMatchObject({ home: oldHome, specHome: newHome, switchId: 'sw-1' })
    expect(specsOf().map((s) => s.spec.home)).toEqual([newHome])
    await vi.waitFor(() => expect(fs.existsSync(out) && fs.readFileSync(out, 'utf8')).toMatch(/WALNUT_FOLLOWER_TOKEN=/), { timeout: 20_000 })
    // The follower names the home it follows: the new leader's.
    expect(fs.readFileSync(out, 'utf8')).toMatch(new RegExp(`^WALNUT_LEADER_HOME=${newHome}$`, 'm'))
    const token = /^WALNUT_FOLLOWER_TOKEN=(.+)$/m.exec(fs.readFileSync(out, 'utf8'))![1]!
    twin.drop()
    const hello = await (await twin.connect()).send('follower.hello', { home: newHome, walnutId: WALNUT, token }, 10_000) as { ok?: boolean; settings?: Record<string, unknown>; error?: string }
    expect(hello.ok, hello.error).toBe(true)
    expect(hello.settings).toMatchObject({ dialLeaderDoor: true })
    const before = await stateOf(await socketFor(oldHome), newHome)
    expect(before.pid).toBeGreaterThan(1)
    // The new leader reaches this daemon and declares its move: taken (no record was made for its home), no Walnut Health item.
    const lead = await socketFor(newHome, WALNUT, { movedFrom: oldHome, formerHomes: [oldHome] })
    expect(lead.said).toMatchObject({ homeHere: oldHome })
    expect(lead.said.moveNotTaken).toBeUndefined()
    // Its manager configures its home with the same program: the same server, the same process, one spec file.
    const same = specsOf()[0]!.spec
    expect((await lead.send('server.configure', { home: newHome, spec: { ...same, settings: { ...(same as { settings?: object }).settings, expose: null } } }, 15_000)).ok).toBe(true)
    expect(await stateOf(lead, newHome)).toMatchObject({ pid: before.pid })
    expect(specsOf().map((s) => s.spec.home)).toEqual([newHome])
    // A program of its own: the one process is replaced, never doubled.
    expect((await lead.send('server.configure', { home: newHome, spec: { ...same, args: [...(same as { args: string[] }).args, '--next'] } }, 15_000)).ok).toBe(true)
    await vi.waitFor(async () => expect((await stateOf(lead, newHome)).pid).not.toBe(before.pid), { timeout: 20_000 })
    expect(specsOf()).toHaveLength(1)
    expect((await lead.send('server.configure', { home: newHome, spec: null }, 15_000)).ok).toBe(true)
    expect(specsOf()).toEqual([])
  }, 90_000)

  it('refuses another Walnut\'s home, a spec of another Walnut, and a socket that named no Walnut', async () => {
    const otherHome = fs.mkdtempSync(path.join(dir, 'other-walnut-'))
    await socketFor(otherHome, OTHER)
    daemon = await socketFor(oldHome)
    const spec = (home: string, walnutId = WALNUT) => ({ v: 1, home, walnutId, command: '/bin/true', args: [], cwd: path.join(dir, 'svc2', 'data'), env: {}, log: path.join(dir, 'svc2', 'server.log'), port: 41_302, settings: {} })
    const onOther = await daemon.send('server.configure', { home: otherHome, spec: spec(otherHome) }, 15_000)
    expect(onOther).toMatchObject({ ok: false, errorKind: 'not_owner' })
    expect(String(onOther.error)).toMatch(/data dir of another Walnut here/)
    expect(String((await daemon.send('server.status', { home: otherHome }, 10_000)).error)).toMatch(/another Walnut/)
    const notOurs = await daemon.send('server.configure', { home: newHome, spec: spec(newHome, OTHER) }, 15_000)
    expect(notOurs).toMatchObject({ ok: false })
    expect(String(notOurs.error)).toMatch(/names Walnut c0ffee00/)
    twin.drop()
    const bare = await twin.connect()
    expect(String((await bare.send('server.configure', { home: newHome, spec: spec(newHome) }, 15_000) as { error?: string }).error)).toMatch(/send leader.configure for this Walnut first/)
    expect(specsOf()).toEqual([])
    expect((await stateOf(await socketFor(otherHome, OTHER), otherHome)).state).toBe('off')
  }, 60_000)

  it('taken back by the home its record names: the old home\'s next lead boot removes it, after a daemon restart too, and no spec is left', async () => {
    const r = await configureOldMachineHostService({ daemon, home: oldHome, leaderHome: newHome, walnutId: WALNUT, hostKey: 'mac', port: 41_303, dirs: dirsFor('svc3'), program: program(path.join(dir, 'env-svc3')) })
    expect(r.ok, r.ok ? '' : r.why).toBe(true)
    expect(specsOf()).toHaveLength(1)
    // The rollback reboots this machine's daemon, then the old home leads again.
    await twin.kill()
    await twin.start()
    const back = await removeSwitchHostService({ daemon: await socketFor(oldHome), home: oldHome })
    expect(back).toEqual({ ok: true, removed: true })
    expect(specsOf()).toEqual([])
    expect(fs.existsSync(hostServiceRecordFile(oldHome))).toBe(false)
    expect((await stateOf(await socketFor(oldHome), newHome)).state).toBe('off')
  }, 90_000)

  it('a handover undone while this server leads on takes it back by the record\'s home too; a record that cannot be read takes nothing back and says so', async () => {
    const r = await configureOldMachineHostService({ daemon, home: oldHome, leaderHome: newHome, walnutId: WALNUT, hostKey: 'mac', port: 41_309, dirs: dirsFor('svc9'), program: program(path.join(dir, 'env-svc9')) })
    expect(r.ok, r.ok ? '' : r.why).toBe(true)
    const record = hostServiceRecordFile(oldHome)
    const kept = fs.readFileSync(record, 'utf8')
    fs.writeFileSync(record, '{"v":1,"specHo')
    const unread = await removeSwitchHostService({ daemon, home: oldHome })
    expect(unread).toMatchObject({ ok: false, why: expect.stringMatching(/record of the host service .* cannot be read: it and the spec it names are left as they are/) })
    expect(specsOf().map((s) => s.spec.home)).toEqual([newHome])
    expect(fs.existsSync(record)).toBe(true)
    // Said on Walnut Health too, and cleared by the next take-back that goes through.
    await vi.waitFor(async () => expect(await findNotification(HOST_SERVICE_RECORD_KEY)).toMatchObject({ kind: 'operation-error', severity: 'warning' }), { timeout: 5_000 })
    const item = await findNotification(HOST_SERVICE_RECORD_KEY)
    expect(item?.resolved).toBeFalsy()
    expect(item?.body).toContain(record)
    fs.writeFileSync(record, kept)
    const undone = await undoHandoverHostSteps({ home: oldHome, walnutId: WALNUT, machineId: 'old-mac-0001', daemon: { ...daemon, recheckTriggers: () => {}, pushBridgeConfig: () => {} } })
    expect(undone.ok, undone.ok ? '' : undone.why).toBe(true)
    expect(specsOf()).toEqual([])
    expect(fs.existsSync(record)).toBe(false)
    await vi.waitFor(async () => expect((await findNotification(HOST_SERVICE_RECORD_KEY))?.resolved).toBeTruthy(), { timeout: 5_000 })
  }, 60_000)

  it('an older daemon: the spec stays under the old home as before, and the service role says the daemon is too old', async () => {
    const older = { send: daemon.send, hasCapability: (n: string) => n !== OTHER_HOME_CAPABILITY }
    const r = await configureOldMachineHostService({ daemon: older, home: oldHome, leaderHome: newHome, walnutId: WALNUT, hostKey: 'mac', port: 41_304, dirs: dirsFor('svc4'), program: program(path.join(dir, 'env-svc4')) })
    expect(r.ok, r.ok ? '' : r.why).toBe(true)
    expect(JSON.parse(fs.readFileSync(hostServiceRecordFile(oldHome), 'utf8'))).toMatchObject({ specHome: oldHome, olderDaemon: OTHER_HOME_CAPABILITY })
    expect(specsOf().map((s) => s.spec.home)).toEqual([oldHome])
    // The switch's service role for this machine names the new leader's home (source-job.ts).
    const root = path.join(dir, 'daemon')
    fs.mkdirSync(path.join(root, 'launcher'), { recursive: true })
    fs.writeFileSync(path.join(root, 'launcher', 'state'), `current=${process.execPath}\n`)
    expect(() => setServiceRole(root, { role: 'replica', home: newHome, walnutId: WALNUT })).toThrow(/no_follower_spec: no follower spec for .*Walnut server is too old.*host-server-other-home-v1/)
    expect((await removeSwitchHostService({ daemon, home: oldHome })).ok).toBe(true)
    expect(specsOf()).toEqual([])
    // A link that cannot say what its daemon takes (no hasCapability) is taken for an older daemon.
    const mute = await configureOldMachineHostService({ daemon: { send: daemon.send }, home: oldHome, leaderHome: newHome, walnutId: WALNUT, hostKey: 'mac', port: 41_310, dirs: dirsFor('svc10'), program: program(path.join(dir, 'env-svc10')) })
    expect(mute).toMatchObject({ ok: true, specHome: oldHome })
    expect(specsOf().map((s) => s.spec.home)).toEqual([oldHome])
    expect((await removeSwitchHostService({ daemon, home: oldHome })).ok).toBe(true)
    expect(specsOf()).toEqual([])
    fs.rmSync(path.join(root, 'launcher'), { recursive: true, force: true })
  }, 60_000)

  it('a Walnut that leaves this daemon takes its follower under the new leader\'s home with it; another Walnut\'s stays', async () => {
    const otherHome = fs.mkdtempSync(path.join(dir, 'other-left-'))
    alsoHomes = [otherHome]
    const other = await socketFor(otherHome, OTHER)
    expect((await other.send('server.configure', { home: otherHome, spec: plainSpec(otherHome, OTHER, 'svc6', 41_306) }, 15_000)).ok).toBe(true)
    daemon = await socketFor(oldHome)
    const r = await configureOldMachineHostService({ daemon, home: oldHome, leaderHome: newHome, walnutId: WALNUT, hostKey: 'mac', port: 41_305, dirs: dirsFor('svc5'), program: program(path.join(dir, 'env-svc5')) })
    expect(r.ok, r.ok ? '' : r.why).toBe(true)
    // The removal a leaver sent before names this home only: the follower under the new leader's home stayed and ran on.
    expect((await daemon.send('server.configure', { home: oldHome, spec: null }, 15_000)).ok).toBe(true)
    expect(specsOf(WALNUT).map((s) => s.spec.home)).toEqual([newHome])
    const sent: string[] = []
    const leaving: MoveCheckLink = {
      hostKey: 'mac', home: oldHome, hasCapability: daemon.hasCapability, workUnderWay: () => 0, walnutId: async () => WALNUT,
      send: async (cmd, p, ms) => { sent.push(`${cmd} ${String(p.home)}`); return daemon.send(cmd, p, ms) },
    }
    await stopFollowerThere(leaving, async () => {})
    expect(specsOf(WALNUT)).toEqual([])
    expect(sent).toEqual([`server.configure ${oldHome}`, `server.status ${oldHome}`, `server.status ${newHome}`])
    expect((await stateOf(daemon, newHome)).state).toBe('off')
    expect(specsOf(OTHER).map((s) => s.spec.home)).toEqual([otherHome])
    expect((await (await socketFor(otherHome, OTHER)).send('server.configure', { home: otherHome, spec: null }, 15_000)).ok).toBe(true)
  }, 60_000)

  it('refuses a home that is the data dir of another Walnut\'s server here (a Walnut with no leader record here)', async () => {
    const otherHome = fs.mkdtempSync(path.join(dir, 'other-served-'))
    alsoHomes = [otherHome]
    const served = path.join(dir, 'host-root', 'walnuts', OTHER.slice(0, 16), 'data')
    fs.mkdirSync(served, { recursive: true })
    const other = await socketFor(otherHome, OTHER)
    expect((await other.send('server.configure', { home: otherHome, spec: plainSpec(otherHome, OTHER, 'svc7', 41_307, { OPEN_WALNUT_HOME: served }) }, 15_000)).ok).toBe(true)
    daemon = await socketFor(oldHome)
    const refused = await daemon.send('server.configure', { home: served, spec: plainSpec(served, WALNUT, 'svc8', 41_308) }, 15_000)
    expect(refused).toMatchObject({ ok: false, errorKind: 'not_owner' })
    expect(String(refused.error)).toMatch(/is the data dir of another Walnut's server here \(c0ffee00/)
    expect((await (await socketFor(otherHome, OTHER)).send('server.configure', { home: otherHome, spec: null }, 15_000)).ok).toBe(true)
    expect(specsOf()).toEqual([])
  }, 60_000)

  it('a home another Walnut registers later loses the follower this Walnut set up there before (it would read that Walnut\'s leader view)', async () => {
    const unclaimed = path.join(dir, `unclaimed-${path.basename(oldHome).slice(-6)}`)
    alsoHomes = [unclaimed]
    expect((await daemon.send('server.configure', { home: unclaimed, spec: plainSpec(unclaimed, WALNUT, 'svc11', 41_311) }, 15_000)).ok).toBe(true)
    expect(specsOf(WALNUT).map((s) => s.spec.home)).toEqual([unclaimed])
    // That home's own Walnut reaches this daemon for the first time: the other Walnut's follower there goes.
    await socketFor(unclaimed, OTHER)
    expect(specsOf()).toEqual([])
    expect((await stateOf(await socketFor(unclaimed, OTHER), unclaimed)).state).toBe('off')
    // The Walnut that lost it hears why at its next look.
    const asked = await (await socketFor(oldHome)).send('server.status', { home: unclaimed }, 10_000)
    expect(String(asked.error)).toMatch(/is the data dir of another Walnut here \(c0ffee00c0ffee00c0ffee00c0ffee00\): it registered that home after this Walnut's follower was set up under it, so that follower was removed/)
    await vi.waitFor(() => expect(daemonLog()).toContain('host server: removed the follower kept under a home this Walnut now registers: it names another Walnut id (another Walnut\'s, or this Walnut\'s own under an id it no longer has)'), { timeout: 10_000 })
  }, 60_000)

  it('the removal reads the id only: a Walnut whose volatile id changed loses its own follower the same way, and the warn says so', async () => {
    const unclaimed = path.join(dir, `volatile-${path.basename(oldHome).slice(-6)}`)
    alsoHomes = [unclaimed]
    expect((await daemon.send('server.configure', { home: unclaimed, spec: plainSpec(unclaimed, WALNUT, 'svc12', 41_312) }, 15_000)).ok).toBe(true)
    // The same Walnut under a new instance id (a volatile one: a test server's, a copy's) registers that home.
    await socketFor(unclaimed, 'abad1dea'.repeat(4), { walnutIdVolatile: true })
    expect(specsOf()).toEqual([])
    // Its log is written a moment later.
    await vi.waitFor(() => expect(daemonLog()).toContain('(another Walnut\'s, or this Walnut\'s own under an id it no longer has, as this Walnut\'s id is volatile)'), { timeout: 10_000 })
  }, 60_000)
})
