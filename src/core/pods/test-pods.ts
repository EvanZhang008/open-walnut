/**
 * Pods that run tests, not a task (docs/reference/kubernetes-pods.md, "Test pods"): a program that has a
 * queue of test runs asks for one, runs one thing in it over Walnut's own link to hosts, and gives it back.
 * They are the same pods as a task's: the same controller, caps, sleep and wake. What differs is here: a
 * record of its own in place of a task's, and one borrower at a time.
 *
 * Asking never waits: `ready`, `starting` (it is this borrower's; ask again with the same name), or `none`
 * with why, so the asker can run the test elsewhere at once. A pod given back stays awake for the next
 * one and sleeps after the backend's idle minutes, with its checkouts and packages on its disk.
 *
 * `pods.test_pods: N` keeps N of them by fixed names (pod-test-1 ...) for a build host that picks one
 * itself: opened once, asleep when idle, woken with pod_wake. Lent ones take any other.
 *
 * Nothing on one is anybody's, so it is never repaired: one that crashed, failed or lost its disk is deleted
 * and opened again, and one asleep where an hour costs more than elsewhere is opened again there. One whose
 * machine the cloud took back comes up on another by itself; until then it is not `ready`. At this month's
 * line for tests (spend.ts) none opens, wakes or is lent; a test that runs is never cut off.
 */
import path from 'node:path'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import { log } from '../../logging/index.js'
import { awakeBetween } from '../../lib/sleep-ledger.js'
import { AWAKE_STATES, type PodsStatus, type PodView } from '../../pods/protocol.js'
import type { PodBackendConfig } from './types.js'
import { DEFAULT_IDLE_SLEEP_MIN, podBackend, podBackends, podsOn } from './config.js'
import { ControllerAwayError, podsClient } from './client.js'
import { connectPod, podRowThere, removePodHost, setPodRowOn, unlistPodInPlugins, whatRunsIn } from './host.js'
import { patience } from './patience.js'
import { backendWithRoom, bringUp, LINE_DEADLINE_MS, OPEN_DEADLINE_MS, testRate, wakeUp } from './manager.js'
import { loadMonths, monthReached, monthTogether } from './spend.js'
import { TEST_POD_PREFIX } from './test-pod-name.js'
import { clause } from '../../utils/format.js'

/** Nothing ran in a lent pod this long: its borrower is gone (a build host that restarted), and it is free again. */
const LENT_QUIET_MS = 30 * 60_000
const OPEN_SECONDS = 150
const WAKE_SECONDS = 110
/** Wakes that failed, or passes that read it as failed, in a row before one is given up for a new one: an image that did not come once is no broken pod. */
const WAKE_TRIES = 2
/** This many on their way at most while more are replaced: where none can open now, the others keep their disks. */
const REPLACE_AT_ONCE = 8
const TAKEN_BACK = 'Its machine was taken back; it comes up on another.'

export interface TestPod {
  name: string
  backend: string
  state: 'opening' | 'ready' | 'asleep' | 'waking' | 'failed'
  /** When `state` last changed (ISO). */
  at: string
  message?: string
  /** Who has it, in the borrower's own words; absent: free. */
  lent?: { to: string; at: string }
  month_usd?: number
  /** The Walnut build it was first seen on, and since when (ms epoch): testPodBuildSince. */
  build?: { id: string; since: number }
}
export type TestPodAnswer =
  | { state: 'ready'; pod: string; repos: string }
  | { state: 'starting'; pod: string; seconds: number; message?: string }
  | { state: 'none'; why: string }

const now = () => new Date().toISOString()
let line: Promise<unknown> = Promise.resolve()
const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = line.then(work, work); line = next.catch(() => {}); return next }
const driving = new Set<string>()
/** When each was last seen with something running in it, or was lent or given back (this process's memory). */
const quiet = new Map<string, number>()
const failedWakes = new Map<string, number>()

async function file(): Promise<string> {
  const { WALNUT_HOME } = await import('../../constants.js')
  return path.join(WALNUT_HOME, 'local', 'pods', 'test-pods.json')
}
async function read(): Promise<TestPod[]> {
  try { return (JSON.parse(await fs.readFile(await file(), 'utf8')) as { pods?: TestPod[] }).pods ?? [] } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}
