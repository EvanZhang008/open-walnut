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
 * Every machine is reached through its operations (machine-io.ts), so rehearsal (b) runs it with B on another computer.
 */
import { Checks, waitFor } from './rehearsal.js'
import { makeRemoteWorld, type InProcessDaemonSetting, type RemoteWorld } from './remote-world.js'
import { bootWorld, everyWitnessHoldsLeader, readPermitParams, recordAt, shortEnough, type Held, type MakeWorld } from './remote-rehearsal.js'
import { TAKEOVER_ON, cutFile, takeoverFault, type TakeoverFault, type TakeoverStage } from './takeover-rehearsal.js'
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

type WorldOpts = { portA: number; portB: number; inProcessDaemon: InProcessDaemonSetting; log: (s: string) => void; world?: MakeWorld }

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
  await inTakeoverWorld(root, c, label, opts, times, notes, async (w, pidA, validMs, walnutId) => {
    const stage: TakeoverStage = {
      a: w.a, b: w.b, api: (...a) => w.api(...a), io: (m) => w.io(m), validMs, byHand: (m, l) => w.byHand(m, l),
      whileGone: (f) => whoAnsweredB(c, w, f, validMs),
      atEnd: () => everyWitnessHoldsLeader({ c, w, roles: { leader: w.b, other: w.a } }, label, walnutId),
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
      a: w.a, b: w.b, api: (...a) => w.api(...a), io: (m) => w.io(m), validMs, byHand: (m, l) => w.byHand(m, l),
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
