/**
 * The automatic takeover between machines: the scenario and checks of the one-computer rehearsal
 * (takeover-rehearsal.ts takeoverFault) in the cross-machine world (remote-world.ts): real daemons, A's copy at B
 * over A's link to B's daemon, the witnesses' doors (w-a A's own server's, w-b B's host replica's, w-k the
 * companion's), the product's 60 s lease (scaled clocks are refused with door witnesses: settings.ts
 * permitParamsFor). Each fault runs in a world of its own with `leader_switch.takeover` on (the shared world keeps it
 * off: its scenarios kill a leader on purpose) and each machine's cut file in its env:
 *
 *   kill    SIGKILL of A's server: its door (w-a) goes with it, and its daemon too while that runs in its process;
 *           B takes over on w-b and w-k.
 *   cut     A's own calls reach no witness, by any way (witness-transport.ts rehearsalCut), while A runs on. Its door
 *           still answers B, so B reaches all three witnesses. It is no cut of A's machine: A's links to the other
 *           daemons (the copy link, H) stay up (with the takeover on A sends no batch once it may not act), and B
 *           still reaches A's door.
 *   sleep   SIGSTOP of A's server, then SIGCONT: its door answers nobody meanwhile; B takes over on w-b and w-k.
 *
 * In the takeover's worlds B's watch is its daemon's (remote-world.ts watchByDaemon, daemon-standby-watch.ts), as on a
 * machine that never led: the rehearsal starts none, and checks it ends by itself once B leads. And a session works in
 * A's data home before the fault: it follows the takeover to B's home and answers there.
 *
 * Every machine is reached through its operations (machine-io.ts), so rehearsal (b) runs it with B on another computer.
 */
import path from 'node:path'
import { Checks, serverLog, waitFor, waitForBatch } from './rehearsal.js'
import { makeRemoteWorld, type InProcessDaemonSetting, type RemoteWorld } from './remote-world.js'
import { answersOn, bootWorld, everyWitnessHoldsLeader, readPermitParams, recordAt, sessionOn, sessionTurn, shortEnough, transcriptIn, turnAnswered, type Held, type MakeWorld } from './remote-rehearsal.js'
import { TAKEOVER_ON, cutFile, takeoverFault, type TakeoverFault, type TakeoverStage, type WatchOnB } from './takeover-rehearsal.js'
import { carryTargetDir } from '../../src/core/standby/target-files.js'
import { parseStandbyWatchPointer, standbyWatchFiles } from '../../src/providers/standby-watch-files.js'
import { standDown, type StandDownStage, type StandDownWay } from './stand-down-rehearsal.js'
import { DEFAULT_PERMIT_PARAMS } from '../../src/core/leader/permit/types.js'

const said = (ids: string[], held: Held[]) => held.map((h, i) => `${ids[i]} #${h?.number} ${h?.kind} of ${h?.holder}`).join('; ')

/**
 * Who answered B while A was gone, from the witnesses' own records (each read where it is kept): cut off, A's own door
 * (w-a, served by A's server that runs on) takes B's record too; killed or asleep it answers nobody and still holds A's,
 * and B leads on the other two.
 */
async function whoAnsweredB(c: Checks, w: RemoteWorld, fault: TakeoverFault, validMs: number): Promise<void> {
  const label = `takeover (${fault})`
  const ids = w.witnessIds
  const read = () => Promise.all(ids.map((id) => recordAt(w.witnessRoot[id]!, w.walnutId, id)))
  const others = (held: Held[]) => held.every((h, i) => ids[i] === 'w-a' || h?.holder === w.b.id)
  if (fault === 'cut') {
    // B's grant went to a majority; w-a takes B's record by the grant or by a renew of B's (every renewEveryMs).
    const ok = await waitFor('w-a to hold B', async () => { const h = await read(); return h[ids.indexOf('w-a')]?.holder === w.b.id && others(h) }, validMs + 2 * DEFAULT_PERMIT_PARAMS.renewEveryMs, 1_000).then(() => true, () => false)
    c.add(`${label}: A's own door (w-a) still answers B while A is cut off: all three witnesses hold B (a majority without A)`, ok, said(ids, await read()))
    return
  }
  const held = await read()
  c.add(`${label}: A's door (w-a) answered nobody while A was ${fault === 'kill' ? 'killed' : 'asleep'}: it still holds A's record, B leads on w-b and w-k`, held[ids.indexOf('w-a')]?.holder === w.a.id && others(held), said(ids, held))
}

