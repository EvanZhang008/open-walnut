/**
 * The Threads store's boot read (threads-sync.ts) under random use. While the rows of every node
 * are read on the worker thread and decoded on the loop, reads, writes (real ones and ones that
 * change nothing), the sweep's delete, a file changed outside, a cache entry let go, a pass over
 * every node and a server's stop come in an order and at moments drawn from a seed, and the worker's
 * answer is let go at a drawn step (or fails there).
 *
 * Each seed runs twice on the same made-up database of the size that showed the stall
 * (tests/helpers/real-size-home.ts fillMeasuredThreads): once as a server's start, and once with no
 * boot read, every node loaded in place, making the same changes in the order the first run made
 * them. Then, for every seed:
 *  - every node reads back the same in both runs, field by field (and as the same JSON text, but
 *    for the node with the older shapes: see below);
 *  - every write's step got the node the second run's same write got: never part of a node;
 *  - every read during the first run got its node as it stood at some moment between its call and
 *    its answer;
 *  - no statement on the loop's connection returned a thread's or a message's body, but for a node
 *    whose cache entry the run itself took away (the sweep, the file, the entry let go), after the
 *    stop, or after a read that failed, which warned once;
 *  - no node was lost: each went into the cache from the worker's rows or was left to load in place.
 *
 * The doors are threads-sync.ts's, the ones threads-store.ts goes through for every read and write
 * (the store's own write funnel stamps what it writes with the clock, so two runs of it never agree
 * field by field). The second run is told the order of the first: a write says so from its step, the
 * sweep's delete from a pass-through around threads-db.ts dropExpired, and a file changed outside
 * waits for the node's earlier steps, so its place among them is the plan's.
 *
 * The node with the older shapes (real-size-home.ts putLegacyThreadShapes) is compared with its keys
 * in one order. A write that loads the node itself stores again every thread that reads otherwise
 * than its rows hold it, through the normalizer, which puts some keys last (threads-sync.ts
 * storedForm); a write made from the cache leaves a thread it does not change as it is. Which of
 * the two a node's first write is depends on whether the node was read before it, with or without
 * the boot read, and after the boot read it is always the second
 * (tests/core/org/threads-boot-read.test.ts has the two side by side). `keyOrderOnly` in the
 * printed tally counts the seeds where that node read back with another order of keys and nothing else.
 *
 * A failure names its seed. WALNUT_THREADS_BOOT_FUZZ_SEED=<n> (or <n>,<m>) runs those seeds alone;
 * WALNUT_THREADS_BOOT_FUZZ_SEEDS=<n> sets how many run (200). The plan of a seed is the same on
 * every run; where its steps fall among the decode's slices is the machine's.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-boot-read-fuzz'))

/** The worker's read, its answer let go when the seed says (tests/helpers/read-worker-gate.ts). */
const worker = vi.hoisted(() => ({ calls: [], fail: null, held: null }) as import('../../helpers/read-worker-gate.js').WorkerGate)
vi.mock('../../../src/lib/sqlite-read-worker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/sqlite-read-worker.js')>()
  const { gatedRead } = await import('../../helpers/read-worker-gate.js')
  return { ...actual, readOffThread: gatedRead(actual.readOffThread, worker) }
})

