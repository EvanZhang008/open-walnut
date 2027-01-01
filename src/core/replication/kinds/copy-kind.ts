/**
 * The leader's side of the WP4 copies (docs/plan/walnut-replica-servers-impl.md,
 * section 4 and WP4): sessions, requests, boards and inbox, each a generic
 * replication kind (kind-leader.ts runs the manifest round). This file adds
 * what those kinds share:
 *
 *   - the digest shortcut for digest kinds (kind-delta.ts, shared with the
 *     tasks): changed rows alone, proven by the follower's digest;
 *   - the targets: a host whose program is the replica (the default since
 *     D13; the plain host server and the daemon's fallback keep no copies)
 *     takes every kind; the companion takes the kinds it keeps (gate.ts
 *     COMPANION_COPY_KINDS, docs/plan/walnut-companion-unified-replica.md
 *     stage 2), and an older companion answers them `404 unknown_kind`, which
 *     rests the kind for it. A kind the companion does not keep is skipped
 *     for it, never purged;
 *   - the per-host choice of copied kinds (hosts.<key>.server.copies, the
 *     host's Settings row; core/host-server/manager.ts passes it on the target;
 *     the companion's is cloud_bridge.copies, replica-targets.ts).
 *     A kind turned off gets one `purge` step: the host drops that kind's store
 *     (kinds/gate.ts) and answers it `needs_leader` while the Mac is away;
 *   - what a shared host never holds (host-private.ts): such a target takes the
 *     kind's manifest without the rows of a task kept local (`owners`);
 *   - the scheduler: a round a few seconds after the kind's own store wrote,
 *     one more after rows a follower held, and the sweep every 5 minutes.
 *     Targets one after another, never in parallel.
 */

import { log } from '../../../logging/index.js'
import { isFollower } from '../../server-role.js'
import { HELD_RETRY_MS, REST_ERRORS, confirmRetryMs, keptManifestHash } from '../kind.js'
import { buildKindManifest, confirmKindRemoval, runKindRound, StepFailed, type KindManifest, type KindRoundResult, type LeaderKind } from '../kind-leader.js'
import { forgetTaken, noteManifestTaken, runDeltaRound } from '../kind-delta.js'
import { confirmWaiting, forgetKindManifests, kindState, peekKindState, type KindState } from '../replica-status.js'
import type { ReplicaTarget } from '../replica-targets.js'
import { COMPANION_COPY_KINDS, COMPANION_ONLY_KINDS } from './gate.js'
import { hostManifest, hostPrivacyNow, isTaskFree, leavesOutPrivate, onHostPrivacyChange, livingPlacesNow, privacyForTarget, withTasksHere, type HostPrivacy, type LivingPlaces, type ParentKind, type RowOwners } from '../host-private.js'
import { onWire } from '../wire-turns.js'
import { RULE_RESTARTS, RULE_RESTLESS, ruleWord, underRule } from '../rule-gate.js'
import { meteredStep, meteredWork } from '../../observability/work-memory.js'
import { answeredBy, noteRefusalEnded, noteRoundFailure, noteWriteTaken, targetDiskFull } from '../round-outage.js'

export const COPY_DEBOUNCE_MS = 3_000
export const COPY_SWEEP_MS = 5 * 60_000
export const COPY_FIRST_ROUND_MS = 15_000
export { DELTA_MAX_ROWS, manifestDigest } from '../kind-delta.js'

/**
 * Which kinds a replica copies (hosts.<key>.server.copies). Every kind is on unless the
 * user turned it off, for every replica alike: a host's and the cloud companion's
 * defaults are the same. WP5 added routines, conversations (the Ask lists), prefs (ui
 * prefs and favorites) and the allowlisted config.
 */
