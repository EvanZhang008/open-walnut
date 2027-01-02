/**
 * Taking back what a host did while this server was away
 * (docs/plan/daemon-first-hosts.md, "Handover").
 *
 * The daemon journals every offline answer that changed something: request rows
 * it created and settled, settles of this server's rows, messages it delivered,
 * task writes it queued. On (re)connect this drains that journal in order:
 *   - rows are imported into session-requests.json (the daemon's state wins
 *     over a pending copy; a row this server settled is never reopened);
 *   - a settle marks this server's row replied, BEFORE any turn-end hook of
 *     ours can call it "finished without replying";
 *   - a peer message into a COMPLETE task reopens it, as the online send does;
 *   - queued writes replay through the op registry with the recorded caller,
 *     unless the task changed after the write was queued (a newer edit wins).
 * Then `offline.ack` lets the daemon drop what was applied. Records written
 * during the handover come back in the next round.
 *
 * notifyRequesterFallback waits on `waitForOfflineHandovers` so a reply the
 * daemon delivered is never followed by our own "no reply" notice.
 */

import type { RetiredLead } from './org/retired-lead.js';
import { provenCreateMark } from './task-create-key.js';
import { withoutChatWords } from './offline-merge/words-at-rest.js';
import { thisMachine } from './own-machine.js';
import { WALNUT_HOME } from '../constants.js';
import { log } from '../logging/index.js';
import type { OfflineRecord } from '../providers/offline-host-core.js';
import { askerFrom, endCauseOf, outranks, UNKNOWN_ASKER } from './sessions/end-cause.js';
import { requestOfRow } from './offline-merge/request-row.js';
import { VALID_SESSION_EFFORT_IDS, VALID_SESSION_MODE_IDS, type SessionEffort, type SessionMode } from './types.js';
import { RefusedWrite, replayFailure, applyV2, devicePaired, drainedV2Kinds, noteCompanionHolds, noteCompanionWrites, v2TaskIdOf, type V2Record } from './offline-merge/apply-v2.js';
import { COMPANION_HANDOVER_HOST } from './companion-journal-drain.js';
import { WaitsApart } from './offline-merge/patch-check.js';
import { CALLER_NOT_KNOWN } from './offline-merge/conflict-log.js';
import { isExternalCallerSid } from '../providers/gateway-core.js';
import { isSameMessageRefusal } from './peers/peer-throttle.js';
import { journalNamesOf, noteSameJournal, recordRemap } from './offline-merge/ledger.js';
import { endRefusedRun, refusedRunWords, taskRunSession } from './offline-merge/apply-session.js';
import { isCallId, journalCallId } from '../lib/op-call-id.js';
import { mergeJournalFill, noteJournalFill, readJournalFill, type JournalFill } from './offline-merge/journal-fill.js';
import { drainRecoveryKey, noteDrainErrorRaised, noteDrainSettled } from './offline-merge/drain-recovery.js';
import { homeWritesStopped } from '../lib/leader-clocks.js';
import { registerHostHandOffWait } from './host-handoff-wait.js';
import { getSessionByClaudeIdSync } from './session-tracker.js';
import { runAskedStarts } from './offline-merge/asked-starts.js';
import { noteDrainEnded } from './offline-merge/journals-read.js';
import { companionJournalRead } from './offline-merge/companion-start-wait.js';
import { companionConfigured, companionEmptyAsOf, companionReplacedSince, companionWaitWords, mark, noteCompanionRead, readCompanionSoon } from './offline-merge/companion-read.js';
import { heldCloseTask, isHeldClose, replayHeldClose } from './offline-merge/held-close.js';
import { inFlightSettled, trackInFlight } from '../utils/in-flight.js';
import { journalDrained, noteWorkGiven } from './sessions/away-work.js';

/** What the handover needs from a daemon connection. */
export interface HandoverConnection {
  /** The host this link reaches, as its rows and actions name it (rescue, stops, sessions, callers). */
  hostKey: string;
  /**
   * The daemon's journal this link drains: the same from every name that reaches that daemon (its
   * machine), so one drain runs at a time per journal, whichever link starts it. Absent: hostKey.
   */
  journalKey?: string;
  /** Every host name that reaches this daemon (this link's included): the ledger counts a row any of them recorded. */
  aliases?: readonly string[];
  send(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  /**
   * Look at these sessions again as a reconnect does, as if their records did
   * not say stopped: the host started them while this server was away.
   */
  rescue?(sessionIds: string[]): Promise<void>;
  /**
   * The daemon speaks journal v2 (cap `journal-v2`): the drain names the kinds this Mac
   * applies, answers `{now}` (the host clock), and is acked by exact `seqs`.
   */
  journalV2?: boolean;
  /** False once the connection is gone: a scheduled retry of a failed record then waits for the next connect. */
  alive?(): boolean;
  /**
   * Send this host its trigger set now and resolve once it took it. Awaited before an ack of
   * trigger records: the ack lifts the host's holds, and a set that does not carry a trigger
   * created or resumed there yet would disarm it in between (its fires kept, its clock reset).
   */
  pushTriggers?(): Promise<void>;
}

export interface HandoverResult {
  rounds: number;
  records: number;
  imported: number;
  settled: number;
  replayed: number;
  skipped: number;
  failed: number;
  /** The host is revoked here: its journal was not read and stays on the host until it is allowed again. */
  held?: true;
  /**
   * Records of this home are still on the host after the drain: one waits for its retry or
   * a reservation, a kind this Mac does not take was left, or the rounds ran out. Absent: the
   * drain's last read found the journal empty.
   */
  pending?: true;
  /**
   * With `pending`: the only records left are of these tasks, each waiting for what is not here yet
   * (waitApart: a held close, a session whose task came through another journal and what it did). The starts asked while away of the host's other tasks need not wait for them
   * (offline-merge/asked-starts.ts); a move of the host's service set still does (the records are there).
   */
  waitsOnCloses?: string[];
  /** With `pending`: the tasks a session the host started was read for and waits there (apply-session.ts), whatever else is left. */
  waitsOnRuns?: string[];
}

/** A queued write that did not land, told to the session that made it. */
interface Unapplied { callerSid: string; op: string; taskId: string; reason: string }


const MAX_ROUNDS = 10;
/** The daemon connection's own command budget: a loaded host answered a 10s drain too late (2026-09-28). */
const RPC_TIMEOUT_MS = 30_000;
/** Longest a fallback notice waits on a running handover. */
const HANDOVER_WAIT_MS = 5_000;

/** Keyed by journal (journalOf): two names of one daemon share one drain. */
const running = new Map<string, { conn: HandoverConnection; job: Promise<HandoverResult> }>();

/** The journal a connection drains (HandoverConnection.journalKey). */
function journalOf(conn: HandoverConnection): string {
  return conn.journalKey || conn.hostKey;
}

/**
 * The one name a record's retry state is kept under, whichever link drains it: the first, in order,
 * of the host names its journal goes by. Not the journal's key, which names the daemon's process and
 * changes when the daemon restarts (a record would get its tries anew and skip its wait).
 */
function retryNameOf(conn: HandoverConnection): string {
  return [...new Set([conn.hostKey, ...journalNamesOf(conn.hostKey), ...(conn.aliases ?? [])])].sort()[0]!;
}

/**
 * Hosts that said they journaled something we have not drained yet (the
 * offline-journal nudge). A host delivers messages between its own sessions
 * itself even while we answer, so its reply to a request can be in its journal
 * when the asker's turn-end hook asks "did anyone answer?": that hook waits for
 * the drain, as it waits for a running one.
 */
const due = new Map<string, { at: number; done: Promise<void>; resolve: () => void; names: readonly string[] }>();

/**
 * A daemon nudged that its journal has records: `journal` is its journalKey (or the host key);
 * `names`: the host names of the link that heard it (its hostKey), so a turn end finds the nudge
 * of its own host when the journal goes by its process name (`instance:<id>`).
 */
export function noteHandoverDue(journal: string, names: readonly string[] = []): void {
  const d = due.get(journal);
  if (d) { d.names = [...new Set([...d.names, ...names])]; return; }
  let resolve!: () => void;
  const done = new Promise<void>((r) => { resolve = r; });
  due.set(journal, { at: Date.now(), done, resolve, names: [...names] });
}

/** A nudge nobody drained this long ago (the host went away first) is dropped: its records wait for the next connect. */
const DUE_TTL_MS = 60_000;

function pruneDue(): void {
  const now = Date.now();
  for (const [host, d] of due) {
    if (now - d.at > DUE_TTL_MS) { due.delete(host); d.resolve(); }
  }
}

/** The handover of this journal (journalKey, or the host key) that is running now, if any. */
export function runningHandover(journal: string): Promise<HandoverResult> | undefined {
  return running.get(journal)?.job;
}

/**
 * A handover of the host `hostKey` (a connection's hostKey or one of its aliases, as a drain's records
 * name it) runs now. The map is keyed by journal, which may be another name (`instance:<id>`):
 * asked-starts.ts asks by the records' host key, so it looks through every running one.
 */
export function handoverRunningFor(hostKey: string): boolean {
  return handoversOf(hostKey).length > 0;
}

function handoversOf(hostKey: string): Promise<HandoverResult>[] {
  return [...running.values()]
    .filter(({ conn }) => conn.hostKey === hostKey || journalOf(conn) === hostKey || (conn.aliases ?? []).includes(hostKey))
    .map(({ job }) => job);
}

/** Resolves once the handovers of `hostKey` that run now are over and what they left is noted, or after `maxMs`. Never asked from inside one. */
export async function handoverOver(hostKey: string, maxMs: number): Promise<void> {
  await settlesWithin(Promise.allSettled(handoversOf(hostKey)), maxMs);
}

/** Resolves when every running or due handover has finished (or after HANDOVER_WAIT_MS). */
export async function waitForOfflineHandovers(maxMs = HANDOVER_WAIT_MS): Promise<void> {
  pruneDue();
  if (running.size === 0 && due.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...[...running.values()].map((r) => r.job), ...[...due.values()].map((d) => d.done)]),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, maxMs); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
}

/** The drains, running or due by a nudge, of the journal the host `host` reaches, under any of its names. Sync. */
function drainsOfHost(host: string): Promise<unknown>[] {
  const names = new Set(journalNamesOf(host));
  const out: Promise<unknown>[] = [];
  for (const [journal, { conn, job }] of running) {
    if (names.has(journal) || names.has(conn.hostKey) || (conn.aliases ?? []).some((a) => names.has(a))) out.push(job);
  }
  for (const [journal, d] of due) if (names.has(journal) || d.names.some((n) => names.has(n))) out.push(d.done);
  return out;
}

/**
 * A turn end of a session a host runs waits for that host's drain due or running (at most
 * HANDOVER_WAIT_MS): a send it made there was delivered by the host, and the thread it named is
 * handed on only when this server drains that record (org/thread-handoff-run.ts handOffOfHostDelivery).
 * The turn's filing reads that hand-off (thread-handed-on.ts), so his message is held, never answered
 * by "I handed it on". Undefined, synchronously, when no drain of the session's own host is due or
 * running (the common turn end costs no step: review r2 B M1), and for a session of this machine.
 * Never another host's drain (r2 B M2): a night backlog drained from one host never holds the turn
 * ends of another. Asked through host-handoff-wait.ts. Never throws.
 */
export function hostHandOffWait(sessionId: string, maxMs = HANDOVER_WAIT_MS): Promise<void> | undefined {
  pruneDue();
  if (running.size === 0 && due.size === 0) return undefined;
  try {
    const host = getSessionByClaudeIdSync(sessionId)?.host;
    if (!host || host === '__local__') return undefined;
    const drains = drainsOfHost(host);
    if (!drains.length) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      Promise.allSettled(drains).then(() => undefined),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, maxMs); timer.unref?.(); }),
    ]).finally(() => clearTimeout(timer));
  } catch {
    return undefined; // the filing goes on as before
  }
}
registerHostHandOffWait((sid) => hostHandOffWait(sid));

/** Every resend of unsent conflict letters started so far: each drain starts one beside itself, never inside it. */
const resending = new Set<Promise<void>>();

/** Resolves once every resend of unsent conflict letters started so far has finished (sent, or failed and logged). */
export function conflictLetterResendsSettled(): Promise<void> {
  return inFlightSettled(resending);
}

/**
 * One handover per host at a time; a call while one runs joins it. Not one that rides a
 * connection already gone: its commands fail "not connected", and a new connection that joined
 * it failed with them and waited 30 s for its next try (2026-11-12, a flaky test that a
 * reconnect in production does the same). Then this call runs its own once that one ends.
 */
export function runOfflineHandover(conn: HandoverConnection): Promise<HandoverResult> {
  // A leader switch's stop: this server writes no more leader data (lib/leader-clocks.ts). The journal stays on its
  // host, unacked, and the next leader's link drains it.
  if (homeWritesStopped()) return Promise.reject(new Error('this server is stopping for a leader switch: the next leader drains this journal'));
  if (conn.aliases) noteSameJournal(conn.aliases);
  const journal = journalOf(conn);
  const existing = running.get(journal);
  if (existing) {
    if (existing.conn === conn || existing.conn.alive?.() !== false) return existing.job;
    return existing.job.catch(() => undefined).then(() => runOfflineHandover(conn));
  }
  // Every drain first letters what an earlier one left unsent (a drain that threw after a
  // conflict was durable, a letter that failed, a crash): its redrain acks from the ledger
  // with nothing new to letter, so waiting for the next boot kept the away text unseen.
  const resend = import('./offline-merge/letter.js').then((m) => m.resendUnsentConflictLetters()).then(() => undefined, (err: unknown) => {
    log.session.warn('offline handover: unsent conflict letters were not resent', { error: err instanceof Error ? err.message : String(err) });
  });
  trackInFlight(resending, resend);
  const startedAt = Date.now();
  const job = handover(conn).finally(() => {
    if (running.get(journal)?.job === job) running.delete(journal);
    // Only a drain that began after the nudge has seen what the nudge was about (one marked
    // under the link's own name, before it knew the journal's, too).
    for (const key of new Set([journal, conn.hostKey])) {
      const d = due.get(key);
      if (d && d.at <= startedAt) { due.delete(key); d.resolve(); }
    }
  });
  running.set(journal, { conn, job });
  // Starts asked while away that their writer could not run (offline-merge/asked-starts.ts): run once
  // this drain is over, never inside it; a drain that left records on the host holds its own host's.
  // Loaded with this file: a drain with no kept start does no more work, not even a module load.
  const afterDrain = (pending: boolean, onlyCloses?: readonly string[], taken = true, runs?: readonly string[]) => {
    // Under every name of the journal (as handoverRunningFor matches): a record names whichever drained it.
    const names = [...new Set([...journalNamesOf(conn.hostKey), ...(conn.aliases ?? []), journal])];
    noteDrainEnded(names, pending, onlyCloses, runs);
    // A stop that waited for this journal is looked at (sessions/away-work.ts).
    if (taken) journalDrained(names, conn.hostKey === COMPANION_HANDOVER_HOST);
    void runAskedStarts(`drain:${conn.hostKey}`);
    companionJournalRead(conn.hostKey);
  };
  job.then((r) => afterDrain(r.pending === true || r.held === true, r.held === true ? undefined : r.waitsOnCloses, r.held !== true, r.waitsOnRuns), () => afterDrain(true, undefined, false));
  return job;
}

