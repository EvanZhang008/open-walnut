/**
 * The automatic takeover's rehearsal (docs/reference/leader-switch.md, "Automatic takeover"). One scenario
 * (takeoverFault), the same checks in two worlds, `leader_switch.takeover` on with after_s 10 in both:
 *
 *   one computer   (rehearseTakeover, below) real servers on synthetic homes (rehearsal-server.ts), three local
 *                  witnesses, the permit's clocks scaled (WALNUT_LEADER_PERMIT_VALID_MS, as the live tests run them)
 *   two machines   (remote-takeover.ts) the cross-machine world (remote-world.ts): real daemons, the copy over a
 *                  daemon link, the witnesses' doors, the product's 60 s lease (scaled clocks are refused there)
 *
 * A leads with a routine and a standby copy to B, where `walnut leader watch` runs as a service would. Then A goes,
 * one way each run:
 *
 *   kill    SIGKILL of A's server (a crash, a power cut): A is started again by hand afterwards;
 *   cut     no witness answers A any more (the rehearsal's cut file, witness-transport.ts rehearsalCut: every way of
 *           A's own calls) while it runs on, then they answer again: A learns it was taken over and ends (exit 75)
 *           for its launcher;
 *   sleep   SIGSTOP of A's server for as long as the takeover takes, then SIGCONT (the closest a test gets to a laptop
 *           lid: the process's clock runs on while it is stopped): the same as the cut, from inside A.
 *
 * Each run checks: B takes the lead by itself, from its copy, with its watch's proof (the takeover record); A and B
 * never both may act (A's last lease ended before B's first); no routine slot and no send passed a door on both;
 * A comes back as the standby of its home, marked as taken over, and never leads; what A wrote after the copy is
 * saved apart on A (its tail) and read by B, which records it and says so in Walnut Health.
 *
 * The scenario reaches each machine only through its operations (machine-ops.ts: its files, the product's readers of
 * its records, the processes it started), so rehearsal (b) runs it with B on another computer. Nothing here reads or
 * writes outside the rehearsal's root: no ~/.open-walnut, no :3456.
 */
import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { makeWorld, stopLeftovers, switchConfig, type Machine, type World } from './world.js'
import { Checks, seed, status, waitFor, waitForBatch, type Api, type Check } from './rehearsal.js'
import { LOCAL, type MachineIO } from './machine-io.js'
import type { MayActLine } from '../../src/core/leader/switch/records.js'
import { clockGap } from './clocks.js'
import { ONE_CLOCK, clockSaid, type ClockGap } from './one-leader.js'
import type { StartResult } from '../../src/core/leader/switch/side.js'
import { switchFolder } from '../../src/core/leader/switch/ticket.js'
import { targetJobLog } from '../../src/core/leader/switch/peer.js'

export const TAKEOVER_FAULTS = ['kill', 'cut', 'sleep'] as const
export type TakeoverFault = typeof TAKEOVER_FAULTS[number]

/** The permit's record on one computer, scaled (every permit time follows it): 6 s for the product's 60 s. */
const VALID_MS = 6_000
export const AFTER_S = 10
/** `leader_switch.takeover` as both worlds run it. */
export const TAKEOVER_ON = { enabled: true, after_s: AFTER_S, max_behind_s: 300 } as const
/** Kinds whose op id names one operation: one machine only, ever. */
const ONE_OPERATION = new Set(['mail-send', 'mail-unsubscribe', 'cron-fire', 'trigger-fire'])
/**
 * Kinds whose op id goes to the witnesses before the operation runs (doors.ts registersOps): mail sends always, a
 * routine's scheduled slot and a trigger's fire with the takeover on (boot.ts setRegisteredOpKinds). Their door's check
 * line (mayAct, no `why`) only says a send would pass; the operation runs after its `send` line (runtime.ts beginSend;
 * cron/timer.ts executeJob, cron/trigger-apply.ts applyTriggerFired, mail/sends.ts), and a refusal in between (no
 * majority took the op id) releases it unrun.
 */
const REGISTERED = new Set(['mail-send', 'cron-fire', 'trigger-fire'])