export interface CopyChoice {
  sessions: boolean; requests: boolean; boards: boolean; inbox: boolean; inbox_bodies: boolean
  routines: boolean; conversations: boolean; prefs: boolean; config: boolean
  /** WP12: the Ask personas, so a new ask starts on the host while the Mac is away. */
  personas: boolean
  /** Stage 3e of the companion plan: each recent conversation's messages as the phone reads them (kinds/conversation-bodies.ts). */
  conversation_bodies: boolean
}
export const DEFAULT_COPY_CHOICE: Readonly<CopyChoice> = Object.freeze({
  sessions: true, requests: true, boards: true, inbox: true, inbox_bodies: true,
  routines: true, conversations: true, prefs: true, config: true, personas: true,
  conversation_bodies: true,
})

/** The choice from config, defaults filled in (anything but a boolean keeps the default). */
export function copyChoiceFrom(raw: unknown): CopyChoice {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out = { ...DEFAULT_COPY_CHOICE }
  for (const k of Object.keys(out) as Array<keyof CopyChoice>) if (typeof r[k] === 'boolean') out[k] = r[k] as boolean
  // Bodies ride with the index: a host that keeps no inbox keeps no letter bodies either.
  if (!out.inbox) out.inbox_bodies = false
  if (!out.conversations) out.conversation_bodies = false
  return out
}

export interface CopyKind<Row> extends LeaderKind<Row> {
  /** The leader's rows, in store order when the kind is ordered. */
  rows(): Promise<readonly Row[]>
  ordered: boolean
  digest: boolean
  /** The choice that turns this kind on for a host (inbox: 'inbox'); none: copied wherever the kind is kept. */
  choice?: keyof CopyChoice
  /** Whose each row is, or why it is no one's (host-private.ts): a host never takes a kept task's rows. */
  owners: RowOwners<Row>
  /** A host takes only the rows of the tasks kept off it (host-private.ts OwnedKind.keptOnly). */
  keptOnly?: true
  /** A target takes only the rows of the tasks that live on its machine (host-private.ts OwnedKind.livesHereOnly). */
  livesHereOnly?: true
  /** Calls `soon` whenever the kind's store wrote. Returns the stop. */
  watch(soon: () => void): () => void
  /**
   * Keys this `rows()` answer found but could not read (boards: a file that did
   * not open or parse). The round names them in `keep` (kind.ts), so the host
   * keeps its copy of each instead of removing it. None: every row was read.
   */
  keep?(rows: readonly Row[]): readonly string[]
}

/** A kind's manifest for this round: its rows, plus the keys it could not read (`keep`, in the manifest hash). */
export async function buildCopyManifest<Row>(kind: CopyKind<Row>): Promise<KindManifest<Row>> {
  const rows = await kind.rows()
  const manifest = await buildKindManifest(kind, [...rows])
  const keep = [...(kind.keep?.(rows) ?? [])].sort()
  if (keep.length > 0) {
    manifest.keep = keep
    manifest.hash = keptManifestHash(manifest.hash, keep)
  }
  return manifest
}

export type CopyTarget = Pick<ReplicaTarget, 'id' | 'kind' | 'label' | 'post' | 'available' | 'copies' | 'program'>

/**
 * A target that keeps copies (no kind), or the copy of `kind`: a host running
 * the replica program (not the host server, not its fallback) keeps every
 * kind but the companion's own (COMPANION_ONLY_KINDS), the companion its own
 * (COMPANION_COPY_KINDS).
 */
export function keepsCopiesTarget(t: CopyTarget, kind?: string): boolean {
  if (t.kind === 'host') return t.program?.() === 'replica' && (kind === undefined || !COMPANION_ONLY_KINDS.has(kind))
  return t.kind === 'companion' && (kind === undefined || COMPANION_COPY_KINDS.has(kind))
}

/**
 * The target holds this Mac's copy of `kind` now: its last round of the kind was taken
 * (synced, or unchanged). False after a purge (the kind turned off), before the first round
 * since this Mac started, and while the rounds since fail: a kind turned on again is still
 * the off marker there until a round lands (the Mac's door then takes the box's read of it,
 * v1-forward/target.ts).
 */
export function copyKindHeldBy(targetId: string, kind: string): boolean {
  const action = peekKindState(targetId, kind)?.action
  return action === 'synced' || action === 'unchanged'
}

/** The kind is off for this target and the target dropped its store (or cannot): no purge again until it is turned on. */
const purged = new WeakSet<KindState>()