/** One change of the list at a time; `change` returns false to leave it. */
let writing: Promise<unknown> = Promise.resolve()
function edit<T>(change: (pods: TestPod[]) => T): Promise<T> {
  const next = writing.then(async () => {
    const pods = await read()
    const before = JSON.stringify(pods)
    const out = change(pods)
    if (JSON.stringify(pods) !== before) {
      const { writeJsonFile } = await import('../../utils/fs.js')
      await writeJsonFile(await file(), { version: 1, pods })
    }
    return out
  })
  writing = next.catch(() => {})
  return next
}
const set = (name: string, p: Partial<TestPod>) => edit((pods) => {
  const it = pods.find((x) => x.name === name)
  if (it) Object.assign(it, p, p.state && p.state !== it.state ? { at: now() } : {})
  return !!it
})

/**
 * Since when test pod `name` runs `build` (ms epoch): the clock of its one update a day
 * (daemon-net-update.ts). Kept with its record, for a pod's server starts anew at every wake. A build not
 * seen on it before counts from now, however it got there. Null: no test pod of this list, whatever its name.
 */
export async function testPodBuildSince(name: string, build: string, at: number): Promise<number | null> {
  return edit((pods) => {
    const p = pods.find((x) => x.name === name)
    if (!p) return null
    if (p.build?.id !== build || p.build.since > at) p.build = { id: build, since: at }
    return p.build.since
  })
}

/** This month over every cluster, those taken out of the settings too, and why no test pod opens or wakes in it. */
async function monthNow(): Promise<{ usd: number; stopped: string | null }> {
  await loadMonths()
  const config = await (await import('./kept-backends.js')).podsConfig()
  const month = monthTogether(config.pods, podBackends(config).map((b) => b.id))
  return { usd: month.tests_usd, stopped: monthReached(month, true) }
}

/** The list as the page and the op show it, and what test pods cost together this month, those deleted since too. `stopped`: why none opens or wakes until next month. */
export async function testPods(): Promise<{ pods: TestPod[]; in_use: number; month_usd: number; stopped?: string }> {
  const pods = await read()
  const { usd, stopped } = await monthNow()
  const listed = Math.round(pods.reduce((n, p) => n + (p.month_usd ?? 0), 0) * 100) / 100
  return { pods, in_use: pods.filter((p) => p.lent).length, month_usd: Math.max(usd, listed), ...(stopped ? { stopped } : {}) }
}

const answerOf = (p: TestPod): TestPodAnswer => p.state === 'ready'
  ? { state: 'ready', pod: p.name, repos: '~/repos' }
  : { state: 'starting', pod: p.name, seconds: Math.max(5, (p.state === 'opening' ? OPEN_SECONDS : WAKE_SECONDS) - Math.round((Date.now() - Date.parse(p.at)) / 1000)), ...(p.message ? { message: p.message } : {}) }

/** One pod for `to` alone. The same `to` asks again about the same pod. */
export function getTestPod(to: string): Promise<TestPodAnswer> {
  return serial(async () => {
    const { getConfig } = await import('../config-manager.js')
    const config = await getConfig()
    if (!await podsOn(config)) return { state: 'none', why: 'pods are off, or no cluster is set up' }
    const pods = await read()
    const mine = pods.find((p) => p.lent?.to === to && p.state !== 'failed')
    if (mine) return answerOf(mine)
    const { stopped } = await monthNow()
    if (stopped) return { state: 'none', why: stopped }
    const open = (p: TestPod) => !p.lent && podBackend(config, p.backend)?.open !== false && !!podBackend(config, p.backend)
    // An awake one that still answers, then one asleep, then a new one.
    for (const p of pods.filter((x) => open(x) && x.state === 'ready')) {
      if (!await connectPod(p.name, 5_000)) continue
      return answerOf(await lend(p, to))
    }
    const { why } = await backendWithRoom(undefined, undefined, true)
    if (why) return { state: 'none', why }
    const asleep = pods.find((x) => open(x) && x.state === 'asleep')
    if (asleep) {
      const p = await lend({ ...asleep, state: 'waking' }, to)
      void drive(p.name)
      return answerOf(p)
    }
    const { backend } = await backendWithRoom(undefined, undefined, true)
    if (!backend) return { state: 'none', why: 'no backend opens pods' }
    const p: TestPod = { name: `${TEST_POD_PREFIX}${crypto.randomBytes(4).toString('hex')}`, backend: backend.id, state: 'opening', at: now(), lent: { to, at: now() } }
    await edit((list) => { list.push(p) })
    void drive(p.name)
    return answerOf(p)
  })
}
async function lend(p: TestPod, to: string): Promise<TestPod> {
  const lent = { to, at: now() }
  await set(p.name, { state: p.state, lent, message: undefined })
  quiet.set(p.name, Date.now())
  return { ...p, lent, at: p.state === 'waking' ? now() : p.at }
}

