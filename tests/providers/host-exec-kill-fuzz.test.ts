/**
 * Random work on a process manager that is killed at a random moment, read back by the next one.
 *
 * Each seed makes one plan (the same plan every time): a few host_exec runs that end in different
 * ways (by themselves, at their deadline, by host_exec_stop; with pipes or detached) and detached
 * plugin scripts, started on a real process manager process (tests/helpers/host-exec-core-proc.ts)
 * that is then killed (SIGKILL). The moment is the plan's too: a point inside the process
 * manager's own writes (HOST_EXEC_PROC_DIE_AT: in the middle of a meta.json or result.json write,
 * of a registry entry's, before a run's folder is in place, before or after a run's end line or
 * right after its start line), or between two of the plan's steps, whatever is in flight then.
 * At one point (end-line-answered) a run's end line is held back and the run is read once more
 * before the kill: what the first one answers of a run whose end line is not in the audit.
 * Some plans also break one write the first process manager does not die of (the write of one
 * script's pid fails, or never comes back): it lives on, and must leave no wrapper waiting.
 * No moment is a sleep. A second process manager on the same state dir is then asked for all of it.
 *
 * What every seed holds:
 *   1. A run the first one answered as ended reads the same from the second, field for field.
 *   2. A run it never answered as ended reads as its end line says when that line is on disk, and
 *      never `daemonEnded` then. With no end line: a run with pipes reads `daemonEnded` (only the
 *      process manager that died knew how it ended); a detached one is read to its real end.
 *   3. A detached script asked again of the second one is the same run: its code, its whole
 *      stdout, run once, never EEXIST; asked once more, the same answer. A script the first one
 *      had not told to go ran nowhere: the second starts it, once. The one exception is a script
 *      whose pid was on disk when the first one was killed before telling it to go: it never ran,
 *      and the second answers that it never started (255), the same when asked again.
 *   4. At the moment of the kill, the meta.json of every run folder in place is whole (it parses
 *      and names its run), and so is every result.json.
 *   5. Nothing the killed one left gets in the next one's way: every ask above is answered, and
 *      the temp folders beside the runs are gone once the second one looked.
 *   6. A host_exec_stop the first one answered `killed` is in the audit at the kill (its
 *      `stopping` line), and the second reads the run `killed`.
 *   7. No wrapper is left waiting: one whose script was not told to go is gone once its process
 *      manager is (or, its process manager alive, once the script's ask was answered as not
 *      started), having run nothing; at the end of the seed every wrapper either process manager
 *      started is gone.
 *
 * A failure names its seed and plan. HOST_EXEC_FUZZ_SEEDS=7,31 runs those seeds again;
 * HOST_EXEC_FUZZ_COUNT=200 runs seeds 1 to 200 (the default is the first DEFAULT_COUNT). A seed is
 * always the same plan and the same point; of two writes in flight at once, which comes to the
 * point first is the machine's. HOST_EXEC_FUZZ_LOG=<file> gets one line per seed: how the first
 * process manager went, and which of the two windows this test once found open the seed landed in
 * (a script killed before its pid was on disk; a stop asked and not answered at the kill).
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins and sleep, each ending by
 * itself within 8 s; the only signals are a helper process's SIGKILL of itself and this file's of
 * the helper processes it started.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { startCoreProc, wrapperRuns, wrappersIn, type CoreProc } from '../helpers/host-exec-core-proc-client.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-kill-fuzz-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const PATH = guardedPath([], '/usr/bin:/bin')
const TASK = 'kill-fuzz-task-1'
fs.mkdirSync(home, { recursive: true })
const procs: ChildProcess[] = []

afterAll(() => {
  for (const p of procs) { try { p.kill('SIGKILL') } catch { /* gone */ } }
  if (root.includes('walnut-host-exec-kill-fuzz-')) fs.rmSync(root, { recursive: true, force: true })
})

const DEFAULT_COUNT = 24
const SEEDS: number[] = process.env.HOST_EXEC_FUZZ_SEEDS
  ? process.env.HOST_EXEC_FUZZ_SEEDS.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0)
  : Array.from({ length: Math.max(1, Number(process.env.HOST_EXEC_FUZZ_COUNT) || DEFAULT_COUNT) }, (_, i) => i + 1)