/** One copy kind on one host target: the digest shortcut, else the manifest round. */
export async function runCopyRound<Row>(
  kind: CopyKind<Row>, manifest: KindManifest<Row>, target: CopyTarget, opts: { asOf: number; now?: () => number },
): Promise<KindRoundResult> {
  const now = opts.now ?? Date.now
  const st = kindState(target, kind.kind)
  if (st.restUntil > now()) return { kind: kind.kind, action: 'unsupported', error: st.restWhy }
  const quick = await runDeltaRound(kind, manifest, target, st, { asOf: opts.asOf, now, log: log.session })
  if (quick) return quick
  const r = await runKindRound(kind, manifest, target, { asOf: opts.asOf, now, log: log.session })
  // Ended half way: a delta against the manifest taken before it would send again what just went.
  if (r.more) forgetTaken(st)
  else if (r.action === 'synced') noteManifestTaken(st, manifest)
  return r
}

export interface CopyRoundResult extends KindRoundResult { target: string }

export interface CopyKindsDeps {
  /** Every follower (replica-targets.ts); each takes the kinds it keeps (keepsCopiesTarget). */
  targets?: () => CopyTarget[]
  now?: () => number
  /** What hosts never hold this round (host-private.ts hostPrivacyNow). */
  privacy?: () => Promise<HostPrivacy>
  /** Each target's result of a kind as soon as it is in (the scheduler answers copyKindNow with it). */
  onResult?: (r: CopyRoundResult) => void
}

/** What a host takes of the kind depends on the tasks kept off it: rows with owners, or the list of those tasks itself. */
function readsPrivacy(kind: CopyKind<any>): boolean {
  return kind.keptOnly === true || (!!kind.owners && !isTaskFree(kind.owners))
}

/** The kind is on in `choice` (a kind with no choice of its own always is). */
function chosen(choice: CopyChoice, kind: CopyKind<unknown>): boolean {
  return kind.choice === undefined || choice[kind.choice]
}

async function defaultTargets(): Promise<() => CopyTarget[]> {
  return (await import('../replica-targets.js')).replicaTargets
}

/** The target's choice: the same defaults for every replica, with the user's switches over them. */
export async function copyChoiceOf(target: CopyTarget): Promise<CopyChoice> {
  try { return copyChoiceFrom(target.copies ? await target.copies() : undefined) } catch { return copyChoiceFrom(undefined) }
}

/**
 * One round of `kinds` over every target that keeps copies, one after another.
 * Builds a kind's manifest once for all targets, and only when a target that
 * takes the kind is up. Never throws: a kind that failed on a target is
 * noted and the next one goes on (the kinds do not depend on each other).
 */
export function syncCopyKinds(kinds: readonly CopyKind<any>[], deps: CopyKindsDeps = {}): Promise<CopyRoundResult[]> {
  return meteredWork('copies round', () => copyRound(kinds, deps))
}

