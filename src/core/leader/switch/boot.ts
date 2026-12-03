/**
 * The server's boot step for the write permission (src/web/server.ts calls it right after
 * the single-instance lock). It reaches the permit only when ALL hold:
 *   - the experiment `switchable_leader` is on and config.yaml has a `leader_switch` section
 *     (the experiment alone is the standby copy, which needs no permission);
 *   - this server would boot as the leader (role() is 'leader');
 *   - it is not an ephemeral server, unless WALNUT_EPHEMERAL_LEADER_SWITCH=1 (an ephemeral
 *     server runs on a copy of the user's data with the user's config: it must never ask the
 *     user's witnesses for the permission).
 * Otherwise it returns null at once and nothing of the permit is imported.
 *
 * Whatever the experiment and the section say, a home a switch marked refuses to lead: the
 * handed-over marker, or a promotion the switch has not committed (records.ts). Turning the
 * experiment off, or deleting the section, must not bring a handed-over home back as a second
 * leader. server.ts calls this with the experiment off only when the home has a
 * `local/leader-switch/` folder (no home that never took part in a switch has one).
 *
 * A home that ran with the automatic takeover (its note `local/leader-switch/takeover-ran.json`, or its own progress
 * stamp in `cache/leader-progress.json`) stands down through the witnesses when the experiment goes off
 * (stand-down.ts): at a boot with it off (server.ts calls this then too, an exception to "nothing of the switch with
 * the experiment off" as a marked home is), and while this server runs (the experiment switched off in Settings).
 * Until a majority of the witnesses took that, its doors stay as the permit has them.
 *
 * A refusal because another machine leads (the marker, or a record of the witnesses naming
 * another holder) carries `standby`: server.ts then runs the home as a standby that leads
 * nothing (handed-over.ts) instead of exiting. server.ts checks the marker itself before the
 * boot touches the home, so the marker's refusal here is the backstop.
 */
import type { PermitRuntime } from './runtime.js'
import type { SendCounter } from './local-sends.js'
import type { HandedOverStandby } from './handed-over.js'

let current: { runtime: PermitRuntime; machine: string; trial: boolean; takeover?: boolean } | null = null

/** The running permit of this server (for its status route); null with the experiment off. */
export function currentLeaderPermit(): { runtime: PermitRuntime; machine: string; trial: boolean } | null {
  return current
}

/**
 * What counts the sends of a plugin placed on another machine (plugins/backend-leader-sends.ts), whichever this server has: the
 * permit's runtime when the leader switch is set up, else the solo send ledger (local-sends.ts), mounted here the first time a
 * placed plugin asks, so a Walnut that never places a plugin elsewhere writes nothing. Null where nothing may count: a restore
 * drill's trial server (its checker has no sender), a server on a copy of the person's data (its account doors are closed) and a
 * server that is stopping (its ledgers end their last writes first: closeSoloSendLedgers).
 * A ledger whose file could not be read just now (not damage) is not kept: the next ask reads it again.
 */
export async function currentSendCounter(home?: string): Promise<{ runtime: SendCounter; trial: boolean; open?: () => boolean } | null> {
  const doors = await import('./doors.js')
  if (current) return { runtime: current.runtime, trial: current.trial, open: () => doors.outwardDoorsOpen() }
  // Only the leader counts: a companion or a host replica never mounts a ledger of its own (its sends go through its leader).
  if (!(await import('../../plugins/solo-counting.js')).soloCounting()) return null
  if (soloClosing) return null
  const where = home ?? (await import('../../../constants.js')).WALNUT_HOME
  let open = solo.get(where)
  if (!open) {
    open = import('./local-sends.js').then((m) => m.SoloSendLedger.open(where))
    solo.set(where, open)
    // A ledger that could not be opened is not kept: the next ask opens it again, and no send passes meanwhile.
    open.catch(() => { if (solo.get(where) === open) solo.delete(where) })
  }
  const ledger = await open
  // A read that failed just now is no verdict: forget it, so the next ask reads the file again (this ask is refused by it).
  if (ledger.blockedBy() === 'error' && solo.get(where) === open) solo.delete(where)
  return { runtime: ledger, trial: false }
}