/** Tests only. */
export function _resetOfflineHandoverForTesting(): void {
  // A resend left hanging by one test never holds a later test's wait.
  resending.clear();
  running.clear();
  letterFailing.clear();
  logDiskErrorHosts.clear();
  heldLoggedAt.clear();
  resumesToRescue.clear();
  stopsToRun.clear();
  for (const d of due.values()) d.resolve();
  due.clear();
}

/**
 * The time this session was stopped as lost (its host unreachable): from the stop until its
 * host ended it (`endedAt`), or for good while the stop still waits; a stop that ran out
 * (failed) let the session take messages again, from its deadline on. Null: never lost.
 */
async function lostSessionWindow(sid: string): Promise<{ from: number; to: number } | null> {
  try {
    const { getSessionByClaudeId } = await import('./session-tracker.js');
    const rec = await getSessionByClaudeId(sid);
    const from = Date.parse(rec?.hostLost?.at ?? '');
    if (!rec?.hostLost || !Number.isFinite(from)) return null;
    const ended = Date.parse(rec.hostLost.endedAt ?? '');
    if (Number.isFinite(ended)) return { from, to: ended };
    if (rec.stopRequest?.state === 'pending') return { from, to: Infinity };
    const { HOST_LOST_STOP_MAX_MS } = await import('./sessions/host-lost.js');
    return { from, to: from + HOST_LOST_STOP_MAX_MS };
  } catch {
    return null;
  }
}

/** Is the host this drain reads revoked, under any name of its machine (revoked-hosts.ts; the daemon's own names too, as this link worked them out)? */
async function drainRevoked(conn: HandoverConnection): Promise<boolean> {
  const { hostRevokedNow } = await import('./session-channel/revoked-hosts.js');
  return hostRevokedNow(conn.hostKey) || (conn.aliases ?? []).some((a) => hostRevokedNow(a));
}

/** The last time a held drain was logged, per host: a revoked host's link asks on every copy round. */
const heldLoggedAt = new Map<string, number>();
const HELD_LOG_EVERY_MS = 10 * 60_000;

/**
 * The replicas' copies go again after a drain took records: a host replica lets an "awaiting
 * copy" mark go once a manifest from after the ack stored the key, and a write that changed no
 * row (a duplicate create, a refused one) brings no round of its own. Never awaited.
 */
function sendCopiesAgain(batch: Batch): void {
  const { hostKey } = batch.conn;
  void (async () => {
    (await import('./replication/task-replica.js')).resendTaskReplicaSoon();
    (await import('./replication/kinds/copy-kind.js')).resendCopyKindsSoon();
    if (batch.notesAcked) {
      // The companion's copy goes over HTTPS (stage 4), a host's over its daemon link.
      const notes = await import('./host-replica.js');
      if (hostKey === notes.COMPANION_REPLICA_HOST) void notes.syncCompanionHostReplica();
      else (await import('../providers/daemon-connection.js')).getConnectedDaemonConnection(hostKey)?.pushHostReplica();
    }
  })().catch((err) => log.session.warn('offline handover: could not send the copies again', { host: hostKey, error: err instanceof Error ? err.message : String(err) }));
}