type WorldOpts = { portA: number; portB: number; inProcessDaemon: InProcessDaemonSetting; log: (s: string) => void; world?: MakeWorld; watchByDaemon?: boolean }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const lastLines = (t: string, n: number) => t.trim().split('\n').slice(-n).join(' | ')

/**
 * B's daemon's standby watch (daemon-standby-watch.ts), its files beside B's machine id: the pointer the batches'
 * receive keeps, the pid file of the child it runs, and that child's log. Nothing here starts or ends it.
 */
function daemonWatch(c: Checks, w: RemoteWorld, label: string): { watch: () => Promise<WatchOnB>; ended: () => Promise<void> } {
  const io = w.io(w.b)
  // Beside the machine id file B's daemon and its batches' receive run with (remote-world.ts watchByDaemon).
  const files = standbyWatchFiles({ HOME: w.b.dir, WALNUT_MACHINE_ID_FILE: w.b.idFile })
  const text = async () => (await io.op('text', files.log)) ?? ''
  const pid = async (): Promise<number | null> => { try { return (JSON.parse((await io.op('text', files.pid)) ?? '') as { pid?: number }).pid ?? null } catch { return null } }
  const running = async () => { const p = await pid(); return p !== null && p > 1 && await io.op('alive', p) }
  return {
    watch: async () => {
      const pointer = parseStandbyWatchPointer((await io.op('text', files.pointer)) ?? '')
      c.add(`${label}: B's watch pointer, beside its machine id, names B's standby folder (the batches' receive wrote it)`, !!pointer && path.resolve(pointer.standbyDir) === path.resolve(w.b.standbyDir), `${files.pointer}: ${JSON.stringify(pointer)}`)
      const up = await waitFor('B\'s daemon to start its watch', running, 60_000, 1_000).then(() => true, () => false)
      c.add(`${label}: B's daemon starts the standby watch by itself (its pid file names a live child; the rehearsal starts none)`, up, `${files.pid}: ${(await io.op('text', files.pid)) ?? 'none'}`)
      return { by: 'B\'s daemon\'s standby watch', text, end: async () => {} }
    },
    ended: async () => {
      const gone = await waitFor('B\'s daemon watch to end', async () => !(await running()), 90_000, 1_000).then(() => true, () => false)
      // Past the daemon's look (every 15 s): it starts none again on a folder a takeover made this machine lead from.
      await sleep(20_000)
      const again = await running()
      c.add(`${label}: B's daemon's watch ended once the takeover made B the leader, and none started again (20 s later)`, gone && !again,
        `${gone ? 'ended' : 'still running'}${again ? `; running again: ${await pid()}` : ''}; its log: ${lastLines(await text(), 2).slice(0, 300)}`)
    },
  }
}

/**
 * A session working in A's data home (Main, Ask Walnut and the routines run there): it answers on A, and a batch of
 * the sessions' records (the carry) reaches B after that. Once B leads: its row on B names B's home, its records
 * placed, its history in the folder Claude Code names there, and a turn on B answers, the turn on A in its history.
 */
/**
 * What A's logs say ended session `sid`'s CLI: the taken-over stop of A's server (boot.ts), A's daemon's sweep of a
 * handed-over home (daemon-handed-over-sweep.ts), or the last lines of A's daemon about it.
 */
async function howEnded(w: RemoteWorld, sid: string): Promise<string> {
  const io = w.io(w.a)
  const dir = path.join(w.a.dir, 'daemon')
  const names = ((await io.op('ls', dir).catch(() => null)) ?? []).filter((n) => /^daemon-.*\.log$/.test(n)).sort()
  const daemon = (await Promise.all(names.map((n) => io.op('text', path.join(dir, n)).catch(() => null)))).flatMap((t) => (t ?? '').split('\n')).filter((l) => l.includes(sid))
  const swept = daemon.find((l) => /handed-over home: the session is ended/.test(l))
  if (swept) return `A's daemon's sweep of the handed-over home: ${swept.slice(0, 240)}`
  const stop = (await serverLog(w.a, /taken over: the sessions in the data home are stopped here/).catch(() => []))[0]
  if (stop) return `A's server's taken-over stop: ${JSON.stringify(stop).slice(0, 240)}`
  return daemon.length ? `A's daemon's last lines about it: ${daemon.slice(-3).map((l) => l.slice(0, 200)).join(' | ')}` : 'no line of A names it'
}