/** The sweep's delete says when it runs, and runs as it is. */
const sweep = vi.hoisted(() => ({ note: null as ((node: string) => void) | null }))
vi.mock('../../../src/core/org/threads-db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/org/threads-db.js')>()
  return { ...actual, dropExpired: (node: string, now?: number) => { sweep.note?.(node); return actual.dropExpired(node, now) } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { withReadScope } from '../../../src/core/read-scope.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { closeThreadsDb, nodeRow, threadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { armThreadsBootRead } from '../../../src/core/org/threads-boot-arm.js'
import * as sync from '../../../src/core/org/threads-sync.js'
import { fillMeasuredThreads, rng, type MeasuredThreads } from '../../helpers/real-size-home.js'
import { holdWorker, resetWorker } from '../../helpers/read-worker-gate.js'
import { baseLoadNodes, type BaseLoad } from '../../helpers/threads-base-load.js'

const SEEDS = Number(process.env.WALNUT_THREADS_BOOT_FUZZ_SEEDS) || 200
const ONLY = process.env.WALNUT_THREADS_BOOT_FUZZ_SEED
/** Steps of one seed, and seeds of one test. */
const STEPS = 24
const BATCH = 20

type Kind = 'read' | 'write' | 'noop' | 'rebuild' | 'sweep' | 'file' | 'drop' | 'pass' | 'stop'
/** `gap`: turns of the loop before the step is made; `pick`: which thread a write adds to. */
interface Step { id: number; kind: Kind; node: string; gap: number; pick: number }
/** `releaseAt`: the step from which the worker's answer is let go, once a step started the read; `fails`: it is an error instead. */
interface Plan { seed: number; steps: Step[]; releaseAt: number; fails: boolean }
/** A change of a node's rows, in the order the first run made them. */
interface Change { kind: 'write' | 'sweep' | 'file'; node: string; step?: Step }
/** A read's answer: the node's changes done when it was called (`from`), begun when it answered (`to`). */
interface Read { node: string; from: number; to: number; digest: string; what: string }
type Phase = 'held' | 'decoding' | 'after'

let home: MeasuredThreads
let allNodes: string[]
/** Every node as the load in place reads the database as made, and each one's digest. */
let asMade: Map<string, BaseLoad>
let asMadeDigest: Map<string, string>
let asMadePath: string
/** The steps' times: fixed for the run, so both runs of a seed write the same. */
let T0: number
let FUTURE: number
let frozen: string | undefined
const tally = { seeds: 0, steps: 0, changes: 0, byPhase: {} as Record<string, number>, failed: 0, stopped: 0, inPlaceByDesign: 0, keyOrderOnly: 0 }

const on = () => true
const turns = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>((r) => { setImmediate(r) }) }
/** `v` with every object's keys in one order. */
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v)
/** What a node's threads are compared by: their JSON text, the keys in one order for the node with the older shapes (the note at the top). */
const shown = (node: string, threads: readonly OrgThread[]): string => JSON.stringify(node === home.legacy ? sorted(threads) : threads)
const digest = (node: string, threads: readonly OrgThread[]): string => crypto.createHash('sha1').update(shown(node, threads)).digest('base64')
const bump = (m: Map<string, number>, node: string): void => { m.set(node, (m.get(node) ?? 0) + 1) }

/** The database as made, nothing kept in memory, no file beside it, the store ready: a start. */
async function restore(): Promise<void> {
  await sync.flushThreadsExports()
  sync._forgetThreadsSyncForTesting()
  closeThreadsDb()
  resetWorker(worker)
  sweep.note = null
  const org = path.join(WALNUT_HOME, 'org')
  // The database's file goes and a new one is made, never written over in place: written over
  // (2026-12-17), the store's first statement after a seed's first run failed with "disk I/O error"
  // on every later start. Which connection of the process still held the old file was not looked into.
  await Promise.all([
    fsp.rm(path.join(org, 'threads'), { recursive: true, force: true }),
    fsp.rm(path.join(org, 'threads-backup'), { recursive: true, force: true }),
    fsp.rm(threadsDbPath(), { force: true }),
    fsp.rm(`${threadsDbPath()}-wal`, { force: true }),
    fsp.rm(`${threadsDbPath()}-shm`, { force: true }),
  ])
  await fsp.copyFile(asMadePath, threadsDbPath())
  _resetThreadsBackendForTesting(true)
  expect(await useThreadsDb()).toBe(true)
}

/** The seed's plan: a few nodes (the biggest, the one with the older shapes, small ones, sometimes one with no thread) and the steps on them. */
function planOf(seed: number): Plan {
  const r = rng(Math.imul(seed + 1, 2654435761) >>> 0)
  const one = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!
  const special = [home.big, home.legacy, home.median, home.last, home.small]
  const bare = one(home.bare)
  const pool = [one(special), one(special), one(home.nodes), one(home.nodes), ...(r() < 0.5 ? [bare] : [])]
  const passAt = r() < 0.4 ? Math.floor(r() * STEPS) : -1
  const stopAt = r() < 0.15 ? Math.floor(STEPS / 2 + r() * (STEPS / 2)) : -1
  const steps: Step[] = []
  for (let id = 0; id < STEPS; id++) {
    const x = r() * 88
    const kind: Kind = id === stopAt ? 'stop' : id === passAt ? 'pass'
      : x < 30 ? 'read' : x < 54 ? 'write' : x < 60 ? 'noop' : x < 64 ? 'rebuild' : x < 72 ? 'sweep' : x < 78 ? 'file' : 'drop'
    steps.push({ id, kind, node: one(pool), gap: Math.floor(r() * 6), pick: Math.floor(r() * 1_000) })
  }
  return { seed, steps, releaseAt: Math.floor(r() * (STEPS / 2)), fails: r() < 0.08 }
}

