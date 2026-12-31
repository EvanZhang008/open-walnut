/**
 * walnut-trigger, the store: the triggers this host holds for each Walnut (armed and draining),
 * their files (triggers.json per Walnut, one state file per trigger), and how a fire or a check
 * reaches the Walnut's sockets. The runs (daemon-trigger-runs.ts), the set (daemon-trigger-set.ts)
 * and the other commands (daemon-trigger-commands.ts) act on this store.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts); its walnut-scope fold,
 * its Demo quiesce and its offline host read the maps here too. The code is the runtime's as it
 * was; deps carry the runtime's own names.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { LimitKill, PendingFire, TriggerCheckedEvent, TriggerDef, TriggerHostState } from './trigger-check-core.js'
import { checksToResend, settleChecksOnWire, type CheckOnWire, type CheckWireView } from './trigger-unsent-checks.js'
import { DaemonSessionGate } from './daemon-cron-runtime.js'
import { armFilePoolDeadline } from './file-pool-deadline.js'
import { DIR_PASS_CONCURRENCY, eachInBatches } from './daemon-core.js'
import { createStateFileWriter } from './state-file-writer-core.js'
import { setAwakeTimeout, type AwakeTimer } from '../lib/awake-deadline.js'
import { trackInFlight } from '../utils/in-flight.js'
import type { createWalnutScope } from './walnut-scope-core.js'
import type { DaemonEnv, DaemonLog, DaemonSendEvent, HostTriggerJudge } from './daemon-module-deps.js'

/** The runtime's socket as the triggers see it: the Walnut it configured triggers for. */
export interface TriggerSocket { data?: { triggerScope?: string; readThroughAt?: number } }

export interface ArmedTrigger {
  /** The Walnut whose set holds it ('' = a push that named none). */
  home: string
  def: TriggerDef
  state: TriggerHostState
  nextRunAtMs: number
  running: boolean
  /**
   * When each pending fire was last put on the wire, by seq. In-memory only: a
   * restarted daemon has no marks and re-sends every pending fire once, which is
   * exactly what at-least-once wants.
   */
  fireSentAt: Map<number, number>
  /** Each kept check report on the wire, by its time (trigger-unsent-checks.ts). In-memory only, as fireSentAt. */
  checksOnWire?: Map<number, CheckOnWire>
  /** When this daemon armed it: fires left from before give the server a fresh grace. */
  armedAtMs: number
  /**
   * A failure was put down to this host sleeping or waking (checkStrainOf) and no check has passed since:
   * the next such failure counts, as the server counts it (trigger-apply.ts strainExcusedAtMs). In-memory only.
   */
  strainExcused?: boolean
  /** Its last check was stopped at its time limit (trigger-check-core.ts othersOutOfTime). In-memory only. */
  limitKill?: LimitKill
  /** Since when its failures in a row are put down to this host being slow (host_slow). In-memory only. */
  hostSlowSinceMs?: number
}

/**
 * `push`: the hash the server named with the set it last pushed (triggers-probe-v1) and that set
 * as it came, kept on disk. A probe with that name configures it again from the copy, checked by
 * this daemon's own rules as a push would be, so a reconnect or a restart or update of either
 * side sends no set (90 to 350 KB a connection, 2026-11-13).
 */
export interface TriggerScope { configured: TriggerDef[]; hash: string | null; inherited?: boolean; push?: { hash: string; raw: unknown[] } }

export interface DaemonTriggerStoreDeps<W extends TriggerSocket> {
  /** The trigger logic this area runs on (daemon-module-deps.ts HostTriggerJudge), passed in by the runtime. */
  judge: HostTriggerJudge
  daemonEnv: DaemonEnv
  DAEMON_DIR: string
  HOME_DIR: string
  /** A service set's runtime: the set and the state live in its state dir. */
  SERVICE_MODE: boolean
  DAEMON_STATE_DIR: string | undefined
  /** The production daemon dir: the state is kept under HOME, which a reboot keeps. */
  IS_PROD_DAEMON_DIR: boolean
  /** Each Walnut's own dir under the runtime's (one set per Walnut). */
  walnutScope: ReturnType<typeof createWalnutScope>
  /** The Walnut each trusted socket speaks for. */
  gatewayClientHomes: WeakMap<W, string>
  /** The runtime's sockets, and which are a Walnut server's (a fire goes only to those). */
  wsClients: ReadonlySet<W>
  isServerClient: (ws: W) => boolean
  sendEvent: DaemonSendEvent<W>
  logMsg: DaemonLog
  /**
   * A runtime inside a server's process, whose thread is the web server's: the prune of the state
   * files nobody owns reads their ages off the thread (pruneTriggerStateFiles). Absent: a program
   * of its own, which reads them at once, as it always did.
   */
  agesOffThread?: boolean
  /**
   * With agesOffThread: a pass begins once this has settled (the runtime's start has ended), so
   * the start's own reads and children do not share the file pool and the thread with it.
   */
  pruneAfter?: Promise<unknown>
}