function dataHomeSession(c: Checks, w: RemoteWorld, label: string, fault: TakeoverFault): { before: () => Promise<void>; onB: () => Promise<void>; leftOnA: () => Promise<void> } {
  const said = `ROUND takeover home on A ${fault}`
  let s: { taskId: string; sid: string } | null = null
  return {
    before: async () => {
      const taskId = (await w.api(w.a, 'POST', '/api/tasks', { title: 'A session in the data home', project: 'Rehearsal' })).json?.task?.id as string
      const t = await sessionTurn(w, w.a, { taskId, message: said, cwd: w.a.home })
      const ok = t.ok && await waitFor('the data-home session to answer on A', async () => ((await answersOn(w, w.a, t.sid)).get(`echo: ${said}`) ?? 0) > 0, 120_000).then(() => true, () => false)
      if (!c.add(`${label}: a session in A's data home answers there`, ok, t.why ?? t.sid)) return
      const since = Date.now()
      const batch = await waitForBatch(carryTargetDir(w.b.standbyDir), since, 180_000).catch(() => null)
      if (!c.add(`${label}: a batch of the sessions' records (the carry) reaches B after that answer`, batch !== null, `carry batch ${batch ?? 'none'} at ${carryTargetDir(w.b.standbyDir)}`)) return
      s = { taskId, sid: t.sid }
    },
    onB: async () => {
      if (!s) return
      const io = w.io(w.b)
      const row = await waitFor('the data-home session placed on B', async () => {
        const r = await sessionOn(w, w.b, s!.sid)
        return r?.cwd === w.b.home && r?.leaderSwitch?.moved?.records === 'placed' ? r : null
      }, 180_000, 1_000).catch(() => null)
      const file = transcriptIn(w.b, w.b.home, s.sid)
      const now = await sessionOn(w, w.b, s.sid)
      c.add(`${label}: the session in A's data home moved with the takeover: on B its folder is B's home, its records placed, its history in the folder Claude Code names there`,
        !!row && (!row.host || row.host === '__local__') && ((await io.op('text', file)) ?? '').includes(said),
        `cwd ${now?.cwd}; host ${now?.host ?? null}; records ${now?.leaderSwitch?.moved?.records ?? 'no stamp'}${now?.leaderSwitch?.why ? ` (${String(now.leaderSwitch.why).slice(0, 200)})` : ''}; transcript ${await io.op('size', file) ?? 'missing'} B at ${file}`)
      if (!row) return
      const next = `ROUND takeover home on B ${fault}`
      const a = await turnAnswered(w, w.b, s.taskId, s.sid, next)
      const t = (await io.op('text', file)) ?? ''
      c.add(`${label}: the session goes on on B, the same id, its turn on A in its history`, a.ok && t.includes(next) && t.includes(said), `${a.why}; ${a.echo.slice(0, 200)}`)
    },
    // At the end, A back as the standby: no process works in its old home (a cut or a sleep: its server stopped the
    // session's CLI when it learned it was taken over, boot.ts stopTakenOverSessions; a kill: the CLI outlived the
    // server, and A's daemon, which the standby keeps, ended it after adopting it, daemon-handed-over-sweep.ts).
    leftOnA: async () => {
      if (!s) return
      let left: unknown[] = []
      const gone = await waitFor('no process in A\'s old home', async () => (left = await w.io(w.a).op('processesIn', [w.a.home])).length === 0, 90_000, 2_000).then(() => true, () => false)
      c.add(`${label}: at the end no process works in A's old home (the data-home session's CLI ended on A)`, gone, `${JSON.stringify(left.slice(0, 5))}; how it ended: ${await howEnded(w, s.sid)}`)
    },
  }
}

/**
 * A world of its own with the takeover on, booted, A leading on the product's clocks: then `body` with A's server's
 * pid and the lease. The world stops at the end either way.
 */
