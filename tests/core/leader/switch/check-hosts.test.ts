/**
 * Where a trigger's check runs, after a switch between machines (src/core/leader/switch/check-hosts.ts):
 * a check the old leader ran on its own daemon runs on the old machine's host row now, a check that named
 * the new leader's own row runs on its own daemon, a check on any other host keeps it, the switch back is
 * the same rule with the machines swapped, a promotion resumed after a kill changes nothing more, and a
 * check that runs on another machine keeps that machine's paths (the path rewrite leaves it alone, the
 * trial's scan does not call them leftovers).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { checkHostsFile, checkHostsMarked, moveCheckHosts } from '../../../../src/core/leader/switch/check-hosts.js'
import { homePathRules } from '../../../../src/core/leader/switch/home-path-rules.js'
import { moveRoots, promoteCopy } from '../../../../src/core/leader/switch/promote.js'
import { leftoverPaths } from '../../../../src/core/leader/switch/self-check.js'

let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-check-hosts-')) })
afterEach(() => {
  const open = (p: string) => { try { fs.chmodSync(p, 0o700) } catch { /* gone */ } }
  const walk = (p: string) => { open(p); if (fs.statSync(p).isDirectory()) for (const e of fs.readdirSync(p)) walk(path.join(p, e)) }
  if (fs.existsSync(root)) walk(root)
  fs.rmSync(root, { recursive: true, force: true })
})

type Check = { run: string; cwd?: string; host?: string }
const job = (id: string, check: Check | null, extra: Record<string, unknown> = {}) => ({
  id, name: id, enabled: true, createdAtMs: 1, updatedAtMs: 1, schedule: { kind: 'every', everyMs: 60000 },
  ...(check ? { check } : {}), ...extra,
})