export function createDaemonTriggerStore<W extends TriggerSocket>(deps: DaemonTriggerStoreDeps<W>) {
  const { daemonEnv, DAEMON_DIR, HOME_DIR, SERVICE_MODE, DAEMON_STATE_DIR, IS_PROD_DAEMON_DIR, walnutScope, gatewayClientHomes, wsClients, isServerClient, sendEvent, logMsg } = deps
  const { coerceHostState, emptyHostState, triggerStateFileName, TRIGGER_STATE_TTL_MS } = deps.judge

  // ── walnut-trigger: the daemon owns the clock and runs the check ──
  // A trigger is a routine whose `check` is a shell command this host runs on a
  // cadence (docs/plan/walnut-trigger.md). Ownership: daemon = when and whether,
  // server = who and what. The set arrives via triggers.configure and is persisted
  // to triggers.json, so checks keep polling while the server is down or the
  // tunnel flaps; per-trigger dedup/cursor state lives in trigger-state/<id>.json.
  // Fires are at-least-once: each stays in the state's pendingFires until the
  // server sends triggers.ack, and every armed trigger's pending set is replayed
  // after a successful configure (the reconnect path) AND on a slow clock until it
  // is acked. Every fire carries (epoch, seq) — the epoch is minted with the state
  // file, so the server can tell a genuinely new numbering from a replay. Trigger
  // events NEVER go to a bridge client — a fire carries host data and only the
  // trusted SSH-tunneled walnut server may receive it. Who delivers a fire is
  // decided HERE: a server claims each fire it receives (triggers.claim), and a
  // fire no server claimed within the grace whose def names a task with a live
  // session of the same Walnut on this host is written into that session by this
  // daemon (deliverUnclaimedFires), then replayed with `host` set so the server
  // only records it.
  //
  // One set per Walnut (walnut-scope-core.ts): a push names its Walnut (`home`) and
  // replaces only that Walnut's set, its fires go only to that Walnut's sockets, and
  // its files sit under walnuts/<key>/. A push with no home (a server older than the
  // split) is the unnamed scope, kept in the files and with the fan-out it always had.
  const TRIGGERS_BASE_DIR = SERVICE_MODE && DAEMON_STATE_DIR ? DAEMON_STATE_DIR : DAEMON_DIR
  const TRIGGERS_FILE = path.join(TRIGGERS_BASE_DIR, 'triggers.json')
  // Each trigger's memory (the ids it reported, its script's state, its unacked
  // fires) must outlive a reboot, and the production runtime dir does not: macOS
  // empties /tmp at boot. On 2026-10-06 one reboot made a watch re-report all eight
  // items it had already reported, run ten hours early, and restart the week its
  // script was counting. So the production daemon keeps it under HOME, beside the
  // streams (the set itself, triggers.json, is re-pushed by the server at every
  // connect). A service daemon keeps its state dir; an isolated dir (tests,
  // ephemeral servers) keeps it inside itself, so nothing crosses between Walnuts.
  // WALNUT_TRIGGER_STATE_DIR is for TESTS ONLY.
  const PROD_TRIGGER_STATE_DIR = path.join(HOME_DIR, '.open-walnut', 'tmp', 'trigger-state')
  const TRIGGER_STATE_DIR = SERVICE_MODE && DAEMON_STATE_DIR
    ? path.join(DAEMON_STATE_DIR, 'trigger-state')
    : daemonEnv.WALNUT_TRIGGER_STATE_DIR || (IS_PROD_DAEMON_DIR ? PROD_TRIGGER_STATE_DIR : path.join(DAEMON_DIR, 'trigger-state'))
  /** Where a trigger's file may sit from before it moved; read once, then moved. */
  const LEGACY_TRIGGER_STATE_DIRS = [...new Set([
    path.join(DAEMON_DIR, 'trigger-state'),
    ...(IS_PROD_DAEMON_DIR ? [PROD_TRIGGER_STATE_DIR] : []),
  ])].filter((dir) => path.resolve(dir) !== path.resolve(TRIGGER_STATE_DIR))
  const TRIGGER_TICK_MS = 5_000

  /** Keyed by triggerKey(home, id), so two Walnuts may even use one id. */
  const armedTriggers = new Map<string, ArmedTrigger>()
  /**
   * Clocks the server took back while fires of theirs were still unacked. No slot
   * runs, but each fire keeps replaying, answers claims and acks, and may still be
   * delivered here, until the server has recorded it: a run the host delivered is
   * the routine's history, one nobody took is the server's to run. triggers.json
   * keeps them, so a restart goes on replaying.
   */
  const drainingTriggers = new Map<string, ArmedTrigger>()

  /** The map key of a Walnut's trigger: the unnamed scope keeps the plain id it always had. */
  function triggerKey(home: string, id: string): string {
    return home ? home + '\u0000' + id : id
  }

  /** The armed or draining entry of a trigger: what replays, claims, acks and host deliveries act on. */
  function heldTrigger(home: string, id: string): ArmedTrigger | undefined {
    const key = triggerKey(home, id)
    return armedTriggers.get(key) ?? drainingTriggers.get(key)
  }

  /**
   * The entry a Walnut's command is about. The unnamed copy an older daemon left
   * (inherited) still fans its fires out to every server, so any Walnut may claim and
   * ack those, as before; the claim's owner check still guards the delivery.
   */
  function triggerFor(home: string, id: string): ArmedTrigger | undefined {
    return heldTrigger(home, id) ?? (home && triggerScopes.get('')?.inherited ? heldTrigger('', id) : undefined)
  }

  /** Every entry whose fires still go to the server (of one Walnut when `home` is given). */
  function fireHolders(home?: string): ArmedTrigger[] {
    const all = [...armedTriggers.values(), ...drainingTriggers.values()]
    return home === undefined ? all : all.filter((e) => e.home === home)
  }
  /**
   * Seqs this host is writing into a session right now, by triggerKey (claims
   * answer `busy`). Keyed by id, not held on the entry: a configure that re-arms
   * the trigger mid-write must not make its fires claimable.
   */
  const hostDeliveriesInFlight = new Map<string, Set<number>>()
  /**
   * The seqs of new fires whose state is not on disk yet, by triggerKey (as hostDeliveriesInFlight,
   * so a re-arm mid-write, which makes a new entry from the unsaved state, still holds them back): no
   * replay sends them; each goes once its write lands (daemon-trigger-runs.ts sendFireOnceSaved).
   */
  const firesBeingSaved = new Map<string, Set<number>>()
  function fireBeingSaved(home: string, id: string, seq: number): boolean {
    return firesBeingSaved.get(triggerKey(home, id))?.has(seq) === true
  }
  /** A takeover moved a trigger to another home (takeInheritedTriggers): its marks go with it. */
  function rekeyFiresBeingSaved(from: string, to: string, id: string): void {
    const seqs = firesBeingSaved.get(triggerKey(from, id))
    if (!seqs) return
    firesBeingSaved.delete(triggerKey(from, id))
    for (const seq of seqs) markFireSaving(to, id, seq, true)
  }
  function markFireSaving(home: string, id: string, seq: number, saving: boolean): void {
    const key = triggerKey(home, id)
    const seqs = firesBeingSaved.get(key)
    if (saving) { if (seqs) seqs.add(seq); else firesBeingSaved.set(key, new Set([seq])) }
    else if (seqs) { seqs.delete(seq); if (!seqs.size) firesBeingSaved.delete(key) }
  }
  /**
   * The entries whose check process is running right now. Held apart from the maps:
   * a configure that disarms a trigger mid-check deletes its entry from armedTriggers
   * while the script still runs, and triggers.state.snapshot must still see it.
   * runTrigger adds before the spawn and removes in its finally.
   */
  const triggerChecksRunning = new Set<ArmedTrigger>()
  /**
   * Per Walnut: the set as its server last sent it (or as its triggers.json kept it),
   * and that set's hash. What is armed is this set with the pauses, resumes and
   * deletes a session made here while its Walnut was away (offlineHost.triggerHolds),
   * until the server has taken them. `inherited`: the unnamed copy loaded from a file
   * an older daemon wrote (no `scoped` marker), the one global set of whichever Walnut
   * pushed last; the first named push takes over its triggers (takeInheritedTriggers).
   */
  const triggerScopes = new Map<string, TriggerScope>()
  function triggerScopeOf(home: string): TriggerScope {
    let scope = triggerScopes.get(home)
    if (!scope) { scope = { configured: [], hash: null }; triggerScopes.set(home, scope) }
    return scope
  }

  const triggersConfigureGate = new DaemonSessionGate()

  /**
   * Every trigger file this store writes (each trigger's state, its shared copy, each Walnut's
   * triggers.json) goes through one writer, off the thread (state-file-writer-core.ts): the newest
   * content per file, one write in flight per file. Reads ask it first (unsaved), so the newest
   * state wins over the file; what must be on disk before it is said (a fire on the wire, a host
   * delivery's batch id, a configure's or a claim's reply) waits for its write; and the runtime's
   * stop writes what is still queued (flushTriggerWrites), so a restart loses nothing.
   */
  const stateFiles = createStateFileWriter({
    fs, dirname: path.dirname, armDeadline: armFilePoolDeadline,
    log: (level, msg, meta) => logMsg(level, msg, meta),
  })

  /** Where a Walnut's trigger memory is kept: the unnamed scope keeps the old dir. */
  function triggerStateDirOf(home: string): string {
    return walnutScope.dirFor(TRIGGER_STATE_DIR, home)
  }

  function triggerStatePath(home: string, id: string): string {
    return path.join(triggerStateDirOf(home), triggerStateFileName(id))
  }

  /** A file with a write still queued is as new as that write was asked (and gone when its removal is queued). */
  function mtimeOf(file: string): number | undefined {
    const pending = stateFiles.unsaved(file)
    if (pending !== undefined) return pending === null ? undefined : stateFiles.pendingSince(file)
    try { return fs.statSync(file).mtimeMs } catch { return undefined }
  }

  /** A state file's newest content: what is still queued for it, else what the file holds. */
  function readStateText(file: string): string {
    const pending = stateFiles.unsaved(file)
    if (pending === null) throw Object.assign(new Error('ENOENT: removal queued'), { code: 'ENOENT' })
    return pending ?? fs.readFileSync(file, 'utf-8')
  }

  /** Another named Walnut already keeps the shared copy of this id. */
  function sharedByAnother(home: string, id: string): boolean {
    for (const map of [armedTriggers, drainingTriggers]) {
      for (const e of map.values()) if (e.home && e.home !== home && e.def.id === id && e.state.sharedCopy) return true
    }
    return false
  }

  function readTriggerState(home: string, id: string, nowMs: number): TriggerHostState {
    const own = triggerStatePath(home, id)
    let mine: TriggerHostState | null = null
    try {
      mine = coerceHostState(JSON.parse(readStateText(own)), nowMs)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return emptyHostState(nowMs)
    }
    // A trigger this Walnut took over keeps the shared copy too, and a downgraded daemon
    // may have run it there since: the newer of the two is its memory. Only while the
    // unnamed set does not run that trigger itself.
    if (mine?.sharedCopy && home && !heldTrigger('', id)) {
      const shared = path.join(TRIGGER_STATE_DIR, triggerStateFileName(id))
      if ((mtimeOf(shared) ?? 0) > (mtimeOf(own) ?? 0) + 1) {
        try {
          const state = coerceHostState(JSON.parse(readStateText(shared)), nowMs)
          state.sharedCopy = true
          void persistTriggerState(home, id, state)
          logMsg('info', 'trigger state read back from the shared copy', { id, scope: walnutScope.label(home) })
          return state
        } catch { /* unreadable: keep this Walnut's own */ }
      }
    }
    if (mine) return mine
    // Not here yet: an older daemon wrote it to the shared dir (a named Walnut's first
    // push after a reboot left no set to inherit) or to an older dir, and the upgrade
    // itself must not re-fire everything it had reported. The unnamed scope moves it
    // from an older dir, as it always did; a named Walnut copies it, keeps the shared
    // copy current from now on, and leaves it to a Walnut that already does.
    const from = !home ? LEGACY_TRIGGER_STATE_DIRS
      : heldTrigger('', id) || sharedByAnother(home, id) ? [] : [TRIGGER_STATE_DIR, ...LEGACY_TRIGGER_STATE_DIRS]
    for (const dir of from) {
      const legacy = path.join(dir, triggerStateFileName(id))
      let raw: unknown
      try { raw = JSON.parse(readStateText(legacy)) } catch { continue }
      const state = coerceHostState(raw, nowMs)
      if (home) state.sharedCopy = true
      const written = persistTriggerState(home, id, state)
      // The older copy goes once this one is on disk. A reply that waits for this trigger's writes
      // (a configure) waits for that removal too, so what it answers has one copy (movesInFlight).
      if (!home) {
        const move = written.then((ok) => ok && stateFiles.remove(legacy)).then((removed) => {
          if (removed) logMsg('info', 'trigger state moved to its durable dir', { id, from: dir, to: triggerStateDirOf(home) })
        })
        let moves = movesInFlight.get(id)
        if (!moves) movesInFlight.set(id, moves = new Set())
        trackInFlight(moves, move)
      }
      return state
    }
    // A new trigger of a named Walnut keeps the shared copy from its first check too, so a
    // downgraded daemon, which reads only the shared dir, remembers what it reported.
    const fresh = emptyHostState(nowMs)
    if (home && !heldTrigger('', id) && !sharedByAnother(home, id)) fresh.sharedCopy = true
    return fresh
  }

  /**
   * Save a trigger's state: taken as it is now, written off the thread (stateFiles). Resolves when
   * the write that covers it ended, true when the file landed. In-memory state stays authoritative
   * for this daemon's life; a persist failure only costs the dedup set across a restart, so it is
   * logged rather than fatal.
   */
  function persistTriggerState(home: string, id: string, state: TriggerHostState): Promise<boolean> {
    const file = triggerStatePath(home, id)
    const meta = { id, scope: walnutScope.label(home) }
    const saved = stateFiles.write(file, { text: JSON.stringify(state), mkdir: true, failMsg: 'trigger state persist failed', meta })
    // The same memory where an older daemon reads it, for the Walnut that took it over, in that file's
    // own queue (the unnamed scope's writes of it stay in order), with this Walnut's own mtime, so only
    // an older daemon's later write reads as newer.
    if (home && state.sharedCopy && !heldTrigger('', id)) {
      void stateFiles.write(path.join(TRIGGER_STATE_DIR, triggerStateFileName(id)), {
        text: JSON.stringify({ ...state, sharedCopy: undefined }), mkdir: true, failMsg: 'trigger shared copy write failed', meta, sameMtimeAs: file,
      })
    }
    return saved
  }

  /** Each older copy's move still under way (its new copy writing, then its removal), by trigger id. */
  const movesInFlight = new Map<string, Set<Promise<void>>>()

  /** How long a reply waits for the writes it promises (a configure, a snapshot): never for good. */
  const TRIGGER_WRITES_WAIT_MS = 10_000

  /**
   * Resolves true once the trigger file writes asked for before the call (every file, or those of
   * one trigger id in any scope) have landed; false after TRIGGER_WRITES_WAIT_MS or when one failed,
   * logged.
   */
  async function triggerWritesLanded(opts: { id?: string } = {}): Promise<boolean> {
    const name = opts.id !== undefined ? triggerStateFileName(opts.id) : ''
    const started = Date.now()
    // An older copy's removal is asked for only once its new copy landed: taken now, before that write
    // lands, so a reply never comes while the old dir still holds the file (2026-12-16: a configure
    // answered first, and the reboot test read the old file still there, 1 run in 3).
    const moves = opts.id !== undefined ? [...(movesInFlight.get(opts.id) ?? [])] : [...movesInFlight.values()].flatMap((set) => [...set])
    let ok = await stateFiles.landed({ ...(name ? { match: (file: string) => path.basename(file) === name } : {}), timeoutMs: TRIGGER_WRITES_WAIT_MS })
    if (moves.length > 0) {
      const left = Math.max(0, TRIGGER_WRITES_WAIT_MS - (Date.now() - started))
      let timer: AwakeTimer | undefined
      const moved = await Promise.race([
        Promise.all(moves).then(() => true),
        new Promise<boolean>((resolve) => { timer = setAwakeTimeout(() => resolve(false), left) }),
      ]).finally(() => timer?.clear())
      ok = ok && moved
    }
    if (!ok) logMsg('warn', 'trigger file writes did not all land (still in flight, or failed): answering anyway', { waitedMs: TRIGGER_WRITES_WAIT_MS, ...(opts.id ? { id: opts.id } : {}) })
    return ok
  }

  /** The stop and exit paths: every trigger file write still queued or in flight, made now. */
  function flushTriggerWrites(): number {
    return stateFiles.flushSync()
  }

  /** A zombie's stop (its dir is a successor's): nothing it queued is written, now or later. */
  function abandonTriggerWrites(): void {
    stateFiles.abandon()
  }

  /** Whether a trigger file still has a write queued or in flight (a snapshot or a seed must not race it). */
  function triggerFileUnsaved(file: string): boolean {
    return stateFiles.unsaved(file) !== undefined
  }

  /**
   * Reclaim state files nobody owns. Disarming a trigger deliberately does NOT
   * delete its state: a disable-then-enable (or a foreign push that momentarily
   * carries an empty set) would otherwise destroy the dedup set, the script's
   * cursor and every unacked fire, and the recreated file would restart `seq` at 0.
   * Age is what reclaims the directory instead — a file untouched for the seen TTL
   * belongs to a trigger nobody re-armed, and its dedup set has expired anyway.
   * Each Walnut's dir is swept by what that Walnut holds.
   *
   * Resolves once every file was looked at: at once in a program of its own; inside a server's
   * process (`agesOffThread`) after pruneOffThread, the thread free while the ages are read.
   * Nobody waits for it (a start, a configure): the pass only removes files no trigger holds,
   * and the one asked for at the start begins behind it (`pruneAfter`).
   */
  function pruneTriggerStateFiles(nowMs: number): Promise<void> {
    const held = heldStateFiles()
    const dirs = [TRIGGER_STATE_DIR, ...walnutScope.scopeDirs(fs, TRIGGER_STATE_DIR).map(([, dir]) => dir)]
    if (deps.agesOffThread) return pruneOffThread(dirs, held, nowMs)
    for (const dir of dirs) {
      let names: string[]
      try { names = fs.readdirSync(dir) } catch { continue }
      for (const name of pruneCandidates(dir, names, held)) {
        let mtimeMs: number
        try { mtimeMs = fs.statSync(path.join(dir, name)).mtimeMs } catch { continue /* already gone */ }
        // Nothing else runs between the first look at what is held and this one: the same answer.
        reclaimIfStale(dir, name, mtimeMs, nowMs, () => held)
      }
    }
    return Promise.resolve()
  }

  // The prune's rule, once, for both ways its files' ages are read (at once in a program, off the
  // thread inside a server): which files a trigger holds, which names it looks at, and what goes.

  /** The state files triggers hold now, by dir: each one's own, and a taken-over trigger's shared copy. */
  function heldStateFiles(): Map<string, Set<string>> {
    const held = new Map<string, Set<string>>()
    const hold = (dir: string, name: string): void => {
      let names = held.get(dir)
      if (!names) held.set(dir, names = new Set())
      names.add(name)
    }
    for (const e of fireHolders()) {
      hold(triggerStateDirOf(e.home), triggerStateFileName(e.def.id))
      if (e.home && e.state.sharedCopy) hold(TRIGGER_STATE_DIR, triggerStateFileName(e.def.id))
    }
    return held
  }

  /**
   * The names of `dir` a prune reads the age of: state files, and the temps a crash left mid-write
   * (a live write's temp is seconds old, so it goes at the same age), that no trigger of `held`
   * holds and that have no write queued.
   */
  function pruneCandidates(dir: string, names: string[], held: Map<string, Set<string>>): string[] {
    const armedFiles = held.get(dir)
    return names.filter((name) => (name.endsWith('.json') || name.endsWith('.tmp')) && !armedFiles?.has(name)
      && stateFiles.unsaved(path.join(dir, name)) === undefined)
  }

  /**
   * A candidate whose age is known: past the seen TTL it goes, unless a trigger holds it now
   * (`heldNow`: what triggers hold once the age is known, asked only for a stale file) or a write
   * was queued for it meanwhile (its age may have been read with the thread free).
   */
  function reclaimIfStale(dir: string, name: string, mtimeMs: number, nowMs: number, heldNow: () => Map<string, Set<string>>): void {
    if (nowMs - mtimeMs <= TRIGGER_STATE_TTL_MS) return
    const file = path.join(dir, name)
    if (heldNow().get(dir)?.has(name) || stateFiles.unsaved(file) !== undefined) return
    void stateFiles.remove(file).then((removed) => {
      if (removed && !name.endsWith('.tmp')) logMsg('info', 'trigger state pruned: unarmed and stale', { file: name, ...(dir !== TRIGGER_STATE_DIR ? { dir } : {}) })
    })
  }

  /** The pass of pruneOffThread still running: a prune asked meanwhile gets it (the next one looks again). */
  let pruning: Promise<void> | null = null
  /** The runtime stopped (stopTriggerStatePrune): no pass reads another file's age or removes a file. */
  let pruneStopped = false

  /**
   * The runtime's stop. A pass still running asks for no further file's age and removes nothing
   * more (the few ages already asked for come back and are dropped), and none starts after: a
   * stopped runtime's dir may be its successor's. Resolves once that pass has ended (at once when
   * none runs); the stop itself does not wait for it, so it never hangs on a wedged file pool.
   */
  function stopTriggerStatePrune(): Promise<void> {
    pruneStopped = true
    return pruning ?? Promise.resolve()
  }

  /**
   * pruneTriggerStateFiles for a runtime inside a server's process: the same files by the same
   * rule, each dir listed and each file's age read with fs.promises, a few at a time, the loop
   * given back between them (daemon-core.ts eachInBatches). Read at once, the ages of the files
   * of triggers long gone (hundreds, each kept for the seen TTL) held the web server's loop 50 to
   * 100 ms at each start on the Mac and again at a configure (2026-12-15: statSync under this
   * prune in the stall recorder's profiles). A file found stale is asked about once more before it
   * goes (reclaimIfStale): a trigger armed, or a write queued, while its age was read keeps it. It
   * begins once `pruneAfter` has settled and ends early at the runtime's stop
   * (stopTriggerStatePrune). Never rejects.
   */
  function pruneOffThread(dirs: string[], held: Map<string, Set<string>>, nowMs: number): Promise<void> {
    if (pruneStopped) return Promise.resolve()
    // A prune asked while a pass runs joins it, with that pass's view of what is held: the file of
    // a trigger disarmed since stays until the next prune (a configure, a start). Joining only
    // ever keeps a file: each stale one is asked about again, as things are then, before it goes.
    if (pruning) return pruning
    const pass = (async () => {
      if (deps.pruneAfter) await deps.pruneAfter.catch(() => { /* a start that failed: the stop ends this pass */ })
      for (const dir of dirs) {
        if (pruneStopped) return
        let names: string[]
        try { names = await fs.promises.readdir(dir) } catch { continue }
        // One batch's ages are out at a time, DIR_PASS_CONCURRENCY of them, as in every pass over a dir.
        const candidates = pruneCandidates(dir, names, held)
        const batches: string[][] = []
        for (let i = 0; i < candidates.length; i += DIR_PASS_CONCURRENCY) batches.push(candidates.slice(i, i + DIR_PASS_CONCURRENCY))
        await eachInBatches(batches, async (batch) => {
          // Already gone: the stat throws, and the file is passed over.
          const ages = await Promise.all(batch.map((name) => fs.promises.stat(path.join(dir, name)).then((st) => st.mtimeMs, () => null)))
          if (pruneStopped) return
          // The batch's ages are all back, and no turn of the loop passes from here to its last
          // removal: what triggers hold is read once for the batch, when its first stale file asks.
          let heldNow: Map<string, Set<string>> | null = null
          batch.forEach((name, i) => {
            const mtimeMs = ages[i]
            if (typeof mtimeMs === 'number') reclaimIfStale(dir, name, mtimeMs, nowMs, () => (heldNow ??= heldStateFiles()))
          })
        }, { concurrency: 1, aborted: () => pruneStopped })
      }
    })().catch((err: unknown) => {
      logMsg('warn', 'trigger state prune failed', { error: err instanceof Error ? err.message : String(err) })
    }).finally(() => { if (pruning === pass) pruning = null })
    pruning = pass
    return pass
  }

  /** A Walnut's triggers.json: the unnamed scope keeps the legacy file. */
  function triggersFileOf(home: string): string {
    return home ? path.join(walnutScope.dirFor(TRIGGERS_BASE_DIR, home), 'triggers.json') : TRIGGERS_FILE
  }

  /**
   * Write one Walnut's set. A named file carries its home (the dir name is a hash);
   * the unnamed one carries `scoped: 1`, which says an older server wrote it after the
   * split, unless it is still the inherited copy (then it stays unmarked, so a restart
   * still hands it to the first named push).
   */
  function persistTriggersFile(home: string): Promise<boolean> {
    const scope = triggerScopes.get(home)
    const draining = fireHolders(home).filter((e) => drainingTriggers.get(triggerKey(home, e.def.id)) === e).map((e) => e.def)
    const mark = home ? { home } : scope?.inherited ? {} : { scoped: 1 }
    return stateFiles.write(triggersFileOf(home), {
      text: JSON.stringify({ version: 1, ...mark, triggers: scope?.configured ?? [], ...(draining.length ? { draining } : {}), ...(scope?.push ? { push: scope.push } : {}) }),
      mkdir: !!home, failMsg: 'triggers persist failed (in-memory only)', meta: { scope: walnutScope.label(home) },
    })
  }

  /** A Walnut's triggers.json removed, in order after its writes. */
  function removeTriggersFile(home: string): Promise<boolean> {
    return stateFiles.remove(triggersFileOf(home))
  }

  /**
   * Whether a server socket speaks for `home`'s triggers: the Walnut it configured
   * them for, else the Walnut it bound. The unnamed scope goes, as it always did, to
   * every server socket that did not configure a named set.
   */
  function triggerClientOf(client: W, home: string): boolean {
    const configured = client.data?.triggerScope
    if (configured !== undefined) return configured === home
    return home ? gatewayClientHomes.get(client) === home : true
  }

  /**
   * Trigger events go to EVERY trusted client of the trigger's Walnut; the bridge
   * never sees one. Fanning out rather than picking the first is what makes a second
   * window (or a server that reconnected while the old socket was still draining) see
   * a fire at all; the server dedups on (id, epoch, seq). The inherited unnamed copy
   * fans out to every server, as the one global set always did, since it may be any
   * Walnut's. Returns whether anyone received it.
   */
  function sendTriggerEvent(home: string, ev: 'trigger.fired' | 'trigger.checked', fields: Record<string, unknown>): boolean {
    return sendTriggerEventTo(home, ev, fields).length > 0
  }

  /** The same, naming the sockets it went on. */
  function sendTriggerEventTo(home: string, ev: 'trigger.fired' | 'trigger.checked', fields: Record<string, unknown>): W[] {
    const everyone = !home && triggerScopes.get('')?.inherited === true
    const to: W[] = []
    for (const client of wsClients) {
      if (isServerClient(client) && (everyone || triggerClientOf(client, home))) {
        sendEvent(client, ev, fields)
        to.push(client)
      }
    }
    return to
  }

  const checkWire: CheckWireView = {
    open: (ws) => wsClients.has(ws as W),
    readThrough: (ws) => (ws as W).data?.readThroughAt,
  }

  /**
   * A check report on the wire: kept until a socket it went on answers a later ping, then dropped
   * (settleChecks); `to` none = no server took it, kept to send again. `ws`: to that socket only (a
   * configure's replay), else to every server of the trigger's Walnut. A report already on other open
   * sockets stays on them too, from this send on.
   */
  function sendCheck(entry: ArmedTrigger, fields: Record<string, unknown> & { atMs: number }, now: number, ws?: W): W[] {
    let to: W[]
    if (ws) { sendEvent(ws, 'trigger.checked', fields); to = [ws] }
    else to = sendTriggerEventTo(entry.home, 'trigger.checked', fields)
    // A trigger made here that its Walnut's set does not name yet (offline-host-core.ts, until its
    // drain and the push after it): the server drops the report, having no routine to keep it in, yet
    // answers the ping after it. So it is never marked, and goes again with the next run once the set
    // names it (2026-11-26: five triggers made while the Mac was away lost 1 to 23 of their checks each).
    if (!to.length || !serverSetNames(entry)) return to
    const wire = (entry.checksOnWire ??= new Map())
    const before = wire.get(fields.atMs)?.to.filter((s: object) => checkWire.open(s) && !to.includes(s as W)) ?? []
    wire.set(fields.atMs, { sentAt: now, to: [...before, ...to] })
    return to
  }

  /** Whether the set its Walnut's server pushed names this trigger (a hold made here is not in it). */
  function serverSetNames(entry: ArmedTrigger): boolean {
    return triggerScopes.get(entry.home)?.configured.some((def) => def.id === entry.def.id) === true
  }

  /** Drop the kept reports a server read; true when the kept list changed (the caller persists it). */
  function settleChecks(entry: ArmedTrigger): boolean {
    return entry.checksOnWire ? settleChecksOnWire(entry.state, entry.checksOnWire, checkWire) : false
  }

  /** The kept reports on no open socket, oldest first, but the latest (`except`), which goes on its own. */
  function checksToSendAgain(entry: ArmedTrigger, except?: number): TriggerCheckedEvent[] {
    return checksToResend(entry.state, entry.checksOnWire ?? new Map(), checkWire, except)
  }

  /**
   * One fire on the wire. Every send path (fire-time, the configure replay, the
   * periodic replay) goes through here, so (epoch, seq) always travel together and
   * the replay clock is marked in exactly one place. An undelivered fire is left
   * unmarked on purpose: it must go out as soon as a trusted client appears.
   */
  function sendTriggerFire(entry: ArmedTrigger, fire: PendingFire, replay: boolean): boolean {
    // A clock reports its next slot while it holds it; a draining one holds none.
    const next = !entry.def.clock ? entry.nextRunAtMs
      : armedTriggers.get(triggerKey(entry.home, entry.def.id)) === entry ? entry.state.clock?.nextRunAtMs : undefined
    const delivered = sendTriggerEvent(entry.home, 'trigger.fired', {
      id: entry.def.id, epoch: entry.state.epoch, seq: fire.seq, atMs: fire.atMs, items: fire.items,
      ...(fire.input !== undefined ? { input: fire.input } : {}),
      ...(fire.itemsTruncated ? { itemsTruncated: true } : {}),
      durationMs: fire.durationMs, ...(next !== undefined ? { nextRunAtMs: next } : {}),
      ...(fire.host ? { host: fire.host } : {}),
      ...(fire.warnings?.length ? { warnings: fire.warnings } : {}),
      ...(fire.clock ? { clock: fire.clock } : {}),
      ...(replay ? { replay: true } : {}),
    })
    if (delivered) entry.fireSentAt.set(fire.seq, Date.now())
    return delivered
  }

  /** The Walnut a def delivers into or starts a session of, when it names one. */
  /** The def with the Walnut it delivers into or starts for named by its first home here. */
  function canonicalTriggerDef(def: TriggerDef): TriggerDef {
    const deliver = def.deliver?.home ? walnutScope.canonical(def.deliver.home) : ''
    const start = def.start?.home ? walnutScope.canonical(def.start.home) : ''
    if (deliver === (def.deliver?.home ?? '') && start === (def.start?.home ?? '')) return def
    return {
      ...def,
      ...(def.deliver && deliver ? { deliver: { ...def.deliver, home: deliver } } : {}),
      ...(def.start && start ? { start: { ...def.start, home: start } } : {}),
    }
  }

  function triggerOwnerOf(def: TriggerDef): string | undefined {
    const owner = def.deliver?.home ?? def.start?.home
    // A def names its Walnut by the home its server has now: the Walnut is its first home here.
    return owner ? walnutScope.canonical(owner) : owner
  }

  return {
    TRIGGERS_BASE_DIR, TRIGGERS_FILE, TRIGGER_STATE_DIR, TRIGGER_TICK_MS,
    armedTriggers, drainingTriggers, hostDeliveriesInFlight, fireBeingSaved, markFireSaving, rekeyFiresBeingSaved, triggerChecksRunning, triggerScopes, triggersConfigureGate,
    triggerKey, heldTrigger, triggerFor, fireHolders, triggerScopeOf,
    triggerStateDirOf, triggerStatePath, mtimeOf, readTriggerState, persistTriggerState, pruneTriggerStateFiles, persistTriggersFile, removeTriggersFile,
    triggerWritesLanded, flushTriggerWrites, abandonTriggerWrites, stopTriggerStatePrune, triggerFileUnsaved, pendingTriggerWrites: () => stateFiles.pending(),
    sendTriggerEvent, sendTriggerFire, sendCheck, settleChecks, checksToSendAgain, canonicalTriggerDef, triggerOwnerOf,
  }
}