async function handover(conn: HandoverConnection): Promise<HandoverResult> {
  const result: HandoverResult = { rounds: 0, records: 0, imported: 0, settled: 0, replayed: 0, skipped: 0, failed: 0 };
  // A revoked host's journal is held, not dropped: its records are what its sessions and its
  // person did while this Mac was away, and dropping them would lose that work. Nothing is read
  // or acked, so the host keeps every record, and the first drain after an allow takes them in
  // (session-channel/revoked-hosts.ts; host-doors.ts says so in the revoke's answer).
  if (await drainRevoked(conn)) {
    const now = Date.now();
    if (now - (heldLoggedAt.get(conn.hostKey) ?? 0) >= HELD_LOG_EVERY_MS) {
      heldLoggedAt.set(conn.hostKey, now);
      log.session.info('journal drain held: the host is revoked; its records stay on it until it is allowed again', { host: conn.hostKey });
    }
    return { ...result, held: true };
  }
  // A task's updated_at as it was BEFORE this handover wrote anything: a second
  // queued write for the same task must not lose to the first one's own stamp.
  const baseline = new Map<string, number>();
  const unapplied: Unapplied[] = [];
  const v2 = conn.journalV2 === true;
  const [{ ConflictLog }, { measureHostClock, hostClockOffset }, letters] = await Promise.all([
    import('./offline-merge/conflict-log.js'), import('./offline-merge/host-clock.js'), import('./offline-merge/letter.js'),
  ]);
  const batch: Batch = {
    conn, v2, baseline, result, unapplied,
    conflicts: new ConflictLog(conn.hostKey, WALNUT_HOME),
    remap: new Map(), givenUp: new Set(), apartRows: new Map(), offset: 0, retryIn: null, notYet: new Map(), runsLeft: new Map(), awaited: new Map(), waits: new Set(), createsLeft: new Set(), left: false, leftOther: false, stopped: false,
    kinds: await drainedV2Kinds(conn.hostKey),
  };
  // Registered before anything can write the log: a resend never takes a live drain's log.
  letters.openDrainLog(batch.conflicts.drainId);
  try {
    if (!(await drainRounds(batch, measureHostClock, hostClockOffset)) || batch.retryIn !== null) result.pending = true;
    if (result.pending && !result.held && !batch.leftOther && batch.notYet.size > 0) result.waitsOnCloses = [...new Set(batch.notYet.values())];
    if (result.pending && batch.runsLeft.size > 0) result.waitsOnRuns = [...new Set(batch.runsLeft.values())];
  } finally {
    // Also when a round threw: an ack whose answer the link lost was still taken there, and the
    // redrain, with no record left, would send nothing.
    if (batch.ackSent) sendCopiesAgain(batch);
    // How full the host's journal got while this Mac was away: a Walnut Health item, never awaited.
    if (batch.fill) void noteJournalFill(conn.hostKey, batch.fill);
    // Also when a round threw after a conflict was durable (the ack's link dropped, a
    // later round's drain failed): the redrain acks from the ledger with nothing to letter.
    if (batch.conflicts.entries.length > 0) await letters.sendConflictLetter(batch.conflicts);
    letters.closeDrainLog(batch.conflicts.drainId);
    // Also here: a refusal is in the ledger before its ack, so the redrain of a drain that
    // threw acks it silently, and this is the only time its session can hear of it.
    if (unapplied.length > 0) {
      await tellCallers(unapplied).catch((err: unknown) => {
        log.session.warn('offline handover: the sessions whose writes did not land were not told', { host: conn.hostKey, error: err instanceof Error ? err.message : String(err) });
      });
    }
  }
  if (batch.retryIn !== null) scheduleRetry(conn, batch.retryIn);
  // No record waits: every error this host's retries raised has healed (drain-recovery.ts).
  else void noteDrainSettled(conn.hostKey);
  const stops = stopsToRun.get(conn.hostKey);
  // A record that waits for its next try may hide what came after a stop: the drain of that try runs them.
  if (stops && batch.retryIn === null) {
    stopsToRun.delete(conn.hostKey);
    try {
      const [{ sessionStops }, { judgeOf }] = await Promise.all([import('./sessions/session-stop.js'), import('./sessions/judge-of.js')]);
      for (const [sid, { id, from }] of stops) {
        // One its host judges is that host's to settle, as the flush leaves it.
        if (judgeOf(sid) !== 'host') await sessionStops.settleDrained(sid, id, () => noteResumed(conn.hostKey, sid), from);
      }
    } catch (err) {
      // Each stays pending on its record; the next connect runs it again.
      log.session.warn('offline handover: the stops the companion sent did not run yet', { host: conn.hostKey, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const resumed = resumesToRescue.get(conn.hostKey);
  resumesToRescue.delete(conn.hostKey);
  // Asks the host started while this Mac was away (WP12): adopted by the drain, attached now.
  const { adoptedSessions } = await import('./offline-merge/apply-session.js');
  const adopted = adoptedSessions.get(conn.hostKey);
  // Not while a failed record waits for its next try: that try joins a drain still running, and asking a silent host
  // takes as long as the wait for it, so the record stayed on the host. The drain of that try has them.
  if (adopted?.size && !(batch.stopped && batch.retryIn !== null)) {
    adoptedSessions.delete(conn.hostKey);
    try {
      await (await import('./offline-merge/adopted-state.js')).settleAdoptedSessions(conn, [...adopted]);
      await conn.rescue?.([...adopted]);
    } catch (err) {
      log.session.warn('offline handover: could not look at the asks the host started', { host: conn.hostKey, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (resumed && resumed.size > 0) {
    try {
      await conn.rescue?.([...resumed]);
    } catch (err) {
      // Best effort: the record says stopped until a reconnect looks at the session again.
      log.session.warn('offline handover: could not look at the sessions the host resumed', { host: conn.hostKey, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (result.records > 0) {
    // Section 13 observability: one line per drain, with what it applied, merged and lettered.
    const conflicts = batch.conflicts.entries;
    log.session.info('journal drain', {
      host: conn.hostKey, drainId: batch.conflicts.drainId, ...result,
      applied: result.replayed + result.imported + result.settled,
      merged: new Set(conflicts.map((e) => e.seq)).size,
      conflicts: conflicts.length,
    });
  }
  return result;
}

/** The drain's rounds: take what the host hands over, ack what was taken, until it is empty. True once a read found it empty. */
async function drainRounds(
  batch: Batch,
  measureHostClock: typeof import('./offline-merge/host-clock.js').measureHostClock,
  hostClockOffset: typeof import('./offline-merge/host-clock.js').hostClockOffset,
): Promise<boolean> {
  const { conn, v2, result } = batch;
  // To a companion that does not say which new tasks were asked to stay local, `task-create` is named only
  // to take the ones it journaled already (held here: apply-v2.ts createTask), in order with what follows
  // them; the drain ends on a round that does not name it, so it journals no more (drainedV2Kinds).
  const withCreates = (kinds: readonly string[]): string[] => (kinds.includes('task-create') ? [...kinds] : [...kinds, 'task-create']);
  const companion = v2 && conn.hostKey === COMPANION_HANDOVER_HOST;
  let ending = false;
  if (companion) batch.kinds = withCreates(batch.kinds);
  // Every record up to `past` was looked at in this drain, and what is still there waits: the next read
  // asks for the ones behind it, so a read full of waiting records never hides the rest. A host of an
  // older build answers from its journal's start whatever is asked (`fromStart`): read as before.
  let past = 0;
  let fromStart = false;
  // Only a round that took something counts: a read past waiting records moves on through the journal and ends with it.
  for (let round = 0, first = true; round < MAX_ROUNDS; first = false) {
    // Revoked while this drain runs: the rounds left stay on the host, unread and unacked (N3).
    if (!first && await drainRevoked(conn)) { batch.result.held = true; batch.leftOther = true; return false; }
    const sentAt = Date.now();
    const asked = companion ? mark() : 0;
    const reply = await conn.send('offline.drain', { home: WALNUT_HOME, ...(v2 ? { kinds: [...batch.kinds] } : {}), ...(past > 0 ? { after: past } : {}) }, RPC_TIMEOUT_MS);
    if (reply.ok === false) throw new Error(String(reply.error ?? 'offline.drain refused'));
    batch.fill = mergeJournalFill(batch.fill ?? null, readJournalFill(reply.fill));
    if (v2) measureHostClock(conn.hostKey, sentAt, Date.now(), reply.now);
    batch.offset = hostClockOffset(conn.hostKey) ?? 0;
    const records = ((Array.isArray(reply.records) ? reply.records : []) as OfflineRecord[]).slice().sort((a, b) => a.seq - b.seq);
    if (past > 0 && records.some((r) => r.seq <= past)) { fromStart = true; past = 0; }
    // Nothing behind the records this drain left: they are all there is.
    const onlyLeft = past > 0 && records.length === 0 && batch.left;
    // The companion's answer says which switched kinds its build writes (apply-v2.ts drainedV2Kinds).
    // One this drain left out only because that was not known yet (this Mac just started) is named
    // from the next round on, and an answer that brought nothing gets that round now. The other way
    // too: a companion that went back to a build that writes none is told the narrower list in this
    // same drain, not in the next one, so it stops taking what it cannot hand back at once. At most
    // one extra round per change of its word.
    let nextKinds: string[] | null = null;
    if (companion) {
      noteCompanionWrites(reply.writes);
      // And which of them it still holds something open of: named with the experiment off until it ended.
      noteCompanionHolds(reply.holds);
      if (batch.kinds.includes('task-create')) noteCompanionRead(asked, records.length > 0 || onlyLeft, reply.taskQueue, reply.journalId);
      if (onlyLeft) return false;
      const named = await drainedV2Kinds(conn.hostKey);
      // The ending round brought something written meanwhile: taken from a round that names every kind.
      if (ending && records.length > 0) { ending = false; batch.kinds = withCreates(named); past = 0; continue; }
      const now = ending ? named : withCreates(named);
      const changed = now.length !== batch.kinds.length || now.some((k) => !batch.kinds.includes(k));
      if (changed && records.length === 0) { batch.kinds = now; past = 0; continue; }
      // This round's records were handed out for the kinds it named, so they are taken under those
      // (the answer that carries a led ask's last state is the one that says none is held any
      // more); the next round names the new list.
      if (changed) nextKinds = now;
      if (records.length === 0 && !ending && !named.includes('task-create')) { ending = true; batch.kinds = named; past = 0; continue; }
    }
    // The host keeps one back for now (a message on its way to the companion): it says so, and when to drain again.
    if (records.length === 0 && reply.more === true) { batch.leftOther = true; return false; }
    if (records.length === 0) return !onlyLeft;
    result.rounds++;
    result.records += records.length;
    const acked: number[] = [];
    let stopped = false;
    for (const record of records) {
      // What a session did that waits for its task waits behind it, or it would read as a change of a deleted task.
      const awaits = awaitedTaskOf(batch, record);
      if (awaits) { batch.notYet.set(record.seq, awaits); batch.waits.add(record.seq); batch.left = true; noteCreateLeft(batch, record); continue; }
      const step = await takeRecord(batch, record);
      noteAwaited(batch, record, step === 'leave');
      // Left for any reason but a close's wait for what is not here yet: the host's starts wait too.
      if (step === 'stop' || (step === 'leave' && !batch.notYet.has(record.seq))) batch.leftOther = true;
      if (step === 'stop') { stopped = batch.stopped = true; break; }
      if (step === 'ack') acked.push(record.seq);
      else { batch.left = true; noteCreateLeft(batch, record); }
    }
    // Every conflict of what is acked is on disk BEFORE the ack (a write failure throws: no ack).
    batch.conflicts.flush();
    const pushedTriggers = !!conn.pushTriggers && records.some((r) => r.kind === 'op' && r.op.startsWith('trigger_') && acked.includes(r.seq));
    if (pushedTriggers) await settlesWithin(conn.pushTriggers!(), TRIGGER_PUSH_WAIT_MS);
    if (v2) {
      // `now`: this server's clock after it applied them, so a host replica can tell a copy
      // manifest built after this ack from one built before it (replica/overlay.ts).
      // Also when its answer was lost: the host may have taken it, and holds the acked notes until a
      // copy round from after it.
      try {
        if (acked.length) batch.ackSent = true;
        // `waits`: what stays there for a session whose task is not here yet, so it holds no other session of the host away.
        if (acked.length || batch.waits.size) await conn.send('offline.ack', { home: WALNUT_HOME, seqs: acked, now: Date.now(), ...(batch.waits.size ? { waits: [...batch.waits] } : {}) }, RPC_TIMEOUT_MS);
      } finally {
        await noteCopiesAcked(batch, records, acked);
      }
      // The ack lifted the holds: a set the push above did not get there in time goes now.
      if (pushedTriggers) void conn.pushTriggers?.().catch(() => undefined);
    } else {
      // An old daemon acks by watermark: only the prefix before the first record that waits.
      let upTo = 0;
      for (const r of records) { if (!acked.includes(r.seq)) break; upTo = r.seq; }
      if (upTo > 0) batch.ackSent = true;
      if (upTo > 0) await conn.send('offline.ack', { home: WALNUT_HOME, upTo }, RPC_TIMEOUT_MS);
    }
    if (nextKinds) batch.kinds = nextKinds;
    if (v2 && !fromStart) past = nextKinds ? 0 : records[records.length - 1].seq;
    // A stop waits for its backoff; a round that acked nothing (what waits, unknown kinds) ends here, unless the host says there is more behind it.
    if (stopped || (acked.length === 0 && !(past > 0 && reply.more === true))) return false;
    if (acked.length > 0) round++;
  }
  // Out of rounds: more may be there.
  batch.leftOther = true;
  return false;
}

/** An acked note (WP11) or memory save (stage 4d) is held there until a copy round from after the ack: that kind's manifest goes again. */
async function noteCopiesAcked(batch: Batch, records: readonly OfflineRecord[], acked: readonly number[]): Promise<void> {
  const took = (...kinds: string[]): boolean => records.some((r) => kinds.includes(r.kind as string) && acked.includes(r.seq));
  const kinds = [...(took('note', 'note-move') ? ['notes' as const] : []), ...(took('memory') ? ['memory' as const] : [])];
  if (kinds.length === 0) return;
  const { noteRecordsAcked } = await import('./host-replica.js');
  for (const kind of kinds) noteRecordsAcked(batch.conn.hostKey, kind);
  batch.notesAcked = true;
}

/** One drain's state across its rounds. */
interface Batch {
  conn: HandoverConnection;
  v2: boolean;
  baseline: Map<string, number>;
  result: HandoverResult;
  unapplied: Unapplied[];
  conflicts: import('./offline-merge/conflict-log.js').ConflictLog;
  /** Created-while-away ids this Mac re-minted (a collision), for later records of the batch. */
  remap: Map<string, string>;
  /** Tasks whose earlier record was given up: their later records are given up with it. */
  givenUp: Set<string>;
  /** Queued messages whose change waits apart, by session and row: the seq of the first. A later change of one waits behind it. */
  apartRows: Map<string, number>;
  /** Host clock offset of this drain (ms to add to a host time). */
  offset: number;
  /** A record waits for its backoff: drain again after this many ms. */
  retryIn: number | null;
  /** Records left on the host only to wait for what is not here yet, by seq: the task each is of. */
  notYet: Map<number, string>;
  /** Those of them that are a session the host started for a task. */
  runsLeft: Map<number, string>;
  /** Sessions the host started for a task that is not here yet (apply-session.ts), with that task: left with all they did there. */
  awaited: Map<string, string>;
  /** The seqs left for those sessions: their own records and what they did (`offline.ack` `waits`). */
  waits: Set<number>;
  /** Tasks whose create this drain read and left on the host: they are on their way, whatever the companion says, and what was done to them waits behind it. */
  createsLeft: Set<string>;
  /** A record of this drain was left on the host. */
  left: boolean;
  /** A record was left or stopped for another reason, or the rounds ended before the journal was empty. */
  leftOther: boolean;
  /** A record failed and waits for its next try: what the host kept after it is not applied yet. */
  stopped: boolean;
  /** Note or memory records were acked (WP11, stage 4d): the host's copy goes again after the drain. */
  notesAcked?: boolean;
  /** An ack went out, answered or not: every copy goes again after the drain (sendCopiesAgain). */
  ackSent?: boolean;
  /** How full the host's journal got (its rounds' `fill` together; journal-fill.ts), or null from an older daemon. */
  fill?: JournalFill | null;
  /** The v2 kinds this drain names and takes (apply-v2.ts drainedV2Kinds), read when it starts; the companion's first answer may add one (drainRounds). */
  kinds: readonly string[];
}

/** A create left behind (its maker, or what is above it, is not here yet): all that is of that task waits for it. */
function noteCreateLeft(batch: Batch, record: OfflineRecord): void {
  const task = (record as { kind?: unknown }).kind === 'task-create' ? recordTask(batch, record) : undefined;
  if (task) batch.createsLeft.add(task);
}

/** Keep, or let go, a run the host started that waits for its task (takeRecord left it). */
function noteAwaited(batch: Batch, record: OfflineRecord, left: boolean): void {
  const sid = taskRunSession(record as { kind?: unknown });
  if (!sid) return;
  if (left) { batch.awaited.set(sid, recordTask(batch, record) ?? ''); batch.waits.add(record.seq); }
  else { batch.awaited.delete(sid); batch.waits.delete(record.seq); }
}

/** The task a record waits for with its session (Batch.awaited): it is of that session, or of that task. The run's own record goes its own way. */
function awaitedTaskOf(batch: Batch, record: OfflineRecord): string | undefined {
  if ((batch.awaited.size === 0 && batch.createsLeft.size === 0) || taskRunSession(record as { kind?: unknown })) return undefined;
  const r = record as { sid?: unknown; callerSid?: unknown; fromSessionId?: unknown; toSessionId?: unknown; toTaskId?: unknown; actor?: { sid?: unknown }; row?: { fromSessionId?: unknown; toSessionId?: unknown } };
  for (const sid of [r.sid, r.callerSid, r.fromSessionId, r.toSessionId, r.actor?.sid, r.row?.fromSessionId, r.row?.toSessionId]) {
    const task = typeof sid === 'string' ? batch.awaited.get(sid) : undefined;
    if (task !== undefined) return task || 'unknown';
  }
  const task = recordTask(batch, record) ?? (typeof r.toTaskId === 'string' ? r.toTaskId : undefined);
  return task && (batch.createsLeft.has(task) || [...batch.awaited.values()].includes(task)) ? task : undefined;
}

/**
 * The ops a host holds while nothing can take them (offline-host-core.ts holdWrite and its HELD_WHEN,
 * MAC_DRAINS `held-op`; the set-up calls, a usage_watch write and a kept-local trigger_create, for a
 * Mac that drains `held-setup`; a session's writes of its own work, a task note's append among them,
 * for one that drains `held-own-task`).
 */
const HELD_OPS: ReadonlySet<string> = new Set([
  'task_send', 'session_send', 'agent_memory_write', 'usage_watch', 'trigger_create',
  'agent_skill_write', 'brief_write', 'board_post_delete', 'board_remind', 'board_lanes_set', 'board_card_set',
  'thread_create', 'thread_update', 'thread_split', 'thread_file', 'thread_move', 'thread_parent', 'org_report',
  'task_watch', 'board_set', 'board_edit', 'board_post', 'board_project_set', 'approval_request', 'task_note_write',
]);
/** The held ops that name the task they write by `id`, as their op does (the others name it by `task`). */
const HELD_BY_ID: ReadonlySet<string> = new Set(['task_note_write']);
/** v1 kinds keep their meaning; v2 kinds the Mac applies are APPLIED_V2_KINDS (those a drain names: drainedV2Kinds). */
const V1_KINDS = new Set(['row', 'settle', 'delivery', 'settings', 'stop', 'resume', 'op']);
/** Retries of a record that threw, on the same connection, before it is given up (section 5). */
let retryBackoffMs = [5_000, 30_000, 120_000];
/**
 * Thrown records by `${retryNameOf(conn)}|${opId or seq}`: how often they threw, and when the next try
 * is due. One key for every name of the journal: two names of one daemon drain one journal, and keyed
 * by the link's name each counted its own tries and its own wait (2026-12-09: a close that waited
 * under one name was tried again at once under the other).
 */
const failing = new Map<string, { count: number; nextAt: number; reason: string; apart?: true; notYet?: number; notYetAll?: number; freeFor?: string; told?: true; since?: number; unbounded?: true }>();
/**
 * A record's waits for an input that is not here yet (WaitsApart notYet) take none of its tries, up to
 * NOT_YET_TRIES in one stretch: 5 s, 30 s, then a minute each, about 20 minutes of this server trying
 * without a break. Past them each such wait is a try, so a host that answers no read while this server
 * is up is given up in the end and its session told. A try that comes NOT_YET_GAP_MS or more after the
 * last wait was due starts the stretch anew: this server was asleep or the link was down meanwhile (a
 * laptop wakes for a moment many times in a night's sleep, and each wake is a try that cannot be made).
 * NOT_YET_TOTAL bounds all of a record's free waits, stretches together: a link that comes and goes
 * for ever, with reads that never answer, does not hold a close for ever.
 *
 * A session a host started whose task is not here yet (`run: 'task'`) is not bounded by tries while a
 * companion is set up: only a read of the companion to its end, asked for after the record came
 * (offline-merge/companion-read.ts; `since`: when it came, on its count), shows that its task does not
 * come. Until then these bounds only say when the person is told that it waits. Nor is one whose task's
 * create this same host still holds (its maker waits too): that create is read before it, and decided first.
 */
const NOT_YET_TRIES = 20;
const NOT_YET_TOTAL = 200;
const NOT_YET_WAITS_MS = [5_000, 30_000, 60_000];
const NOT_YET_GAP_MS = 10 * 60_000;
let notYetWaitsMs = NOT_YET_WAITS_MS;
let notYetTries = NOT_YET_TRIES;
let notYetTotal = NOT_YET_TOTAL;
/**
 * Records whose letter entry could not be written (a full disk), by the same key: they back
 * off like a failed apply, and once the steps are spent the record is acked with its entry
 * kept in that drain's letter only (HEAD acked them), so the host's gateway is not held
 * offline for as long as the disk stays full. A note record is the exception: its text
 * exists only on the host until the ack, so it waits at the last step until the log takes it.
 */
const letterFailing = new Map<string, { count: number; nextAt: number }>();
/** Hosts whose conflict log write failure was logged as an error (once, until a write works). */
const logDiskErrorHosts = new Set<string>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** How long an ack of trigger records waits for the host to take the new trigger set (bounded: the ack still goes). */
const TRIGGER_PUSH_WAIT_MS = 10_000;
/** How often a record waits on a running request with its op id before it waits for a retry. */
const RESERVE_TRIES = 5;
/** How long one wait on a running request with the record's op id may take. */
let reservationWaitMs = RPC_TIMEOUT_MS;
/** A record whose op is still running here is drained again after this. */
const RESERVED_RETRY_MS = 2_000;

/** True when `p` settled within `ms` (its value is not needed: the ledger is read after). */
async function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p.then(() => true, () => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); timer.unref?.(); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Tests only: a shorter bound on one wait for a running request with the record's op id. */
export function _setReservationWaitForTesting(ms: number | null): void {
  reservationWaitMs = ms ?? RPC_TIMEOUT_MS;
}

/** Tests only: shorter backoff steps, fewer waits for an input not here yet that take no try, and shorter ones. */
export function _setHandoverBackoffForTesting(steps: number[] | null, opts: { notYetTries?: number; notYetTotal?: number; notYetWaitsMs?: number[] } = {}): void {
  retryBackoffMs = steps ?? [5_000, 30_000, 120_000];
  notYetWaitsMs = opts.notYetWaitsMs ?? NOT_YET_WAITS_MS;
  notYetTries = opts.notYetTries ?? NOT_YET_TRIES;
  notYetTotal = opts.notYetTotal ?? NOT_YET_TOTAL;
  failing.clear();
  for (const t of retryTimers.values()) clearTimeout(t);
  retryTimers.clear();
}

/** Drain the host again once a record's backoff ran out, on the same connection while it lives. */
function scheduleRetry(conn: HandoverConnection, ms: number): void {
  const journal = journalOf(conn);
  const prev = retryTimers.get(journal);
  if (prev) clearTimeout(prev);
  const t = setTimeout(() => {
    retryTimers.delete(journal);
    if (conn.alive && !conn.alive()) return;
    runOfflineHandover(conn).catch((err) => {
      log.session.warn('offline handover: retry failed', { host: conn.hostKey, error: err instanceof Error ? err.message : String(err) });
    });
  }, ms);
  t.unref?.();
  retryTimers.set(journal, t);
}

/**
 * The call id a record's op is replayed under (src/lib/op-call-id.ts): a try after one whose
 * answer was lost meets that try's writes instead of applying them twice.
 */
function recordCall(host: string, record: OfflineRecord): { callId?: string } {
  // A write a host held for the server (holdWrite) carries the call id its caller sent: replayed
  // under it, a retry of that call meets the replay's writes, and op_result finds it. A Board write
  // the host made itself (unmarked: Board ops were never held before the `held` mark) keeps its own.
  const own = record.kind === 'op' && (record.held === true || (HELD_OPS.has(record.op) && !record.op.startsWith('board_'))) ? record.callId : undefined;
  if (isCallId(own)) return { callId: own };
  const opId = recordOpId(record);
  return opId ? { callId: journalCallId(host, opId, Number((record as { rev?: unknown }).rev) || 1) } : {};
}

/**
 * The task an op record writes. A trigger's id is a routine's, a held message's `id` is the task it
 * was sent to, and a held usage_watch's `id` is a watch: none names a task it writes (a usage_watch
 * given up must never give up that task's later records). Any other held op names one only by an
 * explicit `task` (its `id` is a thread's, or the task a watch watches).
 */
function opTask(record: Extract<OfflineRecord, { kind: 'op' }>): string | undefined {
  // A held close (offline-merge/held-close.ts) names the task it completes, whichever op it rides.
  if (isHeldClose(record)) return heldCloseTask(record) || undefined;
  if (record.op.startsWith('trigger_') || record.op === 'task_send' || record.op === 'session_send' || record.op === 'usage_watch') return undefined;
  if (HELD_OPS.has(record.op)) {
    const named = HELD_BY_ID.has(record.op) ? record.args?.id : record.args?.task;
    return typeof named === 'string' && named ? named : undefined;
  }
  return String(record.args?.id ?? record.args?.task ?? '') || undefined;
}

/** The queued message a `session-act` record changes, by session and row. */
function queuedRowOf(record: OfflineRecord): string | undefined {
  const r = record as { kind: string; sid?: unknown; rowId?: unknown };
  return r.kind === 'session-act' && typeof r.rowId === 'string' ? `${String(r.sid)}|${r.rowId}` : undefined;
}

function recordOpId(record: OfflineRecord): string | undefined {
  const id = (record as { opId?: unknown }).opId;
  return typeof id === 'string' && id ? id : undefined;
}

/** The task a record writes (v1 op or v2 kinds), for give-up and the letter. */
function recordTask(batch: Batch, record: OfflineRecord): string | undefined {
  if (record.kind === 'op') return opTask(record);
  if (V1_KINDS.has(record.kind)) return undefined;
  return v2TaskIdOf(record as unknown as V2Record, batch.remap, batch.conn.hostKey);
}

/**
 * A held write of a session this Mac does not know: its refusal goes to the user's letter, for nobody else
 * can be told (letter-rules.ts refusedBySession). A script or a terminal names no session, and heard at the
 * time that its call was only held.
 */
async function heldByUnknown(record: OfflineRecord): Promise<boolean> {
  if (record.kind !== 'op' || record.held !== true || !record.callerSid || isExternalCallerSid(record.callerSid)) return false;
  return !(await (await import('./session-tracker.js')).getSessionByClaudeId(record.callerSid).catch(() => null));
}

/** The letter kinds of a record this Mac does not take (refused, or given up). */
const NOT_TAKEN = new Set<string>(['refused', 'given-up', 'actor-dropped', 'board']);

/**
 * Take one record: 'ack' (applied, a no-op, refused into the letter, or given up),
 * 'stop' (it threw and waits for its backoff; later records wait behind it), or
 * 'leave' (a kind this Mac does not know: never acked, the next Mac takes it; or a best-effort
 * record that waits apart, WaitsApart: the records behind it go on).
 */
async function takeRecord(batch: Batch, record: OfflineRecord): Promise<'ack' | 'stop' | 'leave'> {
  const host = batch.conn.hostKey;
  const known = V1_KINDS.has(record.kind) || batch.kinds.includes(record.kind);
  if (!known) {
    log.session.warn('offline handover: a record of a kind this Mac does not know is left on the host', { host, seq: record.seq, kind: record.kind });
    return 'leave';
  }
  const opId = recordOpId(record);
  const taskId = recordTask(batch, record);
  const rev = Number((record as { rev?: unknown }).rev) || 1;
  const key = opId ? { hostKey: host, home: WALNUT_HOME, opId, rev } : null;
  const { lookupJournaled, recordApplied, reserveJournaled } = await import('./offline-merge/ledger.js');
  const actor = (record as { actor?: { kind?: string; deviceId?: string; name?: string } }).actor;
  const callerSid = record.kind === 'op' ? record.callerSid : actor?.kind === 'session' ? String((actor as { sid?: unknown }).sid ?? '') : '';
  // The op a session called, for the notice it gets when its write did not land.
  const opName = record.kind === 'op' ? record.op : (record.kind as string) === 'letter' ? 'human_inbox_send' : record.kind;
  const retryKey = `${retryNameOf(batch.conn)}|${opId ?? `seq:${record.seq}`}`;
  // A record whose letter entry could not be written waits out its backoff first.
  const letterWait = letterFailing.get(retryKey);
  if (letterWait && letterWait.nextAt > Date.now()) {
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, letterWait.nextAt - Date.now());
    return 'stop';
  }
  /** A note record's bodies, read from the host once per take (noteBodies). */
  let bodies: Promise<NoteBodies | null> | undefined;
  /**
   * A letter entry for this record, durable BEFORE the ledger row or the ack that would
   * let a redrain skip it (offline-merge/conflict-log.ts addDurable). False: the log could
   * not be written, nothing is recorded, and the record waits for its backoff
   * (letterNotWritten; true once the steps are spent, the entry kept in memory). A note
   * record's entry carries its bodies in full (the host frees them at the ack); false
   * when they cannot be read from the host. A session a host started alone for a task
   * (`run: 'task'`) that is not taken has its CLI ended once the letter says so (apply-session.ts
   * endRefusedRun): nothing on this Mac would ever look at it, unless its refusal leaves it running
   * (RefusedWrite leavesRunning). `why`: the entry's mark (a held close
   * the Mac could not check, which no letter lists: letter-rules.ts heldCloseUnchecked).
   */
  const letter: TakeState['letter'] = async (kind, reason, why, opts = {}) => {
    let attached: NoteBodies | null = {};
    if (isNoteRecord(record)) {
      bodies ??= noteBodies(batch, record);
      attached = await bodies;
      if (!attached) return false;
    }
    const ending = NOT_TAKEN.has(kind) && !opts.leavesRunning ? refusedRunWords(record, host) : '';
    // A chat message's words stay out of the log (words-at-rest.ts): its length is kept.
    const entry = { kind, seq: record.seq, ...(opId ? { opId } : {}), recordKind: record.kind, ...(taskId ? { taskId } : {}), ...(why ? { why } : {}), reason: reason + ending, record: withoutChatWords(record), ...(actor ? { actor } : {}), ...attached };
    let written: boolean;
    try {
      batch.conflicts.addDurable([entry]);
      letterFailing.delete(retryKey);
      logDiskErrorHosts.delete(host);
      written = true;
    } catch (err) {
      written = letterNotWritten(batch, record, entry, retryKey, err);
    }
    if (written && ending) endRefusedRun(record, host);
    return written;
  };
  // The ledger first: a write a forward (or an earlier drain) applied is never lettered as
  // not applied, whoever made it (a device unpaired since) and whatever became of the
  // task's earlier records.
  // A keyed create cut by a restart runs again: its key makes one task however often it is asked.
  const ledgerSays = () => {
    const hit = key ? lookupJournaled(key) : null;
    return hit?.outcome === 'cut' && provenCreateMark(record) ? null : hit;
  };
  const early = ledgerSays();
  if (early) return ledgerHit(batch, record, early, { retryKey, taskId, callerSid, opName, letter });
  if (giveUpKeys(record, taskId).some((k) => batch.givenUp.has(k))) {
    const what = (record.kind as string) === 'memory' ? 'memory document' : isNoteRecord(record) || (record.kind as string) === 'note-move' ? 'note'
      : (record.kind as string) === 'conversation-edit' ? 'chat' : 'task';
    const reason = `an earlier change to this ${what} could not be applied, so this later one was not applied either`;
    if (!(await letter('given-up', reason))) return 'stop';
    if (key) recordApplied(key, { outcome: 'given-up', detail: 'earlier record of the task given up', source: 'drain' });
    batch.result.failed++;
    // Its session is told, as for a record given up on its own (applyTaken): a held close given up
    // with an earlier record left its session believing the close was still held (round 1 review).
    if (callerSid) batch.unapplied.push({ callerSid, op: opName, taskId: taskId ?? '', reason });
    return 'ack';
  }
  if (actor?.kind === 'device' && !(await devicePaired(String(actor.deviceId ?? '')))) {
    // A device that removed itself and is already gone here: nothing is lost, nothing to tell.
    if ((record as { kind: string }).kind === 'device-revoke') {
      if (key) recordApplied(key, { outcome: 'noop', detail: 'device already gone', source: 'drain' });
      batch.result.skipped++;
      log.session.info('offline handover: a device removed while away was already gone', { host, seq: (record as { seq?: number }).seq, opId, deviceId: actor.deviceId });
      return 'ack';
    }
    if (!(await letter('actor-dropped', `${actor.name ?? actor.deviceId} is no longer paired with ${thisMachine()}`))) return 'stop';
    if (key) recordApplied(key, { outcome: 'refused', detail: 'device no longer paired', source: 'drain' });
    batch.result.skipped++;
    log.session.warn('offline handover: a change from a device no longer paired is dropped', { host, seq: record.seq, opId, deviceId: actor.deviceId });
    return 'ack';
  }
  // A session Walnut stopped here because this host could not be reached (sessions/host-lost.ts):
  // the task went on elsewhere, so what that session did on this host after the stop is not
  // applied (kept in the drain's conflict log). Before the stop it was the task's session, and its
  // writes go through as any.
  if (callerSid && (record.kind === 'op' || actor?.kind === 'session')) {
    const lost = await lostSessionWindow(callerSid);
    const at = record.at + batch.offset;
    if (lost && at >= lost.from && at < lost.to) {
      const reason = `its session was stopped when ${host} could not be reached and the task went on elsewhere, so what it did afterwards on ${host} is not applied`;
      if (!(await letter('refused', reason))) return 'stop';
      if (key) recordApplied(key, { outcome: 'refused', detail: 'session host lost', source: 'drain' });
      batch.result.skipped++;
      log.session.warn('offline handover: a write from a session stopped as lost is dropped', { host, seq: record.seq, opId, op: opName, callerSid, taskId });
      return 'ack';
    }
  }
  // Two changes of one queued message are made in the order he made them.
  const row = queuedRowOf(record);
  if (row && (batch.apartRows.get(row) ?? Infinity) < record.seq) return 'leave';
  const fail = failing.get(retryKey);
  if (fail && fail.nextAt > Date.now()) {
    // A rerun before the backoff ran out (a host.slice push) takes no attempt. A record that waits
    // apart (WaitsApart) is left where it is, and the records behind it go on.
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, Math.max(0, fail.nextAt - Date.now()));
    if (fail.apart && fail.freeFor) { batch.notYet.set(record.seq, fail.freeFor); if (taskRunSession(record as { kind?: unknown })) batch.runsLeft.set(record.seq, fail.freeFor); if (isCreate(record)) batch.waits.add(record.seq); }
    if (fail.apart && row) batch.apartRows.set(row, record.seq);
    return fail.apart ? 'leave' : 'stop';
  }
  // The ledger: a forward (or an earlier drain) that applied this op already wins; one still
  // running here is waited for.
  let held: import('./offline-merge/ledger.js').Reserved | null = null;
  if (key) {
    for (let i = 0; i < RESERVE_TRIES; i++) {
      // Under the host's key or, for a forward on a socket nobody tagged, this server's own.
      const hit = ledgerSays();
      if (hit) return ledgerHit(batch, record, hit, { retryKey, taskId, callerSid, opName, letter });
      const r = reserveJournaled(key);
      if (r.owner) { held = r; break; }
      // Bounded: a write handler that never answers while its client stays connected must
      // not pin this host's handover (every later drain joins this one).
      if (!(await settlesWithin(r.wait, reservationWaitMs))) break;
    }
    if (!held) {
      const hit = ledgerSays();
      if (hit) return ledgerHit(batch, record, hit, { retryKey, taskId, callerSid, opName, letter });
      // The same op is still running here (or kept being taken first): never applied beside
      // it. The record and everything after it wait for a short retry.
      batch.retryIn = Math.min(batch.retryIn ?? Infinity, RESERVED_RETRY_MS);
      log.session.info('offline handover: the same write is still running here; the record waits', { host, seq: record.seq, opId });
      return 'stop';
    }
  }
  return applyTaken(batch, record, { key, held, retryKey, fail, taskId, callerSid, opName, letter });
}

/**
 * The conflict log could not take a record's entry: false (the record waits for its
 * backoff, counted like a failed apply), or true once the steps are spent (the entry is
 * kept for this drain's letter only and the record is acked). One error per host.
 */
function letterNotWritten(
  batch: Batch, record: OfflineRecord, entry: import('./offline-merge/conflict-log.js').ConflictEntry, retryKey: string, err: unknown,
): boolean {
  const host = batch.conn.hostKey;
  const error = err instanceof Error ? err.message : String(err);
  const count = (letterFailing.get(retryKey)?.count ?? 0) + 1;
  if (count > retryBackoffMs.length && isNoteRecord(record)) {
    // A note's text lives only on the host until the ack frees it: an entry kept in this
    // process alone would be gone with it. The record waits at the last step instead.
    const wait = retryBackoffMs[retryBackoffMs.length - 1] ?? RESERVED_RETRY_MS;
    letterFailing.set(retryKey, { count: retryBackoffMs.length, nextAt: Date.now() + wait });
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, wait);
    log.session.warn('offline handover: a note change waits on the host until the conflict log can be written', { host, seq: record.seq, opId: entry.opId, retryInMs: wait, error });
    return false;
  }
  if (count > retryBackoffMs.length) {
    letterFailing.delete(retryKey);
    batch.conflicts.addMemoryOnly(entry);
    log.session.error('offline handover: the conflict log could not be written after every retry; the record is acked and its entry is only in this drain\'s letter', { host, seq: record.seq, opId: entry.opId, error });
    return true;
  }
  const wait = retryBackoffMs[count - 1];
  letterFailing.set(retryKey, { count, nextAt: Date.now() + wait });
  batch.retryIn = Math.min(batch.retryIn ?? Infinity, wait);
  if (!logDiskErrorHosts.has(host)) {
    logDiskErrorHosts.add(host);
    noteDrainErrorRaised(host);
    log.session.error('offline handover: the conflict log could not be written; the record waits', { host, seq: record.seq, opId: entry.opId, attempt: count, retryInMs: wait, error, recoveryKey: drainRecoveryKey(host) });
  } else {
    log.session.warn('offline handover: the conflict log still cannot be written', { host, seq: record.seq, attempt: count, retryInMs: wait });
  }
  return false;
}

const isCreate = (record: OfflineRecord): boolean => (record.kind as string) === 'task-create';

interface TakeState {
  retryKey: string;
  taskId: string | undefined;
  callerSid: string | undefined;
  opName: string;
  letter: (kind: import('./offline-merge/conflict-log.js').ConflictKind, reason: string, why?: string, opts?: { leavesRunning?: boolean }) => Promise<boolean>;
}

/** A note record's texts for its letter entry: the base it was made on and the save itself. */
type NoteBodies = { notePath?: string; base?: string; replica?: string; bodiesLost?: true };

/**
 * A record whose texts live only on the host until its ack (a note, a memory doc saved on
 * the companion): a letter about it carries them in full.
 */
function isNoteRecord(record: OfflineRecord): boolean {
  return (record.kind as string) === 'note' || (record.kind as string) === 'memory';
}

/**
 * What a give-up of this record gives up with it: its task, or for a note record its
 * path and id, so a later save of that note never merges onto a base that went into the
 * letter (a note record names no task).
 */
function giveUpKeys(record: OfflineRecord, taskId: string | undefined): string[] {
  const r = record as { path?: unknown; noteId?: unknown; doc?: unknown; from?: unknown; to?: unknown; agentId?: unknown; conversationId?: unknown };
  // A chat's later list changes wait behind one that could not be applied (4d).
  if ((record.kind as string) === 'conversation-edit') return typeof r.conversationId === 'string' ? [`conversation:${String(r.agentId)}/${r.conversationId}`] : [];
  // A note move (4d) names both of its paths: a save at either waits behind it.
  if ((record.kind as string) === 'note-move') {
    return [
      ...[r.from, r.to].filter((p): p is string => typeof p === 'string' && !!p).map((p) => `note:${p}`),
      ...(typeof r.noteId === 'string' && r.noteId ? [`note-id:${r.noteId}`] : []),
    ];
  }
  if (!isNoteRecord(record)) return taskId ? [taskId] : [];
  if ((record.kind as string) === 'memory') return typeof r.doc === 'string' ? [`memory:${r.doc}`] : [];
  return [
    ...(typeof r.path === 'string' && r.path ? [`note:${r.path}`] : []),
    ...(typeof r.noteId === 'string' && r.noteId ? [`note-id:${r.noteId}`] : []),
  ];
}

/**
 * The texts of a note record acked without being applied (given up, refused, dropped):
 * the daemon frees a record's bodies at its ack (offline-journal-core.ts), so the letter
 * entry carries them in full ("the change is attached"). Null when the host cannot hand
 * one over: the record is not acked and waits for a later drain.
 */
async function noteBodies(batch: Batch, record: OfflineRecord): Promise<NoteBodies | null> {
  const r = record as { path?: unknown; baseBlob?: unknown; oursBlob?: unknown; seq: number; opId?: unknown };
  const { fetchOfflineBlob } = await import('./offline-merge/blob.js');
  const text = async (sha: unknown): Promise<string | undefined> =>
    typeof sha === 'string' && sha ? (await fetchOfflineBlob(batch.conn, sha, RPC_TIMEOUT_MS)).toString('utf8') : undefined;
  /** One body; `lost` when the host answers that it does not hold it (the other may still be there). */
  const each = async (sha: unknown): Promise<string | undefined | 'lost'> => {
    try { return await text(sha) } catch (err) { if ((err as { code?: unknown }).code === 'not_found') return 'lost'; throw err }
  };
  try {
    const base = await each(r.baseBlob);
    const replica = await each(r.oursBlob);
    // The away text is what the letter is for: a lost base never costs it.
    if (replica !== 'lost' || base !== 'lost') {
      if (replica === 'lost' || base === 'lost') {
        log.session.warn('offline handover: a note change that was not applied lost one of its texts on the host; lettered with the other', {
          host: batch.conn.hostKey, seq: r.seq, opId: typeof r.opId === 'string' ? r.opId : undefined, lost: replica === 'lost' ? 'replica' : 'base',
        });
      }
      return {
        ...(typeof r.path === 'string' && r.path ? { notePath: r.path } : {}),
        ...(base !== undefined && base !== 'lost' ? { base } : {}), ...(replica !== undefined && replica !== 'lost' ? { replica } : {}),
        ...(replica === 'lost' ? { bodiesLost: true as const } : {}),
      };
    }
    throw Object.assign(new Error('offline.blob: not on the host'), { code: 'not_found' });
  } catch (err) {
    // The host answered that it does not hold the body (cleaned up, a damaged journal): no
    // later take reads it either, and waiting would hold every later record of the host. The
    // letter says the text is gone; the record is acked.
    if ((err as { code?: unknown }).code === 'not_found') {
      log.session.warn('offline handover: a note change that was not applied has no text left on the host; lettered without it', {
        host: batch.conn.hostKey, seq: r.seq, opId: typeof r.opId === 'string' ? r.opId : undefined,
      });
      return { ...(typeof r.path === 'string' && r.path ? { notePath: r.path } : {}), bodiesLost: true };
    }
    const wait = retryBackoffMs[retryBackoffMs.length - 1] ?? RESERVED_RETRY_MS;
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, wait);
    log.session.warn('offline handover: a note change that was not applied waits on the host: its text could not be read for the letter', {
      host: batch.conn.hostKey, seq: r.seq, opId: typeof r.opId === 'string' ? r.opId : undefined, retryInMs: wait, error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * The ledger already holds the op: an apply (a forward, an earlier drain) acks silently.
 * A direct write cut by a restart (it may have applied in part) is lettered and never applied.
 * A direct write this Mac REFUSED, whose answer the client never got (the stream died,
 * the replica answered 504, the client retried and the replica journaled it), is the
 * user's change that did not land: it is lettered with the Mac's answer, never dropped.
 */
async function ledgerHit(
  batch: Batch, record: OfflineRecord, hit: import('./offline-merge/ledger.js').LedgerEntry, st: TakeState,
): Promise<'ack' | 'stop'> {
  const host = batch.conn.hostKey;
  const opId = recordOpId(record);
  if (hit.outcome === 'cut') {
    // Its direct write was still running when a server stopped (ledger.ts markOpsCutByStop): it may
    // have applied in part, so this copy is never applied; the letter says to check it.
    const reason = 'the Mac restarted while this write was still running there: it may have been saved in part, in full or not at all, and it was not applied again';
    if (!(await st.letter('refused', reason))) return 'stop';
    // A create: no answer names the task the Mac may have made, so its later records (which name the
    // minted id) cannot follow it. They are given up with it, each in the same letter, never retried.
    if ((record.kind as string) === 'task-create') for (const k of giveUpKeys(record, st.taskId)) batch.givenUp.add(k);
    batch.result.failed++;
    if (st.callerSid) batch.unapplied.push({ callerSid: st.callerSid, op: st.opName, taskId: st.taskId ?? '', reason });
    log.session.warn('offline handover: a journaled copy of a write cut by a restart is lettered, not applied', { host, seq: record.seq, opId });
  } else if ((hit.outcome === 'refused' || hit.outcome === 'given-up') && hit.source !== 'drain') {
    const answer = hit.detail ?? (hit.body ? hit.body.slice(0, 500) : '');
    const reason = `the Mac refused this write when it first reached it${hit.status ? ` (HTTP ${hit.status})` : ''}${answer ? `: ${answer}` : ''}`;
    if (!(await st.letter('refused', reason))) return 'stop';
    batch.result.failed++;
    if (st.callerSid) batch.unapplied.push({ callerSid: st.callerSid, op: st.opName, taskId: st.taskId ?? '', reason });
    log.session.warn('offline handover: a journaled retry of a write the Mac refused is lettered', { host, seq: record.seq, opId, status: hit.status });
  } else {
    // Given up by an earlier drain whose ack was lost: the later records of the same task or
    // note in this handover are given up with it, as on that drain.
    if (hit.outcome === 'given-up') for (const k of giveUpKeys(record, st.taskId)) batch.givenUp.add(k);
    if ((record.kind as string) === 'task-create' && hit.source !== 'drain' && (await createdAs(batch, record, hit, st)) === 'stop') return 'stop';
    batch.result.skipped++;
    log.session.info('offline handover: record already applied (ledger)', { host, seq: record.seq, opId });
  }
  failing.delete(st.retryKey);
  return 'ack';
}

/**
 * A create the Mac applied when its forward reached it made the task under the Mac's own
 * id, while the client that got the replica's journaled answer knows only the id the
 * writer minted, and every later record of that task names it. The created id is read
 * from the stored answer (`task.id`, else `id`) and the minted one remapped to it, the
 * way a collision re-mint is, so those records follow it. An answer that was not kept
 * (too large) cannot be followed: it is lettered, never acked in silence.
 *
 * A keyed create has one id wherever it is made, so both are the same, and that this host asked with
 * the key is kept as the drain of its record keeps it (apply-v2.ts applyTaskCreate): what it started
 * and changed is that task's (made-while-away.ts madeBy), never refused as another machine's.
 */
async function createdAs(
  batch: Batch, record: OfflineRecord, hit: import('./offline-merge/ledger.js').LedgerEntry, st: TakeState,
): Promise<'ok' | 'stop'> {
  const host = batch.conn.hostKey;
  const minted = String((record as { taskId?: unknown }).taskId ?? '');
  if (!minted) return 'ok';
  let created: string | undefined;
  try {
    const body = hit.body === undefined ? undefined : JSON.parse(hit.body) as { task?: { id?: unknown }; id?: unknown };
    const id = body?.task?.id ?? body?.id;
    created = typeof id === 'string' && id ? id : undefined;
  } catch { created = undefined; }
  const keyed = provenCreateMark(record) !== undefined;
  if (created === undefined && keyed) created = minted;
  if (created === undefined) {
    const reason = `the Mac created this task when the write first reached it, under an id it did not keep; changes made while away to ${minted} after it may be missing`;
    return (await st.letter('create-collision', reason)) ? 'ok' : 'stop';
  }
  if (created === minted && !keyed) return 'ok';
  try {
    recordRemap(host, WALNUT_HOME, minted, created);
  } catch (err) {
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, retryBackoffMs[0] ?? RESERVED_RETRY_MS);
    log.session.warn('offline handover: the id of a forwarded create could not be remembered; the record waits', { host, seq: record.seq, minted, created, error: err instanceof Error ? err.message : String(err) });
    return 'stop';
  }
  batch.remap.set(minted, created);
  if (created === minted) return 'ok';
  log.session.info('offline handover: a create the Mac applied over HTTP: later records of its minted id follow the Mac\'s id', { host, seq: record.seq, minted, created });
  return 'ok';
}

/** The task's updated_at before this drain writes to it (0 for a task not made yet: nothing on it is newer). */
async function keepBaseline(baseline: Map<string, number>, taskId: string): Promise<void> {
  const { getTask } = await import('./task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  baseline.set(task?.id ?? taskId, task ? Date.parse(task.updated_at ?? '') || 0 : 0);
}

/** Apply a record the ledger does not hold, then record it (after its letter entries are on disk). */
async function applyTaken(
  batch: Batch, record: OfflineRecord,
  st: TakeState & {
    key: import('./offline-merge/ledger.js').LedgerKey | null;
    held: import('./offline-merge/ledger.js').Reserved | null;
    fail: { count: number; nextAt: number; reason: string; notYet?: number; notYetAll?: number; told?: true; since?: number; unbounded?: true } | undefined;
  },
  waitedOut = false,
): Promise<'ack' | 'stop' | 'leave'> {
  const host = batch.conn.hostKey;
  const opId = recordOpId(record);
  const { key, held, retryKey, fail, taskId, callerSid, opName, letter } = st;
  const { recordApplied, lookupJournaled } = await import('./offline-merge/ledger.js');
  const owned = held?.owner ? held : null;
  // Read before the apply looks for a run's task: what a later read brings, this apply may not have seen.
  const emptyAsOf = companionEmptyAsOf();
  try {
    if (V1_KINDS.has(record.kind)) {
      await applyRecord(host, record, batch.baseline, batch.result, batch.unapplied, batch.offset);
    } else {
      // A v1 record of this task later in the drain (an old Mac led between the two, R25)
      // judges "a newer edit" against the task as it was before this drain wrote to it:
      // this record was queued before that one, so its write is never the newer edit.
      if (taskId && !batch.baseline.has(taskId)) await keepBaseline(batch.baseline, taskId);
      await applyV2({ hostKey: host, at: record.at + batch.offset, offset: batch.offset, conflicts: batch.conflicts, remap: batch.remap, result: batch.result, conn: batch.conn, ...(waitedOut ? { waitedOut: true as const } : {}) }, record as unknown as V2Record);
    }
    // Every entry the apply wrote is on disk already (addDurable); this is the round's no-op.
    batch.conflicts.flush();
    if (key) {
      const created = (record.kind as string) === 'task-create' ? recordTask(batch, record) : undefined;
      recordApplied(key, { outcome: 'applied', source: 'drain', ...(created ? { taskId: created } : {}), ...(provenCreateMark(record) ? { keyTaskId: String((record as { taskId?: unknown }).taskId) } : {}) });
      // A coalesced record carries the op ids of every save folded into it: a client
      // retry of any of them is the same write, answered as applied.
      const saves = (record as { saveOpIds?: unknown }).saveOpIds;
      // A save also applied directly keeps its own row (its route and first answer).
      for (const s of Array.isArray(saves) ? saves : []) {
        if (typeof s !== 'string' || !s || s === opId) continue;
        const saveKey = { hostKey: host, home: WALNUT_HOME, opId: s, rev: 1 };
        if (!lookupJournaled(saveKey)) recordApplied(saveKey, { outcome: 'applied', source: 'drain', detail: `folded into ${opId}` });
      }
    }
    owned?.finish({ outcome: 'applied' });
    failing.delete(retryKey);
    return 'ack';
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // A Board write made on the host is a Board conflict (its text kept in the letter); a held one
    // (holdWrite: the host never applied it) is a session's own call refused, told to that session.
    const hostBoard = (record.kind as string) === 'board' || (record.kind === 'op' && record.op.startsWith('board_') && record.held !== true);
    if (err instanceof RefusedWrite && await letter(hostBoard ? 'board' : 'refused', err.forPerson ?? reason, await heldByUnknown(record) ? CALLER_NOT_KNOWN : undefined, { leavesRunning: err.leavesRunning })) {
      // The server's own answer to the write, the one the same call made online gets:
      // lettered (on disk first) and acked at once, and the session that made it is told.
      batch.result.failed++;
      log.session.warn('offline handover: queued write refused', { host, seq: record.seq, kind: record.kind, op: opName, opId, taskId, callerSid, error: reason });
      if (key) recordApplied(key, { outcome: 'refused', detail: reason, source: 'drain' });
      owned?.finish({ outcome: 'refused', detail: reason });
      failing.delete(retryKey);
      if (callerSid) batch.unapplied.push({ callerSid, op: opName, taskId: taskId ?? '', reason });
      return 'ack';
    }
    // What it waits for did not come in time: it is applied without it, as its kind says (WaitsApart thenTaken).
    if (err instanceof WaitsApart && err.thenTaken && !waitedOut && !freeWaits(fail, true).early) return applyTaken(batch, record, st, true);
    owned?.finish(null);
    const count = (fail?.count ?? 0) + 1;
    // An old daemon's watermark cannot leave a message behind: there it waits like any other record.
    if (err instanceof WaitsApart && (batch.v2 || record.kind !== 'delivery')) {
      // Not here yet (its host answers no read now, a read under way): the wait takes no try, within its own bound.
      // A try long after the last wait was due is a new stretch (this server slept, or the link was down).
      const run = err.notYet === true && taskRunSession(record as { kind?: unknown }) !== null;
      const byCompanion = run && await companionConfigured();
      // Its task's create waits on this same host: it comes from there, and is decided there.
      const onItsWay = run && !!taskId && batch.createsLeft.has(taskId);
      // What another place was to bring was waited for without a bound, so those waits spend none of these.
      const unbounded = byCompanion || onItsWay;
      const { notYet, notYetAll, early } = freeWaits(fail?.unbounded && !unbounded ? undefined : fail, err.notYet === true, fail?.notYet);
      const since = fail?.since ?? mark();
      const madeAt = record.at + batch.offset, replaced = byCompanion && companionReplacedSince(madeAt);
      // A start the companion gave: its word was in the journal of the one before, which nothing brings any more. The
      // session is never ended, so the new one's journal read to its end is the end of the wait, and the letter names it.
      const given = (record as { given?: unknown }).given === true;
      const over = byCompanion && !onItsWay && emptyAsOf > since && (!replaced || given);
      const free = unbounded ? !over : early;
      return waitApart(batch, record, { key, retryKey, count: free ? fail?.count ?? 0 : count, notYet, notYetAll, free, over, since, unbounded, tell: byCompanion && !onItsWay && !early, reason: over ? `${reason}, and ${replaced ? companionWaitWords(madeAt) : 'your cloud companion has handed over all it recorded'}` : reason, taskId, callerSid, opName, letter, ...(err.callerOnly ? { callerOnly: err.callerOnly } : {}), ...(err.untilDone ? { untilDone: err.untilDone, told: fail?.told } : {}) });
    }
    if (count <= retryBackoffMs.length) {
      const wait = retryBackoffMs[count - 1];
      // Its waits for what is not here yet stay counted (a plain failure between two of them reset them).
      failing.set(retryKey, { count, nextAt: Date.now() + wait, reason, ...(fail?.notYet ? { notYet: fail.notYet, notYetAll: fail.notYetAll ?? fail.notYet } : {}), ...(fail?.since ? { since: fail.since } : {}), ...(fail?.unbounded ? { unbounded: true as const } : {}) });
      batch.retryIn = wait;
      batch.result.failed++;
      // Walnut could not apply its own record: an error that names the session it concerns,
      // retired by the drain itself once no record waits (drain-recovery.ts), since that
      // session may never run a clean turn again. Later records wait.
      // Section 13 observability (a warn: the error line below is the notification center's).
      log.session.warn('drain record failed', { host, seq: record.seq, kind: record.kind, opId, attempt: count, nextRetryMs: wait, error: reason });
      noteDrainErrorRaised(host);
      log.session.error('offline handover: record failed', { host, seq: record.seq, kind: record.kind, opId, attempt: count, retryInMs: wait, error: reason, ...await recordScope(record), recoveryKey: drainRecoveryKey(host) });
      return 'stop';
    }
    // Retries spent: given up into the letter with the change attached (a note's texts in
    // full), and every later record of the same task or note with it. A letter that cannot
    // be written, or a note text the host cannot hand over, keeps the record.
    if (!(await letter('given-up', reason))) return 'stop';
    failing.delete(retryKey);
    batch.result.failed++;
    for (const k of giveUpKeys(record, taskId)) batch.givenUp.add(k);
    await tellOfGivenUp(batch, record);
    if (key) recordApplied(key, { outcome: 'given-up', detail: reason, source: 'drain' });
    log.session.warn('drain record failed', { host, seq: record.seq, kind: record.kind, opId, attempt: count, nextRetryMs: null, givenUp: true, error: reason });
    log.session.error('offline handover: record failed', { host, seq: record.seq, kind: record.kind, error: reason, givenUp: true, ...await recordScope(record) });
    if (callerSid) batch.unapplied.push({ callerSid, op: opName, taskId: taskId ?? '', reason });
    return 'ack';
  }
}

/** A record's free waits with this one (`isOne`), and whether they are still within their bound (NOT_YET_TRIES, NOT_YET_TOTAL). */
function freeWaits(before: { nextAt: number; notYet?: number; notYetAll?: number } | undefined, isOne: boolean, had = before?.notYet): { notYet: number; notYetAll: number; early: boolean } {
  const stretch = before?.notYet && Date.now() - before.nextAt < NOT_YET_GAP_MS ? before.notYet : 0;
  const notYet = isOne ? stretch + 1 : had ?? 0;
  const notYetAll = (before?.notYetAll ?? 0) + (isOne ? 1 : 0);
  return { notYet, notYetAll, early: isOne && notYet <= notYetTries && notYetAll <= notYetTotal };
}

/**
 * A record whose input is not here yet (WaitsApart): left on the host while it waits, so the records
 * behind it drain on ('leave'; v2 acks name their seqs), tried again on the backoff, each wait a line
 * at info. A wait for what may come by itself (`notYet`: its host answers no read yet, a read under
 * way) takes no try, up to NOT_YET_TRIES of them in one stretch. Past it, a best-effort record is given up quietly: acked, no letter, nothing for the
 * person, one row on the diagnostics page, but for a session the host started (`run: 'task'`) whose task never
 * came: its process runs there and nothing here would ever look at it, so it is lettered and ended as a
 * refused one is (endRefusedRun). While a companion is set up, such a session is given up only once the
 * companion was read to its end after the record came and its task is still not here (`over`); until
 * then it waits however long, and the person is told once that it does, and for what (tellOfWait). A session's own record only it can make again (`callerOnly`: a
 * held close whose ships could not be read, held-close-ships.ts) is given up to that session alone:
 * its notice says what to do, its entry in the drain's log carries the mark no letter lists
 * (letter-rules.ts), one warn and no error line (round 2 review, N1: as a plain error it held every
 * later record of its host for minutes, rang the notification centre on each try, and lettered the
 * user). The later records of its task are not given up with it: they drained on while it waited.
 * A record that is never given up (`untilDone`: a person's change of a queued message) runs that past
 * its tries and waits on at the last step, never acked before it was applied; one error says so.
 */
async function waitApart(
  batch: Batch, record: OfflineRecord,
  st: TakeState & { key: import('./offline-merge/ledger.js').LedgerKey | null; count: number; notYet: number; notYetAll: number; free: boolean; over: boolean; since: number; unbounded: boolean; tell: boolean; reason: string; callerOnly?: string; untilDone?: () => Promise<void>; told?: true },
): Promise<'ack' | 'leave' | 'stop'> {
  const row = queuedRowOf(record);
  if (row) batch.apartRows.set(row, record.seq);
  const host = batch.conn.hostKey;
  const ids = { host, seq: record.seq, kind: record.kind, opId: recordOpId(record) };
  const run = taskRunSession(record as { kind?: unknown }) !== null;
  const waited = { ...(st.notYet ? { notYet: st.notYet, notYetAll: st.notYetAll } : {}), since: st.since, ...(st.unbounded ? { unbounded: true as const } : {}) };
  // A run of a task, as long as it waits, or a session's close of a task it names, for its free waits: only
  // that task's starts wait for it (HandoverResult.waitsOnCloses). So for a create that waits for what is above it.
  const create = isCreate(record);
  const freeFor = (run || create || (st.callerOnly && st.free)) && st.taskId ? st.taskId : undefined;
  if (freeFor) batch.notYet.set(record.seq, freeFor);
  if (freeFor && run) batch.runsLeft.set(record.seq, freeFor);
  if (create) batch.waits.add(record.seq);
  if (st.free) {
    if (run) readCompanionSoon();
    if (st.tell && !(await tellOfWait(batch, record, st))) return 'stop';
    // `count` is the tries taken before: this wait adds none.
    const wait = notYetWaitsMs[Math.min(st.notYet, notYetWaitsMs.length) - 1]!;
    failing.set(st.retryKey, { count: st.count, nextAt: Date.now() + wait, reason: st.reason, apart: true, ...waited, ...(freeFor ? { freeFor } : {}) });
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, wait);
    log.session.info('offline handover: a record waits for what is not here yet; no try is taken, the rest drain on', { ...ids, callerSid: st.callerSid, taskId: st.taskId, wait: st.notYet, of: notYetTries, tries: st.count, retryInMs: wait, why: st.reason });
    return 'leave';
  }
  if (st.count <= retryBackoffMs.length && !st.over) {
    const wait = retryBackoffMs[st.count - 1];
    failing.set(st.retryKey, { count: st.count, nextAt: Date.now() + wait, reason: st.reason, apart: true, ...waited, ...(freeFor ? { freeFor } : {}) });
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, wait);
    if (st.callerOnly) log.session.info('offline handover: a session\'s record waits apart; the rest drain on', { ...ids, callerSid: st.callerSid, taskId: st.taskId, attempt: st.count, retryInMs: wait, why: st.reason });
    else log.session.info('offline handover: a best-effort record waits apart; the rest drain on', { ...ids, attempt: st.count, retryInMs: wait, why: st.reason });
    return 'leave';
  }
  if (st.untilDone) {
    await st.untilDone().catch((err: unknown) => {
      log.session.warn('offline handover: a record that is never given up could not make its last step yet; it waits on', { ...ids, error: err instanceof Error ? err.message : String(err) });
    });
    const wait = retryBackoffMs[retryBackoffMs.length - 1] ?? RESERVED_RETRY_MS;
    failing.set(st.retryKey, { count: retryBackoffMs.length, nextAt: Date.now() + wait, reason: st.reason, apart: true, told: true, ...waited });
    batch.retryIn = Math.min(batch.retryIn ?? Infinity, wait);
    if (!st.told) {
      noteDrainErrorRaised(host);
      log.session.error('offline handover: a change made while away could not be made yet; it is tried until it is', { ...ids, attempts: st.count, retryInMs: wait, why: st.reason, ...await recordScope(record), recoveryKey: drainRecoveryKey(host) });
    }
    return 'leave';
  }
  batch.notYet.delete(record.seq);
  batch.runsLeft.delete(record.seq);
  const { recordApplied } = await import('./offline-merge/ledger.js');
  if (st.callerOnly || run) {
    // Only a session this server knows can be told (sessions/caller-notice.ts skips any other, and one
    // reason a close waits apart is exactly that its session is not known here). Not known: the entry
    // carries no mark, so the user's letter lists it and the give-up is never lost in silence
    // (round 3 review, R3-1).
    const tellable = !!st.callerOnly && !!st.callerSid && !!(await (await import('./session-tracker.js')).getSessionByClaudeId(st.callerSid).catch(() => null));
    // On disk first, as every entry; a log that cannot be written keeps the record (letterNotWritten).
    if (!(await st.letter('given-up', st.reason, tellable ? st.callerOnly : undefined))) return 'stop';
    failing.delete(st.retryKey);
    batch.result.failed++;
    if (st.key) recordApplied(st.key, { outcome: 'given-up', detail: st.reason, source: 'drain' });
    log.session.warn(tellable
      ? 'offline handover: a session\'s record that waited apart was given up; only its session is told'
      : run ? 'offline handover: a session the host started was given up, its task never came; it is ended and the user\'s letter names it'
        : 'offline handover: a session\'s record that waited apart was given up; its session is not known here, the user\'s letter lists it', { ...ids, callerSid: st.callerSid, taskId: st.taskId, attempts: st.count - 1, why: st.reason });
    if (st.callerSid) batch.unapplied.push({ callerSid: st.callerSid, op: st.opName, taskId: st.taskId ?? '', reason: st.reason });
    return 'ack';
  }
  failing.delete(st.retryKey);
  batch.result.skipped++;
  await tellOfGivenUp(batch, record);
  if (st.key) recordApplied(st.key, { outcome: 'given-up', detail: st.reason, source: 'drain' });
  log.session.error('offline handover: a best-effort record was given up', { ...ids, attempts: st.count - 1, why: st.reason });
  return 'ack';
}

/**
 * The person hears once that a session a host started waits for its task, and for what: a `waiting` entry in
 * this drain's letter, remembered in the ledger (`waits:<op id>`), so neither a later drain nor a restart
 * says it again. False: the entry could not be written, and the record waits for that (letterNotWritten).
 */
async function tellOfWait(batch: Batch, record: OfflineRecord, st: Pick<TakeState, 'letter' | 'taskId'>): Promise<boolean> {
  const { lookupJournaled, recordApplied } = await import('./offline-merge/ledger.js');
  const host = batch.conn.hostKey;
  const key = { hostKey: host, home: WALNUT_HOME, opId: `waits:${recordOpId(record) ?? record.seq}`, rev: 1 };
  if (lookupJournaled(key)) return true;
  const sid = taskRunSession(record as { kind?: unknown });
  if (!(await st.letter('waiting', `session ${sid} on ${host} works for a task (${st.taskId}) that has not reached ${thisMachine()}: ${companionWaitWords(record.at + batch.offset)}. The session goes on there, and what it does is kept there until its task is here`))) return false;
  recordApplied(key, { outcome: 'applied', source: 'drain', detail: 'told that it waits' });
  log.session.warn('offline handover: a session the host started waits for its task; the user\'s letter says so', { host, seq: record.seq, sessionId: sid, taskId: st.taskId, for: companionWaitWords(record.at + batch.offset) });
  return true;
}

/**
 * A message its host delivered was read by its session whatever kept it from its task here, so a record given
 * up still does what does not hang on the task's phase: its leader hears of it, its thread goes on. Each is
 * once per message. Before the ledger row: a stop in between runs them again. A failure is only logged.
 * 2026-12-25: a given-up delivery told no leader and handed no thread on, and nothing said so.
 */
async function tellOfGivenUp(batch: Batch, record: OfflineRecord): Promise<void> {
  if (record.kind !== 'delivery' && record.kind !== 'resume') return;
  try {
    if (record.kind === 'delivery') {
      if (record.reply) return;
      const taskId = record.toTaskId ?? await taskOfSession(record.toSessionId);
      // A lead that handed its project over passes the ask on itself (tellRetiredLead).
      if (taskId && !await (await import('./org/retired-lead.js')).retiredLead(taskId)) await tellLeaderOfNote(record, taskId);
    }
    if (record.handOff) await handOffOfDelivery(batch.conn.hostKey, record, batch.offset);
  } catch (err) {
    log.session.error('offline handover: a given-up message did not hand its thread on', { host: batch.conn.hostKey, seq: record.seq, kind: record.kind, messageId: record.messageId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * A message its host delivered, while this server was away, into a lead that has since handed its
 * project over (2026-10-26: two minutes after a handover, such a message reopened the old lead, and
 * it went on working for the project). Its task stays as it was (a complete one stays complete,
 * off the user's list), and its session hears the note the server puts on every message into such
 * a lead: it leads nothing now, so it passes the ask on and closes itself if still open.
 */
async function tellRetiredLead(retired: RetiredLead, sessionId: string, fromSessionId: string | undefined): Promise<void> {
  // Several deliveries in one drain: one note says it.
  const now = Date.now();
  for (const [sid, at] of retiredLeadToldAt) if (now - at >= RETIRED_LEAD_TELL_GAP_MS) retiredLeadToldAt.delete(sid);
  if (retiredLeadToldAt.has(sessionId)) return;
  const taskId = retired.lead.id;
  try {
    const [{ retiredLeadNotice }, { getSessionByClaudeId }, { deliverToSession }, { hasPendingHandover }] = await Promise.all([
      import('./org/retired-lead.js'),
      import('./session-tracker.js'),
      import('./sessions/session-send-core.js'),
      import('./org/handover-close.js'),
    ]);
    // Its handover turn: Walnut closes it after that turn, and a give-back meanwhile must leave it open.
    if (hasPendingHandover(sessionId)) return;
    // The lead that took over wrote to it: that message is not an ask to pass back to its sender.
    const from = fromSessionId ? await getSessionByClaudeId(fromSessionId) : undefined;
    if (from?.taskId && from.taskId === retired.successor.id) return;
    const session = await getSessionByClaudeId(sessionId);
    if (!session) return;
    // The note itself, so a message parked behind a prompt carries it too (the server's rider skips it then).
    const text = retiredLeadNotice(retired, 'While the Walnut server was away, your host delivered you a message (it is above in this conversation).');
    await deliverToSession(session, { busText: text, enqueueText: text, source: 'walnut-notify', taskId });
    retiredLeadToldAt.set(sessionId, now);
    log.session.info('offline handover: a lead that handed over is told after a delivery', { taskId, sessionId, successorTaskId: retired.successor.id });
  } catch (err) {
    log.session.warn('offline handover: could not tell a lead that handed over', {
      taskId, sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
}

const retiredLeadToldAt = new Map<string, number>();
const RETIRED_LEAD_TELL_GAP_MS = 10 * 60_000;

/**
 * The host answered "saved, applied when the server reconnects"; when that turns
 * out false, the session that made the write is told, once per session, which
 * changes did not land and why. Best effort: a caller that is gone keeps only
 * the log line.
 */
async function tellCallers(unapplied: Unapplied[]): Promise<void> {
  const [{ tellCallers: tell, callerItemLine }, { buildWalnutMessage }] = await Promise.all([
    import('./sessions/caller-notice.js'), import('./peers/walnut-message-tag.js'),
  ]);
  await tell(unapplied, (items) => buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', note: 'automated Walnut status notice' },
    body: [
      'While the Walnut server was away, this host saved changes you made and said they would be applied later. These were NOT applied:',
      ...items.map(callerItemLine),
      'Read the task (walnut tools call task_get) and redo the change if it still applies.',
    ].join('\n'),
  }), 'unapplied writes (offline handover)');
}

/** A review score a host journalled with an offline reply: kept on the replier's task, as online. */
async function keepOfflineScore(s: import('../providers/offline-host-core.js').OfflineReplyScore, requestId: string): Promise<void> {
  const { readScore } = await import('./peers/structured-reply.js');
  const score = readScore(s);
  if (!score || typeof s.taskId !== 'string' || !s.taskId) return;
  const { noteReviewScore } = await import('./sessions/session-send-core.js');
  await noteReviewScore(s.taskId, score, 'reply', { at: typeof s.at === 'string' ? s.at : undefined, requestId });
}

/**
 * A task's note this host wrote itself never passed the server's queue: the worker's leader hears
 * of a direction it was not on, and its VP's team note of an ask from outside, as online
 * (org/team-asks.ts noteTeamAsk; 2026-12-08, rq-cdc6e022e63c went this way and no one was told).
 * The record's time is the delivery's.
 */
async function tellLeaderOfNote(record: OfflineRecord & { kind: 'delivery' }, taskId: string): Promise<void> {
  if (record.reply || !record.fromSessionId || typeof record.peerOpen !== 'string') return;
  const words = typeof record.peerWords === 'string' ? record.peerWords : '';
  const { noteTeamAsk } = await import('./org/team-asks.js');
  await noteTeamAsk(record.toSessionId, words, `${record.peerOpen}\n${words}`, 'peer', record.messageId, typeof record.at === 'number' ? record.at : undefined, taskId);
}

/** A delivery its host made while this server was away or let it deliver (host_call_entry): its effects here. */
async function applyDelivery(record: OfflineRecord & { kind: 'delivery' }, offset: number): Promise<void> {
  // A person's message while no server led: his words are filed in the node's Threads now.
  if (record.fromSessionId === '' && typeof record.words === 'string') await fileHostDelivery(record.toSessionId, record, offset);
  // Whose message it was goes in the delivery ledger before anything returns: each return below (a session or a task not
  // known here, a lead that handed its project over) acks the record, and nothing would say it later.
  const { personRecord, personMessageDelivered, PERSON_DELIVERY_SOURCE } = await import('./sessions/person-delivery.js');
  const byPerson = !record.fromSessionId?.trim() && personRecord(record);
  if (byPerson) {
    const { recordPersonSentAway } = await import('./sessions/delivery-ledger-one.js');
    await recordPersonSentAway({ id: record.messageId, sessionId: record.toSessionId, ...(record.toTaskId ? { taskId: record.toTaskId } : {}), source: PERSON_DELIVERY_SOURCE, at: record.at + offset, via: 'offline-handover', reached: record.unsure === true ? 'unsure' : 'cli' });
  }
  // A delivery the host led with the instruction notice: the session is told.
  if (typeof record.routingTold === 'string') {
    const { noteInstructionNoticeToldByHost } = await import('./sessions/instruction-notice.js');
    await noteInstructionNoticeToldByHost(record.toSessionId, record.routingTold);
  }
  // The online send reopens a COMPLETE task a peer writes to; the offline
  // delivery did the same work, so the board says the same thing.
  const taskId = record.reply ? await taskOfSession(record.toSessionId) : (record.toTaskId ?? await taskOfSession(record.toSessionId));
  if (!taskId) return;
  const { getTask } = await import('./task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  if (!task) return;
  // A lead that had handed its project over read that message without the note the server
  // puts on it (org/retired-lead.ts): it is not reopened, and hears the note now.
  const { retiredLead } = await import('./org/retired-lead.js');
  const retired = await retiredLead(taskId);
  if (retired) {
    await tellRetiredLead(retired, record.toSessionId, record.fromSessionId);
    return;
  }
  // Whose message it is, as online. The person's, by the mark on the record:
  if (byPerson) {
    await personMessageDelivered({ sessionId: record.toSessionId, taskId, at: record.at + offset, via: 'offline-handover', messageId: record.messageId, reached: record.unsure === true ? 'unsure' : 'cli' });
    return;
  }
  // Else by the sender the host recorded: a plugin's own message into a program run
  // (sessions/plugin-run.ts programRunDelivery) is the program's; another session's is a task's
  // (OFFLINE_PEER_DELIVERY_SOURCE), which never makes a program run a regular task; one with neither is
  // 'offline-handover' (phase.ts adoptOnInput).
  const { adoptOnInput, PROGRAM_RUN_SEND_SOURCE, OFFLINE_PEER_DELIVERY_SOURCE } = await import('./phase.js');
  const { isSettleNotice, taskMessageDelivered } = await import('./sessions/host-delivery.js');
  const { programRunDelivery } = await import('./sessions/plugin-run.js');
  const programs = await programRunDelivery(record.fromSessionId, task);
  const input = programs ? PROGRAM_RUN_SEND_SOURCE : record.fromSessionId?.trim() ? OFFLINE_PEER_DELIVERY_SOURCE : 'offline-handover';
  // Walnut's own notice asks for nothing: it only says whose task it is, as online.
  if (await isSettleNotice(record)) await adoptOnInput(taskId, input, 'offline-handover', task);
  else await taskMessageDelivered({ task, sessionId: record.toSessionId, source: input, at: record.at + offset, via: 'offline-handover' });
  // Reopened first: a closed task's leader hears of nothing, a reopened one's does.
  await tellLeaderOfNote(record, taskId);
}

/**
 * The hand-off a host's delivery or resume record carries (send-rules.ts handOffOf), to the task the
 * send or the start's message went to. `offset`: the host's clock against this one.
 *
 * Once per message: the ledger keeps `handoff:<messageId>` under the host. The record's own ledger row
 * is written only after the whole record applied, and its key moves with its rev (a host that drops
 * the words appends rev + 1), so a server that stops between this hand-off and that row, or a record
 * drained again at another rev, finds the hand-off done here and runs none a second time.
 */
async function handOffOfDelivery(host: string, record: (OfflineRecord & { kind: 'delivery' }) | (OfflineRecord & { kind: 'resume' }), offset: number): Promise<void> {
  const to = record.kind === 'delivery' ? record.toSessionId : record.sid;
  const target = (record.kind === 'delivery' ? record.toTaskId : record.taskId) ?? await taskOfSession(to);
  if (!target || !record.messageId) return;
  const { lookupJournaled, recordApplied } = await import('./offline-merge/ledger.js');
  const key = { hostKey: host, home: WALNUT_HOME, opId: `handoff:${record.messageId}`, rev: 1 };
  if (lookupJournaled(key)) {
    log.session.info('offline handover: a host-delivered hand-off already ran (ledger)', { host, seq: record.seq, messageId: record.messageId });
    return;
  }
  const { handOffOfHostDelivery } = await import('./org/thread-handoff-run.js');
  const sentAt = record.at + offset;
  const { handOff } = record;
  // The ledger row goes in once the hand-off ran, before its refusal notice (handOffOfHostDelivery `ran`).
  let done = false;
  const ran = () => { if (!done) { done = true; recordApplied(key, { outcome: 'applied', source: 'drain', detail: 'thread hand-off' }); } };
  await handOffOfHostDelivery({ fromSessionId: record.kind === 'delivery' ? record.fromSessionId : '', toSessionId: to, ...(record.kind === 'delivery' && record.requestId ? { requestId: record.requestId } : {}), handOff }, target, Date.now() - sentAt, sentAt, ran);
  ran();
}

async function applyRecord(
  host: string,
  record: OfflineRecord,
  baseline: Map<string, number>,
  result: HandoverResult,
  unapplied: Unapplied[],
  offset = 0,
): Promise<void> {
  switch (record.kind) {
    case 'row': {
      const { importOfflineRequest } = await import('./session-requests.js');
      if (await importOfflineRequest(requestOfRow(record.row))) result.imported++;
      if (record.score && record.row.status === 'replied') await keepOfflineScore(record.score, record.row.id);
      return;
    }
    case 'settle': {
      const { settleReplied } = await import('./session-requests.js');
      // Also when this server settled the copy row without an answer meanwhile (a turn end's
      // notice, overdue): the host's answer still settles it as replied (settleReplied).
      if (await settleReplied(record.requestId)) result.settled++;
      if (record.score) await keepOfflineScore(record.score, record.requestId);
      return;
    }
    case 'delivery': {
      await applyDelivery(record, offset);
      // A start of its own is a `resume` beside it; a person's message into a session that lived is new work too.
      if ((await import('./sessions/person-delivery.js')).personRecord(record)) await noteWorkGiven(record.toSessionId, record.at + offset, host);
      // A send its host delivered by itself hands the caller's thread on now, as the send route does
      // (org/thread-handoff-run.ts HOST_HANDOFF_PATHS), after the delivery's own effects; once per message.
      if (!record.reply && record.handOff) await handOffOfDelivery(host, record, offset);
      return;
    }
    case 'op': {
      // A session's close of its own task its host held whole while this Mac was away: run as that
      // session with every check of the online close, after this host's records before it, and once
      // what the session shipped meanwhile is recorded (offline-merge/held-close.ts).
      if (isHeldClose(record)) {
        const { hostOrigin } = await import('../lib/caller-origin.js');
        await replayHeldClose(record, { host, offset, ctx: { callerSid: record.callerSid, callerHost: host, origin: hostOrigin(host), ...recordCall(host, record) }, result, unapplied });
        return;
      }
      // An approval ask the host kept as a note of its step while no leader could take it (a Mac that
      // drains `held-ask`): never run. Held here, and its session told to take the step again
      // (approvals/away-asks.ts); the rerun asks with its own proof and context.
      if (record.op === 'approval_request') {
        const { keepAwayAsk } = await import('./approvals/away-asks.js');
        const opId = (record as { opId?: unknown }).opId;
        const r = await keepAwayAsk({ callerSid: record.callerSid, args: record.args, madeAt: record.at + offset, ...(typeof opId === 'string' ? { opId } : {}) }, host);
        if (r.kept) result.replayed++;
        else result.skipped++;
        log.session.info('offline handover: an ask kept while away', { host, callerSid: record.callerSid, seq: record.seq, ...r });
        return;
      }
      // A Board write made on the host (offline-board-core.ts), or a trigger the
      // host created, paused, resumed or deleted (its checks run there): replayed
      // through the same op, whose own checks decide (an edit whose text moved on is
      // refused, and the writer is told; a created one keeps the id the host gave it,
      // stored once however often it is replayed). There is no updated_at race to
      // judge here: nobody writes a board's html, or switches a host's trigger, on
      // this side while that host's sessions are away.
      // A message, a memory write, a set-up call (a usage_watch write, a kept-local trigger_create) or a
      // session's write of its own work (a thread, a Brief, a Board card) a host held while neither this
      // Mac nor the companion could take it (offline-host-core.ts holdWrite, its records marked `held`)
      // goes the same way: once, under the record's own call id. A refusal tells the session that made
      // it (a session's own refused write is no letter: letter-rules.ts refusedBySession).
      if (record.op.startsWith('board_') || record.op.startsWith('trigger_') || HELD_OPS.has(record.op)) {
        // A held whole-text replace (a skill, a Brief, a Board) whose target changed here after it was
        // made: the newer change wins, as for a queued task write below; an edit form only leaves its
        // stamp (offline-merge/held-replace.ts).
        const heldReplay = record.held === true ? await import('./offline-merge/held-replace.js') : null;
        const replace = heldReplay ? await heldReplay.judgeHeldReplace(record, record.at + offset) : null;
        if (replace && 'overridden' in replace) {
          result.skipped++;
          log.session.warn('offline handover: held write skipped, its target changed after it was held', { host, op: record.op, callerSid: record.callerSid, seq: record.seq, heldAt: new Date(record.at + offset).toISOString() });
          unapplied.push({ callerSid: record.callerSid, op: record.op, taskId: typeof record.args.task === 'string' ? record.args.task : '', reason: replace.overridden });
          return;
        }
        const { executeOp } = await import('../ops/index.js');
        const { hostOrigin } = await import('../lib/caller-origin.js');
        // A held call's time made the call's, already past now, does not sink it (heldArgsAtReplay).
        const args = heldReplay ? heldReplay.heldArgsAtReplay(record) : record.args;
        // Marked as this drain's replay (held-replay-mark.ts): a chat open then takes none of his messages.
        const { asHeldReplay } = await import('./offline-merge/held-replay-mark.js');
        const { callId } = recordCall(host, record);
        const replay = () => asHeldReplay(callId, record.callerSid, () => executeOp(record.op, args, { callerSid: record.callerSid, callerHost: host, origin: hostOrigin(host), ...(callId ? { callId } : {}) }), { threadId: record.newThread });
        // Its host offered it to the companion and never heard for sure: it may have arrived (relay-fates.ts asOffered).
        const r = record.offeredAt === undefined ? await replay() : await (await import('./relay-fates.js')).asOffered(record.args.messageId, replay);
        // A held send the server refuses as the very message it took moments ago (the same caller, target
        // and message id: its earlier copy in this journal, held twice while the leader was away).
        // That copy was admitted, so this one is taken as done: never tried again or lettered
        // (2026-12-07: retried inside the repeat window until given up, a letter to the user for a
        // message that had arrived, and nine later records waiting three minutes behind it).
        const send = record.op === 'task_send' || record.op === 'session_send';
        if (!r.ok && send && isSameMessageRefusal(r.message)) {
          result.skipped++;
          log.session.info('offline handover: a held send is a second copy of one already sent; dropped', { host, op: record.op, callerSid: record.callerSid, seq: record.seq });
          return;
        }
        // A create the host ARMED (its record carries the trigger it runs) needs the host's daemon and
        // the routines engine right now: an answer that says either is away (a 5xx, a timeout) is tried
        // again, never taken as a refusal that would lift the hold of a trigger the host has run for
        // hours. A HELD create (no trigger on the record: nothing runs on the host) is any held op:
        // its bad arguments are a refusal told to its session (round 1 review: "Invalid arguments" was
        // retried with the host's later records waiting, then lettered to the user).
        const armedHere = record.op === 'trigger_create' && (record as { trigger?: unknown }).trigger !== undefined;
        if (!r.ok) throw armedHere && !isRefusal(r.message) ? new Error(r.message) : replayFailure(r);
        if (replace && 'done' in replace) await replace.done();
        result.replayed++;
        if (record.op.startsWith('board_') && record.held !== true) {
          log.session.info('offline handover: board write applied', { host, op: record.op, boardTaskId: String(record.args.task ?? ''), callerSid: record.callerSid });
        } else if (record.op.startsWith('trigger_')) {
          log.session.info('offline handover: trigger change applied', { host, op: record.op, triggerId: String(record.args.id ?? ''), callerSid: record.callerSid });
        } else {
          log.session.info('offline handover: a held write was delivered', { host, op: record.op, callerSid: record.callerSid, seq: record.seq });
        }
        return;
      }
      const taskId = String(record.args.id ?? '');
      const { getTask } = await import('./task-manager.js');
      const task = await getTask(taskId).catch(() => null);
      if (!task) {
        result.skipped++;
        log.session.warn('offline handover: queued write skipped, task gone', { host, op: record.op, taskId });
        unapplied.push({ callerSid: record.callerSid, op: record.op, taskId, reason: 'the task no longer exists' });
        return;
      }
      if (!baseline.has(task.id)) baseline.set(task.id, Date.parse(task.updated_at ?? '') || 0);
      // A newer edit wins. "Newer" is judged on BOTH clocks the write carries:
      // the host's own time (`at`) and the server's stamp on the copy the writer
      // read (`base`). A host clock running behind makes `at` look older than a
      // change that came before the copy; `base` is what keeps that write.
      const base = Date.parse(record.base ?? '') || 0;
      if ((baseline.get(task.id) ?? 0) > Math.max(record.at, base)) {
        result.skipped++;
        log.session.warn('offline handover: queued write skipped, the task changed after it was queued', {
          host, op: record.op, taskId: task.id, queuedAt: new Date(record.at).toISOString(), updatedAt: task.updated_at,
          callerSid: record.callerSid,
        });
        unapplied.push({ callerSid: record.callerSid, op: record.op, taskId: task.id, reason: 'the task changed after this change was queued, and the newer change wins' });
        return;
      }
      const { executeOp } = await import('../ops/index.js');
      const { hostOrigin } = await import('../lib/caller-origin.js');
      const r = await executeOp(record.op, record.args, { callerSid: record.callerSid, callerHost: host, origin: hostOrigin(host), ...recordCall(host, record) });
      // The server's own words; the log line and the caller's notice name the op.
      // A refusal is the server's answer; no answer, a lost one or a 5xx is
      // Walnut failing its own write, tried again (replayFailure).
      if (!r.ok) throw replayFailure(r);
      result.replayed++;
      log.session.info('offline handover: queued write applied', { host, op: record.op, taskId: task.id, callerSid: record.callerSid });
      return;
    }
    case 'settings': {
      // The companion changed a live session's model, effort or permission mode
      // while it led. The CLI already runs with it; the record keeps it for a
      // cold resume.
      const patch: { cliModel?: string; effort?: SessionEffort } = {};
      if (typeof record.cliModel === 'string' && record.cliModel) patch.cliModel = record.cliModel;
      if (typeof record.effort === 'string' && VALID_SESSION_EFFORT_IDS.has(record.effort)) patch.effort = record.effort as SessionEffort;
      const mode = typeof record.mode === 'string' && VALID_SESSION_MODE_IDS.has(record.mode) ? record.mode as SessionMode : undefined;
      if (!patch.cliModel && !patch.effort && !mode) return;
      const { updateSessionRecord, getSessionByClaudeId } = await import('./session-tracker.js');
      if (patch.cliModel || patch.effort) await updateSessionRecord(record.sid, patch);
      if (mode) {
        // The same write as the Mac's own mode change: the task's plan and
        // exec slots follow the mode.
        const existing = await getSessionByClaudeId(record.sid);
        if (existing) await (await import('./sessions/session-lifecycle.js')).persistSessionModeChange(existing, record.sid, mode);
      }
      // A live session object here would write its own (older) values back; it
      // also reads back what the CLI now runs, as the Mac's own change does.
      const { sessionRunner } = await import('../providers/claude-code-session.js');
      const live = sessionRunner.findByClaudeId(record.sid);
      if (live) {
        live.adoptAppliedSettings({ ...patch, ...(mode ? { mode } : {}) });
        if (patch.cliModel || patch.effort) void live.refreshAppliedSettings('companion-settings').catch(() => null);
      }
      result.replayed++;
      log.session.info('offline handover: settings the companion applied are kept', { host, sessionId: record.sid, ...patch, ...(mode ? { mode } : {}) });
      return;
    }
    case 'resume': {
      await noteWorkGiven(record.sid, record.at + offset, host);
      // A person's message that started it again: filed as a delivery's is.
      if (typeof record.words === 'string') await fileHostDelivery(record.sid, record, offset);
      // And it is its task's input, as a delivery's is (a fire's or a peer's resume carries no mark).
      const { personRecord, personMessageDelivered } = await import('./sessions/person-delivery.js');
      if (personRecord(record)) await personMessageDelivered({ sessionId: record.sid, ...(record.taskId ? { taskId: record.taskId } : {}), at: record.at + offset, via: 'offline-handover', messageId: record.messageId, reached: 'cli' });
      // A session's task start that resumed it with its message hands its thread on, as a delivery's does.
      if (record.handOff) await handOffOfDelivery(host, record, offset);
      // The host started a stopped session again to hand it a trigger fire no
      // server claimed (the fire itself is recorded from the trigger's replay), or
      // a message or an answer (its own `delivery` record beside this one).
      // Our record still says stopped; handover() has the connection look at it.
      noteResumed(host, record.sid);
      result.replayed++;
      log.session.info('offline handover: the host resumed a stopped session with a fire or a message', { host, sessionId: record.sid, taskId: record.taskId, messageId: record.messageId });
      return;
    }
    case 'stop': {
      // Someone stopped the session through the companion while it led: the record says who. It
      // becomes this server's own stop request, same id and time, so the phone's
      // next message is fenced by the stop it saw; handover() then runs it
      // through the usual stop path, which parks the queued messages and finds
      // the process already gone. Started again since: a `resume` after it in this
      // journal says so (noteWorkGiven), else the host does (daemon-session-stop.ts).
      const { getSessionByClaudeId, updateSessionRecord } = await import('./session-tracker.js');
      const existing = await getSessionByClaudeId(record.sid);
      if (!existing) return;
      const mine = Date.parse(existing.stopRequest?.requestedAt ?? '');
      if (existing.stopRequest && (existing.stopRequest.id === record.stopRequestId || (Number.isFinite(mine) && mine >= Date.parse(record.requestedAt)))) {
        result.skipped++;
        return;
      }
      // A press made here since stands on top of it, by its own time (sessions/stop-press.ts).
      const waiting = existing.stopRequest?.state === 'pending' ? existing.stopRequest : undefined;
      const again = waiting?.again;
      // And a person's Stop that waits stays theirs when the session was given no work since and this one ended nothing
      // more: it found nothing running, or theirs was pressed here and did not get there. One made over there (doneAt)
      // ended what ran then.
      const asked = endCauseOf({ by: askerFrom(record.by), why: 'asked' });
      const workedSince = Date.parse(waiting?.work?.at ?? '') > Date.parse(waiting?.requestedAt ?? '');
      const cause = waiting && !workedSince && (record.idle === true || !waiting.doneAt) && outranks(endCauseOf(waiting), asked) ? endCauseOf(waiting) : asked;
      // Theirs, or maybe theirs: it waits for a person's word here too, as a Stop pressed on this server does, unless
      // they wrote to its task after it. Before the stop itself: a retry that finds that one passes over the record.
      const task = existing.taskId ? await (await import('./task-manager.js')).getTask(existing.taskId).catch(() => null) : null;
      const waits = (cause.by === 'human' || cause.by === UNKNOWN_ASKER) && !(Date.parse(task?.person_wrote?.at ?? '') > record.at + offset);
      if (waits) {
        const { keepPersonStopMadeAway } = await import('./sessions/person-stop.js');
        await keepPersonStopMadeAway(record.sid, { id: record.stopRequestId, at: record.requestedAt, by: cause.by === 'human' ? 'person' : 'unknown', how: 'session' });
      }
      // The mark is this stop's own, or still that of the one it takes the place of (personStop, session-stop.ts unhold).
      const hold = waits && (await getSessionByClaudeId(record.sid))?.personStop?.id === record.stopRequestId ? record.stopRequestId : waiting?.hold;
      await updateSessionRecord(record.sid, {
        stopRequest: {
          ...(hold ? { hold } : {}),
          id: record.stopRequestId, requestedAt: record.requestedAt, by: cause.by, why: cause.why, state: 'pending', doneAt: new Date(record.at + offset).toISOString(),
          ...(again && Date.parse(again.at) > Date.parse(record.requestedAt) ? { again } : {}),
        },
        // The session went on after the stop that waited, which nothing will confirm now: its hold is over.
        ...(!waits && workedSince && waiting?.doneAt && Date.parse(existing.personStop?.at ?? '') <= Date.parse(waiting.requestedAt) ? { personStop: undefined } : {}),
      });
      const stops = stopsToRun.get(host) ?? new Map<string, DrainedStop>();
      // Two in one journal: what waits here is from before the first.
      stopsToRun.set(host, stops.set(record.sid, { id: record.stopRequestId, from: stops.has(record.sid) ? stops.get(record.sid)!.from : existing.stopRequest?.id ?? null }));
      result.replayed++;
      log.session.info('offline handover: a stop made while this Mac was away is recorded', { host, sessionId: record.sid, stopRequestId: record.stopRequestId, by: askerFrom(record.by) });
      return;
    }
  }
}

/**
 * The server's own refusal of a write (a 4xx: bad input, a conflict, not allowed, gone), as
 * the op executor words it (ops/executor.ts), against an answer that only says it could not
 * take the write now (a 5xx, a timeout, a failed request).
 */
function isRefusal(message: string): boolean {
  const m = /^Walnut API error \(([^)]*)\)/.exec(message)
  if (!m) return false
  const code = m[1]
  // A 4xx by its number, but a timeout or a rate limit is "not now"; by its name, only the
  // refusals the routes answer. Anything else (a 5xx, by number or name) is tried again.
  if (/^4\d\d$/.test(code)) return code !== '408' && code !== '429'
  return ['bad_request', 'conflict', 'forbidden', 'not_found', 'unauthorized', 'validation_error', 'user_kind'].includes(code)
}

/** A stop drained from a host that its handover still runs: its id, and the one it took the place of here. */
interface DrainedStop { id: string; from: string | null }
/** Those, by host and session. */
const stopsToRun = new Map<string, Map<string, DrainedStop>>();
/** Sessions a host resumed itself, by host, that this handover still looks at (handover()). */
const resumesToRescue = new Map<string, Set<string>>();
function noteResumed(host: string, sid: string): void {
  resumesToRescue.set(host, (resumesToRescue.get(host) ?? new Set<string>()).add(sid));
}

/** The session (and task) a record is about, for the log line and the card's lifecycle. */
async function recordScope(record: OfflineRecord): Promise<{ sessionId?: string; taskId?: string }> {
  switch (record.kind) {
    // A trigger's id is a routine's, not a task's.
    case 'op': return { sessionId: record.callerSid, taskId: opTask(record) };
    case 'row': return { sessionId: record.row.fromSessionId };
    case 'delivery': return { sessionId: record.toSessionId };
    case 'settings': return { sessionId: record.sid };
    case 'stop': return { sessionId: record.sid };
    case 'resume': return { sessionId: record.sid, taskId: record.taskId };
    case 'settle': {
      const { getSessionRequest } = await import('./session-requests.js');
      const row = await getSessionRequest(record.requestId).catch(() => undefined);
      return row ? { sessionId: row.fromSessionId } : {};
    }
  }
  return v2Scope(record as unknown as V2Record);
}

/** Journal v2 kinds: the session that wrote it (a device, a trigger or a plugin job names none), and its task. */
function v2Scope(record: V2Record): { sessionId?: string; taskId?: string } {
  const actor = record.actor;
  const sid = actor && actor.kind === 'session' ? actor.sid : undefined;
  const taskId = v2TaskIdOf(record);
  return { ...(sid ? { sessionId: sid } : {}), ...(taskId ? { taskId } : {}) };
}

/**
 * A person's words a host delivered while no server led, filed in the node's Threads
 * (org/delivered-send-filing.ts). Best effort: the record's own effects (the instruction notice,
 * a retired lead's note, the resume take-back) run whatever happens here, so a filing that throws
 * is logged by ids and never fails or holds the record. The host delivers only to a session it
 * holds, which its own journal named before this record, so the session is known here.
 */
async function fileHostDelivery(sessionId: string, record: { messageId: string; at: number; words?: string; threadId?: string; threadRe?: unknown; threadReAt?: unknown; threadReplies?: unknown; threadReply?: unknown; threadAsk?: unknown; threadPick?: unknown }, offset: number): Promise<void> {
  const ids = { sessionId, messageId: record.messageId, chars: (record.words ?? '').length };
  try {
    const { followUpThreadOf } = await import('./org/thread-follow-up-intent.js');
    const thread = followUpThreadOf(record.threadId);
    // The box of its card it was typed in (org/box-ref.ts): it never reads more than that box.
    const refs = await import('./org/box-ref.js'), box = thread ? refs.boxOfWire(record) : undefined, press = thread ? refs.threadPressOf(record) : refs.pressOfWire(record);
    const { fileDeliveredSend } = await import('./org/delivered-send-filing.js');
    // The host keeps the words as it delivered them, their hint tags escaped (upstream-blocks.ts sentWordsOut): filed as typed.
    const { hasHintBlock, unescapeHintTags } = await import('./hints/hint-format.js');
    const kept = record.words ?? '', text = hasHintBlock(kept) ? kept : unescapeHintTags(kept);
    const out = await fileDeliveredSend({ sessionId, messageId: record.messageId, text, at: record.at + offset, ...(thread ? { threadId: thread } : {}), ...(box ? { box } : {}), ...(press ? { press } : {}) });
    log.session.info('offline handover: a person\'s message a host delivered is filed in its Threads', { ...ids, thread: thread ?? null, out });
  } catch (err) {
    log.session.warn('offline handover: a person\'s message a host delivered was not filed in its Threads', { ...ids, error: err instanceof Error ? err.name : 'error' });
  }
}

async function taskOfSession(sid: string): Promise<string | undefined> {
  const { getSessionByClaudeId } = await import('./session-tracker.js');
  return (await getSessionByClaudeId(sid).catch(() => null))?.taskId || undefined;
}