/** A write's step: his message added to one thread (a thread made on a node with none), nothing, or every object made anew with the same fields. */
function stepOf(seed: number, step: Step): (cur: ThreadsFile) => ThreadsFile {
  const at = new Date(T0 + step.id * 1_000).toISOString()
  const message = { id: `tm-fz-${seed}-${step.id}`, at, text: `Words of step ${step.id}: \u6d4b\u8bd5.`, via: 'chat' as const }
  if (step.kind === 'noop') return (cur) => cur
  if (step.kind === 'rebuild') return (cur) => ({ ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m })) })) })
  return (cur) => {
    if (!cur.threads.length) {
      const made = { id: `th-f${seed.toString(16).padStart(4, '0')}${step.id.toString(16).padStart(3, '0')}`, title: `Made by step ${step.id}`, titled: true, state: 'pending', tasks: [cur.taskId], createdAt: at, updatedAt: at, messages: [message] }
      return { ...cur, threads: [made as unknown as OrgThread] }
    }
    const k = step.pick % cur.threads.length
    return { ...cur, threads: cur.threads.map((t, i) => (i === k ? { ...t, updatedAt: at, messages: [...t.messages, message] } : t)) }
  }
}

/** The file an older build leaves beside the database: the node as made, without its last thread and with its first one renamed. */
function outsideOf(step: Step): string {
  const made = asMade.get(step.node)!.file
  const at = new Date(T0 + step.id * 1_000).toISOString()
  const threads = made.threads.length > 1 ? made.threads.slice(0, -1) : made.threads
  const file = threads.length
    ? { ...made, threads: [{ ...threads[0]!, title: `Changed outside at step ${step.id}`, updatedAt: at }, ...threads.slice(1)] }
    : { version: 1, taskId: step.node, threads: [{ id: `th-e${step.id.toString(16).padStart(7, '0')}`, title: `Made outside at step ${step.id}`, titled: true, state: 'pending', tasks: [step.node], createdAt: at, updatedAt: at, messages: [] }] }
  return JSON.stringify(file, null, 2) + '\n'
}

/**
 * The outside file put in its place whole, with a time of its own (its step's). The store tells a
 * changed file by its size and its time (threads-sync.ts syncFromJson), and two changes within one
 * tick of the file system's clock have one time (10 ms where this was measured, 2026-12-17): written
 * in place at the clock's time, the second of two files of one size on one node was left out in 4 of
 * these 200 seeds (its size and time were the store's mark of the first).
 *
 * KNOWN WEAKNESS, NOT COVERED HERE, and not the boot read's: because every outside file here gets a
 * time of its own, no step of this test writes two texts of one size within one tick, and no other
 * test does. In the product that case is still open: the second file is not taken in
 * (threads-sync.ts syncFromJson trusts size and time), and the node's next export trusts the same
 * mark and writes the database's older text over it (exportNow), so the outside change is lost. It
 * was there before the boot read, which neither reads nor writes the mark. It belongs to the
 * Threads store (threads-sync.ts, threads-backend.ts) and waits for a fix and a test of its own
 * there; this test passing says nothing about it.
 */
async function putOutside(p: string, text: string, step: Step): Promise<void> {
  const tmp = path.join(WALNUT_HOME, 'outside', `${step.node}-${step.id}.json`)
  await fsp.mkdir(path.dirname(tmp), { recursive: true })
  await fsp.writeFile(tmp, text)
  const when = (T0 + step.id * 1_000) / 1_000
  await fsp.utimes(tmp, when, when)
  await fsp.rename(tmp, p)
}

