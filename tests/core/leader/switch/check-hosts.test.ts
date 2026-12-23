/**
 * Where a trigger's check runs, after a switch between machines (src/core/leader/switch/check-hosts.ts):
 * a check the old leader ran on its own daemon runs on the old machine's host row now, a check that named
 * the new leader's own row runs on its own daemon, a check on any other host keeps it, the switch back is
 * the same rule with the machines swapped, a promotion resumed after a kill changes nothing more, and a
 * check that runs on another machine keeps that machine's paths (the path rewrite leaves it alone, the
 * trial's scan does not call them leftovers).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { checkHostsFile, checkHostsMarked, isLocalCheckHost, moveCheckHosts } from '../../../../src/core/leader/switch/check-hosts.js'
import { objectsKept, rewriteHomePaths, type PathRule } from '../../../../src/core/leader/switch/home-paths.js'
import Database from '../../../../src/lib/sqlite.js'
import { homePathRules } from '../../../../src/core/leader/switch/home-path-rules.js'
import { describePromotion, moveRoots, promoteCopy } from '../../../../src/core/leader/switch/promote.js'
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
    expect(r).toEqual({ toOldMachine: 3, toOwnDaemon: 1, cwdMissing: [], alreadyDone: false })
    expect(hostsOf(home)).toEqual({ 'own-local': 'machine-a', 'own-empty': 'machine-a', 'own-unset': 'machine-a', 'on-b': '__local__', 'on-h': 'machine-h' })
    // The rest of the file as it was: the job without a check, the version, the layout.
    const text = fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')
    expect(JSON.parse(text).version).toBe(2)
    expect(text.endsWith('}\n')).toBe(true)
    expect(readJobs(home).find((j) => j.id === 'no-check')).toEqual(job('no-check', null))
    expect(checkHostsMarked(home, 's1')).toBe(true)
  })

  it('a check that waits beside the file (the old leader died before its stop) moves with the rest', () => {
    const home = path.join(root, 'home')
    writeJobs(home, FLEET)
    const base = createHash('sha1').update(fs.readFileSync(path.join(home, 'cron-jobs.json'))).digest('hex')
    fs.writeFileSync(path.join(home, 'cron-jobs.steps.jsonl'), `${JSON.stringify({ v: 1, base, n: 1, at: 1, del: ['own-unset'], set: [job('waiting', { run: 'w.sh', host: '__local__' })] })}\n`)
    expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })).toMatchObject({ toOldMachine: 3, toOwnDaemon: 1 })
    expect(hostsOf(home)).toEqual({ 'own-local': 'machine-a', 'own-empty': 'machine-a', 'on-b': '__local__', 'on-h': 'machine-h', waiting: 'machine-a' })
    expect(fs.readFileSync(path.join(home, 'cron-jobs.steps.jsonl'), 'utf8')).toBe('')
  })

  it('the switch back is the same rule the other way, and each switch runs once', () => {
    const home = path.join(root, 'home')
    writeJobs(home, FLEET)
    moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })
    const after = hostsOf(home)
    // The same switch again (a promotion resumed after a kill): the swap is not its own inverse.
    expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, cwdMissing: [], alreadyDone: true })
    expect(hostsOf(home)).toEqual(after)
    // Back on A: B is the old leader now, and the checks that named A's row are A's own again.
    expect(moveCheckHosts(home, 's2', { oldMachine: 'machine-b', newMachine: 'machine-a' })).toEqual({ toOldMachine: 1, toOwnDaemon: 3, cwdMissing: [], alreadyDone: false })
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
    expect(moveCheckHosts(home, 's1', { newMachine: 'machine-b' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, cwdMissing: [], alreadyDone: false })
    expect(moveCheckHosts(home, 's2', { oldMachine: 'machine-b', newMachine: 'machine-b' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, cwdMissing: [], alreadyDone: false })
    expect(fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')).toBe(before)
    expect(fs.existsSync(checkHostsFile(home, 's1'))).toBe(false)
    expect(moveCheckHosts(path.join(root, 'none'), 's1', { oldMachine: 'machine-a' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, cwdMissing: [], alreadyDone: false })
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
      expect(r).toMatchObject({ toOldMachine: 3, toOwnDaemon: 1, cwdMissing: [], alreadyDone: false })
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

describe('moveCheckHosts: a check that works in the data home follows the leader', () => {
  const OLD = '/srv/a/home'
  const fleet = () => [
    job('home-run', { run: `sh ${OLD}/triggers/x.sh`, host: '__local__' }),
    job('home-cwd', { run: 'make', cwd: `${OLD}/work`, host: '' }),
    job('home-itself', { run: 'ls', cwd: OLD }),
    job('home-in-text', { run: `cd '${OLD}' && ./check.sh --flag`, host: '__local__' }),
    job('sibling-name', { run: `sh ${OLD}-other/x.sh`, host: '__local__' }),
    job('account', { run: 'sh /home/u/tasks/t1/check.sh', cwd: '/home/u/tasks/t1', host: '__local__' }),
    job('elsewhere', { run: 'sh /opt/tools/check.sh', host: '__local__' }),
    job('home-on-b', { run: `sh ${OLD}/y.sh`, host: 'machine-b' }),
  ]

  it('a check whose script or folder is in the old data home stays local; every other local check moves to the old machine', () => {
    const home = path.join(root, 'home')
    writeJobs(home, fleet())
    const r = moveCheckHosts(home, 's1', { oldMachine: 'machine-a', newMachine: 'machine-b', homeFrom: OLD })
    expect(r).toEqual({ toOldMachine: 3, toOwnDaemon: 1, cwdMissing: [], alreadyDone: false })
    expect(hostsOf(home)).toEqual({
      'home-run': '__local__', 'home-cwd': '', 'home-itself': undefined, 'home-in-text': '__local__',
      'sibling-name': 'machine-a', account: 'machine-a', elsewhere: 'machine-a', 'home-on-b': '__local__',
    })
  })

  it('without the old home\'s path every local check moves (a switch that does not know it keeps the earlier rule)', () => {
    const home = path.join(root, 'home')
    writeJobs(home, fleet())
    expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a' })).toMatchObject({ toOldMachine: 7 })
  })

  it('the kept checks are in the record: a rerun after a kill leaves them local too', () => {
    const home = path.join(root, 'home')
    writeJobs(home, fleet())
    expect(() => moveCheckHosts(home, 's1', { oldMachine: 'machine-a', homeFrom: OLD }, { afterRecord: () => { throw new Error('killed') } })).toThrow('killed')
    const r = moveCheckHosts(home, 's1', { oldMachine: 'machine-a', homeFrom: OLD })
    expect(r.toOldMachine).toBe(3)
    expect(hostsOf(home)['home-run']).toBe('__local__')
  })
})

describe('moveCheckHosts: a check that runs a script from the data home with its folder on the old machine only', () => {
  const OLD = '/srv/a/home'
  it('is listed when its folder does not exist here, and nothing else is (the check is neither moved nor changed)', () => {
    const home = path.join(root, 'home')
    const here = path.join(root, 'workplace', 'repo')
    fs.mkdirSync(here, { recursive: true })
    const jobs = [
      job('gone-cwd', { run: `sh ${OLD}/triggers/x.sh`, cwd: '/Users/a/workplace/repo', host: '__local__' }),
      job('task-dir', { run: `sh ${OLD}/triggers/x.sh`, cwd: '/Users/a/.local/state/open-walnut/tasks/t1', host: '' }),
      job('exists-here', { run: `sh ${OLD}/triggers/x.sh`, cwd: here, host: '__local__' }),
      job('cwd-in-home', { run: 'make', cwd: `${OLD}/work`, host: '__local__' }),
      job('no-cwd', { run: `sh ${OLD}/triggers/x.sh`, host: '__local__' }),
      job('moved-to-old', { run: 'sh /opt/y.sh', cwd: '/Users/a/elsewhere', host: '__local__' }),
      job('on-host', { run: `sh ${OLD}/z.sh`, cwd: '/Users/a/repo2', host: 'machine-h' }),
    ]
    writeJobs(home, jobs)
    const before = fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')
    const r = moveCheckHosts(home, 's1', { oldMachine: 'machine-a', homeFrom: OLD })
    expect(r.cwdMissing).toEqual([{ id: 'gone-cwd', cwd: '/Users/a/workplace/repo' }, { id: 'task-dir', cwd: '/Users/a/.local/state/open-walnut/tasks/t1' }])
    // Not changed: only the moved check's host differs from what the copy held.
    const after = readJobs(home)
    expect(after.find((j) => j.id === 'gone-cwd')!.check).toEqual({ run: `sh ${OLD}/triggers/x.sh`, cwd: '/Users/a/workplace/repo', host: '__local__' })
    expect(after.find((j) => j.id === 'moved-to-old')!.check!.host).toBe('machine-a')
    expect(before).not.toBe('')
  })

  it('a rerun after a kill reports the same list, and the record keeps it', () => {
    const home = path.join(root, 'home')
    writeJobs(home, [job('gone-cwd', { run: `sh ${OLD}/x.sh`, cwd: '/Users/a/repo', host: '__local__' })])
    expect(() => moveCheckHosts(home, 's1', { oldMachine: 'machine-a', homeFrom: OLD }, { afterRecord: () => { throw new Error('killed') } })).toThrow('killed')
    expect(JSON.parse(fs.readFileSync(checkHostsFile(home, 's1'), 'utf8')).cwdMissing).toEqual([{ id: 'gone-cwd', cwd: '/Users/a/repo' }])
    expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a', homeFrom: OLD }).cwdMissing).toEqual([{ id: 'gone-cwd', cwd: '/Users/a/repo' }])
  })

  it('a promotion resumed after a kill still lists them in the switch log', async () => {
    const standby = path.join(root, 'b', 'standby')
    const copy = path.join(standby, 'copy')
    fs.mkdirSync(copy, { recursive: true })
    fs.writeFileSync(path.join(copy, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, standby: { dir: '/old/target' } }))
    writeJobs(copy, [job('gone-cwd', { run: `sh ${OLD}/triggers/x.sh`, cwd: '/Users/a/workplace/repo', host: '__local__' })])
    const input = { switchId: 's1', standbyDir: standby, home: path.join(root, 'b', 'home'), previousHome: OLD, reverseStandbyDir: '/old/standby', reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' }
    await promoteCopy(input)
    // The first run's step finished; the run is repeated (a kill after it, before the switch moved on).
    const again = await promoteCopy(input)
    expect(again.checkHosts?.alreadyDone).toBe(true)
    expect(describePromotion(again)).toMatch(/gone-cwd \(\/Users\/a\/workplace\/repo\)/)
  })

  it('promoteCopy hands the list to the switch log', async () => {
    const standby = path.join(root, 'b', 'standby')
    const copy = path.join(standby, 'copy')
    fs.mkdirSync(copy, { recursive: true })
    fs.writeFileSync(path.join(copy, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, standby: { dir: '/old/target' } }))
    writeJobs(copy, [job('gone-cwd', { run: `sh ${OLD}/triggers/x.sh`, cwd: '/Users/a/workplace/repo', host: '__local__' })])
    const r = await promoteCopy({ switchId: 's1', standbyDir: standby, home: path.join(root, 'b', 'home'), previousHome: OLD, reverseStandbyDir: '/old/standby', reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' })
    expect(r.checkHosts?.cwdMissing).toEqual([{ id: 'gone-cwd', cwd: '/Users/a/workplace/repo' }])
    expect(describePromotion(r)).toMatch(/gone-cwd \(\/Users\/a\/workplace\/repo\)/)
  })
})

describe('moveCheckHosts: a store it cannot read', () => {
  it('names the file when the jobs file is cut short, or is not an object, and changes nothing', () => {
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    for (const text of ['{ "version": 2, "jobs": [', 'null', '[]', '"x"']) {
      fs.writeFileSync(path.join(home, 'cron-jobs.json'), text)
      expect(() => moveCheckHosts(home, 's1', { oldMachine: 'machine-a' })).toThrow(/cron-jobs\.json/)
      expect(fs.readFileSync(path.join(home, 'cron-jobs.json'), 'utf8')).toBe(text)
      expect(fs.existsSync(checkHostsFile(home, 's1'))).toBe(false)
    }
  })

  it('a store with no jobs list has nothing to move', () => {
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'cron-jobs.json'), '{"version":2}')
    expect(moveCheckHosts(home, 's1', { oldMachine: 'machine-a' })).toEqual({ toOldMachine: 0, toOwnDaemon: 0, cwdMissing: [], alreadyDone: false })
  })
})

describe('one rule for a check that runs here', () => {
  it('isLocalCheckHost is the one reading of an unset, empty or __local__ host, and the rewrite rule uses it', () => {
    expect([undefined, '', '__local__', 7].map(isLocalCheckHost)).toEqual([true, true, true, true])
    expect(['machine-a', 'box'].map(isLocalCheckHost)).toEqual([false, false])
    const rule = homePathRules().find((r) => r.id === 'cron-home-places')!
    for (const host of [undefined, '', '__local__', 'machine-a', 'box']) {
      expect(rule.exceptObjects!.test({ host })).toBe(!isLocalCheckHost(host))
    }
  })
})

describe('objects a rule keeps whole (PathRule.exceptObjects)', () => {
  const rule = (file: string): PathRule => ({ id: 't', stores: [], file, rule: 'rewrite', why: 'test', exceptObjects: { at: 'a', test: () => true } })

  it('is attached to a file only when a rule with such objects covers it', () => {
    const rules = [rule('cron-jobs.json'), { id: 'o', stores: [], file: 'other/**', rule: 'rewrite', why: 'x' } as PathRule]
    const kept = objectsKept(rules)!
    expect(kept('cron-jobs.json')).toBeTypeOf('function')
    expect(kept('other/x.json')).toBeUndefined()
    expect(kept('notes/a.json')).toBeUndefined()
    expect(objectsKept([rules[1]!])).toBeUndefined()
  })

  it('is a load-time error on a YAML file, where the rewrite cannot honour it', () => {
    for (const file of ['config.yaml', 'x/*.yml', ['cron-jobs.json', 'config.yaml']]) {
      expect(() => objectsKept([rule(file as string)])).toThrow(/exceptObjects.*(JSON|yaml|yml)/i)
    }
    expect(() => objectsKept([rule('cron-jobs.json'), rule('queue/*.jsonl')])).not.toThrow()
    expect(() => objectsKept(homePathRules())).not.toThrow()
  })

  it('the rewrite refuses such a rule table before it changes a file', () => {
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(path.join(home, 'config.yaml'), 'a: /srv/a/home/x\n')
    expect(() => rewriteHomePaths(home, [rule('config.yaml')], { roots: moveRoots({ previousHome: '/srv/a/home', home }), reverseStandbyDir: '/s' })).toThrow(/exceptObjects/)
    expect(fs.readFileSync(path.join(home, 'config.yaml'), 'utf8')).toBe('a: /srv/a/home/x\n')
  })
})

describe('describePromotion (the switch log line)', () => {
  it('counts the checks beside the sessions, naming the row they went to', () => {
    const line = describePromotion({
      ledgerRows: 2, rewritten: [{ file: 'a', rules: [], values: 3 }], alreadyDone: false, oldRow: 'a-by-net',
      sessionHosts: { toOldMachine: 2, toOwnDaemon: 1, homeMoved: 0, homeEnded: 0, alreadyDone: false },
      checkHosts: { toOldMachine: 3, toOwnDaemon: 1, cwdMissing: [], alreadyDone: false },
    })
    expect(line).toMatch(/2 session\(s\) of the old leader's own Walnut server now on host a-by-net, 1 of this machine's now on its own Walnut server/)
    expect(line).toMatch(/3 check\(s\) of the old leader's own Walnut server now on host a-by-net, 1 of this machine's now on its own Walnut server/)
    expect(describePromotion({ ledgerRows: 0, rewritten: [], alreadyDone: false })).not.toMatch(/check\(s\)/)
  })

  it('names the checks whose folder is on the old machine only', () => {
    const line = describePromotion({
      ledgerRows: 0, rewritten: [], alreadyDone: false, oldRow: 'machine-a',
      checkHosts: { toOldMachine: 0, toOwnDaemon: 0, cwdMissing: [{ id: 'job-1', cwd: '/Users/a/repo' }, { id: 'job-2', cwd: '/Users/a/other' }], alreadyDone: false },
    })
    expect(line).toMatch(/2 check\(s\) run a script from the data home but their folder is on the old machine, not here: job-1 \(\/Users\/a\/repo\), job-2 \(\/Users\/a\/other\)/)
  })
})

describe('promoteCopy between machines', () => {
  const OLD_HOME = '/srv/a/home'
  function copyWithChecks(standby: string, home: string = OLD_HOME): void {
    const copy = path.join(standby, 'copy')
    fs.mkdirSync(copy, { recursive: true })
    fs.writeFileSync(path.join(copy, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, standby: { dir: '/old/target' } }))
    writeJobs(copy, [
      job('own-local', { run: '/home/a/tasks/t1/watch.sh', cwd: '/home/a/tasks/t1', host: '__local__' }, { description: `reads ${home}/notes/x.md` }),
      job('on-b', { run: '/srv/b/tools/watch.sh', cwd: '/srv/b', host: 'machine-b' }),
      job('on-h', { run: `${home}/odd.sh`, host: 'machine-h' }),
      job('in-home', { run: `sh ${home}/triggers/x.sh`, cwd: `${home}/triggers`, host: '__local__' }),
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
    expect(r.checkHosts).toEqual({ toOldMachine: 1, toOwnDaemon: 1, cwdMissing: [], alreadyDone: false })
    const jobs = readJobs(home)
    // On A's row now: its script is A's file at A's path.
    expect(jobs[0]!.check).toEqual({ run: '/home/a/tasks/t1/watch.sh', cwd: '/home/a/tasks/t1', host: 'machine-a' })
    // A check that works in A's data home follows the leader: local, and its paths are the new home's.
    expect(jobs[3]!.check).toEqual({ run: `sh ${home}/triggers/x.sh`, cwd: `${home}/triggers`, host: '__local__' })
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
    expect(hostsOf(home)).toEqual({ 'own-local': 'machine-a', 'on-b': '__local__', 'on-h': 'machine-h', 'in-home': '__local__' })
  })

  it('a kill between the swap and the rewrite: the rerun rewrites the rest and keeps the swap', async () => {
    copyWithChecks(path.join(root, 'b', 'standby'))
    const home = path.join(root, 'b', 'home')
    const crash = { afterCheckHosts: () => { throw new Error('killed') } }
    await expect(promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b', ...crash }))).rejects.toThrow('killed')
    // The swap is in, the paths are not rewritten yet.
    expect(hostsOf(home)['own-local']).toBe('machine-a')
    expect(readJobs(home)[3]!.check!.run).toBe(`sh ${OLD_HOME}/triggers/x.sh`)
    expect((readJobs(home)[0] as unknown as { description: string }).description).toBe(`reads ${OLD_HOME}/notes/x.md`)
    await promoteCopy(input('b', { reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b' }))
    expect(hostsOf(home)).toEqual({ 'own-local': 'machine-a', 'on-b': '__local__', 'on-h': 'machine-h', 'in-home': '__local__' })
    expect(readJobs(home)[3]!.check!.run).toBe(`sh ${home}/triggers/x.sh`)
  })

  it('without a link back (one machine, or the flag off) no host moves, and the checks of the local daemon are rewritten as before', async () => {
    copyWithChecks(path.join(root, 'c', 'standby'))
    const home = path.join(root, 'c', 'home')
    const r = await promoteCopy(input('c'))
    expect(r.checkHosts).toBeUndefined()
    expect(fs.existsSync(checkHostsFile(home, 's1'))).toBe(false)
    expect(hostsOf(home)).toEqual({ 'own-local': '__local__', 'on-b': 'machine-b', 'on-h': 'machine-h', 'in-home': '__local__' })
    const jobs = readJobs(home)
    expect(jobs[3]!.check).toEqual({ run: `sh ${home}/triggers/x.sh`, cwd: `${home}/triggers`, host: '__local__' })
    // A host's check is left alone here too: its path is that host's own.
    expect(jobs[2]!.check).toEqual({ run: `${OLD_HOME}/odd.sh`, host: 'machine-h' })
  })
})

describe('promoteCopy between machines: the data home and the old machine\'s row', () => {
  const OLD_HOME = '/srv/a/home'
  function copyOf(standby: string, jobs: unknown[], cfg: Record<string, unknown> = {}): void {
    const copy = path.join(standby, 'copy')
    fs.mkdirSync(copy, { recursive: true })
    fs.writeFileSync(path.join(copy, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, standby: { dir: '/old/target' }, ...cfg }))
    writeJobs(copy, jobs)
    const db = new Database(path.join(copy, 'sessions.sqlite'))
    db.exec('CREATE TABLE sessions (claude_session_id TEXT PRIMARY KEY, host TEXT, payload TEXT)')
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run('s-own', null, null)
    db.close()
  }
  const run = (name: string, extra: Record<string, unknown>) => promoteCopy({
    switchId: 's1', standbyDir: path.join(root, name, 'standby'), home: path.join(root, name, 'home'), previousHome: OLD_HOME,
    reverseStandbyDir: '/old/standby', reverseStandbyHost: 'machine-a', ownHostKey: 'machine-b', ...extra,
  })

  it('a check that works in the old data home stays local and is rewritten to the new home; one elsewhere goes to the old machine', async () => {
    copyOf(path.join(root, 'b', 'standby'), [
      job('in-home', { run: `sh ${OLD_HOME}/triggers/x.sh`, cwd: `${OLD_HOME}/triggers`, host: '__local__' }),
      job('elsewhere', { run: 'sh /opt/tools/y.sh', host: '__local__' }),
    ])
    const home = path.join(root, 'b', 'home')
    const r = await run('b', {})
    expect(r.checkHosts).toMatchObject({ toOldMachine: 1 })
    const jobs = readJobs(home)
    expect(jobs[0]!.check).toEqual({ run: `sh ${home}/triggers/x.sh`, cwd: `${home}/triggers`, host: '__local__' })
    expect(jobs[1]!.check).toEqual({ run: 'sh /opt/tools/y.sh', host: 'machine-a' })
    expect(leftoverPaths(home, moveRoots({ previousHome: OLD_HOME, home }), homePathRules()).problems).toEqual([])
  })

  it('the old machine\'s row is the one machine-facts keeps for it (a row found by its network id under another name): checks, sessions and facts agree', async () => {
    copyOf(path.join(root, 'c', 'standby'), [job('elsewhere', { run: 'sh /opt/tools/y.sh', host: '__local__' })], {
      hosts: { 'a-by-net': { hostname: 'a.walnut-net.invalid', transport: 'net', endpoint: 'aaa', enabled: true } },
    })
    const home = path.join(root, 'c', 'home')
    const r = await run('c', { oldNetEndpoint: 'AAA' })
    expect(r.machineFacts?.oldHost).toBe('a-by-net')
    // The switch log names the row the checks and sessions went to, not the host key.
    expect(describePromotion(r)).toMatch(/1 session\(s\) of the old leader's own Walnut server now on host a-by-net/)
    expect(describePromotion(r)).toMatch(/1 check\(s\) of the old leader's own Walnut server now on host a-by-net/)
    expect(describePromotion(r)).not.toMatch(/host machine-a/)
    expect(hostsOf(home)).toEqual({ elsewhere: 'a-by-net' })
    const db = new Database(path.join(home, 'sessions.sqlite'), { readonly: true })
    try { expect(db.prepare('SELECT host FROM sessions').all()).toEqual([{ host: 'a-by-net' }]) } finally { db.close() }
  })

  it('without such a row the old machine\'s own key is the row, as before', async () => {
    copyOf(path.join(root, 'd', 'standby'), [job('elsewhere', { run: 'sh /opt/tools/y.sh', host: '__local__' })])
    const home = path.join(root, 'd', 'home')
    const r = await run('d', {})
    expect(r.machineFacts?.oldHost).toBe('machine-a')
    expect(hostsOf(home)).toEqual({ elsewhere: 'machine-a' })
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