async function copyRound(kinds: readonly CopyKind<any>[], deps: CopyKindsDeps): Promise<CopyRoundResult[]> {
  const now = deps.now ?? Date.now
  // Only a target that keeps one of this round's kinds is asked whether it is up.
  const all = (deps.targets ?? await defaultTargets())().filter((t) => kinds.some((k) => keepsCopiesTarget(t, k.kind)))
  const ready: Array<{ target: CopyTarget; choice: CopyChoice }> = []
  for (const target of all) if (await target.available()) ready.push({ target, choice: await copyChoiceOf(target) })
  const results: CopyRoundResult[] = []
  const push = (r: CopyRoundResult): void => {
    results.push(r)
    try { deps.onResult?.(r) } catch { /* a listener never stops the round */ }
  }
  if (ready.length === 0) return results
  const asOf = now()
  const manifests = new Map<string, KindManifest<unknown>>()
  for (const kind of kinds) {
    if (!ready.some((r) => chosen(r.choice, kind) && keepsCopiesTarget(r.target, kind.kind))) continue
    try {
      manifests.set(kind.kind, await meteredStep(`copies ${kind.kind}`, () => buildCopyManifest(kind)))
    } catch (err) {
      // No manifest, no step: a store this leader failed to read never reads as an empty one.
      log.session.warn('copies: could not read the leader rows of a kind', { kind: kind.kind, error: err instanceof Error ? err.message : String(err) })
    }
  }
  // Read once per round, and only for a host target; each host leaves out its own part (host-private.ts keptOn).
  // Read again when it moved while a target took its rows (rule-gate.ts).
  let privacy: Promise<HostPrivacy> | null = null
  const privacyNow = (): Promise<HostPrivacy> => (privacy ??= (deps.privacy ?? (() => hostPrivacyNow()))())
  // Where tasks live, once per round too (a pass over both stores), asked for each host.
  let places: Promise<LivingPlaces> | null = null
  const resolve = async (name: string): Promise<ParentKind | undefined> => (
    kinds.find((k) => k.kind === name) ?? (await import('./index.js')).copyKinds().find((k) => k.kind === name)
  )
  const queue = ready.map((r) => ({ ...r, restarts: 0 }))
  next: for (let at = queue.shift(); at; at = queue.shift()) {
    const { target: listed, choice, restarts } = at
    const target = answeredBy(log.session, 'copies', listed)
    /** The target was not reachable this round: its other kinds wait for the next round, untried. */
    let away: string | null = null
    let onTarget: Promise<HostPrivacy> | null = null
    const privacyHere = (): Promise<HostPrivacy> => (onTarget ??= privacyNow().then((p) => privacyForTarget(p, target)))
    /** Where the rows somebody owns go: nowhere, once what this target may hold is another than they were listed by. */
    const ruled = underRule(target, async () => (await privacyHere()).sig, () => ruleWord(target, deps.privacy))
    for (const kind of kinds) {
      if (!keepsCopiesTarget(target, kind.kind)) continue
      const manifest = manifests.get(kind.kind)
      const st = kindState(target, kind.kind)
      if (!chosen(choice, kind)) {
        // Turned off for this host: it drops what it holds of the kind (once), and its state says so.
        // A host that is away takes the purge in a later round (it stays unpurged until then).
        let removed: number | undefined
        // A purge frees files: a full disk does not hold it back, only a target out of reach.
        if (!purged.has(st) && (away === null || targetDiskFull(away))) {
          const r = await purgeKind(kind, target, st)
          removed = r.removed
          if (r.away !== undefined) away = r.away
          if (purged.has(st) && target.kind === 'host') await (await import('../../hosts/local-held.js')).localCopyGone(target.id, kind.kind)
        }
        Object.assign(st, { action: 'off', manifest: null })
        forgetTaken(st)
        push({ target: target.id, kind: kind.kind, action: 'unsupported', error: 'kind_not_copied', ...(removed !== undefined ? { removed } : {}) })
        continue
      }
      purged.delete(st)
      if (!manifest) continue
      let taken: KindManifest<unknown>
      /** The host holds the round whole: what the settings page says a shared machine still holds goes by it. */
      let took: (() => Promise<void>) | null = null
      try {
        if (!kind.livesHereOnly && leavesOutPrivate(target) && readsPrivacy(kind)) took = await (await import('../../hosts/local-held.js')).localCopyBegins(target.id, kind.kind, privacyNow)
        // Only a kind of owned rows reads the privacy (a task-free kind is the same for every target).
        taken = kind.livesHereOnly || (leavesOutPrivate(target) && readsPrivacy(kind))
          ? await hostManifest(kind, manifest, kind.livesHereOnly ? await withTasksHere(await privacyHere(), target, await (places ??= livingPlacesNow())) : await privacyHere(), resolve) : manifest
      } catch (err) {
        // Never the whole manifest instead: a host that cannot be told what to leave out gets nothing this round.
        const error = err instanceof Error ? err.message : String(err)
        log.session.warn('copies: could not work out what a host leaves out, the kind waits', { target: target.id, kind: kind.kind, error })
        push({ target: target.id, kind: kind.kind, action: 'failed', error })
        continue
      }
      if (away !== null && st.manifest !== taken.hash) {
        // The same as a failed step: the kind's copy is not held now, and its manifest goes again.
        Object.assign(st, { manifest: null, action: 'failed', error: away })
        push({ target: target.id, kind: kind.kind, action: 'failed', error: away })
        continue
      }
      const startedAt = now()
      const to = kind.livesHereOnly || readsPrivacy(kind) ? ruled.target : target
      const go = (): Promise<KindRoundResult> => runCopyRound(kind, taken, to, { asOf, now })
      try {
        const r = await meteredStep(`copies ${kind.kind}`, () => (kind.goesLast ? go() : onWire(target.id, go)))
        push({ target: target.id, ...r })
        // `unchanged` here is always a manifest the target holds (the memo, or equal digests).
        if (r.action === 'synced' || r.action === 'unchanged') {
          noteRefusalEnded(log.session, 'copies', target.id, kind.kind)
          await took?.()
        }
        if (r.action === 'synced') {
          noteWriteTaken(log.session, 'copies', target.id)
          log.session.info('copies: round', { target: target.id, ...r, ms: now() - startedAt })
        }
      } catch (err) {
        if (ruled.moved()) {
          // From the first kind again, before any other target: what it must not hold any more goes first.
          privacy = null
          places = null
          if (restarts < RULE_RESTARTS) queue.unshift({ ...at, restarts: restarts + 1 })
          else for (const left of kinds.slice(kinds.indexOf(kind))) if (keepsCopiesTarget(target, left.kind)) push({ target: target.id, kind: left.kind, action: 'failed', error: RULE_RESTLESS, more: true })
          continue next
        }
        const outcome = err instanceof StepFailed ? err.outcome : 'failed'
        const error = err instanceof Error ? err.message : String(err)
        push({ target: target.id, kind: kind.kind, action: outcome, error })
        if (outcome === 'failed' && noteRoundFailure(log.session, 'copies', target.id, error, { kind: kind.kind })) away = error
      }
    }
  }
  return results
}