/** A file changed outside, taken in: the node's own write to its file first, so the file wins whole. `begun`: called as the change begins. */
async function fileStep(step: Step, begun?: () => void): Promise<void> {
  await sync.flushNodeExport(step.node)
  const p = sync.threadsJsonFile(step.node)
  const text = outsideOf(step)
  await fsp.mkdir(path.dirname(p), { recursive: true })
  await putOutside(p, text, step)
  begun?.()
  await sync.syncFromJson(step.node)
  // The step's own premise: the store took this file in. Its mark of the node's file is this text's.
  const mark = nodeRow(step.node)
  if (mark?.hash !== sync.sha256(text)) {
    const st = await fsp.stat(p)
    throw new Error(`the file of step ${step.id} was not taken in: the store's mark of ${step.node}'s file is ${mark?.size} bytes at ${mark?.mtime}, the file is ${st.size} bytes at ${st.mtimeMs}`)
  }
}

/** The first run: a server's start, the seed's steps as they come. */
async function asServer(p: Plan) {
  await restore()
  const changes: Change[] = []
  const begun = new Map<string, number>()
  const done = new Map<string, number>()
  /** What each write's step got (`gotText`: in full, on the node with the older shapes, to say where two runs differ). */
  const got = new Map<number, string>()
  const gotText = new Map<number, string>()
  const reads: Read[] = []
  /** The nodes whose cache entry the run took away: they load in place by design. */
  const loose = new Set<string>()
  const unexpected: string[] = []
  let byDesign = 0
  let stopped = false
  let released = false

  // Every statement on the loop's connection that returns bodies of threads or messages, with its node.
  const h = threadsDb()
  const prepare = h.prepare.bind(h)
  const spy = vi.spyOn(h, 'prepare').mockImplementation(((sql: string) => {
    const stmt = prepare(sql)
    if (!/\bbody\b/.test(sql) || !/\bFROM\s+(threads|thread_messages)\b/.test(sql)) return stmt
    const all = stmt.all.bind(stmt)
    stmt.all = ((...args: unknown[]) => {
      const rows = all(...(args as []))
      if (rows.length) {
        if (p.fails || stopped || loose.has(String(args[0]))) byDesign++
        else unexpected.push(String(args[0]))
      }
      return rows
    }) as typeof stmt.all
    return stmt
  }) as typeof h.prepare)
  const warn = vi.spyOn(log.task, 'warn')
  const info = vi.spyOn(log.task, 'info')
  sweep.note = (node) => { changes.push({ kind: 'sweep', node }); bump(begun, node); bump(done, node) }

  const read = async (node: string, what: string): Promise<void> => {
    const from = done.get(node) ?? 0
    const file = await sync.dbReadThreads(node)
    reads.push({ node, from, to: begun.get(node) ?? 0, digest: digest(node, file.threads), what })
  }
  const run = (step: Step): Promise<unknown> => {
    switch (step.kind) {
      case 'read': return read(step.node, `step ${step.id}`)
      case 'write': case 'noop': case 'rebuild':
        return sync.dbMutateThreads(step.node, (cur) => {
          got.set(step.id, digest(step.node, cur.threads))
          if (step.node === home.legacy) gotText.set(step.id, shown(step.node, cur.threads))
          changes.push({ kind: 'write', node: step.node, step })
          bump(begun, step.node); bump(done, step.node)
          return stepOf(p.seed, step)(cur)
        }, on)
      case 'sweep': return sync.dbDropExpired(step.node, FUTURE)
      case 'drop': sync._dropThreadsCacheForTesting(step.node); return Promise.resolve()
      case 'file': return fileStep(step, () => { changes.push({ kind: 'file', node: step.node, step }); bump(begun, step.node) }).then(() => bump(done, step.node))
      case 'pass': return withReadScope(async () => {
        const nodes = await sync.dbThreadNodes()
        await sync.dbPrefetchFileChecks(nodes)
        for (const node of nodes) await read(node, `the pass of step ${step.id}`)
      })
      case 'stop': stopped = true; return sync.stopThreadsExports()
    }
  }

  const held = holdWorker(worker)
  if (p.fails) worker.fail = new Error(`made to fail by seed ${p.seed}`)
  /** A file changed outside waits for its node's earlier steps, and the later ones for it. */
  const tails = new Map<string, Promise<void>>()
  const made = new Map<string, Promise<unknown>[]>()
  const going: Promise<unknown>[] = []
  try {
    armThreadsBootRead()
    for (const step of p.steps) {
      await turns(step.gap)
      if (!released && step.id >= p.releaseAt && worker.calls.length) {
        // Let go with the rows read and waiting, so the steps before this one waited for the worker
        // and the ones from here on fall among the decode's slices.
        await held.snapshot
        held.release()
        released = true
      }
      const phase: Phase = !released ? 'held' : sync._threadsBootReadInFlightForTesting() ? 'decoding' : 'after'
      tally.byPhase[`${step.kind} ${phase}`] = (tally.byPhase[`${step.kind} ${phase}`] ?? 0) + 1
      if (step.kind === 'sweep' || step.kind === 'file' || step.kind === 'drop') loose.add(step.node)
      let p1: Promise<unknown>
      if (step.kind === 'pass' || step.kind === 'stop') p1 = run(step)
      else {
        const earlier = made.get(step.node) ?? []
        const after = tails.get(step.node)
        if (step.kind === 'file') {
          p1 = Promise.allSettled(earlier).then(() => run(step))
          tails.set(step.node, p1.then(() => {}, () => {}))
        } else p1 = after ? after.then(() => run(step)) : run(step)
        made.set(step.node, [...earlier, p1])
      }
      going.push(p1)
    }
    // No step started the read before the last one: its answer goes as it comes.
    held.release()
    const threw = (await Promise.allSettled(going)).find((s): s is PromiseRejectedResult => s.status === 'rejected')
    if (threw) throw threw.reason
    await sync._threadsBootReadInFlightForTesting()
    // What a reader gets of every node now. A node the boot read lost would load in place here, and be seen above.
    const last = new Map<string, ThreadsFile>()
    for (const node of allNodes) last.set(node, await sync.dbReadThreads(node))
    const failures = warn.mock.calls.filter((c) => String(c[0]).startsWith('org threads: the read of every node off the loop thread')).map((c) => String(c[0]))
    // The read's own account, when it ran to its end: the nodes the worker's rows held, and how many went into the cache or were left.
    const account = info.mock.calls.find((c) => c[0] === 'org threads: every node read off the loop thread')?.[1] as { nodes: number; seeded: number; left: number } | undefined
    return { changes, got, gotText, reads, last, unexpected, byDesign, stopped, failures, account, stats: sync._threadsLoadStatsForTesting(), asked: worker.calls.length }
  } finally {
    held.release()
    spy.mockRestore()
    warn.mockRestore()
    info.mockRestore()
    sweep.note = null
  }
}