/** mulberry32: the same numbers for the same seed, on every runtime. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** How a run of the plan ends, when nothing kills its process manager first. */
const KINDS = ['exits', 'deadline', 'stopped', 'detached', 'detached-stopped', 'script'] as const
type Kind = typeof KINDS[number]
/** The points inside the process manager's own writes (tests/helpers/host-exec-core-proc.ts). */
const POINTS = ['meta-write', 'result-write', 'start', 'registry-write', 'start-line-after', 'end-line-before', 'end-line-answered', 'end-line-after', 'stop-line-before'] as const
/** A point drawn after those (planOf): the script's pid is on disk, and its wrapper is not told to go yet. */
const PID_WRITTEN = 'pid-written'
type Point = typeof POINTS[number] | typeof PID_WRITTEN
/** A write the first process manager does not die of: the write of one script's pid fails, or never comes back. */
const FAULTS = ['pid-write-fails', 'pid-write-hangs'] as const

interface Op { kind: Kind; id: string; code: number; lines: number; settle: boolean }
interface Plan { seed: number; ops: Op[]; kill: { point: Point; nth: number } | { afterStep: number }; fault?: { kind: typeof FAULTS[number]; id: string } }

/** How many times a plan's work comes to a point at least: a point is picked only where the plan reaches it. */
function reach(point: Point, kinds: Kind[]): number {
  const of = (...ks: Kind[]) => kinds.filter((k) => ks.includes(k)).length
  const scripts = of('script')
  const runs = kinds.length - scripts
  if (point === 'meta-write') return 3 * scripts // its first, with the wrapper's pid, with the child's start time
  if (point === 'result-write' || point === 'start' || point === PID_WRITTEN) return scripts
  if (point === 'registry-write') return scripts + of('detached', 'detached-stopped')
  if (point === 'stop-line-before') return of('detached-stopped')
  return runs // a start line and an end line per run
}

function planOf(seed: number): Plan {
  const r = rng(seed)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const kinds: Kind[] = Array.from({ length: 3 + Math.floor(r() * 3) }, () => pick(KINDS))
  // Every plan has a script and a run: most points are in one or the other.
  if (!kinds.includes('script')) kinds[Math.floor(r() * kinds.length)] = 'script'
  if (kinds.every((k) => k === 'script')) kinds[0] = pick(KINDS.filter((k) => k !== 'script'))
  const ops = kinds.map((kind, i): Op => ({
    kind, id: `${kind === 'script' ? 'hs' : 'hx'}-fz-${seed}-${i}`, code: 1 + Math.floor(r() * 6), lines: 2 + Math.floor(r() * 4), settle: r() < 0.5,
  }))
  const point = pick(POINTS.filter((p) => reach(p, kinds) > 0))
  const kill: Plan['kill'] = r() < 0.75 ? { point, nth: 1 + Math.floor(r() * Math.min(3, reach(point, kinds))) } : { afterStep: Math.floor(r() * ops.length) }
  // Drawn after everything a plan had before these two were added, so an older seed keeps its runs
  // and, but for the few whose moment becomes pid-written, its moment.
  const scripts = ops.filter((o) => o.kind === 'script')
  const more = r()
  if (more < 0.12) return { seed, ops, kill, fault: { kind: pick(FAULTS), id: pick(scripts).id } }
  if (more < 0.2) return { seed, ops, kill: { point: PID_WRITTEN, nth: 1 + Math.floor(r() * Math.min(3, scripts.length)) } }
  return { seed, ops, kill }
}
const told = (p: Plan): string =>
  `seed ${p.seed} (HOST_EXEC_FUZZ_SEEDS=${p.seed} runs it again): ${p.ops.map((o) => `${o.id} ${o.kind}${o.settle ? ', waited for' : ''}`).join('; ')}; killed ${'point' in p.kill ? `at ${p.kill.point}:${p.kill.nth}` : `after step ${p.kill.afterStep}`}${p.fault ? `; the write of the pid of ${p.fault.id} ${p.fault.kind === 'pid-write-fails' ? 'fails' : 'never comes back'}` : ''}`