/**
 * The `purge` step of a kind the host turned off. The target dropped its store
 * (or answered a rest error: an older follower that has no purge): noted, not
 * sent again until the kind is turned on and off again. A failed step goes
 * again next round. Returns the rows removed when the target says, and the
 * error when the target was not reachable (the round skips its other kinds).
 */
async function purgeKind(kind: CopyKind<unknown>, target: CopyTarget, st: KindState): Promise<{ removed?: number; away?: string }> {
  const failed = (error: string): { away?: string } => (
    noteRoundFailure(log.session, 'copies', target.id, error, { kind: kind.kind }, { message: 'copies: purge of a kind turned off failed, again next round' }) ? { away: error } : {}
  )
  try {
    const r = await target.post({ op: 'purge', kind: kind.kind, schemaVersion: kind.schemaVersion })
    if (r.ok && r.reply.ok === true) {
      purged.add(st)
      const removed = Number(r.reply.removed) || 0
      if (removed > 0) log.session.info('copies: the host dropped a kind its choice turned off', { target: target.id, kind: kind.kind, removed })
      // The companion reads the pushed session projection again: it goes there at once.
      if (target.kind === 'companion' && kind.choice === 'sessions') (await import('../../projection-push-state.js')).forgetUnread()
      return { removed }
    }
    if (!r.ok && (r.outcome === 'unsupported' || REST_ERRORS.has(r.error ?? ''))) purged.add(st)
    else return failed(r.ok ? String(r.reply.error ?? '') : (r.error ?? `HTTP ${r.status ?? '?'}`))
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err))
  }
  return {}
}

let schedulers = 0
/** Every running scheduler's "round soon", for a confirm the user gave: a scheduler that stops takes only its own. */
const copySoons = new Set<(kind?: string) => void>()
const copySoon = (kind?: string): void => { for (const soon of copySoons) soon(kind) }
/** Every running scheduler's "this kind to this target now", answered with that target's result. */
const copyNows = new Set<(kind: string, targetId: string) => Promise<CopyRoundResult[]>>()