/** The second run: no boot read, every node loaded in place, the first run's changes in its order. */
async function inPlace(p: Plan, changes: readonly Change[]) {
  await restore()
  const got = new Map<number, string>()
  const gotText = new Map<number, string>()
  /** Each changed node's digest after each of its changes, the database as made first. */
  const states = new Map<string, string[]>()
  for (const c of changes) {
    if (c.kind === 'write') {
      await sync.dbMutateThreads(c.node, (cur) => {
        got.set(c.step!.id, digest(c.node, cur.threads))
        if (c.node === home.legacy) gotText.set(c.step!.id, shown(c.node, cur.threads))
        return stepOf(p.seed, c.step!)(cur)
      }, on)
    }
    else if (c.kind === 'sweep') await sync.dbDropExpired(c.node, FUTURE)
    else await fileStep(c.step!)
    const list = states.get(c.node) ?? [asMadeDigest.get(c.node)!]
    // Straight from the rows, on a connection of its own: the store's cache is as the changes left it.
    list.push(digest(c.node, baseLoadNodes(threadsDbPath(), [c.node]).get(c.node)!.file.threads))
    states.set(c.node, list)
  }
  const last = new Map<string, ThreadsFile>()
  for (const node of states.keys()) last.set(node, await sync.dbReadThreads(node))
  return { got, gotText, states, last, stats: sync._threadsLoadStatsForTesting(), asked: worker.calls.length }
}