async function inTakeoverWorld(root: string, c: Checks, label: string, opts: WorldOpts, times: Record<string, string>, notes: string[], body: (w: RemoteWorld, pidA: number, validMs: number, walnutId: string) => Promise<void>): Promise<void> {
  let w: RemoteWorld
  try {
    w = await (opts.world ?? makeRemoteWorld)(root, {
      portA: opts.portA, portB: opts.portB, log: opts.log, inProcessDaemon: opts.inProcessDaemon,
      takeover: { ...TAKEOVER_ON }, machineEnv: (m) => ({ WALNUT_LEADER_SWITCH_CUT_FILE: cutFile(m) }),
      ...(opts.watchByDaemon ? { watchByDaemon: true } : {}),
    })
  } catch (err) {
    c.add(`${label}: the world starts (every machine, daemon and link; leader_switch.takeover on)`, false, err instanceof Error ? err.message : String(err))
    return
  }
  try {
    opts.log(`--- ${label}: a world of its own, the takeover on`)
    if (!shortEnough(c, w)) return
    const boot: Record<string, string> = {}
    const booted = await bootWorld(c, w, { log: opts.log, times: boot, notes })
    for (const [k, v] of Object.entries(boot)) times[`${label}: ${k}`] = v
    if (!booted) return
    const pidA = await w.side(w.a).runningPid()
    const validMs = (await readPermitParams(w.a)).validMs
    if (!c.add(`${label}: A leads on the product's permit clocks (a ${(validMs / 1000).toFixed(0)} s lease), its server the rehearsal's own (the one process a fault signals)`, !!pidA && validMs === DEFAULT_PERMIT_PARAMS.validMs, `pid ${pidA}, lease ${validMs} ms`)) return
    await body(w, pidA!, validMs, booted.walnutId).catch((err: unknown) => {
      c.add(`${label}: ran to its end`, false, err instanceof Error ? err.stack ?? err.message : String(err))
    })
  } finally {
    await w.stop().catch(() => {})
  }
}

export async function rehearseRemoteTakeover(root: string, c: Checks, fault: TakeoverFault, opts: WorldOpts, times: Record<string, string>, notes: string[]): Promise<void> {
  const label = `takeover (${fault})`
  await inTakeoverWorld(root, c, label, { ...opts, watchByDaemon: true }, times, notes, async (w, pidA, validMs, walnutId) => {
    const watch = daemonWatch(c, w, label)
    const session = dataHomeSession(c, w, label, fault)
    const stage: TakeoverStage = {
      a: w.a, b: w.b, api: (...a) => w.api(...a), io: (m) => w.io(m), validMs, byHand: (m, l, t) => w.byHand(m, l, t),
      watchB: watch.watch,
      beforeFault: session.before,
      whileGone: async (f) => {
        await whoAnsweredB(c, w, f, validMs)
        await watch.ended()
        await session.onB()
      },
      atEnd: async () => {
        await everyWitnessHoldsLeader({ c, w, roles: { leader: w.b, other: w.a } }, label, walnutId)
        await session.leftOnA()
      },
    }
    await takeoverFault(c, stage, fault, pidA, times, opts.log)
  })
}

/**
 * The experiment turned off on the leader (stand-down-rehearsal.ts), in the same world: B's cut from A is A's copy
 * link and B's link to A (the doors stay: B reaches every witness), and each witness's record is read where it is kept.
 */
export async function rehearseRemoteStandDown(root: string, c: Checks, way: StandDownWay, opts: WorldOpts, times: Record<string, string>, notes: string[]): Promise<void> {
  const label = `stand-down (${way})`
  await inTakeoverWorld(root, c, label, opts, times, notes, async (w, pidA, validMs, walnutId) => {
    const stage: StandDownStage = {
      a: w.a, b: w.b, api: (...a) => w.api(...a), io: (m) => w.io(m), validMs, byHand: (m, l, t) => w.byHand(m, l, t),
      cutStandby: (cut) => { for (const l of [w.links.copy, w.links.bToA]) l.setMode(cut ? 'severed' : 'pass') },
      // host-off: w-b's service runs with the experiment off in its config copy; 'cut' also takes w-b's direct door and
      // w-k out of reach (for everyone: a door is one proxy), so A's stand-down needs w-b's answer over way c; 'mend'
      // brings the doors back (the experiment stays off there).
      hostOff: (step) => {
        if (step === 'cut' && !w.wayCExperiment(false)) return false
        for (const l of [w.links.doorB, w.links.doorK]) l.setMode(step === 'cut' ? 'drop-hold' : 'pass')
        return true
      },
      witnessRecords: async () => Promise.all(w.witnessIds.map(async (id) => {
        const h = await recordAt(w.witnessRoot[id]!, walnutId, id)
        return h ? { witness: id, number: h.number, kind: h.kind, holder: h.holder, ...(h.by ? { by: h.by } : {}), ...(h.progress?.by ? { stampedBy: h.progress.by } : {}) } : null
      })),
    }
    await standDown(c, stage, way, pidA, times, opts.log)
  })
}