/**
 * The person checked a damaged solo send ledger and starts it again (the route POST /api/plugin-runtime/send-ledger/reset):
 * the permit's takeover of one (runtime.ts) or this server's own ledger, whichever is blocked. 'none' when none is.
 * Throws SoloLedgerUnreadable when the file cannot be read at all just now.
 */
export async function resetSoloSendLedger(by: string, home?: string): Promise<'kept' | 'cleared' | 'none'> {
  if (current) return current.runtime.resetSoloLedger(by)
  if (!(await import('../../plugins/solo-counting.js')).soloCounting()) return 'none'
  const where = home ?? (await import('../../../constants.js')).WALNUT_HOME
  const open = solo.get(where) ?? import('./local-sends.js').then((m) => m.SoloSendLedger.open(where))
  const ledger = await open
  if (!ledger.blocked()) return 'none'
  const how = await ledger.reset(by)
  solo.set(where, open)
  return how
}

const solo = new Map<string, Promise<import('./local-sends.js').SoloSendLedger>>()
/** The server is stopping: no ledger is opened or asked until its last writes landed (closeSoloSendLedgers). */
let soloClosing = false

/**
 * A stopping server takes no send from another machine from now on (every ledger refuses a begin and
 * currentSendCounter answers null, which the routes say as "waiting"), lets the writes asked so far end, and only then forgets
 * the ledgers, so the next server in this process reads the file as a new process would. A send that arrives during the stop
 * therefore never opens a second ledger beside the first one's last writes. Bounded: a stuck disk never holds a shutdown up,
 * and its ledgers then stay closed until their writes end.
 */