/** Free for the next one. False: `to` has none (given back before, or taken back). */
export async function returnTestPod(to: string): Promise<boolean> {
  return edit((pods) => {
    const p = pods.find((x) => x.lent?.to === to)
    if (!p) return false
    delete p.lent
    quiet.set(p.name, Date.now())
    return true
  })
}

/** Open or wake it, as its record says, once however often asked. */
export async function drive(name: string): Promise<void> {
  if (driving.has(name)) return
  driving.add(name)
  try {
    const p = (await read()).find((x) => x.name === name)
    if (!p || (p.state !== 'opening' && p.state !== 'waking')) return
    const b = podBackend(await (await import('./kept-backends.js')).podsConfig(), p.backend)
    if (!b) throw new Error(`The ${p.backend} pods are no longer set up`)
    const by = { say: (w: { message: string }) => set(name, { message: w.message }), wanted: async () => (await read()).some((x) => x.name === name),
      // Never its snapshot: wakeUp ends with 'copy', and it is replaced.
      goBackTo: async () => 'copy' as const }
    if (p.state === 'opening') {
      if (!await bringUp(b, name, name.slice('pod-'.length), patience(LINE_DEADLINE_MS, Date.parse(p.at)), by)) return
      void unlistPodInPlugins(name).catch(() => false)
    } else {
      const up = await wakeUp(b, name, patience(OPEN_DEADLINE_MS), by)
      if (up === 'lost' || up === 'copy') await dropTestPod(b, name, name.slice('pod-'.length))
      if (up !== 'up' && up !== 'full') { await forget(name); return }
      // No place: whoever asked runs its test elsewhere, and this one stays asleep.
      if (up === 'full') { await set(name, { state: 'asleep', lent: undefined, message: undefined }); return }
    }
    await set(name, { state: 'ready', message: undefined })
    failedWakes.delete(name)
    quiet.set(name, Date.now())
    log.session.info('pods: a test pod is ready', { pod: name })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.session.warn('pods: a test pod did not start', { pod: name, error: message })
    const p = (await read()).find((x) => x.name === name)
    if (p?.state === 'waking') { if (!(err instanceof ControllerAwayError)) failedWakes.set(name, (failedWakes.get(name) ?? 0) + 1); await set(name, { state: 'asleep', lent: undefined, message: undefined }); return }
    if (!p) return
    await set(name, { state: 'failed', message: message.slice(0, 300) })
    // One of the pool is opened again by the next pass.
    const b = podBackend(await (await import('./kept-backends.js')).podsConfig(), p.backend)
    if (b) await dropTestPod(b, name, name.slice('pod-'.length)).then(() => forget(name)).catch((e: unknown) => log.session.warn('pods: a test pod that failed could not be dropped', { pod: name, error: String(e) }))
  } finally { driving.delete(name) }
}