/** Where two values first differ: the path, and what each holds there (cut short). */
function differsAt(got: unknown, want: unknown, at = ''): string | null {
  const cut = (v: unknown): string => { const text = JSON.stringify(v) ?? 'undefined'; return text.length > 80 ? `${text.slice(0, 80)}...` : text }
  if (got && want && typeof got === 'object' && typeof want === 'object' && Array.isArray(got) === Array.isArray(want)) {
    const a = got as Record<string, unknown>
    const b = want as Record<string, unknown>
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a) || !(k in b)) return `${at}.${k}: ${k in a ? `${cut(a[k])} here, absent` : `absent here, ${cut(b[k])}`} with every node loaded in place`
      const below = differsAt(a[k], b[k], `${at}.${k}`)
      if (below) return below
    }
    return null
  }
  return Object.is(got, want) ? null : `${at}: ${cut(got)} here, ${cut(want)} with every node loaded in place`
}

/** Where two reads of a node first differ. */
function firstDifference(got: ThreadsFile, want: ThreadsFile): string {
  if (got.threads.length !== want.threads.length) return `${got.threads.length} threads, ${want.threads.length} with every node loaded in place`
  return differsAt(got, want) ?? 'the same fields, the keys of a thread in another order'
}

async function runSeed(seed: number): Promise<void> {
  const p = planOf(seed)
  const where = `seed ${seed} (WALNUT_THREADS_BOOT_FUZZ_SEED=${seed} runs it alone): the worker ${p.fails ? 'fails' : 'answers'} from step ${p.releaseAt}; steps ${p.steps.map((s) => `${s.id}:${s.kind}${s.kind === 'pass' || s.kind === 'stop' ? '' : `@${s.node}`}`).join(' ')}`
  const fail = (what: string): never => { throw new Error(`${what}\n${where}`) }
  let a: Awaited<ReturnType<typeof asServer>>
  let b: Awaited<ReturnType<typeof inPlace>>
  try {
    a = await asServer(p)
    b = await inPlace(p, a.changes)
  } catch (err) {
    return fail(`a step threw: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
  }

  // Every write was made on a whole node: the one its write got with every node loaded in place.
  expect([...a.got.keys()].sort((x, y) => x - y), where).toEqual([...b.got.keys()].sort((x, y) => x - y))
  for (const [id, d] of a.got) {
    if (b.got.get(id) === d) continue
    const here = a.gotText.get(id)
    const there = b.gotText.get(id)
    fail(`the write of step ${id} was made on a node other than the one it got with every node loaded in place${here && there ? `: ${differsAt(JSON.parse(here), JSON.parse(there)) ?? 'no field differs'}` : ''}`)
  }
  // Every read got its node as it stood at some moment between its call and its answer.
  for (const r of a.reads) {
    const states = b.states.get(r.node) ?? [asMadeDigest.get(r.node)!]
    if (!states.slice(r.from, r.to + 1).includes(r.digest)) fail(`${r.what}: the read of ${r.node} got a node that is none of its states from change ${r.from} to change ${r.to}`)
  }
  // Every node reads back the same, field by field.
  let keyOrderOnly = false
  for (const node of allNodes) {
    const got = a.last.get(node)!
    const want = b.last.get(node) ?? asMade.get(node)!.file
    const wantDigest = b.last.has(node) ? digest(node, want.threads) : asMadeDigest.get(node)!
    if (!isDeepStrictEqual(got, want) || digest(node, got.threads) !== wantDigest) fail(`${node}${b.last.has(node) ? '' : ', which no step changed,'} reads back differently: ${firstDifference(got, want)}`)
    // The node with the older shapes: the same fields, and whether the same text too.
    if (node === home.legacy && JSON.stringify(got.threads) !== JSON.stringify(want.threads)) keyOrderOnly = true
  }
  // No body read on the loop but by design.
  if (a.unexpected.length) fail(`loaded in place on the loop, though the run never took its cache entry away: ${[...new Set(a.unexpected)].join(', ')}`)
  // One worker, one warning when it failed while the read was live, and no node lost.
  expect(b.asked, where).toBe(0)
  expect(b.stats.bootReads, where).toBe(0)
  expect(a.asked, where).toBeLessThanOrEqual(1)
  // A failed read warns once; one the stop ended first has nobody left to tell.
  if (!p.fails) expect(a.failures, where).toEqual([])
  else if (a.asked && !a.stopped) expect(a.failures, where).toEqual(['org threads: the read of every node off the loop thread failed; each node loads in place on the loop'])
  else expect(a.failures.length, where).toBeLessThanOrEqual(1)
  if (!p.fails && !a.stopped) {
    expect({ asked: a.asked, failed: a.stats.failed }, where).toEqual({ asked: 1, failed: 0 })
    expect(a.account, where).toBeDefined()
  }
  // Every node the worker's rows held went into the cache or was left to load in place.
  if (a.account) expect(a.account.seeded + a.account.left, where).toBe(a.account.nodes)

  tally.seeds++
  tally.steps += p.steps.length
  tally.changes += a.changes.length
  tally.inPlaceByDesign += a.byDesign
  if (p.fails) tally.failed++
  if (keyOrderOnly) tally.keyOrderOnly++
  if (a.stopped) tally.stopped++
}

beforeAll(async () => {
  frozen = process.env.WALNUT_THREADS_FREEZE_READS
  // As a server: the freeze of a test run walks every loaded object at each of the seeds' starts.
  process.env.WALNUT_THREADS_FREEZE_READS = '0'
  _resetThreadsBackendForTesting(true)
  home = await fillMeasuredThreads()
  allNodes = [...home.nodes, ...home.bare]
  threadsDb().pragma('wal_checkpoint(TRUNCATE)')
  closeThreadsDb()
  asMadePath = path.join(WALNUT_HOME, 'threads-as-made.sqlite')
  await fsp.copyFile(threadsDbPath(), asMadePath)
  asMade = baseLoadNodes(asMadePath, allNodes)
  asMadeDigest = new Map(allNodes.map((node) => [node, digest(node, asMade.get(node)!.file.threads)]))
  T0 = Date.now() - 3_600_000
  FUTURE = Date.now() + 30 * 86_400_000
}, 600_000)

afterAll(async () => {
  resetWorker(worker)
  await sync.flushThreadsExports().catch(() => {})
  sync._forgetThreadsSyncForTesting()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  if (frozen === undefined) delete process.env.WALNUT_THREADS_FREEZE_READS
  else process.env.WALNUT_THREADS_FREEZE_READS = frozen
})

const seeds = ONLY !== undefined ? ONLY.split(',').map(Number) : Array.from({ length: SEEDS }, (_, i) => i + 1)
const batches = Array.from({ length: Math.ceil(seeds.length / BATCH) }, (_, i) => seeds.slice(i * BATCH, (i + 1) * BATCH))

describe('the boot read under random use, beside the same changes with every node loaded in place', () => {
  it.each(batches.map((batch) => [batch[0]!, batch[batch.length - 1]!, batch] as const))('seeds %i to %i', async (_first, _last, batch) => {
    // Every seed of the batch runs, so one run of the file names every seed that fails.
    const failed: string[] = []
    for (const seed of batch) await runSeed(seed).catch((err) => { failed.push(err instanceof Error ? err.message : String(err)) })
    if (failed.length) throw new Error(`${failed.length} of ${batch.length} seeds failed:\n\n${failed.join('\n\n')}`)
  }, 1_200_000)

  it('the seeds put every kind of step before the worker\'s answer, among the decode\'s slices and after the read', () => {
    console.log(`[threads boot read fuzz] ${JSON.stringify({ ...tally, load1: os.loadavg()[0] })}`)
    expect(tally.seeds).toBe(seeds.length)
    if (ONLY !== undefined || SEEDS < 100) return
    for (const kind of ['read', 'write', 'noop', 'rebuild', 'sweep', 'file', 'drop'] as const) {
      for (const phase of ['held', 'decoding', 'after'] as const) expect(tally.byPhase[`${kind} ${phase}`] ?? 0, `${kind} steps made ${phase}`).toBeGreaterThanOrEqual(10)
    }
    expect(tally.byPhase['pass held'] ?? 0).toBeGreaterThanOrEqual(5)
    expect(tally.byPhase['pass decoding'] ?? 0).toBeGreaterThanOrEqual(5)
    expect(tally.failed).toBeGreaterThanOrEqual(5)
    expect(tally.stopped).toBeGreaterThanOrEqual(5)
  })
})