const printed = (o: Op) => Array.from({ length: o.lines }, (_, i) => `l-${i}`)
const loop = (o: Op) => `i=0; while [ $i -lt ${o.lines} ]; do echo l-$i; i=$((i+1)); sleep 0.1; done; exit ${o.code}`
/** The request a run of the plan is started with. */
function runReq(o: Op): Record<string, unknown> {
  const base = { jobId: o.id, taskId: TASK, background: true }
  if (o.kind === 'exits') return { ...base, command: `echo out; exit ${o.code}` }
  if (o.kind === 'deadline') return { ...base, command: 'echo started; sleep 8', timeoutMs: 300 }
  if (o.kind === 'stopped') return { ...base, command: 'echo started; sleep 8' }
  if (o.kind === 'detached') return { ...base, command: loop(o), detach: true, endGroup: true }
  return { ...base, command: 'echo started; sleep 8', detach: true, endGroup: true }
}
const scriptReq = (o: Op, counter: string) => ({ scriptId: o.id, detach: true, args: [], timeoutMs: 30_000, script: `echo run >> '${counter}'; ${loop(o)}` })

/** What a script's ask is answered when its wrapper was never told to go (host-script-detached.ts release). */
const NOT_STARTED = /^walnut: the script was not started: /
/** What the next process manager answers for a script whose pid was on disk and whose wrapper was never told to go. */
const NEVER_STARTED = /walnut: the login shell never started the script$/

