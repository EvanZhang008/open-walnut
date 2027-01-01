/**
 * Where the trigger checks of a task's pod run (src/core/pods/checks.ts): on the machine that does not
 * sleep, with the task's triggers folder and nothing else. The scripts run for real in temp homes.
 *
 * The class: whatever waits on a clock of its host must not sit on a pod, whose clock stops as it sleeps.
 * A check goes to the checks machine, a routine's clock stays with the leader (the last describe).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-pod-checks'))

const POD = 'pod-larch-1'
const CHECKS = 'checks-box'
let config: Record<string, unknown> = {}
vi.mock('../../../src/core/config-manager.js', async (orig) => ({ ...(await orig<object>()), getConfig: async () => config, isFallbackConfig: () => false }))
let jobs: unknown[] = []
vi.mock('../../../src/web/routes/cron.js', () => ({ getCronService: () => ({ listKept: async () => jobs, list: async () => jobs }) }))

import {
  DROP_CHECKS, FOLDER_MAX_KB, freshPodCheck, PACK_CHECKS, placePodCheck, podMayCheckOn, refreshPodChecks, setPodChecksIoForTest, UNPACK_CHECKS,
} from '../../../src/core/pods/checks.js'
import { assertCheckHostAllowed } from '../../../src/core/routines/check-host-policy.js'
import { offPods } from '../../../src/core/routines/check-stalls.js'
import { liveWatchReads } from '../../../src/core/watch-guard/live-reads.js'
import { watchSources } from '../../../src/core/watch-guard/sources.js'
import { defaultPlacementDeps } from '../../../src/core/routines/clock-placement.js'
import { hostKindsNow, withHostAway } from '../../../src/core/routines/host-away.js'

let root = ''
const home = (host: string) => path.join(root, host)
const dirOn = (host: string) => path.join(home(host), 'tasks', 't-1')
const sh = (host: string, script: string, args: string[]) => {
  const r = spawnSync('sh', ['-c', script, 'sh', ...args], { env: { ...process.env, HOME: home(host) }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr || `exit ${r.status}`)
  return r.stdout
}
const relayed: string[] = []
/** Every host has the task's directory at the same path; here that path is mapped onto each host's own home. */
const VIRTUAL = '/home/walnut/tasks/t-1'
const real = (host: string, p: string) => (p.startsWith(VIRTUAL) ? dirOn(host) + p.slice(VIRTUAL.length) : p)

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pod-checks-'))
  for (const h of [POD, CHECKS]) fs.mkdirSync(dirOn(h), { recursive: true })
  config = {
    hosts: { [POD]: { pod: { backend: 'c1', task: 't-1' } }, [CHECKS]: { pod: { backend: 'checks', controller: true } }, 'box-two': {} },
    pods: { checks_host: CHECKS },
  }
  jobs = []
  relayed.length = 0
  setPodChecksIoForTest({
    run: async (host, script, args) => sh(host, script, args.map((a) => real(host, a))),
    relay: async (from, fromPath, to, toPath) => { relayed.push(to); fs.copyFileSync(real(from, fromPath), real(to, toPath)) },
    ensureDir: async () => VIRTUAL,
  })
})
afterEach(() => { setPodChecksIoForTest(null); fs.rmSync(root, { recursive: true, force: true }) })