function writeJobs(home: string, jobs: unknown[]): void {
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'cron-jobs.json'), `${JSON.stringify({ version: 2, jobs }, null, 2)}\n`)
}
const readJobs = (home: string) => (JSON.parse(fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')) as { jobs: Array<{ id: string; check?: Check }> }).jobs
const hostsOf = (home: string): Record<string, string | undefined> => Object.fromEntries(readJobs(home).filter((j) => j.check).map((j) => [j.id, j.check!.host]))

const FLEET = [
  job('own-local', { run: 'a.sh', host: '__local__' }),
  job('own-empty', { run: 'b.sh', host: '' }),
  job('own-unset', { run: 'c.sh' }),
  job('on-b', { run: 'd.sh', host: 'machine-b' }),
  job('on-h', { run: 'e.sh', host: 'machine-h' }),
  job('no-check', null),
]

describe('moveCheckHosts', () => {
  it('a check of the old leader\'s own daemon names the old machine, a check on the new machine\'s row runs on its own daemon, any other host stays', () => {
    const home = path.join(root, 'home')
    writeJobs(home, FLEET)
    const r = moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    expect(r).toEqual({ toOldMachine: 3, toOwnDaemon: 1, alreadyDone: false })
    expect(hostsOf(home)).toEqual({ 'own-local': 'machine-a', 'own-empty': 'machine-a', 'own-unset': 'machine-a', 'on-b': '__local__', 'on-h': 'machine-h' })
    // The rest of the file as it was: the job without a check, the version, the layout.
    const text = fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')
    expect(JSON.parse(text).version).toBe(2)
    expect(text.endsWith('}\n')).toBe(true)
    expect(readJobs(home).find((j) => j.id === 'no-check')).toEqual(job('no-check', null))
    expect(checkHostsMarked(home, 's1')).toBe(true)
  })

  it('the switch back is the same rule the other way, and each switch runs once', () => {
    const home = path.join(root, 'home')
    writeJobs(home, FLEET)
    moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    const after = hostsOf(home)
    // The same switch again (a promotion resumed after a kill): the swap is not its own inverse.
    expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, alreadyDone: true })
    expect(hostsOf(home)).toEqual(after)
    // Back on A: B is the old leader now, and the checks that named A's row are A's own again.
    expect(moveCheckHosts(home, 's2', { oldMachine: 'machine-b', newMachine: 'machine-a' })).toEqual({ toOldMachine: 1, toOwnDaemon: 3, alreadyDone: false })
    expect(hostsOf(home)).toEqual({ 'own-local': '__local__', 'own-empty': '__local__', 'own-unset': '__local__', 'on-b': 'machine-b', 'on-h': 'machine-h' })
  })

  it('without the new machine\'s key only the old leader\'s checks move', () => {
    const home = path.join(root, 'home')
    writeJobs(home, FLEET)
    expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a' })).toMatchObject({ toOldMachine: 3, toOwnDaemon: 0 })
    expect(hostsOf(home)['on-b']).toBe('machine-b')
  })

  it('does nothing without the old machine, or when both machines have one key, or without a store', () => {
    const home = path.join(root, 'home')
    writeJobs(home, FLEET)
    const before = fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')
    expect(moveCheckHosts(home, 's1', { newMachine: 'machine-b' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, alreadyDone: false })
    expect(moveCheckHosts(home, 's2', { oldMachine: 'machine-b', newMachine: 'machine-b' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, alreadyDone: false })
    expect(fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')).toBe(before)
    expect(fs.existsSync(checkHostsFile(home, 's1'))).toBe(false)
    expect(moveCheckHosts(path.join(root, 'none'), 's1', { oldMachine: 'machine-a' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, alreadyDone: false })
  })

  it('a kill after the record or after the write: the rerun gives what one run gives', () => {
    const once = path.join(root, 'once')
    writeJobs(once, FLEET)
    moveCheckHosts(once, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    for (const at of ['afterRecord', 'afterWrite'] as const) {
      const home = path.join(root, at)
      writeJobs(home, FLEET)
      const kill = { [at]: () => { throw new Error('killed') } }
      expect(() => moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' }, kill)).toThrow('killed')
      expect(checkHostsMarked(home, 's1')).toBe(false)
      expect(fs.existsSync(checkHostsFile(home, 's1'))).toBe(true)
      const r = moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
      expect(r).toMatchObject({ toOldMachine: 3, toOwnDaemon: 1, alreadyDone: false })
      expect(hostsOf(home)).toEqual(hostsOf(once))
      expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' }).alreadyDone).toBe(true)
      expect(hostsOf(home)).toEqual(hostsOf(once))
    }
  })

  it('a check added between the kill and the rerun is left as it is: the record names the checks this switch moved', () => {
    const home = path.join(root, 'home')
    writeJobs(home, FLEET)
    expect(() => moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' }, { afterRecord: () => { throw new Error('killed') } })).toThrow('killed')
    writeJobs(home, [...FLEET, job('late', { run: 'late.sh', host: '__local__' })])
    moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    expect(hostsOf(home)['late']).toBe('__local__')
    expect(hostsOf(home)['own-local']).toBe('machine-a')
  })
})

describe('promoteCopy between machines', () => {
  const OLD_HOME = '/srv/a/home'
  function copyWithChecks(standby: string, home: string = OLD_HOME): void {
    const copy = path.join(standby, 'copy')
    fs.mkdirSync(copy, { recursive: true })
    fs.writeFileSync(path.join(copy, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, standby: { dir: '/old/target' } }))
    writeJobs(copy, [
      job('own-local', { run: `${home}/scripts/watch.sh`, cwd: home, host: '__local__' }, { description: `reads ${home}/notes/x.md` }),
      job('on-b', { run: '/srv/b/tools/watch.sh', cwd: '/srv/b', host: 'machine-b' }),
      job('on-h', { run: `${home}/odd.sh`, host: 'machine-h' }),
    ])
  }
  const input = (standby: string, extra: Record<string, unknown> = {}) => ({
    switchId: 's1', standbyDir: path.join(root, standby, 'standby'), home: path.join(root, standby, 'home'), previousHome: OLD_HOME,
    reverseStandbyDir: '/old/standby', ...extra,
  })

  it('moves the hosts, keeps the paths of a check that runs on another machine, and rewrites the rest of the file', async () => {
    copyWithChecks(path.join(root, 'b', 'standby'))
    const home = path.join(root, 'b', 'home')
    const r = await promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' }))
    expect(r.checkHosts).toEqual({ toOldMachine: 1, toOwnDaemon: 1, alreadyDone: false })
    const jobs = readJobs(home)
    // On A's row now: its script is A's file at A's path, in the home A keeps byte for byte.
    expect(jobs[0]!.check).toEqual({ run: `${OLD_HOME}/scripts/watch.sh`, cwd: OLD_HOME, host: 'machine-a' })
    // B's own now: nothing to move (its paths were B's).
    expect(jobs[1]!.check).toEqual({ run: '/srv/b/tools/watch.sh', cwd: '/srv/b', host: '__local__' })
    // Another host's check keeps its path, whatever it looks like.
    expect(jobs[2]!.check).toEqual({ run: `${OLD_HOME}/odd.sh`, host: 'machine-h' })
    // What the leader itself reads is still moved to the new home.
    expect((jobs[0] as unknown as { description: string }).description).toBe(`reads ${home}/notes/x.md`)
    // The trial's scan: the kept paths are not leftovers.
    const left = leftoverPaths(home, moveRoots({ previousHome: OLD_HOME, home }), homePathRules())
    expect(left.problems).toEqual([])
    // A promotion run again changes nothing.
    const again = await promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' }))
    expect(again.checkHosts?.alreadyDone).toBe(true)
    expect(hostsOf(home)).toEqual({ 'own-local': 'machine-a', 'on-b': '__local__', 'on-h': 'machine-h' })
  })

  it('a kill between the swap and the rewrite: the rerun rewrites the rest and keeps the swap', async () => {
    copyWithChecks(path.join(root, 'b', 'standby'))
    const home = path.join(root, 'b', 'home')
    const crash = { afterCheckHosts: () => { throw new Error('killed') } }
    await expect(promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b', ...crash }))).rejects.toThrow('killed')
    // The swap is in, the paths are not rewritten yet.
    expect(hostsOf(home)['own-local']).toBe('machine-a')
    expect(readJobs(home)[2]!.check!.run).toBe(`${OLD_HOME}/odd.sh`)
    expect((readJobs(home)[0] as unknown as { description: string }).description).toBe(`reads ${OLD_HOME}/notes/x.md`)
    await promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' }))
    expect(hostsOf(home)).toEqual({ 'own-local': 'machine-a', 'on-b': '__local__', 'on-h': 'machine-h' })
    expect(readJobs(home)[0]!.check!.run).toBe(`${OLD_HOME}/scripts/watch.sh`)
  })

  it('without a link back (one machine, or the flag off) no host moves, and the checks of the local daemon are rewritten as before', async () => {
    copyWithChecks(path.join(root, 'c', 'standby'))
    const home = path.join(root, 'c', 'home')
    const r = await promoteCopy(input('c'))
    expect(r.checkHosts).toBeUndefined()
    expect(fs.existsSync(checkHostsFile(home, 's1'))).toBe(false)
    expect(hostsOf(home)).toEqual({ 'own-local': '__local__', 'on-b': 'machine-b', 'on-h': 'machine-h' })
    const jobs = readJobs(home)
    expect(jobs[0]!.check).toEqual({ run: `${home}/scripts/watch.sh`, cwd: home, host: '__local__' })
    // A host's check is left alone here too: its path is that host's own.
    expect(jobs[2]!.check).toEqual({ run: `${OLD_HOME}/odd.sh`, host: 'machine-h' })
  })
})

describe('the trial\'s scan of a home with old paths in checks', () => {
  it('a check on this machine that kept an old path is a leftover; the same path in a check on another host is not', () => {
    const home = path.join(root, 'home')
    writeJobs(home, [
      job('local', { run: '/srv/a/home/x.sh', host: '__local__' }),
      job('remote', { run: '/srv/a/home/y.sh', host: 'machine-a' }),
    ])
    const left = leftoverPaths(home, moveRoots({ previousHome: '/srv/a/home', home }), homePathRules())
    expect(left.problems).toHaveLength(1)
    expect(left.problems[0]).toMatch(/cron-jobs.json/)
    expect(left.problems[0]).toMatch(/x\.sh/)
    expect(left.problems[0]).not.toMatch(/y\.sh/)
  })
})