type View = Record<string, unknown> & { running: boolean }
type Result = { code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
type Line = Record<string, unknown>
const GONE = /the process manager process is gone/
/** An ask of a process manager that may be killed meanwhile: undefined when it was. */
async function asked<T>(ask: Promise<T>): Promise<T | undefined> {
  try { return await ask } catch (err) { if (GONE.test((err as Error).message)) return undefined; throw err }
}

async function processManager(stateDir: string, spawnLog: string, dieAt?: string, fault?: Plan['fault']): Promise<CoreProc> {
  const d = await startCoreProc({ stateDir, taskDirRoot, home, env: { ...process.env, PATH, HOST_EXEC_PROC_DIE_AT: dieAt ?? '', HOST_EXEC_PROC_FAULT: fault ? `${fault.kind}:${fault.id}` : '', HOST_EXEC_PROC_SPAWN_LOG: spawnLog } })
  procs.push(d.proc)
  return d
}

/** What a seed's line in HOST_EXEC_FUZZ_LOG says beside its plan: how the first process manager went, and the windows it landed in. */
interface Told { went: string; landed: string[] }

async function oneSeed(seed: number, out: Told): Promise<void> {
  const plan = planOf(seed)
  const why = told(plan)
  const stateDir = path.join(root, `s${seed}`)
  const scripts = path.join(stateDir, 'host-script')
  const counter = (o: Op) => path.join(root, `s${seed}-${o.id}.runs`)
  const started = new Map<Op, { acknowledged: boolean; stopAsked?: boolean; stopAnswered?: boolean; stopAcknowledged?: boolean; ended?: View; result?: Result; answer?: Promise<Result | undefined>; refused?: Error; unstarted?: { wrapperRan: boolean; scriptRan: boolean } }>()
  // The wrappers each process manager starts, written down by it as it starts them.
  const spawnedByA = path.join(root, `s${seed}.a.spawned`)
  const spawnedByB = path.join(root, `s${seed}.b.spawned`)
  const wrapperOf = (id: string) => wrappersIn(spawnedByA).find((w) => w.exitFile.endsWith(`${path.sep}${id}${path.sep}exit`))

  // The first process manager: the plan's steps, until it is killed.
  const a = await processManager(stateDir, spawnedByA, 'point' in plan.kill ? `${plan.kill.point}:${plan.kill.nth}` : undefined, plan.fault)
  const gone = () => a.proc.exitCode !== null || a.proc.signalCode !== null
  const endedOnA = async (o: Op): Promise<void> => {
    const v = await asked(a.ask<View>('read', { jobId: o.id, taskId: TASK, wait: 20_000 }))
    if (v && !v.running) started.get(o)!.ended = v
  }
  // end-line-answered: the run whose end line is held back is read once more, with no wait, and the
  // first one is killed on that answer. An end it answered there is one the second must read the same.
  let heldRead: Promise<void> = Promise.resolve()
  void a.held.then((jobId) => {
    heldRead = (async () => {
      const o = plan.ops.find((x) => x.id === jobId)
      const v = await asked(a.ask<View>('read', { jobId, taskId: TASK }))
      if (o && v && !v.running) started.get(o)!.ended = v
      if (!gone()) { out.went = 'was killed at its point, once it had answered a read of the run whose end line it held'; await a.kill() }
    })()
  })
  for (const [step, o] of plan.ops.entries()) {
    if (gone()) break
    const s: NonNullable<ReturnType<typeof started.get>> = { acknowledged: false }
    started.set(o, s)
    if (o.kind === 'script') {
      s.answer = asked(a.ask<Result>('script', scriptReq(o, counter(o)))).then((r) => {
        if (r) { s.acknowledged = true; s.result = r }
        // Answered as not started, its process manager alive: what its wrapper and its script are doing at that moment.
        const w = wrapperOf(o.id)
        if (r && NOT_STARTED.test(r.stderr)) s.unstarted = { wrapperRan: w ? wrapperRuns(w) : false, scriptRan: fs.existsSync(counter(o)) }
        return r
      }, (err: Error) => { s.refused = err; return undefined })
      if (o.settle) await s.answer
    } else {
      s.acknowledged = (await asked(a.ask('run', runReq(o)))) !== undefined
      // The stop's own answer says whether it took (`killed`): a run that had ended by then is not stopped.
      if (s.acknowledged && (o.kind === 'stopped' || o.kind === 'detached-stopped')) {
        s.stopAsked = true
        const stopped = await asked(a.ask<View>('kill', { jobId: o.id, taskId: TASK }))
        s.stopAnswered = stopped !== undefined
        s.stopAcknowledged = stopped?.killed === true
      }
      if (s.acknowledged && o.settle) await endedOnA(o)
    }
    if ('afterStep' in plan.kill && plan.kill.afterStep === step && !gone()) { out.went = `was killed after step ${step}`; await a.kill() }
  }
  // A point not reached yet has its chance while what is in flight comes to its end; then, still there, it is killed idle.
  if (!gone()) {
    await Promise.race([a.exited, Promise.all([...started].map(([o, s]) => (o.kind === 'script' ? s.answer : s.acknowledged && !s.ended ? endedOnA(o) : undefined)))])
    if (!gone()) { out.went = 'was killed idle (its point never came)'; await a.kill() }
  }
  await a.exited
  await heldRead
  // What the first one left in the audit: the second one appends to it from here on.
  const atKill: Line[] = (() => {
    try { return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) } catch { return [] }
  })()
  const endLineOf = (id: string): Line | undefined => atKill.find((l) => l.jobId === id && l.event === 'end')
  const stopLineOf = (id: string): Line | undefined => atKill.find((l) => l.jobId === id && l.event === 'stopping' && l.why === 'asked')

  // 4. At the moment of the kill: every run folder in place has a whole meta.json, and a whole result.json when it has one.
  const pidUnwritten = new Set<string>()
  const pidWritten = new Set<string>()
  const folders = fs.existsSync(scripts) ? fs.readdirSync(scripts).filter((n) => /^hs-[A-Za-z0-9_-]+$/.test(n)) : []
  for (const id of folders) {
    const read = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(scripts, id, name), 'utf8'))
    expect(() => read('meta.json'), `${why}\nthe meta.json of ${id} is not whole`).not.toThrow()
    // One of the three it is written as: as the run's folder is made, with the wrapper's pid, with the child's start time too.
    const meta = read('meta.json') as Record<string, unknown>
    expect(meta, `${why}\nthe meta.json of ${id}`).toMatchObject({ scriptId: id, startedAt: expect.any(Number), timeoutMs: expect.any(Number), daemonPid: a.pid })
    if ('lstart' in meta) expect(meta.pid, `${why}\nthe meta.json of ${id} has a start time and no pid`).toEqual(expect.any(Number))
    const ended = fs.existsSync(path.join(scripts, id, 'result.json'))
    if (ended) expect(() => read('result.json'), `${why}\nthe result.json of ${id} is not whole`).not.toThrow()
    else if (meta.pid === undefined) pidUnwritten.add(id)
    else pidWritten.add(id)
  }

  // 7. A script whose pid was not on disk at the kill was not told to go: its wrapper, if it was
  // started at all, ends by itself, and nothing of the script ran.
  for (const [o] of started) {
    if (!pidUnwritten.has(o.id)) continue
    out.landed.push(`${o.id}: killed before its pid was on disk`)
    const w = wrapperOf(o.id)
    if (w) await vi.waitFor(() => expect(wrapperRuns(w), `${why}\nthe wrapper of ${o.id} (pid ${w.pid}) still runs: it was not told to go, and its process manager is gone`).toBe(false), { timeout: 20_000, interval: 20 })
    expect(fs.existsSync(counter(o)), `${why}\n${o.id} ran, though its pid was not on disk when its process manager was killed`).toBe(false)
  }
  // 7. A script answered as not started while its process manager lived: its wrapper was gone by then, and nothing of it ran.
  for (const [o, s] of started) {
    if (plan.fault?.id === o.id && s.result) expect(s.result, `${why}\n${o.id}: the write of its pid ${plan.fault.kind === 'pid-write-fails' ? 'failed' : 'never came back'}, and it was answered as if it ran`).toMatchObject({ code: null, stdout: '', stderr: expect.stringMatching(NOT_STARTED) })
    if (s.unstarted) expect(s.unstarted, `${why}\n${o.id} was answered as not started`).toEqual({ wrapperRan: false, scriptRan: false })
  }

  // The second process manager, on what the first left.
  const b = await processManager(stateDir, spawnedByB)
  const endedOnB = (id: string): Promise<View> => vi.waitFor(async () => {
    const v = await b.ask<View>('read', { jobId: id, taskId: TASK, wait: 2_000 })
    expect(v.running, `${why}\n${id} still reads running on the second process manager: ${JSON.stringify(v)}`).toBe(false)
    return v
  }, { timeout: 40_000, interval: 100 })

  for (const [o, s] of started) {
    if (o.kind === 'script') {
      expect(s.refused, `${why}\n${o.id} was refused by the first process manager`).toBeUndefined()
      // 3. The same run, whole and run once; never EEXIST.
      const again = await b.ask<Result>('script', scriptReq(o, counter(o))).catch((err: Error) => err)
      expect(again, `${why}\n${o.id} asked again of the second process manager`).not.toBeInstanceOf(Error)
      const result = again as Result
      const ran = fs.existsSync(counter(o)) ? fs.readFileSync(counter(o), 'utf8') : ''
      if (ran === '') {
        // It ran nowhere: only a script whose pid was on disk when the first one was killed before telling it to go.
        expect(pidWritten.has(o.id), `${why}\n${o.id} never ran, and the second process manager answered ${JSON.stringify(result)}`).toBe(true)
        expect(result, `${why}\n${o.id}, its pid on disk and never told to go`).toMatchObject({ code: 255, stdout: '', timedOut: false, stderr: expect.stringMatching(NEVER_STARTED) })
        out.landed.push(`${o.id}: killed once its pid was on disk and before it was told to go`)
      } else {
        expect({ code: result.code, stdout: result.stdout.trim().split('\n'), timedOut: result.timedOut }, `${why}\n${o.id} asked again: ${JSON.stringify(result)}`).toEqual({ code: o.code, stdout: printed(o), timedOut: false })
        expect(ran, `${why}\n${o.id} ran`).toBe('run\n')
      }
      // What the first one answered of it, unless that was that it had not started it.
      if (s.result && !NOT_STARTED.test(s.result.stderr)) expect(result, `${why}\n${o.id}: the first process manager's answer`).toEqual(s.result)
      expect(await b.ask('script', scriptReq(o, counter(o))), `${why}\n${o.id} asked once more`).toEqual(result)
      continue
    }
    const detached = o.kind === 'detached' || o.kind === 'detached-stopped'
    if (s.stopAsked && !s.stopAnswered) out.landed.push(`${o.id}: a host_exec_stop asked and not answered at the kill`)
    // 6. A stop the first one answered `killed` of a detached run was on disk before that answer.
    if (detached && s.stopAcknowledged) expect(stopLineOf(o.id), `${why}\n${o.id}: its host_exec_stop was answered killed, and no \`stopping\` line of it is in the audit at the kill`).toBeDefined()
    if (s.ended) {
      if (s.stopAcknowledged) expect(s.ended, `${why}\n${o.id}: its host_exec_stop was answered killed`).toMatchObject({ killed: true })
      // 1. Answered as ended by the first: the same from the second, field for field.
      expect(await b.ask('read', { jobId: o.id, taskId: TASK }), `${why}\n${o.id}: the second process manager's answer against the first's`).toEqual(s.ended)
      continue
    }
    const line = endLineOf(o.id)
    if (!s.acknowledged && !line) {
      // Its start was never answered: it may not be on record, or never have been started. Whatever is said of it, it is not an end nobody saw.
      const v = await b.ask<View>('read', { jobId: o.id, taskId: TASK }).catch(() => null)
      if (v && !v.running && !detached) expect(v, `${why}\n${o.id}, never answered as started`).toMatchObject({ daemonEnded: true })
      continue
    }
    // 2. Never answered as ended by the first.
    if (line) {
      const v = await endedOnB(o.id)
      expect(v.daemonEnded, `${why}\n${o.id} has its end line and reads as ended with its process manager: ${JSON.stringify(v)}`).toBeUndefined()
      expect({ exitCode: v.exitCode, timedOut: v.timedOut, killed: v.killed }, `${why}\n${o.id} against its end line ${JSON.stringify(line)}`).toEqual({ exitCode: line.exitCode ?? null, timedOut: line.timedOut ?? false, killed: line.killed ?? false })
      if (s.stopAcknowledged) expect(v, `${why}\n${o.id}: its host_exec_stop was answered killed`).toMatchObject({ killed: true })
    } else if (!detached) {
      expect(await b.ask('read', { jobId: o.id, taskId: TASK }), `${why}\n${o.id}, with pipes and no end line`).toMatchObject({ running: false, daemonEnded: true })
    } else {
      // Detached, and nothing of its end in the audit: it went on without the first, and the second reads its real end.
      const v = await endedOnB(o.id)
      expect(v.daemonEnded, `${why}\n${o.id} ran detached and reads as ended with its process manager: ${JSON.stringify(v)}`).toBeUndefined()
      if (o.kind === 'detached') expect(v, `${why}\n${o.id}`).toMatchObject({ exitCode: o.code, timedOut: false, killed: false })
      // 6. A stop the first one answered: the next one knows why the run was signalled by its `stopping` line.
      else if (s.stopAcknowledged) expect(v, `${why}\n${o.id}, stopped by host_exec_stop before the kill`).toMatchObject({ killed: true })
    }
  }

  // 5. The temp folders the killed one left beside the runs are gone once the second one looked.
  await vi.waitFor(() => {
    const left = fs.existsSync(scripts) ? fs.readdirSync(scripts).filter((n) => n.endsWith('.t')) : []
    expect(left, `${why}\ntemp folders left in ${scripts}`).toEqual([])
  }, { timeout: 20_000, interval: 50 })
  // 7. Every wrapper either process manager started is gone: every run came to its end, and none waits to be told.
  await vi.waitFor(() => {
    const left = [...wrappersIn(spawnedByA), ...wrappersIn(spawnedByB)].filter(wrapperRuns)
    expect(left, `${why}\nwrappers still running at the end of the seed`).toEqual([])
  }, { timeout: 40_000, interval: 100 })
  await b.kill()
}