/** Deleted from the cluster with its disk: a test pod holds checkouts and packages, nothing of anybody's. */
export async function dropTestPod(b: PodBackendConfig, name: string, id: string): Promise<void> {
  if (!name.startsWith(TEST_POD_PREFIX) || id !== name.slice('pod-'.length) || !(await read()).some((p) => p.name === name)) throw new Error(`${name} is no test pod`)
  const { closeTestPod } = await import('./closing.js')
  await closeTestPod(b, name)
}
async function forget(name: string): Promise<void> {
  await removePodHost(name).catch(() => {})
  await edit((pods) => { const i = pods.findIndex((p) => p.name === name); if (i >= 0) pods.splice(i, 1) })
  quiet.delete(name)
  failedWakes.delete(name)
}
/** Deleted there and here: whoever wants it gets a new one. `seen`: as its record was judged; one lent or woken since stays. */
async function replace(b: PodBackendConfig, seen: TestPod, why: string): Promise<void> {
  const { name } = seen
  // `failed` first: nobody is given it while it goes, and a delete that fails is taken up by the next pass.
  const mine = await edit((pods) => {
    const p = pods.find((x) => x.name === name)
    if (!p || p.state !== seen.state || p.lent?.to !== seen.lent?.to) return false
    Object.assign(p, { state: 'failed', at: now(), message: `It is replaced: ${clause(why)}.` })
    return true
  })
  if (!mine) return
  await dropTestPod(b, name, name.slice('pod-'.length)).then(() => forget(name)).then(
    () => log.session.info('pods: a test pod was deleted, to be opened again', { pod: name, why }),
    (err: unknown) => log.session.warn('pods: a test pod could not be deleted; the next pass tries again', { pod: name, why, error: String(err) }))
}

/** A cluster that is gone for good (kept-backends.ts): what was in it is no longer listed. */
export async function forgetTestPodsOf(backend: string): Promise<void> {
  for (const p of await read()) if (p.backend === backend) await forget(p.name)
}

/** The names of the pool `pods.test_pods` asks for. */
export function poolNames(n: unknown): string[] {
  const count = typeof n === 'number' && Number.isInteger(n) && n > 0 ? Math.min(n, 100) : 0
  return Array.from({ length: count }, (_, i) => `${TEST_POD_PREFIX}${i + 1}`)
}
/** Wake one of the pool (pod_wake), or say how it stands. */
export async function wakeTestPod(name: string): Promise<{ state: string; message?: string }> {
  const p = (await read()).find((x) => x.name === name)
  if (!p) throw Object.assign(new Error(`No pod ${name}`), { statusCode: 404 })
  if (p.state === 'asleep') {
    const { stopped } = await monthNow()
    if (stopped) return { state: 'asleep', message: `It stays asleep: ${stopped}.` }
    // Being replaced since it was read: that goes on.
    const woken = await edit((pods) => { const it = pods.find((x) => x.name === name && x.state === 'asleep'); if (it) Object.assign(it, { state: 'waking', at: now(), message: 'Waking its pod.' }); return !!it })
    if (!woken) return { state: 'opening', message: 'It is being replaced by a new one.' }
    void drive(name)
    return { state: 'waking', message: 'Waking its pod.' }
  }
  return { state: p.state, ...(p.message ? { message: p.message } : {}) }
}

/** Why one is of no use any more, asked once a pass: for a test pod no snapshot or copy is brought back. */
function brokenBy(v: PodView): string | undefined {
  if (v.state === 'failed') failedWakes.set(v.name, (failedWakes.get(v.name) ?? 0) + 1)
  return v.lost ? 'its disk is gone' : v.state === 'crashed' ? v.message ?? 'it crashed' : (failedWakes.get(v.name) ?? 0) >= WAKE_TRIES ? v.message ?? 'it did not wake' : undefined
}
/** A new test pod would open in another cluster now, where an hour of it costs less. */
async function costsLessElsewhere(b: PodBackendConfig, status: PodsStatus): Promise<boolean> {
  const { backend } = await backendWithRoom(undefined, undefined, true)
  if (!backend || backend.id === b.id) return false
  const { polledStatus } = await import('./status.js')
  return testRate(await polledStatus(backend).catch((err: Error) => err)) < testRate(status)
}