/**
 * The operations one machine's lines say passed a door, and its checks a refusal ended before any send. Read
 * strictly: a registered kind's check line that neither a send nor a refusal followed counts as passed (as if it ran).
 */
function passedOps(lines: MayActLine[]): { passed: Set<string>; refusedBeforeSend: number } {
  const passed = new Set<string>()
  const open = new Set<string>()
  let refusedBeforeSend = 0
  for (const l of lines) {
    if (l.event !== 'door' || !ONE_OPERATION.has(l.kind ?? '')) continue
    const k = `${l.kind}:${l.opId}`
    if (!REGISTERED.has(l.kind!)) { if (l.mayAct) passed.add(k); continue }
    if (l.mayAct && l.why === 'send') { passed.add(k); open.delete(k) } else if (l.mayAct) { if (open.has(k)) passed.add(k); open.add(k) } else if (open.delete(k)) refusedBeforeSend++
  }
  for (const k of open) passed.add(k)
  return { passed, refusedBeforeSend }
}
/** What A writes after the copy (its tail): a plugin's file written outside the gate, after A's last batch. */
const TAIL_REL = 'plugins/rehearsal-plugin/data/after-copy.json'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const iso = (t: number) => (Number.isFinite(t) ? new Date(t).toISOString() : String(t))
const lastLines = (t: string, n: number) => t.trim().split('\n').slice(-n).join(' | ')
/** The rehearsal's cut file of a machine (witness-transport.ts rehearsalCut): a path on that machine. */
export const cutFile = (m: Machine) => path.join(m.dir, 'network-cut')

/** Each takeover job of a standby folder, read on its machine: its step, why it rolled back, its log's last lines. */
async function takeoverJobs(io: MachineIO, standbyDir: string): Promise<string> {
  const ids = ((await io.op('ls', switchFolder(standbyDir))) ?? []).map((n) => /^(takeover-[^.]+)\.state\.json$/.exec(n)?.[1]).filter((x): x is string => !!x)
  const out: string[] = []
  for (const id of ids) {
    const j = await io.op('readTargetState', standbyDir, id)
    const tail = lastLines((await io.op('text', targetJobLog(standbyDir, id, false))) ?? '', 8).slice(-2_000)
    out.push(`${id}: ${j?.step ?? 'no state'}${j?.rollbackWhy ? ` (${j.rollbackKind ? `${j.rollbackKind}: ` : ''}${j.rollbackWhy})` : ''}; its log: ${tail || 'empty'}`)
  }
  return out.join(' || ') || 'no takeover job'
}

/** B's standby watch as the scenario reads it: who runs it, its output, its end once B leads. */
export interface WatchOnB {
  /** Who runs it, for the checks' names. */
  by: string
  text(): Promise<string>
  /** Ended (the rehearsal's own); the daemon's ends by itself once B leads, so its end here does nothing. */
  end(): Promise<void>
}

/** `walnut leader watch` on B started by the rehearsal, as a service would run it (machine-ops.ts startWatch). */
async function rehearsalWatch(io: MachineIO, B: Machine): Promise<WatchOnB> {
  const w = await io.op('startWatch', { dir: B.dir, standbyDir: B.standbyDir, env: B.env ?? {} })
  return { by: '`walnut leader watch` on B (the rehearsal\'s, as a service runs it)', text: async () => (await io.op('text', w.log)) ?? '', end: async () => { await io.op('stopKept', w.handle) } }
}

/** What the scenario needs of its world: both worlds give it (one computer below, two machines in remote-takeover.ts). */
export interface TakeoverStage {
  a: Machine
  b: Machine
  api: Api['api']
  /** How to reach a machine (machine-io.ts): every file, record and process of it goes through this. */
  io(m: Machine): MachineIO
  /** The permit's record the servers run on (ms): every wait for a permit's clock scales with it. */
  validMs: number
  /** A machine's server started by hand (world.ts ByHand, remote-world.ts ByHandRun). */
  byHand(m: Machine, label: string, timeoutMs?: number): Promise<{ ok: boolean; logText(): string | Promise<string>; stop(): Promise<void> }>
  /** B's watch: default the rehearsal's own (rehearsalWatch); the cross-machine world's is B's daemon's. */
  watchB?(): Promise<WatchOnB>
  /** The world's own setup while A leads, before the scenario's batch wait (a session in A's data home). */
  beforeFault?(fault: TakeoverFault): Promise<void>
  /** Told once the fault was made, with when it was made (`at`: a kill's is 2 s before this call); returns at once. */
  afterFault?(fault: TakeoverFault, at: number): void
  /** The world's own checks once B leads, while A is still killed, cut off or asleep. */
  whileGone?(fault: TakeoverFault): Promise<void>
  /** The world's own checks at the end, while B leads and A's standby still runs. */
  atEnd?(): Promise<void>
}