/**
 * `kind` to target `targetId` now rather than after the debounce (session-channel/switch-catch-up.ts:
 * a host whose copy of the switch lags), answered with that target's result as soon as it is in:
 * a round of that kind running now answers it when it reaches that target; else a round of that
 * kind and that target alone goes at once, beside a round of other kinds (another kind's state is
 * not this one's), never beside one of the same kind. Other targets get the kind with the
 * scheduler's own round as before. [] where no scheduler runs (a follower, a test without one), for
 * a kind it does not copy, a target that is not up, or a round that failed. The caller bounds its wait.
 */
export async function copyKindNow(kind: string, targetId: string): Promise<CopyRoundResult[]> {
  return (await Promise.all([...copyNows].map((now) => now(kind, targetId)))).flat()
}

/** Tests (the cluster's probe): store writes of this kind bring no round while set (a copy that lags its write). */
let heldWritesForTesting: string | null = null
export function _holdCopyWritesForTesting(kind: string | null): void {
  heldWritesForTesting = kind
}

/** Every copy kind's name (web/routes/replicas-status.ts accepts a confirm for these). */
export const COPY_KIND_NAMES = ['sessions', 'requests', 'boards', 'inbox', 'inbox-bodies', 'routines', 'conversations', 'prefs', 'config', 'personas', 'conversation-bodies', 'model-catalogs', 'stt-vocab', 'notifications', 'push-targets', 'open-asks', 'local-tasks', 'threads'] as const

/**
 * The user confirmed a removal the half rule refused three rounds in a row (the
 * Settings row): the next round of that kind on that target sends
 * `confirm:true`, bound to the count and keys the user saw (kind-leader.ts).
 * The round runs within the debounce, well inside the confirm's 5 minutes.
 */
export async function confirmCopyKindRemoval(targetId: string, kind: string, opts: { entries?: number; keys?: string } = {}): Promise<boolean> {
  const { replicaTargets } = await import('../replica-targets.js')
  const target = replicaTargets().find((t) => t.id === targetId)
  if (!target || !keepsCopiesTarget(target, kind) || !peekKindState(targetId, kind)) return false
  if (!confirmKindRemoval(target, kind, opts)) return false
  log.session.warn('copies: the user confirmed a removal of most rows', { target: targetId, kind, entries: peekKindState(targetId, kind)?.confirmFor?.entries })
  copySoon(kind)
  return true
}

/**
 * A host's choice of copied kinds changed (its Settings row): a round of every
 * kind within the debounce, so a kind turned on copies and one turned off is
 * purged now, not at the next store write or sweep.
 */
export function copyChoiceChanged(): void {
  copySoon()
}

/**
 * A follower now runs another build (the companion after an update): a round of
 * every kind within the debounce. The caller ends its rests first
 * (replica-status.ts forgetTarget), so a kind an older build refused goes now,
 * not after the 10-minute rest.
 */
export function copyTargetChanged(): void {
  copySoon()
}

/** A drain took away writes: every copy kind's manifest goes again (task-replica.ts resendTaskReplicaSoon). */
export function resendCopyKindsSoon(): void {
  forgetKindManifests([...COPY_KIND_NAMES])
  copySoon()
}

/**
 * Leader only: rounds of the copy kinds. A kind's store write brings a round
 * of that kind within COPY_DEBOUNCE_MS, a follower joining or becoming
 * reachable one of every kind, a round with held rows one more after
 * HELD_RETRY_MS, one that lost the step of a confirm the user gave one more
 * soon (backing off, while the confirm holds), and the sweep every 5 minutes
 * asks every target again (by digest where the kind has one). One round at a
 * time; a request during a round runs one more after it. Returns the stop.
 */