/** Once a minute with the cluster's own list: the pool is filled, idle ones sleep, a borrower that is gone gives its pod back. */
export async function sweepTestPods(b: PodBackendConfig, status: PodsStatus, readAt: number): Promise<void> {
  const { getConfig } = await import('../config-manager.js')
  const config = await getConfig()
  const { openingBackends } = await import('./config.js')
  if (openingBackends(config)[0]?.id === b.id && await podsOn(config)) {
    const have = new Set((await read()).map((p) => p.name))
    const missing = poolNames(config.pods?.test_pods).filter((n) => !have.has(n))
    const to = missing.length ? (await backendWithRoom(undefined, undefined, true)).backend : undefined
    if (to) {
      await edit((pods) => { for (const name of missing) pods.push({ name, backend: to.id, state: 'opening', at: now() }) })
      log.session.info('pods: test pods of the pool opened', { pods: missing, backend: to.id })
      for (const name of missing) void drive(name)
    }
  }
  const mine = (await read()).filter((p) => p.backend === b.id)
  const cheaper = mine.some((p) => p.state === 'asleep' && !p.lent) && await costsLessElsewhere(b, status)
  let going = (await read()).filter((p) => p.state === 'opening').length
  for (const p of mine) {
    // Changed since the cluster was read: the next pass's.
    if (driving.has(p.name) || Date.parse(p.at) > readAt) continue
    // Its cluster was taken out of the settings: one nobody has is of no use there, and the pool gets its own elsewhere.
    if (b.removed && (!p.lent || p.state === 'opening')) { await replace(b, p, 'its cluster was taken out of the settings'); continue }
    const view = status.pods.find((v) => v.name === p.name)
    if (view?.monthUsd !== undefined && view.monthUsd !== p.month_usd) await set(p.name, { month_usd: view.monthUsd })
    if (p.state === 'opening' || p.state === 'waking') { void drive(p.name); continue }
    if (!view) { await forget(p.name); continue }
    const broken = p.state === 'failed' ? 'its delete did not end' : brokenBy(view)
    if (broken) { if (going++ < REPLACE_AT_ONCE) await replace(b, p, broken); continue }
    // Up again on another machine, or up though its record says asleep (a wake that ended too late): followed until it is linked.
    if (view.state === 'opening' || view.state === 'waking' || (view.state === 'awake' && p.state === 'asleep')) {
      if (p.state === 'ready') log.session.info('pods: the machine of a test pod was taken back', { pod: p.name, inUse: !!p.lent })
      await set(p.name, { state: 'waking', message: p.state === 'ready' ? TAKEN_BACK : undefined })
      void drive(p.name)
      continue
    }
    if (cheaper && p.state === 'asleep' && !p.lent && view.state === 'asleep' && going++ < REPLACE_AT_ONCE) { await replace(b, p, 'an hour costs less in another cluster'); continue }
    if (!AWAKE_STATES.has(view.state)) {
      if (p.state === 'ready') { await setPodRowOn(p.name, false); await set(p.name, { state: 'asleep', lent: undefined }) }
      continue
    }
    if (p.state !== 'ready' || !await podRowThere(p.name)) continue
    const runs = await whatRunsIn(p.name)
    const since = quiet.get(p.name)
    if (!since || !runs || runs.length) { quiet.set(p.name, Date.now()); continue }
    const idle = awakeBetween(since, Date.now())
    if (p.lent) {
      if (idle < LENT_QUIET_MS) continue
      log.session.info('pods: a test pod is taken back: nothing ran in it', { pod: p.name, to: p.lent.to })
      await set(p.name, { lent: undefined })
    } else if (idle >= (b.idle_sleep_minutes ?? DEFAULT_IDLE_SLEEP_MIN) * 60_000) {
      await serial(async () => {
        // Lent in the meantime: it stays.
        if ((await read()).find((x) => x.name === p.name)?.lent) return
        await setPodRowOn(p.name, false)
        await podsClient(b).sleep(p.name).catch(async (err: unknown) => { await setPodRowOn(p.name, true); throw err })
        await set(p.name, { state: 'asleep', message: undefined })
        log.session.info('pods: a test pod sleeps', { pod: p.name })
      }).catch((err: unknown) => log.session.warn('pods: a test pod could not be put to sleep', { pod: p.name, error: String(err) }))
    }
  }
}