/**
 * A and B never both may act: the end of A's last lease (its own estimate, `until`) and A's last door it passed come
 * before B's first lease line. A line of A's after B leads that may act is the failure. B's times are taken onto A's
 * clock with the measured offset between the two machines and moved earlier by its bound (clocks.ts, one-leader.ts
 * ClockGap: the direction that fails); on one computer the bound is 0. Returns the gap from A's last lease to B's
 * first (ms, on A's clock, widened).
 */
export function checkNeverTwo(c: Checks, label: string, la: MayActLine[], lb: MayActLine[], clock: ClockGap = ONE_CLOCK): number {
  const actA = la.filter((l) => l.mayAct)
  const lastA = Math.max(0, ...actA.map((l) => (l.event === 'lease' && l.until ? l.until : l.t)))
  const firstOwnB = Math.min(Infinity, ...lb.filter((l) => l.mayAct).map((l) => l.t))
  const firstB = firstOwnB - clock.offsetMs - clock.boundMs
  c.add(`${label}: A's last lease ended before B's first (never two leaders)`, lastA < firstB,
    `A's lease to ${iso(lastA)}, B's first at ${iso(firstOwnB)}${clock.clocks === 2 ? ` (on A's clock at the earliest ${iso(firstB)})` : ''}: ${((firstB - lastA) / 1000).toFixed(1)} s apart; ${clockSaid(clock)}; ${actA.length} line(s) of A that may act, none after B's first: ${actA.every((l) => l.t < firstB)}`)
  const pa = passedOps(la)
  const pb = passedOps(lb)
  const both = [...pa.passed].filter((k) => pb.passed.has(k))
  const all = new Set([...pa.passed, ...pb.passed])
  c.add(`${label}: no routine slot and no send passed a door on both machines (no duplicate)`, both.length === 0,
    `${both.length ? `on both: ${both.slice(0, 5).join(', ')}` : `${all.size} operation(s): ${pa.passed.size} on A, ${pb.passed.size} on B, none on both`}; checks refused before a send: ${pa.refusedBeforeSend} on A, ${pb.refusedBeforeSend} on B`)
  return firstB - lastA
}

/**
 * The scenario, from "A leads, seeded, its copy at B": `pidA` is A's server, started by the rehearsal (the only
 * process a fault signals). Every check goes to `c`, every measured time to `times`; an error ends it (the caller
 * says so), with A's server never left stopped and B's watch and A's server started by hand ended.
 */
export async function takeoverFault(c: Checks, s: TakeoverStage, fault: TakeoverFault, pidA: number, times: Record<string, string>, log: (s: string) => void = () => {}): Promise<void> {
  const { a: A, b: B } = s
  const ioA = s.io(A)
  const ioB = s.io(B)
  const label = `takeover (${fault})`
  let watch: WatchOnB | null = null
  let aAgain: Awaited<ReturnType<TakeoverStage['byHand']>> | null = null
  const killTrail: string[] = []
  const watchText = async () => (watch ? await watch.text() : '')
  try {
    await s.beforeFault?.(fault)
    // A routine slot or two on A, then a batch at B taken after them.
    await sleep(17_000)
    await waitForBatch(B.standbyDir, Date.now(), 120_000)
    watch = await (s.watchB ? s.watchB() : rehearsalWatch(ioB, B))
    const watching = await waitFor('the watch on B to watch', async () => /watching/.test(await watchText()), 60_000).then(() => true, () => false)
    if (!c.add(`${label}: ${watch.by} watches A from B's copy`, watching, lastLines(await watchText(), 2))) return

    // The fault.
    const t0 = Date.now()
    if (fault === 'kill') await ioA.op('signal', pidA, 'SIGKILL')
    // What the killed pid is a moment later (gone, as a crash leaves it), for the restart's check below, and each
    // change of it after that until it is gone (a killed server's pid that still answers: which state, how long).
    const killedThen = fault === 'kill' ? await sleep(2_000).then(() => ioA.op('procInfo', pidA)) : ''
    if (fault === 'kill' && !/: gone$/.test(killedThen)) {
      log(`${label}: the killed pid ${pidA} 2 s after the kill: ${killedThen}`)
      void (async () => {
        let last = killedThen
        while (!/: gone$/.test(last) && !aAgain && Date.now() - t0 < 600_000) {
          await sleep(3_000)
          const now = await ioA.op('procInfo', pidA).catch((err: Error) => `procInfo failed: ${err.message}`)
          if (now !== last) { killTrail.push(`+${((Date.now() - t0) / 1000).toFixed(0)} s ${now}`); log(`${label}: the killed pid at +${((Date.now() - t0) / 1000).toFixed(0)} s: ${now}`) }
          last = now
        }
      })()
    }
    if (fault === 'cut') await ioA.op('write', cutFile(A), `cut at ${new Date(t0).toISOString()}\n`)
    if (fault === 'sleep') await ioA.op('signal', pidA, 'SIGSTOP')
    log(`${label}: fault at ${new Date(t0).toISOString()}`)
    s.afterFault?.(fault, t0)
    if (fault === 'cut') {
      // A runs on and loses its lease by its own clock: its doors close.
      const closed = await waitFor('A to lose its lease', async () => ((await status(s, A))?.mayAct === false ? Date.now() - t0 : null), s.validMs + 30_000).catch(() => NaN)
      times[`${fault}: fault -> A's doors closed (its lease ${(s.validMs / 1000).toFixed(0)} s)`] = Number.isFinite(closed) ? `${(closed / 1000).toFixed(1)} s` : 'never'
      const st = await status(s, A)
      c.add(`${label}: cut off, A loses its lease by its own clock and runs on with its doors closed`, st?.mayAct === false && await ioA.op('alive', pidA), JSON.stringify(st))
    }
    await ioA.op('write', path.join(A.home, TAIL_REL), JSON.stringify({ after: new Date().toISOString() }))
    const cutTask = fault === 'cut' ? await s.api(A, 'POST', '/api/tasks', { title: 'written on A while it is cut off', project: 'Rehearsal' }).catch(() => null) : null
    if (fault === 'cut') c.add(`${label}: cut off, A still takes a local write (its own data; it becomes A's tail)`, !!cutTask && cutTask.status < 300, `${cutTask?.status}`)

    // B takes over by itself.
    const led = await waitFor('B to lead', async () => (await status(s, B))?.mayAct === true, 240_000 + 4 * s.validMs, 500).then(() => true, () => false)
    const tookMs = Date.now() - t0
    times[`${fault}: fault -> B leads`] = `${(tookMs / 1000).toFixed(1)} s`
    const first = (await ioB.op('readTakeovers', B.home))[0]
    // B may act a moment before its job records the lead and writes its last step: both are read once the job ended.
    const ended = async () => { const j = await ioB.op('readTargetState', B.standbyDir, first!.id); return j && (j.step === 'done' || j.step === 'rolled-back') ? j : null }
    const job = first ? await waitFor('the takeover job to end', ended, 60_000).catch(() => ioB.op('readTargetState', B.standbyDir, first.id)) : null
    const rec = (await ioB.op('readTakeovers', B.home)).find((r) => r.id === first?.id) ?? first
    c.add(`${label}: B takes the lead by itself, within after_s + the lease + the job`, led && job?.step === 'done',
      `${(tookMs / 1000).toFixed(1)} s; job ${job?.step ?? 'none'}${job?.rollbackWhy ? ` (${job.rollbackWhy})` : ''}; watch: ${lastLines(await watchText(), 3)}${led && job?.step === 'done' ? '' : `; jobs: ${await takeoverJobs(ioB, B.standbyDir)}`}`)
    if (!led) return
    c.add(`${label}: B's home records the takeover, its proof, and the batch it started from`, !!rec && rec.from === A.id && rec.to === B.id && !!rec.ledAt && rec.goneForMs >= AFTER_S * 1000 && typeof rec.behindAtMostMs === 'number',
      JSON.stringify(rec ? { id: rec.id, record: rec.record, commit: rec.commit, batch: rec.batch, takenAt: rec.takenAt, behindAtMostMs: rec.behindAtMostMs, goneForMs: rec.goneForMs, by: rec.by } : null))
    await watch.end()
    watch = null
    await s.whileGone?.(fault)

    // A comes back.
    if (fault === 'cut' || fault === 'sleep') {
      if (fault === 'cut') await ioA.op('rm', cutFile(A))
      if (fault === 'sleep') { await sleep(3_000); await ioA.op('signal', pidA, 'SIGCONT') }
      const gone = await waitFor('A to end by itself', async () => !(await ioA.op('alive', pidA)), 90_000 + s.validMs).then(() => true, () => false)
      const out = (await ioA.op('text', path.join(A.home, 'local', 'leader-switch', 'server-leader.log'))) ?? ''
      c.add(`${label}: back, A learns it was taken over and ends for its launcher (exit 75)`, gone && /REHEARSAL_SERVER_SUPERSEDED/.test(out),
        `${gone ? 'ended' : 'still running'}; ${out.split('\n').filter((l) => /SUPERSEDED|took over/.test(l)).slice(-2).join(' | ').slice(0, 300)}`)
    }
    if (await ioA.op('alive', pidA)) await ioA.op('signal', pidA, 'SIGKILL').catch(() => {})
    const marker = await ioA.op('readMarker', A.home)
    if (fault !== 'kill') c.add(`${label}: A's home is marked as taken over before A ends`, !!marker?.takeover && marker.to === B.id, JSON.stringify(marker))
    // A killed server the kernel is still ending (its pid answers) is waited out by the start, up to 10 min
    // (instance-lock.ts waitOutDyingLockHolder): the start is given that long and a little more after a kill.
    aAgain = await s.byHand(A, `after-takeover-${fault}`, fault === 'kill' ? 720_000 : undefined)
    const st = aAgain.ok ? await s.api(A, 'GET', '/api/leader/status').catch(() => null) : null
    const after = await ioA.op('readMarker', A.home)
    const waitedOut = (await aAgain.logText()).split('\n').filter((l) => /killed and the kernel is still ending it|wait for the killed previous server over/.test(l)).map((l) => l.slice(0, 200))
    c.add(`${label}: A started again comes up as the standby of its home, naming B, marked as taken over`,
      aAgain.ok && st?.json?.standby === true && st.json.leader === B.id && st.json.permit?.mayAct !== true && !!after?.takeover,
      aAgain.ok ? `${JSON.stringify({ standby: st?.json?.standby, leader: st?.json?.leader, marker: after ? { to: after.to, takeover: after.takeover, switchId: after.switchId } : null, watch: st?.json?.takeover?.state })}${waitedOut.length ? ` | its start waited for the killed server: ${waitedOut.join(' | ')}${killTrail.length ? ` | the killed pid: ${killTrail.join(' | ')}` : ''}` : ''}` : `${lastLines(await aAgain.logText(), 4)} | 2 s after the fault: ${killedThen || '(no kill)'}${killTrail.length ? ` | then: ${killTrail.join(' | ')}` : ''} | now: ${await ioA.op('procInfo', pidA)}`)
    const write = aAgain.ok ? await s.api(A, 'POST', '/api/tasks', { title: 'written on the old leader', project: 'Rehearsal' }).catch(() => null) : null
    c.add(`${label}: a write on A is refused (handed over)`, write?.status === 409, `${write?.status} ${JSON.stringify(write?.json)?.slice(0, 160)}`)

    // A's tail, saved apart on A, then read by B.
    const tailMs = 180_000 + 2 * s.validMs
    const tail = rec ? await waitFor('A\'s tail', async () => ioA.op('readTakeoverTail', A.standbyDir, rec.id), tailMs, 1_000).catch(() => null) : null
    const entry = tail?.files.find((f) => f.p === TAIL_REL)
    c.add(`${label}: what A wrote after the copy is saved apart on A and listed`, !!entry?.saved && !!tail && await ioA.op('exists', path.join(tail.savedIn, ...TAIL_REL.split('/'))),
      tail ? `${tail.files.length} file(s): ${tail.files.slice(0, 12).map((f) => `${f.p} ${f.how}${f.saved ? ' saved' : ''}`).join(', ')}; sent ${tail.ops.sent.length}, begun ${tail.ops.begun.length}` : 'none captured')
    const settled = rec ? await waitFor('B to read A\'s tail', async () => ioB.op('readSettledTail', B.home, rec.id), tailMs, 1_000).catch(() => null) : null
    // B writes the settled tail first and raises its Health line after it (takeover-settle.ts), so the two are waited
    // for apart: under load the line came 0.7 s after the file and a single read missed it.
    const toldNow = async () => {
      const notes = (await ioB.op('text', path.join(B.home, 'notifications.json'))) ?? ''
      const health = (() => { try { return (JSON.parse(notes).notifications ?? []) as Array<{ dedupKey?: string; title?: string }> } catch { return [] } })()
      return health.filter((n) => n.dedupKey?.startsWith('leader-takeover'))
    }
    const told = settled && rec
      ? await waitFor('B\'s Health lines of the takeover', async () => { const t = await toldNow(); return t.some((n) => n.dedupKey === `leader-takeover-tail:${rec.id}`) ? t : null }, 60_000, 1_000).catch(() => toldNow())
      : await toldNow()
    c.add(`${label}: B reads A's tail, records it, and Walnut Health on B says the lead moved and what A left`, !!settled && told.some((n) => n.dedupKey === `leader-takeover:${rec!.id}`) && told.some((n) => n.dedupKey === `leader-takeover-tail:${rec!.id}`),
      `${settled ? JSON.stringify({ files: settled.files, settled: settled.settled.length, leftUnknown: settled.leftUnknown.length }) : 'not read'}; ${told.map((n) => n.title).join(' | ')}`)
    times[`${fault}: fault -> tail read on B`] = settled ? `${((Date.parse(settled.settledAt) - t0) / 1000).toFixed(1)} s` : 'never'

    // B's routine runs on B alone from here: one more period, then the logs of both homes.
    await sleep(16_000)
    const gap = checkNeverTwo(c, label, await ioA.op('readMayAct', A.home), await ioB.op('readMayAct', B.home), await clockGap(A.home, B.home))
    times[`${fault}: A's last lease ended -> B's first lease`] = Number.isFinite(gap) ? `${(gap / 1000).toFixed(1)} s` : 'B never led'
    const bLead = await status(s, B)
    const aEnd = (await s.api(A, 'GET', '/api/leader/status').catch(() => null))?.json
    c.add(`${label}: B still leads at the end; A still the standby, its watch now watching B from the copy B sends it`, bLead?.mayAct === true && aEnd?.standby === true && aEnd?.takeover?.state === 'watching',
      JSON.stringify({ b: bLead, aWatch: aEnd?.takeover ? { state: aEnd.takeover.state, why: aEnd.takeover.why } : null }))
    await s.atEnd?.()
  } finally {
    // A's server is never left stopped (a run that ended inside the sleep); what the scenario started ends with it.
    if (pidA && await ioA.op('alive', pidA).catch(() => false)) await ioA.op('signal', pidA, 'SIGCONT').catch(() => {})
    if (watch) await watch.end().catch(() => {})
    await aAgain?.stop().catch(() => {})
  }
}

/** The one-computer world, with the takeover on (or off: the control) and the scaled clocks and the cut file in each machine's env. */
export function takeoverWorld(root: string, ports: { portA: number; portB: number }, on = true): World {
  const extra = { leaderSwitch: on ? { takeover: { ...TAKEOVER_ON } } : {} }
  const w = makeWorld(root, { ...ports, ...extra })
  for (const m of [w.a, w.b]) m.env = { ...m.env, WALNUT_LEADER_PERMIT_VALID_MS: String(VALID_MS), WALNUT_LEADER_SWITCH_CUT_FILE: cutFile(m) }
  fs.writeFileSync(path.join(w.a.home, 'config.yaml'), YAML.stringify(switchConfig(w, w.b.standbyDir, 5, extra)))
  return w
}

/** A's server started as the leader through the machine's operations (machine-ops.ts side): a fault may signal it. */
const startLeaderA = (w: World): Promise<StartResult> => LOCAL.op('side', w.a, { method: 'startServer', args: ['leader', 300_000] }) as Promise<StartResult>

async function stopWorld(w: World): Promise<void> {
  for (const m of [w.a, w.b]) if (w.side(m).runningServer()) await w.side(m).stopServer(15_000).catch(() => {})
  await stopLeftovers(w.a.dir)
  await stopLeftovers(w.b.dir)
}

export interface TakeoverRun { checks: Checks; times: Record<string, string> }

/** The scenario on one computer: its world, A's start and seed, then takeoverFault. */
export async function rehearseTakeover(root: string, fault: TakeoverFault, print: (c: Check) => void, ports: { portA: number; portB: number }, log: (s: string) => void = () => {}): Promise<TakeoverRun> {
  const c = new Checks(print)
  const times: Record<string, string> = {}
  const w = takeoverWorld(root, ports)
  const label = `takeover (${fault})`
  try {
    const started = await startLeaderA(w)
    if (!c.add(`${label}: A starts as the leader with the write permission`, started.ok && !!(await status(w, w.a))?.mayAct, started.why ?? '')) return { checks: c, times }
    const s = await seed(w, w.a, 6)
    c.add(`${label}: seed on A: tasks, notes, a plugin file, a routine every 15 s`, s.tasks.length === 6 && !!s.cronId, `${s.tasks.length} tasks, routine ${s.cronId}`)
    const stage: TakeoverStage = { a: w.a, b: w.b, api: (...a) => w.api(...a), io: () => LOCAL, validMs: VALID_MS, byHand: (m, l, t) => w.byHand(m, l, t) }
    await takeoverFault(c, stage, fault, started.pid ?? 0, times, log)
  } catch (err) {
    c.add(`${label}: ran to its end`, false, err instanceof Error ? err.message : String(err))
  } finally {
    await stopWorld(w)
  }
  return { checks: c, times }
}

/**
 * The control: with the takeover off (the same world, `takeover` not set), A killed: B's watch says off, nobody takes
 * over, the standby copy stays as it was, and A started again leads again.
 */
export async function rehearseTakeoverOff(root: string, print: (c: Check) => void, ports: { portA: number; portB: number }): Promise<Checks> {
  const c = new Checks(print)
  const w = takeoverWorld(root, ports, false)
  let watch: { handle: string; log: string } | null = null
  let again: Awaited<ReturnType<World['byHand']>> | null = null
  try {
    const started = await startLeaderA(w)
    if (!c.add('takeover off: A starts as the leader', started.ok && !!(await status(w, w.a))?.mayAct, started.why ?? '')) return c
    await waitForBatch(w.b.standbyDir, Date.now(), 120_000)
    watch = await LOCAL.op('startWatch', { dir: w.b.dir, standbyDir: w.b.standbyDir, env: w.b.env ?? {} })
    await LOCAL.op('signal', started.pid ?? 0, 'SIGKILL')
    await sleep(VALID_MS + AFTER_S * 1000 + 15_000)
    const text = (await LOCAL.op('text', watch.log)) ?? ''
    c.add('takeover off: the watch on B says off and begins nothing', /off: leader_switch\.takeover is off/.test(text) && !/started/.test(text) && !fs.existsSync(w.b.home),
      lastLines(text, 2))
    c.add('takeover off: progress stamps are not written in A\'s home', !fs.existsSync(path.join(w.a.home, 'cache', 'leader-progress.json')))
    again = await w.byHand(w.a, 'takeover-off-again')
    const back = await waitFor('A to lead again', async () => (await status(w, w.a))?.mayAct === true, 120_000).then(() => true, () => false)
    c.add('takeover off: A started again leads again; its home is not marked', back && !(await LOCAL.op('readMarker', w.a.home)))
  } catch (err) {
    c.add('takeover off: ran to its end', false, err instanceof Error ? err.message : String(err))
  } finally {
    if (watch) await LOCAL.op('stopKept', watch.handle).catch(() => {})
    await again?.stop()
    await stopWorld(w)
  }
  return c
}