const write = (host: string, rel: string, text: string) => {
  const file = path.join(dirOn(host), rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const read = (host: string, rel: string) => fs.readFileSync(path.join(dirOn(host), rel), 'utf8')

describe('a check written in a pod', () => {
  it('runs on the checks machine, which gets the triggers folder and nothing else of the task', async () => {
    write(POD, 'triggers/beds/check.sh', 'echo v1')
    write(POD, 'notes.md', 'not for the checks machine')
    expect(await placePodCheck(POD)).toEqual({ host: CHECKS, cwd: VIRTUAL, pod: POD })
    expect(read(CHECKS, 'triggers/beds/check.sh')).toBe('echo v1')
    expect(fs.readdirSync(dirOn(CHECKS)).sort()).toEqual(['.walnut-checks.sum', 'triggers'])
    expect(fs.readdirSync(home(POD))).toEqual(['tasks'])
  })

  it('stays in the pod with no checks machine, or when the folder cannot go, and says why', async () => {
    config = { ...config, pods: {} }
    expect(await placePodCheck(POD)).toEqual({ pod: POD, why: expect.stringContaining('checks_host') })
    // One of the user's own machines, named by mistake, is none either.
    config = { ...config, pods: { checks_host: 'box-two' } }
    expect(await placePodCheck(POD)).toEqual({ pod: POD, why: expect.stringContaining('checks_host') })
    config = { ...config, pods: { checks_host: CHECKS } }
    write(POD, 'triggers/big.bin', 'x'.repeat((FOLDER_MAX_KB + 200) * 1024))
    expect(await placePodCheck(POD)).toEqual({ pod: POD, why: expect.stringContaining('over the') })
    expect(relayed).toEqual([])
  })

  it('is no matter of a machine that is no task\'s pod', async () => {
    expect(await placePodCheck('box-two')).toBeNull()
    expect(await placePodCheck(CHECKS)).toBeNull()
  })

  it('has its changed script there after the turn, sent only when it changed, and only for a task with a check there', async () => {
    write(POD, 'triggers/beds/check.sh', 'echo v1')
    await refreshPodChecks(POD)
    expect(relayed).toEqual([])
    jobs = [{ enabled: true, check: { run: 'x', host: CHECKS }, checkActsFor: 't-1' }]
    await refreshPodChecks(POD)
    await refreshPodChecks(POD)
    expect(relayed).toHaveLength(1)
    write(POD, 'triggers/beds/check.sh', 'echo v2')
    await refreshPodChecks(POD)
    expect(relayed).toHaveLength(2)
    expect(read(CHECKS, 'triggers/beds/check.sh')).toBe('echo v2')
  })

  it('has it again when the folder there was swept away, and after someone else changed the command', async () => {
    write(POD, 'triggers/beds/check.sh', 'echo v1')
    jobs = [{ enabled: true, check: { run: 'bash /home/walnut/tasks/t-1/triggers/beds/check.sh', host: CHECKS }, checkActsFor: 't-lead' }]
    await refreshPodChecks(POD)
    fs.rmSync(dirOn(CHECKS), { recursive: true }); fs.mkdirSync(dirOn(CHECKS))
    await refreshPodChecks(POD)
    expect(read(CHECKS, 'triggers/beds/check.sh')).toBe('echo v1')
  })

  it('stays in the pod when the link goes under the copy, and leaves nothing half there', async () => {
    write(POD, 'triggers/beds/check.sh', 'echo v1')
    setPodChecksIoForTest({
      run: async (host, script, args) => sh(host, script, args.map((a) => real(host, a))),
      relay: async () => { throw new Error('the link dropped') }, ensureDir: async () => VIRTUAL,
    })
    expect(await placePodCheck(POD)).toEqual({ pod: POD, why: expect.stringContaining('link dropped') })
    expect(fs.readdirSync(dirOn(CHECKS))).toEqual([])
    expect(fs.readdirSync(home(POD))).toEqual(['tasks'])
  })

  it('keeps what the script wrote on the checks machine', async () => {
    write(POD, 'triggers/beds/check.sh', 'echo v1')
    await placePodCheck(POD)
    write(CHECKS, 'triggers/beds/seen.txt', '7')
    await placePodCheck(POD)
    expect(read(CHECKS, 'triggers/beds/seen.txt')).toBe('7')
  })

  it('is refused when changed and its script cannot follow', async () => {
    write(POD, 'triggers/big.bin', 'x'.repeat((FOLDER_MAX_KB + 200) * 1024))
    await expect(freshPodCheck(CHECKS, `host:${POD}`)).rejects.toThrow('could not be copied')
    await expect(freshPodCheck(CHECKS, 'host:box-two')).resolves.toBeUndefined()
  })
})

describe('the scripts', () => {
  it('a folder with the same content packs to the same sum, whenever it was written', () => {
    write(POD, 'triggers/a/check.sh', 'echo')
    const pack = (have: string) => sh(POD, PACK_CHECKS, [dirOn(POD), have, '5120'])
    const first = /sum=(\w+)\nfile=(.*)/.exec(pack(''))!
    fs.utimesSync(path.join(dirOn(POD), 'triggers/a/check.sh'), 1, 1)
    expect(pack(first[1])).toBe('same=1\n')
    sh(POD, DROP_CHECKS, [first[2]])
    expect(fs.readdirSync(home(POD))).toEqual(['tasks'])
  })

  it('the drop removes only an archive of its own', () => {
    write(POD, 'keep/t.tar', 'x')
    sh(POD, DROP_CHECKS, [path.join(dirOn(POD), 'keep/t.tar')])
    expect(read(POD, 'keep/t.tar')).toBe('x')
  })

  it('no folder is no error', () => {
    expect(sh(POD, PACK_CHECKS, [dirOn(POD), '', '5120'])).toBe('none=1\n')
    expect(UNPACK_CHECKS).toContain('rm -f -- "$2"')
  })
})

describe('who may put a check on the checks machine', () => {
  it('a session on a task\'s pod, and no session of another host', async () => {
    expect(await podMayCheckOn(CHECKS, POD)).toBe(true)
    await expect(assertCheckHostAllowed(CHECKS, `host:${POD}`)).resolves.toBeUndefined()
    await expect(assertCheckHostAllowed(CHECKS, 'host:box-two')).rejects.toThrow('own host')
    await expect(assertCheckHostAllowed('box-two', `host:${POD}`)).rejects.toThrow('own host')
    await expect(assertCheckHostAllowed('__local__', `host:${POD}`)).rejects.toThrow()
  })
})

describe('nothing that waits on its host\'s clock sits on a pod', () => {
  it('no pod holds a routine\'s clock', async () => {
    expect([...(await defaultPlacementDeps().hosts())!]).toEqual(['box-two'])
  })

  it('a check on a pod is never told as a stall: that notice would wake the pod after each sleep', async () => {
    jobs = [POD, CHECKS, 'box-two', 'pod-gone-1'].map((host) => ({ id: host, enabled: true, check: { run: 'x', host } }))
    expect((await offPods(jobs as never)).map((j) => j.id)).toEqual([CHECKS, 'box-two'])
  })

  // 2026-12-31: the watch guard judged stalls by itself, and its notice woke a sleeping pod.
  it('the watch guard does not tell one either', async () => {
    const stalled = [POD, CHECKS, 'box-two', 'pod-gone-1'].map((host) => ({
      id: host, name: host, enabled: true, createdAtMs: 1, schedule: { kind: 'every', everyMs: 60_000 }, check: { run: 'x', host }, state: { lastCheck: { atMs: Date.now() - 3_600_000 } },
    }))
    const reads = { ...liveWatchReads(), jobs: async () => stalled as never, tasks: async () => [], mainTaskId: async () => undefined, linkUp: () => true }
    const faults = await watchSources(reads)['trigger-stalled'].faults(Date.now())
    expect(faults!.map((f) => f.host)).toEqual([CHECKS, 'box-two'])
  })

  it('every judge of a stall leaves the pods out', () => {
    const root = path.resolve(import.meta.dirname, '../../../src')
    const judges = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && /\bcheckStallOf\(/.test(fs.readFileSync(path.join(root, f), 'utf8')))
    expect(judges.length).toBeGreaterThan(1)
    expect(judges.filter((f) => !/\boffPods\(await /.test(fs.readFileSync(path.join(root, f), 'utf8')))).toEqual([])
  })

  it('a check left on a pod that sleeps shows as not checking, and one on a pod that is up does not', async () => {
    const job = { id: 'j', enabled: true, createdAtMs: 1, check: { run: 'x', host: POD }, state: { lastCheck: { atMs: 5 } } }
    expect(await withHostAway([job])).toEqual([job])
    config = { ...config, hosts: { ...(config.hosts as object), [POD]: { pod: { backend: 'c1', task: 't-1' }, enabled: false } } }
    expect(await withHostAway([job])).toEqual([{ ...job, away: { sinceMs: 5, asleep: true } }])
    expect(await withHostAway([{ ...job, enabled: false }])).toEqual([{ ...job, enabled: false }])
    const kinds = await hostKindsNow()
    expect(await kinds(POD)).toBe('asleep')
    expect(await kinds('pod-00000000-0000-5000-8000-000000000000')).toBe('asleep')
    expect(await kinds(CHECKS)).toBe('stays-on')
  })
})
