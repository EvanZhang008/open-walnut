/**
 * A host's one Walnut service runs the whole walnut file, server code included, but the update
 * decision compared only the daemon version: a commit that changed only server code left the host on
 * its old server for good (2026-12-09: a service a day old while the leader deployed a server-only fix;
 * the handshake said the version was fine and nothing was pushed). The rule (one-service-file-build.ts)
 * and its use in the host network's decision (daemon-net-update-decide.ts); the SSH path and the host
 * network updater are in daemon-update-gap.test.ts and daemon-net-update-mode.test.ts, and the guard that
 * no update path decides "current" from the daemon version alone is in one-service-file-build-guard.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetFileBuildSentForTest, _setLeaderFileBuildForTest, cleanBuildId, fileBuildDiffers, fileBuildDue, fileBuildGapOf, fileBuildSentTo, isFileBuildKey,
  leaderFileBuild, noteFileBuildSent, onDaemonVersion, peekLeaderFileBuild, runningKeyOf, updateDue, updateKeyBuild, updateKeyOf, updateStillDue, type FileBuildFacts,
} from '../../src/providers/one-service-file-build.js'
import { NoHostFile } from '../../src/core/host-server/host-file.js'
import { hostUpdateGap } from '../../src/providers/daemon-update-gap.js'
import { fileBuildFromHello } from '../../src/providers/one-service-mode.js'
import { decideNetUpdate, type NetUpdateFacts } from '../../src/providers/daemon-net-update.js'
import { reportNamesBuild } from '../../src/core/companion-build/wire.js'
import { DAEMON_UPDATE_MIN_GAP_MS, MAX_AUTO_FAILURES } from '../../src/providers/daemon-update-gap.js'

const HOME = '/home/someone/.open-walnut'
const LEADER = '0.9.4-1a2b3c4d'
const OTHER = '0.9.4-9f8e7d6c'
const THIS_SERVICE = { serves: 'walnut-serve' as const, serviceHome: HOME }
const facts = (over: Partial<FileBuildFacts> = {}): FileBuildFacts => ({ serves: THIS_SERVICE, home: HOME, host: OTHER, leader: LEADER, ...over })
const due = (over: Partial<FileBuildFacts> = {}, more: { sent?: string | null; requested?: boolean } = {}) =>
  fileBuildDue({ ...facts(over), hostKey: 'devbox', sent: more.sent ?? null, requested: more.requested ?? false })

describe('fileBuildDue: the one rule of both update paths', () => {
  it('another file build on this Walnut\'s service is due, with both builds named', () => {
    expect(due()).toEqual({ due: true, host: OTHER, leader: LEADER })
  })

  it.each([
    ['another Walnut\'s service', { serves: { serves: 'walnut-serve' as const, serviceHome: '/home/other/.open-walnut' } }],
    ['a host that runs the daemon', { serves: { serves: 'daemon' as const, serviceHome: null } }],
    ['an older service that names no file build', { host: null }],
    ['a leader that names no build (a source run)', { leader: null }],
    ['a leader of an uncommitted tree', { leader: `${LEADER}-d0a1b2c` }],
    ['a leader that runs from source', { leader: '0.9.4-src' }],
    ['the same build', { host: LEADER }],
    ['the same commit with a dirty mark (no other build, as reportNamesBuild reads it)', { host: `${LEADER}-dabcdef` }],
    ['the same commit stamped with more digits (git lengthens an ambiguous abbreviation)', { host: `${LEADER}9e` }],
  ])('%s: not due', (_name, over) => {
    expect(due(over)).toEqual({ due: false })
    expect(fileBuildDiffers(facts(over))).toBeNull()
  })

  it('another version, or another commit, of the same length or not, is another build', () => {
    expect(due({ host: '0.9.3-1a2b3c4d' })).toMatchObject({ due: true })
    expect(due({ host: '0.9.4-1a2b3c4e' })).toMatchObject({ due: true })
    expect(due({ host: '0.9.4-1a2b3c4e9' })).toMatchObject({ due: true })
  })

  it('a leader build an update that ran already sent there is not sent again by itself; a request or a newer build is', () => {
    const held = due({}, { sent: LEADER })
    expect(held).toMatchObject({ due: false, host: OTHER, leader: LEADER })
    expect(held.why).toMatch(/took this build's update \(0\.9\.4-1a2b3c4d\) and still runs 0\.9\.4-9f8e7d6c.*host_daemon_update devbox/)
    expect(fileBuildGapOf(held)).toEqual({ host: OTHER, leader: LEADER })
    expect(due({}, { sent: LEADER, requested: true })).toMatchObject({ due: true })
    expect(due({ leader: '0.9.5-77aa88bb' }, { sent: LEADER })).toMatchObject({ due: true, leader: '0.9.5-77aa88bb' })
  })

  it('reads a clean build id as buildIdOf writes it, a commit that starts with d included', () => {
    expect(cleanBuildId(LEADER)).toBe(true)
    expect(cleanBuildId('0.9.4-d1a2b3c')).toBe(true)
    expect(cleanBuildId('0.9.4-beta.2-1a2b3c4')).toBe(true)
    expect(cleanBuildId('0.9.4-1a2b3c4-d1a2b3c')).toBe(false)
    expect(cleanBuildId('0.9.4-src-d1a2b3c')).toBe(false)
    expect(cleanBuildId('0.9.4-src')).toBe(false)
    // One rule beside buildIdOf for the manager and this one (wire.ts).
    expect(reportNamesBuild(LEADER, `${LEADER}-dabcdef`)).toBe(true)
  })
})

describe('the hello names the file build only from a service', () => {
  it('a valid id from a walnut-serve hello; nothing from a daemon, an older service, or a bad value', () => {
    expect(fileBuildFromHello({ serves: 'walnut-serve', fileBuild: LEADER })).toBe(LEADER)
    expect(fileBuildFromHello({ serves: 'daemon', fileBuild: LEADER })).toBeNull()
    expect(fileBuildFromHello({ serves: 'walnut-serve' })).toBeNull()
    for (const bad of ['', 'a b', '../x', 'x'.repeat(101), 42, '0.9\n4']) expect(fileBuildFromHello({ serves: 'walnut-serve', fileBuild: bad })).toBeNull()
  })
})

describe('the key a file build update\'s records go by', () => {
  const E = 'walnut-daemon-abc123abc123'
  it('is the daemon version for a plain build, and that version with the leader build for a file build', () => {
    expect(updateKeyOf(E, null)).toBe(E)
    const k = updateKeyOf(E, { leader: LEADER })
    expect(k).not.toBe(E)
    expect(isFileBuildKey(k)).toBe(true)
    expect(isFileBuildKey(E)).toBe(false)
    expect(updateKeyBuild(k)).toBe(E)
    expect(updateKeyBuild(E)).toBe(E)
    // Never the key of what the host runs: a running key names its own file build.
    expect(runningKeyOf(E, { host: OTHER })).not.toBe(k)
    expect(runningKeyOf(E, null)).toBe(E)
    expect(runningKeyOf(null, { host: OTHER })).toBeNull()
  })

  it('a file build wait or failure stands while the host runs that version with another file build, and ends with it', () => {
    const k = updateKeyOf(E, { leader: LEADER })
    expect(updateStillDue(k, E, { host: OTHER, leader: LEADER })).toBe(true)
    expect(updateStillDue(k, E, null)).toBe(false)
    expect(updateStillDue(k, 'walnut-daemon-older000000', null)).toBe(true)
    expect(updateStillDue(E, E, null)).toBe(false)
    expect(updateStillDue(E, 'walnut-daemon-older000000', null)).toBe(true)
    // The host runs the leader build the key names, though a newer leader now sees it differ: that update is done.
    expect(updateStillDue(k, E, { host: LEADER, leader: '0.9.5-77aa88bb' })).toBe(false)
  })

  it('an update is due for another daemon version, or for the walnut file on this one; the file alone counts only on it', () => {
    expect(updateDue(E, E, false)).toBe(false)
    expect(updateDue(E, E, true)).toBe(true)
    expect(updateDue('walnut-daemon-older000000', E, false)).toBe(true)
    expect(updateDue('', E, false)).toBe(true)
    expect(onDaemonVersion(E, E)).toBe(true)
    for (const [running, expected] of [['walnut-daemon-older000000', E], ['', E], [null, E], [E, null]] as const) expect(onDaemonVersion(running, expected)).toBe(false)
  })

  // Review of 52278abb03: runs() compared the plain version with the key, so a file build's ask never ended.
  it('the gap\'s ask of a walnut file ends once the host runs it, under whatever key the next decision reads', () => {
    const k = updateKeyOf(E, { leader: LEADER })
    const gap = hostUpdateGap('fb-runs-ask')
    gap.ask(k, { overBusy: true })
    gap.runs(E, k, { host: OTHER, leader: LEADER })
    expect(gap.asked(k)).toBe(true)
    expect(gap.overBusy(k)).toBe(true)
    // The host now runs this leader's walnut file: the decision reads the plain key, and the ask is done.
    gap.runs(E, E, null)
    expect(gap.asked(k)).toBe(false)
    expect(gap.overBusy(k)).toBe(false)
  })
})

describe('the build sent there goes by every name of the daemon', () => {
  afterEach(() => _resetFileBuildSentForTest())
  it('one name\'s update is the other names\' too', () => {
    noteFileBuildSent(['devbox', 'devbox-net'], LEADER)
    expect(fileBuildSentTo(['devbox-net'])).toBe(LEADER)
    expect(fileBuildSentTo(['laptop', 'devbox'])).toBe(LEADER)
    expect(fileBuildSentTo(['laptop'])).toBeNull()
  })
})

// Review of 52278abb03: one failed read of this leader's build was kept as "none" for the server's life.
describe('this leader\'s build is kept once known, never after a read that failed for now', () => {
  afterEach(() => _setLeaderFileBuildForTest(undefined))

  it('a transient error is read again next time; a success is kept', async () => {
    let calls = 0
    _setLeaderFileBuildForTest(undefined, async () => { calls++; if (calls === 1) throw new Error('EMFILE: too many open files'); return { id: LEADER } })
    expect(await leaderFileBuild()).toBeNull()
    expect(peekLeaderFileBuild()).toBeNull()
    expect(await leaderFileBuild()).toBe(LEADER)
    expect(await leaderFileBuild()).toBe(LEADER)
    expect(calls).toBe(2)
  })

  it('no build to send (NoHostFile: a source run, an uncommitted tree) is kept as none', async () => {
    let calls = 0
    _setLeaderFileBuildForTest(undefined, async () => { calls++; throw new NoHostFile('this server was built from a tree with uncommitted changes') })
    expect(await leaderFileBuild()).toBeNull()
    expect(await leaderFileBuild()).toBeNull()
    expect(calls).toBe(1)
  })

  it('reads in flight are one read; a dirty build is kept as none', async () => {
    let calls = 0
    _setLeaderFileBuildForTest(undefined, async () => { calls++; return { id: `${LEADER}-d0a1b2c` } })
    expect(await Promise.all([leaderFileBuild(), leaderFileBuild()])).toEqual([null, null])
    expect(await leaderFileBuild()).toBeNull()
    expect(calls).toBe(1)
  })
})

describe('decideNetUpdate with a file build due', () => {
  const E = 'walnut-daemon-new000000000'
  const CAPS = new Set(['host-exec-v1', 'fs-write-part-v1', 'service-update-v1'])
  const f = (over: Partial<NetUpdateFacts>): NetUpdateFacts => ({
    kind: 'net', host: 'olddev', testServer: false, follower: false, expected: E, running: E, startup: 'service', serviceExecutable: '/x/walnut',
    has: (c) => CAPS.has(c), autofixOff: null, turnedOff: false, requested: false, lastAttempt: null, now: 1e9, cooldownMs: 600_000,
    target: 'linux-x64', source: { gz: Buffer.from('gz'), id: LEADER }, ...over,
  })
  const young = { daemonAgeMs: 60_000, minGapMs: DAEMON_UPDATE_MIN_GAP_MS }

  it('the current daemon version is an update when the file build differs', () => {
    expect(decideNetUpdate(f({}))).toMatchObject({ go: false, skip: 'current' })
    expect(decideNetUpdate(f({ fileBuild: LEADER }))).toMatchObject({ go: true })
  })

  it('a new build: the gap holds it (unlike a switch of the mode); a request goes past it', () => {
    expect(decideNetUpdate(f({ fileBuild: LEADER, ...young }))).toMatchObject({ go: false, skip: 'recent' })
    expect(decideNetUpdate(f({ modeDue: true, ...young }))).toMatchObject({ go: true })
    expect(decideNetUpdate(f({ fileBuild: LEADER, requested: true, ...young }))).toMatchObject({ go: true })
    expect(decideNetUpdate(f({ fileBuild: LEADER, overdue: true, ...young }))).toMatchObject({ go: true })
  })

  it('keeps the holds of any new build', () => {
    expect(decideNetUpdate(f({ fileBuild: LEADER, autofixOff: 'config' }))).toMatchObject({ go: false, skip: 'held' })
    expect(decideNetUpdate(f({ fileBuild: LEADER, testServer: true }))).toMatchObject({ go: false, skip: 'test-server' })
    expect(decideNetUpdate(f({ fileBuild: LEADER, failedTries: MAX_AUTO_FAILURES }))).toMatchObject({ go: false, skip: 'gave-up' })
  })

  it('its cooldown goes by its own key: a try of the daemon version is no try of the file build, a try of it is', () => {
    const now = 1e9
    expect(decideNetUpdate(f({ fileBuild: LEADER, lastAttempt: { expected: E, at: now - 1 } }))).toMatchObject({ go: true })
    expect(decideNetUpdate(f({ fileBuild: LEADER, lastAttempt: { expected: updateKeyOf(E, { leader: LEADER }), at: now - 1 } }))).toMatchObject({ go: false, skip: 'cooldown' })
  })

  it('a file build not sent again by itself never reads as current; a switch of the mode still goes', () => {
    const why = 'its Walnut service took this build\'s update and still runs another'
    expect(decideNetUpdate(f({ fileBuildHeld: why }))).toEqual({ go: false, skip: 'contested', why })
    expect(decideNetUpdate(f({ fileBuildHeld: why, modeDue: true }))).toMatchObject({ go: true })
  })
})