export function startCopyKindsSync(kinds: readonly CopyKind<any>[], deps: CopyKindsDeps = {}): { stop: () => void } {
  if (isFollower() || kinds.length === 0) return { stop: () => {} }
  const id = ++schedulers
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let confirmRetry: ReturnType<typeof setTimeout> | null = null
  /** Rounds in a row that lost a confirm's step (stream reset, host not connected, timeout). */
  let confirmTries = 0
  const dirty = new Set<string>()
  /** Kinds a follower held rows of, in any round since the retry was set: all go again with it. */
  const pendingHeld = new Set<string>()
  let running = false
  /** The scheduler's round running now: its kinds, and copyKindNow callers waiting on one target's result (null: it ended). */
  let iteration: { kinds: ReadonlySet<string>; results: CopyRoundResult[]; listeners: Set<(r: CopyRoundResult | null) => void> } | null = null
  /** copyKindNow's own rounds (one kind, one target) in flight, by `kind\ntarget`: a round of the scheduler waits for them. */
  const oneTarget = new Map<string, Promise<CopyRoundResult[]>>()
  const round = async (): Promise<void> => {
    if (stopped || running || dirty.size === 0) return
    running = true
    try {
      while (!stopped && dirty.size > 0) {
        // Never two rounds of one kind to one target at once: wait until no one-target round runs
        // (one may start while we wait; nothing awaits between this loop and `iteration = it`).
        while (oneTarget.size > 0) await Promise.all([...oneTarget.values()])
        const want = kinds.filter((k) => dirty.has(k.kind))
        dirty.clear()
        const it = { kinds: new Set(want.map((k) => k.kind)), results: [] as CopyRoundResult[], listeners: new Set<(r: CopyRoundResult | null) => void>() }
        iteration = it
        let results: CopyRoundResult[]
        try {
          results = await syncCopyKinds(want, { ...deps, onResult: (r) => { it.results.push(r); for (const l of [...it.listeners]) l(r) } })
        } finally {
          // A round that ended, or threw: whoever still waits on it is answered now.
          iteration = null
          for (const l of [...it.listeners]) l(null)
        }
        for (const r of results) if (r.more) dirty.add(r.kind)
        for (const r of results) if ((r.held ?? 0) > 0) pendingHeld.add(r.kind)
        if (pendingHeld.size > 0 && !retry && !stopped) {
          retry = setTimeout(() => {
            retry = null
            for (const k of pendingHeld) dirty.add(k)
            pendingHeld.clear()
            void round()
          }, HELD_RETRY_MS)
          retry.unref?.()
        }
        // A lost step keeps the confirm (kind-leader.ts), but no store write may come to send it.
        const lost = new Set(results.filter((r) => r.action === 'failed' && confirmWaiting(r.target, r.kind)).map((r) => r.kind))
        confirmTries = lost.size > 0 ? confirmTries + 1 : 0
        if (lost.size > 0 && !confirmRetry && !stopped) {
          confirmRetry = setTimeout(() => {
            confirmRetry = null
            for (const k of lost) dirty.add(k)
            void round()
          }, confirmRetryMs(confirmTries))
          confirmRetry.unref?.()
        }
      }
    } catch (err) {
      log.session.warn('copies: scheduler round failed', { scheduler: id, error: err instanceof Error ? err.message : String(err) })
    } finally {
      running = false
    }
  }
  const soon = (kind?: string): void => {
    if (stopped) return
    for (const k of kind ? [kind] : kinds.map((x) => x.kind)) dirty.add(k)
    if (timer) return
    timer = setTimeout(() => { timer = null; void round() }, COPY_DEBOUNCE_MS)
    timer.unref?.()
  }
  copySoons.add(soon)
  /**
   * One kind to one target, with the content as it is now. Its results skip the scheduler's
   * held-rows and lost-confirm retries: a host that held rows here gets them on the kind's next
   * scheduler round (harmless for its one caller, the config catch-up, which asks again itself).
   */
  const oneRound = (k: CopyKind<any>, targetId: string): Promise<CopyRoundResult[]> => {
    if (stopped) return Promise.resolve([])
    const key = `${k.kind}\n${targetId}`
    let p = oneTarget.get(key)
    if (!p) {
      p = (async () => {
        const all = deps.targets ?? await defaultTargets()
        return syncCopyKinds([k], { ...deps, targets: () => all().filter((t) => t.id === targetId) })
      })().catch((err: unknown) => {
        log.session.warn('copies: scheduler round failed', { scheduler: id, kind: k.kind, target: targetId, error: err instanceof Error ? err.message : String(err) })
        return []
      }).finally(() => { oneTarget.delete(key) })
      oneTarget.set(key, p)
    }
    return p
  }
  const now = (kind: string, targetId: string): Promise<CopyRoundResult[]> => {
    const k = kinds.find((x) => x.kind === kind)
    if (stopped || !k) return Promise.resolve([])
    const it = iteration
    if (!it?.kinds.has(kind)) return oneRound(k, targetId)
    // The running round built its manifest when it began; `dirty` holds the kind again when its
    // store was written since. Only an unwritten kind may take that round's answer; a written one
    // waits only until that round is done with this target, then goes to it alone with the content
    // as it is now (the scheduler's next round waits for that one).
    const fresh = !dirty.has(kind)
    const after = (r: CopyRoundResult | null): Promise<CopyRoundResult[]> | CopyRoundResult[] => fresh ? (r ? [r] : []) : oneRound(k, targetId)
    const had = it.results.find((r) => r.kind === kind && r.target === targetId)
    if (had) return Promise.resolve(after(had))
    return new Promise((done) => {
      const listen = (r: CopyRoundResult | null): void => {
        if (r !== null && (r.kind !== kind || r.target !== targetId)) return
        // This target's answer, or the round ended (or threw) without one.
        it.listeners.delete(listen)
        done(after(r))
      }
      it.listeners.add(listen)
    })
  }
  copyNows.add(now)
  const unwatch = kinds.map((k) => k.watch(() => { if (heldWritesForTesting !== k.kind) soon(k.kind) }))
  // A task kept or no longer kept: the kinds of owned rows go now, not at the sweep (host-private.ts).
  const owned = kinds.filter(readsPrivacy).map((k) => k.kind)
  if (owned.length > 0 && !deps.privacy) unwatch.push(onHostPrivacyChange(() => { for (const k of owned) soon(k) }))
  let unlistenTargets: (() => void) | null = null
  void import('../replica-targets.js').then(({ onReplicaTargetsChanged }) => {
    if (!stopped) unlistenTargets = onReplicaTargetsChanged(() => soon())
  })
  // A choice changed in config.yaml (the companion's Settings rows, an edited file): a round now.
  const choiceSub = `copy-kinds-choice-${id}`
  let choices: string | null = null
  const choicesNow = async (): Promise<string> => {
    const targets = (deps.targets ?? await defaultTargets())()
    return JSON.stringify(await Promise.all(targets.map(async (t) => [t.id, await copyChoiceOf(t)])))
  }
  void choicesNow().then((c) => { choices ??= c }).catch(() => {})
  void import('../../event-bus.js').then(({ bus, EventNames }) => {
    if (stopped) return
    bus.subscribe(choiceSub, (event) => {
      if (event.name !== EventNames.CONFIG_CHANGED) return
      void choicesNow().then((c) => { if (choices !== null && c !== choices) soon(); choices = c }).catch(() => {})
    }, { global: true, interest: [EventNames.CONFIG_CHANGED] })
  }).catch(() => {})
  const first = setTimeout(() => soon(), COPY_FIRST_ROUND_MS)
  first.unref?.()
  const sweep = setInterval(() => { forgetKindManifests(kinds.map((k) => k.kind)); soon() }, COPY_SWEEP_MS)
  sweep.unref?.()
  return {
    stop: () => {
      stopped = true
      copySoons.delete(soon)
      copyNows.delete(now)
      for (const u of unwatch) { try { u() } catch { /* best effort */ } }
      unlistenTargets?.()
      void import('../../event-bus.js').then(({ bus }) => bus.unsubscribe(choiceSub)).catch(() => {})
      if (timer) clearTimeout(timer)
      if (retry) clearTimeout(retry)
      if (confirmRetry) clearTimeout(confirmRetry)
      clearTimeout(first)
      clearInterval(sweep)
    },
  }
}

/** Tests only: forget what every target took (the shortcut asks the digest again). */
export function _forgetCopyTakenForTesting(st: KindState): void {
  forgetTaken(st)
}