describe('random runs and scripts on a process manager killed at a random moment, read back by the next one', () => {
  for (const seed of SEEDS) {
    // Each seed has its own state dir and processes: a few run at once (vitest's maxConcurrency).
    it.concurrent(`seed ${seed}: ${told(planOf(seed)).replace(/^seed \d+ \([^)]*\): /, '')}`, async () => {
      const said = told(planOf(seed))
      const out: Told = { went: 'died at its point', landed: [] }
      let red = false
      // Whatever fails names its seed and plan.
      try { await oneSeed(seed, out) } catch (err) {
        red = true
        if (err instanceof Error && !err.message.includes(said)) err.message = `${said}\n${err.message}`
        throw err
      } finally {
        if (process.env.HOST_EXEC_FUZZ_LOG) fs.appendFileSync(process.env.HOST_EXEC_FUZZ_LOG, `${red ? 'RED' : 'green'} ${said}: the first process manager ${out.went}${out.landed.length ? `; landed: ${out.landed.join('; ')}` : ''}\n`)
      }
    }, 180_000)
  }

  it('the plans reach every kind of run and every point', () => {
    // Over the default seeds and a few hundred more, so a change of the generator that loses one is seen.
    const plans = Array.from({ length: 400 }, (_, i) => planOf(i + 1))
    const kinds = new Set(plans.flatMap((p) => p.ops.map((o) => o.kind)))
    const points = new Set(plans.map((p) => ('point' in p.kill ? p.kill.point : 'between steps')))
    expect([...kinds].sort()).toEqual([...KINDS].sort())
    expect([...points].sort()).toEqual([...POINTS, PID_WRITTEN, 'between steps'].sort())
    expect([...new Set(plans.flatMap((p) => (p.fault ? [p.fault.kind] : [])))].sort()).toEqual([...FAULTS].sort())
    // A fault names a script of its plan.
    for (const p of plans) if (p.fault) expect(p.ops.find((o) => o.id === p.fault!.id)?.kind).toBe('script')
    // The same seed is the same plan.
    expect(planOf(7)).toEqual(planOf(7))
  })
})