export async function closeSoloSendLedgers(budgetMs = 3_000): Promise<void> {
  const open = [...solo.values()]
  if (!open.length) return
  soloClosing = true
  const ended = Promise.all(open.map(async (p) => { try { await (await p).close() } catch { /* never opened: nothing to end */ } })).then(() => {
    solo.clear()
    soloClosing = false
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([ended, new Promise<void>((resolve) => { timer = setTimeout(resolve, budgetMs) })])
  clearTimeout(timer)
}

/** Tests: forget the ledgers opened in this process. */
export function _forgetSoloSendLedgersForTest(): void {
  solo.clear()
  soloClosing = false
}

/**
 * Why this server sends no standby batch now (standby/runner.ts mayBatch), or null. Only with the automatic takeover
 * on: a server that led and whose permission ran out ('lost': a sleep, a cut) may have been taken over with that very
 * copy, so it sends none until it holds again (or learns it was taken over). With the takeover off, nothing changes.
 */
export function batchRefusal(): string | null {
  if (!current?.takeover) return null
  const rt = current.runtime
  const st = rt.status().state
  // A switch's own final batch (handing over) and a trial are the switch's. Any other server sends only while it may act,
  // whether or not it led yet: one started again after a crash, still asking for the permission, may be the old leader
  // another machine took over from (its home is the tail, never the copy).
  if (st === 'handing-over' || st === 'handed-over' || st === 'trial') return null
  // By the permission's own clock, not the state a tick last set: a server back from a sleep asks before its first tick.
  return rt.mayAct() ? null : 'this server\'s write permission ran out: another machine may be taking over with the standby copy'
}

export class LeaderBootRefused extends Error {
  constructor(why: string, readonly standby?: HandedOverStandby) {
    super(`Walnut does not start as the leader: ${why}`)
    this.name = 'LeaderBootRefused'
  }
}

export interface LeaderBootInput {
  home: string
  flagOn: boolean
  isLeaderRole: boolean
  ephemeral: boolean
  /** A leader switch's trial start (server.ts reads WALNUT_LEADER_TRIAL, the one read of it). */
  trial?: boolean
  env?: NodeJS.ProcessEnv
  log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
  /** Tests: this machine's own daemon for the first lead's take-back (default the server's link to it). */
  ownDaemon?: import('./host-follow.js').OwnDaemon
  /**
   * The automatic takeover is on and another machine took the lead from this running server (runtime.ts onSuperseded):
   * its home is marked by now, and the server restarts as the standby (server.ts). Not called at boot: a boot that finds
   * another machine leading marks its home and refuses with its standby.
   */
  onSuperseded?: (o: { leader: string; why: string }) => void
  /** Tests: what stops the data home's sessions once another machine took over (default this server's runtime, home-session-runtime.ts homeStopDeps). */
  takenOverStopDeps?: () => Promise<Pick<import('./home-sessions.js').HomeStopDeps, 'list' | 'stop' | 'now'>>
  /** Tests: the whole taken-over stop's cap (default TAKEN_OVER_STOP_CAP_MS). */
  takenOverStopCapMs?: number
}

/** How long the whole taken-over stop may take (its store read and runtime link included) before the restart goes on. */
export const TAKEN_OVER_STOP_CAP_MS = 40_000

/**
 * Another machine leads now, learned while this server runs: the CLIs of its data home end through this machine's
 * runtime before it restarts as the standby (home-sessions.ts stopHomeSessionsTakenOver). Only once the home's marker
 * names that machine (written now or before), so the spawn guard refuses a start in the home meanwhile: an unmarked
 * home (the write failed, or the config does not name it as this machine's) stops nothing and restarts, and its boot
 * marks it. Capped as a whole (TAKEN_OVER_STOP_CAP_MS): whatever it finds or however it hangs, the restart follows.
 */
async function stopTakenOverSessions(input: LeaderBootInput, leader: string, record: number | undefined, capMs = TAKEN_OVER_STOP_CAP_MS): Promise<void> {
  const log = input.log ?? (() => {})
  const { readMarker } = await import('./records.js')
  if (readMarker(input.home)?.to !== leader) {
    log('warn', 'leader switch: taken over, but this home is not marked for the machine that leads: its sessions are not stopped here (the next boot marks it)', { leader })
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const capped = new Promise<'cap'>((resolve) => { timer = setTimeout(() => resolve('cap'), capMs); timer.unref?.() })
  const done = await Promise.race([stopTakenOverSessionsNow(input, leader, record, log).then(() => 'done' as const), capped])
  clearTimeout(timer)
  if (done === 'cap') log('warn', 'leader switch: taken over, but stopping the sessions in the data home did not end in time: the server restarts as the standby anyway', { leader, capMs })
}

async function stopTakenOverSessionsNow(input: LeaderBootInput, leader: string, record: number | undefined, log: NonNullable<LeaderBootInput['log']>): Promise<void> {
  try {
    const [{ stopHomeSessionsTakenOver, TAKEN_OVER_STOP_MS }, deps] = await Promise.all([
      import('./home-sessions.js'),
      input.takenOverStopDeps ? input.takenOverStopDeps() : import('./home-session-runtime.js').then((m) => m.homeStopDeps(input.home)),
    ])
    const r = await stopHomeSessionsTakenOver({ home: input.home, leader, ...(record !== undefined ? { record } : {}), budgetMs: TAKEN_OVER_STOP_MS, deps })
    if (r.failed.length) log('warn', 'leader switch: taken over, but not every session in the data home stopped here: each one that still runs goes on with no leader of its own', { leader, record, rows: r.rows, stopped: r.stopped, failed: r.failed.slice(0, 20), ms: r.ms })
    else if (r.rows) log('info', 'leader switch: taken over: the sessions in the data home are stopped here (they go on on the new leader)', { leader, record, rows: r.rows, ms: r.ms })
  } catch (err) {
    log('warn', 'leader switch: taken over, but the sessions in the data home could not be stopped here', { leader, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * With the automatic takeover on, a home whose witnesses name another machine is a data home another machine took over
 * (no switch handed it over: that would have marked it first). It gets the handed-over marker, `takeover` set, so it
 * never leads again on its own and every guard of a handed-over home holds (git, the daemon's starts, the standby).
 * Only this machine's own leader home of leader_switch.machines, and never a switch's trial or commit start.
 */
async function markSuperseded(home: string, settings: import('./settings.js').LeaderSwitchSettings, me: string, leader: string, record: number | undefined, log: LeaderBootInput['log']): Promise<boolean> {
  const path = await import('node:path')
  const self = settings.machines.find((m) => m.id === me)
  if (!self || self.home !== path.resolve(home)) return false
  const { readMarker, writeMarker, supersededMarker } = await import('./records.js')
  if (readMarker(home)) return false
  const doors = settings.machines.find((m) => m.id === leader)?.doors
  writeMarker(home, supersededMarker({ to: leader, ...(record !== undefined ? { record } : {}), ...(doors ? { leaderDoors: doors } : {}) }))
  log?.('warn', 'leader switch: another machine took over the lead of this Walnut while this server was gone; this home is marked and runs as its standby', { leader, record })
  return true
}

async function takeBackLeftovers(input: LeaderBootInput, machine: string): Promise<void> {
  const log = input.log ?? (() => {})
  try {
    const { takeBackSwitchLeftovers } = await import('./host-follow.js')
    const r = await takeBackSwitchLeftovers({ home: input.home, machine, ...(input.ownDaemon ? { daemon: input.ownDaemon } : {}) })
    if (!r.ok) log('warn', 'leader switch: what a switch left on this machine was not all taken back', { why: r.why })
    else if (r.console || r.hostService || r.credential || r.credentialFile) log('info', 'leader switch: this home leads: what a switch left on this machine is taken back', { console: r.console, hostService: r.hostService, credential: r.credential, credentialFile: r.credentialFile })
  } catch (err) {
    log('warn', 'leader switch: what a switch left on this machine was not all taken back', { error: err instanceof Error ? err.message : String(err) })
  }
}

export async function leaderPermitAtBoot(input: LeaderBootInput): Promise<PermitRuntime | null> {
  const env = input.env ?? process.env
  if (!input.isLeaderRole) return null
  if (input.ephemeral && env.WALNUT_EPHEMERAL_LEADER_SWITCH !== '1') return null
  const commit = Number(env.WALNUT_LEADER_SWITCH_COMMIT)
  const commitHandover = Number.isInteger(commit) && commit > 0 ? commit : undefined
  // Set only by the takeover job with the record it takes over (takeover-job.ts): a grant over it, not a renew on a handover.
  // Or by the target job's --resume of a commit it could not read, after its final mark: 'forward' (runtime.ts).
  const kind = env.WALNUT_LEADER_SWITCH_COMMIT_KIND
  const commitKind = commitHandover !== undefined && (kind === 'takeover' || kind === 'forward') ? kind : undefined
  const until = Number(env.WALNUT_LEADER_SWITCH_COMMIT_UNTIL)
  const commitUntil = commitHandover !== undefined && Number.isSafeInteger(until) && until > 0 ? until : undefined
  const trial = input.trial === true
  const { readMarker, markerRefusal, promotionRefusal } = await import('./records.js')
  const marker = readMarker(input.home)
  if (marker) throw new LeaderBootRefused(markerRefusal(marker), (await import('./handed-over.js')).handedOverAtBoot({ home: input.home, env }) ?? undefined)
  const unfinished = promotionRefusal(input.home, { trial, commit: commitHandover !== undefined })
  if (unfinished) throw new LeaderBootRefused(unfinished)
  // A switch's trial or commit start must run with its doors guarded: without the permit it
  // would be a full server with nothing closed (plugins, sessions, routines, mail).
  const switchStart = trial || commitHandover !== undefined
  // The experiment off on a home that ran with the automatic takeover: it leads with the permit until it stood down.
  let standingDown = false
  if (!input.flagOn) {
    if (switchStart) throw new LeaderBootRefused('a leader switch started this server, but the experiment switchable_leader is off in its config: it would run with no outward door closed')
    if (!(await import('./stand-down.js')).ranTakeoverHere(input.home, env)) return null
    standingDown = true
  }
  const { readHomeSwitchConfig } = await import('./settings.js')
  const cfg = readHomeSwitchConfig(input.home, { withFlagOff: standingDown })
  if (!cfg.settings) {
    if (switchStart) throw new LeaderBootRefused(`a leader switch started this server, but its config has no usable leader_switch section (${cfg.problem ?? 'none'}): it would run with no outward door closed`)
    // It cannot reach the witnesses to stand down: closed, never open on a guess (stand-down.ts).
    if (standingDown) await (await import('./stand-down.js')).cannotStandDown(input.home, cfg.problem ?? 'none', input.log)
    return null
  }
  /** The automatic takeover runs here (stamps, registered slots, the settling of a takeover's tail): never while standing down. */
  const takeoverOn = !!cfg.settings.takeover && !standingDown
  // A forwarded begin kept for a switch that is over (its job died before it removed it): gone at this boot. A
  // handed-over home never gets here (its marker refused it above), so it stays as it was.
  if (!switchStart) {
    const [{ dropForwardedBegins }, { readSwitchState, SOURCE_FINAL }] = await Promise.all([import('./leader-relay-door.js'), import('./flow.js')])
    const st = readSwitchState(input.home)
    const gone = dropForwardedBegins(input.home, st ? { id: st.id, ended: SOURCE_FINAL.has(st.step) } : null)
    if (gone.length) input.log?.('info', 'leader switch: kept forwarded begins of switches that are over removed', { switchIds: gone })
  }
  const { permitHolderId, machineIdFile, leaderInstanceLockPath } = await import('./machine-id.js')
  const id = permitHolderId(env)
  if (!id) throw new LeaderBootRefused(`leader_switch is set up but this machine has no id (${machineIdFile(env)}): without one it cannot hold the write permission`)
  if (!cfg.settings.machines.some((m) => m.id === id)) throw new LeaderBootRefused(`this machine (${id}) is not one of leader_switch.machines`)
  const { startPermitRuntime } = await import('./runtime.js')
  let rt: import('./runtime.js').PermitRuntime | undefined
  let follow: { stop(): void } | null = null
  let followStopped = false
  // WALNUT_LEADER_SWITCH_COMMIT: set only by `walnut leader switch` when it starts the new
  // leader after the trial; the number of the handover to this machine it may renew on.
  // From the runtime's first round on, an act that can cut a host's or a witness's link waits for a switch's commit to
  // stand (doors.ts assertLinkCutDoor): one the commit needs may be reached over that very link (the witness relay).
  // A boot that throws leaves it for the next boot, which clears it (server.ts setOutwardDoorChecker(null)).
  const [moved, doorsNow] = await Promise.all([import('./moved-home.js'), import('./doors.js')])
  doorsNow.setSwitchCommitGate(moved.switchCommitGate(input.home, await moved.permitSeenNow(), (open) => input.log?.('info', doorsNow.SWITCH_COMMIT_GATE_OPEN_LINE, open)))
  rt = await startPermitRuntime({
    home: input.home,
    holderId: id,
    settings: cfg.settings,
    trial,
    lockPath: leaderInstanceLockPath(env),
    ...(commitHandover !== undefined ? { commitHandover } : {}),
    ...(commitUntil !== undefined ? { commitUntil } : {}),
    ...(commitKind ? { commitKind } : {}),
    ...(standingDown ? { standDown: true } : {}),
    ...(cfg.settings.takeover || standingDown ? {
      onSuperseded: ({ leader, why, record }: { leader: string; why: string; record?: number }) => {
        // The standing record that named the other machine (as the boot path marks), never this machine's own last one.
        void markSuperseded(input.home, cfg.settings!, id, leader, record, input.log)
          .catch((err: unknown) => input.log?.('warn', 'leader switch: the home another machine took over could not be marked', { error: err instanceof Error ? err.message : String(err) }))
          .then(() => stopTakenOverSessions(input, leader, record, input.takenOverStopCapMs))
          .finally(() => input.onSuperseded?.({ leader, why }))
      },
    } : {}),
    log: input.log,
    // The first time this server leads (at boot, or later from waiting): what a switch left on this
    // machine goes (host-follow.ts takeBackSwitchLeftovers). In the background: it waits for this
    // server's link to its own daemon, and nothing waits for it.
    onFirstLead: () => {
      void takeBackLeftovers(input, id)
      // An automatic takeover made this home the leader's: say so, and settle the old leader's tail once it is back.
      if (!follow && !trial && !standingDown) {
        follow = { stop: () => { followStopped = true } }
        void import('./takeover-settle.js').then((m) => {
          if (followStopped) return
          follow = m.followTakeovers({ home: input.home, me: id, runtime: () => rt, ...(input.log ? { log: input.log } : {}) })
        })
      }
    },
  })
  if (rt.decision.kind === 'refuse') {
    await rt.stop()
    doorsNow.setSwitchCommitGate(null)
    // The standby this becomes holds no link to a host (witness-transport.ts: none is opened before the runtime leads).
    await (await import('./witness-transport.js')).closeWitnessLinks()
    const d = rt.decision
    // Taken over while this server was gone (the automatic takeover on, not a switch's start): marked, then the
    // marker's standby, which stays one when the witnesses cannot be reached at a later boot.
    if (d.leader && (cfg.settings.takeover || standingDown) && !switchStart && await markSuperseded(input.home, cfg.settings, id, d.leader, d.record?.number, input.log)) {
      const marked = readMarker(input.home)
      throw new LeaderBootRefused(marked ? markerRefusal(marked) : d.why, (await import('./handed-over.js')).handedOverAtBoot({ home: input.home, env }) ?? undefined)
    }
    throw new LeaderBootRefused(d.why, d.leader ? (await import('./handed-over.js')).standbyForRecord({ home: input.home, env, leader: d.leader, record: d.record, why: d.why }) : undefined)
  }
  const started = rt
  current = { runtime: started, machine: id, trial: started.decision.kind === 'trial', ...(takeoverOn ? { takeover: true } : {}) }
  // With the automatic takeover a routine's slot and a trigger's fire are registered too (doors.ts setRegisteredOpKinds): never run twice.
  const doors = await import('./doors.js')
  doors.setPermitMounted(true)
  doors.setRegisteredOpKinds(takeoverOn ? ['cron-fire', 'trigger-fire'] : [])
  // A leader's handovers take its hosts along (host-follow-steps.ts); a trial start hands nothing over, nor a stand-down.
  if (!current.trial && !standingDown) (await import('./handover-host-steps.js')).setHandoverHostSteps((await import('./host-follow-steps.js')).hostFollowSteps)
  // Way c over this server's door too: a host that dialed it answers its witness on that socket.
  const unreach = await (await import('./witness-transport.js')).reachDialedHosts()
  const stop = rt.stop
  // The experiment switched off while this server runs (Settings): the stand-down then, as at a boot with it off.
  const { standDownHere, standDownWhenExperimentOff } = await import('./stand-down.js')
  const offWatch = takeoverOn && !current.trial ? standDownWhenExperimentOff(input.home, () => standDownHere({ runtime: started, home: input.home, me: id, log: input.log })) : null
  rt.stop = () => { if (current?.runtime === started) { current = null; doors.setPermitMounted(false) } doors.setSwitchCommitGate(null); unreach(); follow?.stop(); offWatch?.stop(); doors.setRegisteredOpKinds([]); void import('./handover-host-steps.js').then((m) => m.setHandoverHostSteps(null)); return stop() }
  input.log?.('info', 'leader permit at boot', { decision: rt.decision.kind, ...(rt.decision.kind === 'waiting' ? { why: rt.decision.why } : {}), ...(standingDown ? { standingDown: true } : {}) })
  if (standingDown) void standDownHere({ runtime: started, home: input.home, me: id, log: input.log })
  return rt
}
