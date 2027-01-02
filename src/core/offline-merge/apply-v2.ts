/**
 * Applying the journal v2 kinds on the Mac (docs/plan/walnut-replica-servers-impl.md
 * sections 5 and 7): task-fields, task-create, task-move, board. offline-handover.ts
 * owns the batch (order, ledger, failure policy, ack); this file owns one record.
 *
 * Every kind but a Board post is idempotent on its own, so a crash between an apply and
 * its ledger row is harmless:
 *   task-fields  a field whose Mac value already equals the record's value is a no-op, and
 *                the record's op key rides in the same row write (task.applied_ops)
 *   task-create  the task stores created_by_op; the same id with the same op only lands
 *                the fields a crash kept from landing; a re-minted id is in the ledger; a keyed
 *                one (createdByKey) stores its key's mark, so the task a key made here already is it
 *   task-move    an anchor placement already in place is a no-op; the last move wins
 *   board        replayed through the op, whose own version checks decide; a board_post
 *                has none, so a crash between its apply and its ledger row posts it once
 *                more (rare; nothing is lost)
 *
 * A refusal the Mac makes (the answer the same call online gets) throws RefusedWrite:
 * the batch acks it into the conflict log. Anything else thrown is retried.
 */

import { log } from '../../logging/index.js';
import { WALNUT_HOME } from '../../constants.js';
import type { ConflictEntry, ConflictLog } from './conflict-log.js';
import { unqueueableFields, type FieldWrite } from './task-fields.js';
import { RefusedWrite, replayFailure, WaitsApart } from './patch-check.js';
import { thisMachine } from '../own-machine.js';
import { frozenFieldTimes } from '../task-field-times.js';
import { isPluginRunTask } from '../types.js';
import { recordRemap } from './ledger.js';
import { provenCreateMark } from '../task-create-key.js';
import { journalCallId } from '../../lib/op-call-id.js';
import { applyFields, closeTimeOf, entryBase, exactTask, opKeyOf, pairValidator, resolveTaskId } from './apply-fields.js';
import { actorOptions, actorRules, createCaller, opWriteFields, type JournalActorLike } from './journal-actor.js';
import type { ExperimentalFeatureId } from '../experimental.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { START_OWED_WORD, START_PRIMARY_KIND } from '../leader/primary-task.js';
import { COMPANION_FIELDS_KIND, CREATES_SAY_NOT_LOCAL } from './companion-task-fields.js';
import { aboveCreate } from './kept-with.js';

export { RefusedWrite, replayFailure };

/**
 * The v2 kinds this Mac applies (`offline.drain {kinds}`); `note` since WP11 (offline-merge/notes.ts);
 * `letter`, a session's letter to the user a host saved while away (apply-letter.ts);
 * `session-meta`, `inbox-state`, `chat-turn`, `memory`, `note-move`, `note-attachment`,
 * `agent-memory`, a task's MEMORY.md append a host saved while away (apply-agent-memory.ts);
 * `conversation-edit`, `inbox-reply`, `inbox-reply-pictures` and `inbox-reply-direct` (a turn the companion delivered itself)
 * only the cloud companion writes (apply-session-meta.ts,
 * apply-inbox-state.ts, apply-chat-turn.ts, apply-memory.ts, apply-note-move.ts,
 * apply-note-attachment.ts, apply-conversation-edit.ts, apply-inbox-reply.ts); `start-asked`, a start
 * asked of a task made while away that its writer could not run, kept and run by this Mac after the
 * drain (asked-starts.ts); `session-send-direct`, a person's send the companion delivered to its session
 * without this Mac, filed in its Threads here (apply-session-send-direct.ts); `session-act`, a person's
 * interrupt or queue change the companion made on a host it led (apply-session-act.ts); `approval-state`, the
 * state of an ask the companion keeps for a host it led, kept here as a read-only mirror
 * (apply-approval-state.ts), named in a drain only while its experiment is on (SWITCHED_V2_KINDS);
 * `approval-answer`, the person's answer to an ask of this Mac's own, given on the companion while this
 * Mac was away (apply-approval-answer.ts), named always: a switch turned off never strands an answer he gave.
 */
/**
 * Kinds only the companion's journal writes (its own drain names them): told to hosts after every
 * kind a host writes, so an older host that keeps the first LEGACY_HOST_DRAINS_CAP drops only these.
 * `start-given` is a word to a host too: it hands the session of a start it was given only to a Mac that
 * says it (offline-journal-core.ts lineKindOf), and every host that knows the word keeps the whole list.
 */
export const COMPANION_ONLY_V2_KINDS = ['start-dropped', 'approval-answer', 'start-given'] as const;

/** How many drained kinds a host server before 2026-12-17 keeps of a configure (leader-core.ts drainsOf). */
export const LEGACY_HOST_DRAINS_CAP = 32;

/**
 * Kinds only a host made after that cap rose writes: no host that keeps the first LEGACY_HOST_DRAINS_CAP
 * knows them, so they go after every kind such a host may write, and it loses nothing by dropping them.
 */
export const NEWER_HOST_KINDS = ['held-thread-id', 'session-act', 'task-start-companion', 'task-create-keyed', START_PRIMARY_KIND, 'one-start'] as const;
// 'one-start' is no record: a host that started a task itself refuses this server's own start of it (one-start-core.ts), and
// starts one this server was cut in, because this server takes that session for the task's (own-start-cut.ts).
/** The one of them a host's drain names too, beside the kinds (drainedV2Kinds). */
const KEYED_CREATES: (typeof NEWER_HOST_KINDS)[number] = 'task-create-keyed';

export const APPLIED_V2_KINDS = ['task-fields', 'task-create', 'task-move', 'board', 'device-revoke', 'note', 'session', 'session-meta', 'inbox-state', 'chat-turn', 'memory', 'note-move', 'note-attachment', 'conversation-edit', 'letter', 'inbox-reply', 'inbox-reply-pictures', 'inbox-reply-direct', 'agent-memory', 'start-asked', 'start-dropped', 'session-send-direct', 'session-act', 'approval-state', 'approval-answer', 'start-given'] as const;

/**
 * Kinds this Mac applies only while an experiment is on in its settings (core/experimental.ts), by
 * kind. With the experiment off the drain does not name the kind, so its writer holds its records
 * (a journal hands out only the kinds a drain names, and a kind it never named is never written
 * for it: companion-journal.ts macDrains): nothing of the kind acts here while it is off, and
 * nothing is lost for the day it is turned on.
 *
 * One exception, in drainedV2Kinds: `approval-state` is still named with the experiment off while
 * an ask the companion took is still open: this Mac holds an open mirror of one
 * (approvals/led-mirrors.ts keepsLedMirrors), or the companion's last drain answer said it holds
 * one (noteCompanionHolds: an ask this Mac has no copy of yet). LED_ASKS_CLOSING goes beside the
 * kind, so the companion writes how those asks end and takes no new one. The switch stops new
 * asks; it never strands one already taken.
 */
export const SWITCHED_V2_KINDS: Readonly<Record<string, ExperimentalFeatureId>> = { 'approval-state': 'companion_owns_asks' };
/** The one switched kind that is still drained with its experiment off while what it carries is open (drainedV2Kinds). */
const LED_STATE_KIND = 'approval-state';

/**
 * The switched kinds the cloud companion said its build writes, in the answer of its last drain
 * (`writes`, core/companion-journal.ts SWITCHED_KINDS_WRITTEN). In memory: after a restart of
 * this Mac nothing is known, which reads as none, until the first answer (the same drain then
 * names the kind from its next round: offline-handover.ts drainRounds).
 */
const companionWrites = new Set<string>();
/**
 * The companion's build says of every new task it journals that its maker did not ask for local only
 * (companion-task-fields.ts CREATES_SAY_NOT_LOCAL). An older build drops that choice from the record, so
 * the task could be sent to the outside service its project syncs to (2026-12-27). Until it says so
 * this Mac does not name `task-create` to it as a drain ends: it then keeps a new task in its task
 * queue, which carries the whole row, the choice with it.
 */
let companionCreatesSayNotLocal = false;

/**
 * Keep what one drain answer of the companion's journal said it writes. An answer with no `writes`
 * (a companion from before a switched kind's writer existed) says none, and forgets what an
 * earlier build said. True when a switched kind is known now that was not before.
 */
export function noteCompanionWrites(writes: unknown): boolean {
  companionCreatesSayNotLocal = Array.isArray(writes) && writes.includes(CREATES_SAY_NOT_LOCAL);
  const said = new Set(Array.isArray(writes) ? writes.filter((k): k is string => typeof k === 'string' && k in SWITCHED_V2_KINDS) : []);
  const widened = [...said].some((k) => !companionWrites.has(k));
  companionWrites.clear();
  for (const k of said) companionWrites.add(k);
  return widened;
}

/**
 * The switched kinds the cloud companion said it still holds something open of, in the answer of
 * its last drain (`holds`, core/companion-journal.ts onDrainSaysHeld): for `approval-state`, a led
 * ask that still waits for the person or whose yes was not taken yet. In memory, as companionWrites: after a restart of this Mac
 * the first answer says it again. An older companion says nothing, which reads as none.
 */
const companionHolds = new Set<string>();

/** Keep what one drain answer of the companion's journal said it still holds. True when it changed. */
export function noteCompanionHolds(holds: unknown): boolean {
  const said = new Set(Array.isArray(holds) ? holds.filter((k): k is string => typeof k === 'string' && k in SWITCHED_V2_KINDS) : []);
  const changed = said.size !== companionHolds.size || [...said].some((k) => !companionHolds.has(k));
  companionHolds.clear();
  for (const k of said) companionHolds.add(k);
  return changed;
}

/** For tests: forget what the companion said it writes and holds. */
export function _resetCompanionWritesForTesting(): void {
  companionWrites.clear();
  companionHolds.clear();
  companionCreatesSayNotLocal = false;
}

/**
 * The v2 kinds a drain names now (`offline.drain {kinds}`): APPLIED_V2_KINDS without those whose
 * experiment is off. `journal`: the host key of the journal the drain reads. For the companion's
 * (the only journal that carries a switched kind) the kind is named only once the companion said
 * its build writes it (noteCompanionWrites): this Mac naming the kind is what lets an older
 * companion take what it then cannot hand back, so the order of the two upgrades is kept here, by
 * the server, and not by the words of a release note. A host's drain is as before: no host writes
 * a switched kind, and one from a host is refused by its applier.
 *
 * `approval-state` with its experiment off: named all the same, to the companion alone, while an
 * ask it took is still open (see SWITCHED_V2_KINDS), and then the list also carries LED_ASKS_CLOSING
 * (approvals/led-asks.ts), which tells it to take no new ask. An older companion does not know
 * that name and reads only its own copy of the switch, as before.
 */
export async function drainedV2Kinds(journal?: string): Promise<string[]> {
  const switched = Object.keys(SWITCHED_V2_KINDS);
  let on: (id: ExperimentalFeatureId) => boolean = () => false;
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')]);
    const experimental = (await getConfig()).experimental;
    on = (id) => experimentalEnabled(experimental, id);
  } catch { /* settings that cannot be read: the switched kinds stay off */ }
  // The led asks' switch is off and an ask the companion took is still open (a mirror here, or its
  // own word in its last answer): its states are drained, from the companion alone, until it ends.
  let closing = false;
  if (journal === COMPANION_HANDOVER_HOST && !on(SWITCHED_V2_KINDS[LED_STATE_KIND])) {
    closing = companionHolds.has(LED_STATE_KIND);
    if (!closing) {
      try { closing = await (await import('../approvals/led-mirrors.js')).keepsLedMirrors(); } catch { /* mirrors that cannot be read: as with none */ }
    }
  }
  const confirmed = (k: string) => journal !== COMPANION_HANDOVER_HOST || companionWrites.has(k);
  const kinds: string[] = APPLIED_V2_KINDS.filter((k) => !switched.includes(k) || ((on(SWITCHED_V2_KINDS[k]) || (k === LED_STATE_KIND && closing)) && confirmed(k)));
  if (closing && kinds.includes(LED_STATE_KIND)) kinds.push((await import('../approvals/led-asks.js')).LED_ASKS_CLOSING);
  // The companion's journal alone: this Mac merges the fields only the companion writes
  // (companion-task-fields.ts). A word, not a record kind; no host is told it. And it takes over a task of its
  // own that the companion's machine started (leader/primary-task.ts asks before it starts one), and makes a
  // start the companion still owes when it reads its journal (leader/start-kept.ts journalOwedStart).
  // A host hands a private or keyed create only to a Mac whose drain says it files it as such
  // (offline-journal-core.ts lineKindOf). A word too, not a kind.
  if (journal !== COMPANION_HANDOVER_HOST) return journal === undefined ? kinds : [...kinds, KEYED_CREATES];
  return [...kinds.filter((k) => k !== 'task-create' || companionCreatesSayNotLocal), COMPANION_FIELDS_KIND, START_PRIMARY_KIND, START_OWED_WORD];
}
/**
 * What `leader.configure {drains}` names: the kinds, plus device actors this Mac checks, plus
 * `routine-run` (a `session` record with `routine` is adopted as a routine's run, not an ask:
 * apply-session.ts; a host starts one only for a Mac that says so), plus `trigger-create` (a
 * `trigger_create` op record is replayed under the id the host gave it: trigger-api.ts; a host
 * arms one while this Mac is away only for a Mac that says so), plus `trigger-update` (a `trigger_update`
 * op record is replayed through the op with only the fields the host changed, so a field this Mac changed
 * meanwhile and the host did not stays; a host changes one of its triggers while away only for a Mac that
 * says so: replica/away-trigger-update.ts), plus `held-op` (a `task_send`,
 * `session_send` or `agent_memory_write` op record a host held while nothing could take it is
 * replayed once through the op: offline-handover.ts HELD_OPS), plus `held-setup` (a `usage_watch` write,
 * or a `trigger_create` a host's own server refused as kept local, held the same way and replayed the
 * same way; a host holds one only for a Mac that says so, an older one hears the refusal as before),
 * plus `held-own-task` (a session's write of its own work, a thread, a Brief, a Board card or post, a
 * skill, a watch, a task note's append, held and replayed the same way: offline-host-core.ts HELD_WHEN; an older Mac hears
 * the refusal as before), plus `held-close` (a session's close of its own task, held whole and run
 * as that session with every check of the online close once what it did before is applied:
 * offline-merge/held-close.ts; with an older Mac a close goes as before), plus `held-ask` (an approval ask a
 * host kept as a note of its step while no leader could take it: held here as a held ask and its session
 * told to take the step again, nothing of it run: approvals/away-asks.ts; with an older Mac the host
 * answers the ask as before), plus `held-thread-id` (a held thread_create's record carries the id its host
 * gave the thread, and the replay opens it under that id: held-replay-mark.ts; with an older Mac the
 * host gives none), plus `plugin-job-actor` (a record a
 * plugin's job made on its host, its actor's rules in journal-actor.ts) and `task-start` (a `session`
 * record with `run: 'task'` is adopted as a plain session of a task the host's journal created:
 * apply-session.ts; a host starts one only for a Mac that says so), plus `task-start-companion` (such a
 * session is taken over, or waited for, also when the companion's journal made its task: made-while-away.ts;
 * the companion's own machine starts one for it only for a Mac that says so), plus `task-create-keyed` (a
 * `task-create` record's `private` keeps its task off outside services in every project, and its
 * `createdByKey`, proven by its `createKey`, is the one task of that idempotency key: applyTaskCreate; a host takes a create that asks
 * either only for a Mac that says so), plus `task-start-primary` (the companion's own machine may start a task
 * this Mac made itself, one with no session and nothing queued: apply-session.ts, companion-start-wait.ts). Without the kinds of
 * SWITCHED_V2_KINDS: no host writes one (only the companion's journal carries `approval-state`,
 * and its own drain names it), so what a host is told is the same with the experiment on or off.
 */
export const MAC_DRAINS = [
  ...APPLIED_V2_KINDS.filter((k) => !(k in SWITCHED_V2_KINDS) && !([...COMPANION_ONLY_V2_KINDS, ...NEWER_HOST_KINDS] as readonly string[]).includes(k)),
  'device-actor', 'routine-run', 'trigger-create', 'trigger-update', 'held-op', 'held-setup', 'held-own-task', 'held-close', 'held-ask', 'plugin-job-actor', 'task-start',
  ...NEWER_HOST_KINDS,
  // Last: a host server before the drains cap rose keeps only the first LEGACY_HOST_DRAINS_CAP kinds it is told
  // (leader-core.ts drainsOf; 2026-12-17: 'start-dropped' pushed 'task-start' out and every host refused its
  // away starts). Only kinds no host writes go past it (tests/core/offline-merge/mac-drains-cap.test.ts).
  ...COMPANION_ONLY_V2_KINDS,
];

export type { JournalActorLike };

export interface V2Record {
  seq: number;
  at: number;
  kind: string;
  opId?: string;
  rev?: number;
  actor?: JournalActorLike;
  [k: string]: unknown;
}

export interface V2Context {
  hostKey: string;
  /** The record's time on this server's clock (host time plus the measured offset). */
  at: number;
  /** Host clock offset (ms to add to a host time), for a folded field's own time. */
  offset: number;
  conflicts: ConflictLog;
  /** This batch's cache of re-minted create ids (old id -> the id minted here); the ledger keeps them. */
  remap: Map<string, string>;
  result: { replayed: number; skipped: number };
  /** This record waited for what is not here as long as it may (WaitsApart thenTaken): it is applied without it. */
  waitedOut?: true;
  /** The host's link, for a note record's bodies (`offline.blob`). */
  conn?: { send(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> };
}

export { resolveTaskId };

/** The task a record is about (after a re-mint), for "give up later records of that task". */
export function v2TaskIdOf(record: V2Record, remap?: Map<string, string>, hostKey?: string): string | undefined {
  const id = record.kind === 'board'
    ? (typeof (record.args as Record<string, unknown> | undefined)?.task === 'string' ? String((record.args as Record<string, unknown>).task) : undefined)
    : typeof record.taskId === 'string' ? record.taskId : undefined;
  if (!id) return undefined;
  return hostKey !== undefined ? resolveTaskId(hostKey, id, remap) : remap?.get(id) ?? id;
}

async function applyTaskFields(ctx: V2Context, record: V2Record): Promise<void> {
  const raw = (record.fields ?? {}) as Record<string, FieldWrite>;
  const taskId = v2TaskIdOf(record, ctx.remap, ctx.hostKey) ?? '';
  const bad = unqueueableFields(raw, { companion: ctx.hostKey === COMPANION_HANDOVER_HOST });
  // All or nothing (section 7): the daemon refuses such a write, so this is a record from elsewhere.
  if (bad.length) throw new RefusedWrite(`${bad.join(', ')} can only be changed while the Mac answers; nothing of this write was applied`);
  const fields = await opWriteFields(record, raw);
  const rules = actorRules(record.actor);
  // A session's queued park meets the online gate at replay: only a wait outside Walnut and the user.
  if (rules.sessionSid && (fields.phase as FieldWrite | undefined)?.value === 'WAITING') {
    const { admitSessionPark } = await import('../sessions/outside-wait.js');
    const admit = await admitSessionPark(taskId, rules.sessionSid, undefined);
    if (!admit.ok) throw new RefusedWrite(`${admit.message} Nothing of this write was applied.`);
  }
  // A session's queued close meets the online gate too: a task that still holds something for the
  // user stays open as Partial and Needs you (sessions/owed-to-user.ts). A queued write carries no
  // force, so a replayed close is only ever held, never forced: the session closes it again online.
  let closing = (fields.phase as FieldWrite | undefined)?.value === 'COMPLETE' || (fields.status as FieldWrite | undefined)?.value === 'done';
  let settle: import('../sessions/owed-to-user.js').CloseSettle | undefined;
  if (closing) {
    // Its close, made before the person's message that drained first (or into a run that is theirs since):
    // the session hears that the task stays open, as for a close its host held (held-close.ts). A write
    // that changes more than that keeps the rest: its close alone falls, listed in the conflict log (apply-fields.ts).
    if (rules.sessionSid) {
      const { closeStands, whyCloseFell } = await import('../sessions/person-delivery.js');
      const task = await (await import('../task-manager.js')).getTask(taskId).catch(() => null);
      const at = closeTimeOf(fields as Record<string, FieldWrite>, (w) => (typeof w.at === 'number' && Number.isFinite(w.at) ? w.at + ctx.offset : ctx.at));
      if (task && at !== null && !closeStands(task, at, false)) {
        const why = whyCloseFell(task, at);
        if (Object.keys(fields).every((f) => f === 'phase' || f === 'status')) throw new RefusedWrite(`${why[0].toUpperCase()}${why.slice(1)}. Nothing of this write was applied.`);
        closing = false;
      }
    }
  }
  if (closing) {
    const { admitSessionClose } = await import('../sessions/owed-to-user.js');
    // A session's close is checked; a person's (their device) settles a hold; a trigger's or a job's does neither.
    if (rules.checksClose) {
      const admit = await admitSessionClose(taskId, rules.sessionSid, { replayed: true });
      // A request that reached the task after its host closed it offline never holds the replayed close
      // (`replayed`): the close came first, and the request stays open for its asker (its deadline
      // notice) like any request to a closed task.
      if (!admit.ok) throw new RefusedWrite(`${admit.message} Nothing of this write was applied.`);
      settle = admit.settle;
    }
  }
  // A person's queued close of a held task settles the hold with it, put back if it did not land.
  const { closeWithSettle } = await import('../sessions/owed-to-user.js');
  const landed = Symbol('not-applied');
  let outcome: Awaited<ReturnType<typeof applyFields>>;
  try {
    outcome = await closeWithSettle(settle, null, async () => {
      const o = await applyFields(ctx, record, taskId, fields, opKeyOf(ctx, record));
      // Another field may land while the phase lost its conflict: the settle stays only on a close.
      const closed = settle && o === 'applied'
        ? (await (await import('../task-manager.js')).getTask(settle.taskId).catch(() => null))?.phase === 'COMPLETE'
        : !settle;
      if (!closed) throw Object.assign(new Error('close not applied'), { [landed]: o });
      return o;
    });
  } catch (err) {
    if (err && typeof err === 'object' && landed in err) outcome = (err as Record<symbol, typeof outcome>)[landed];
    else throw err;
  }
  if (outcome === 'gone') {
    // Delete wins: listed when the write carried a value.
    const entries = Object.entries(fields).filter(([, w]) => w && w.value !== undefined)
      .map(([field, w]) => ({ ...entryBase(record), kind: 'task-deleted' as const, taskId, field, base: w.base, replica: w.value, replicaAt: ctx.at }));
    ctx.conflicts.addDurable(entries);
    log.session.info('offline handover: queued fields dropped, the task was deleted', { host: ctx.hostKey, taskId, seq: record.seq, opId: record.opId });
  }
  // A review's score given on that close (offline-host-core.ts): kept as an online close keeps it,
  // also when the close itself had nothing left to do (the task was closed meanwhile): the score was
  // still given, and noteReviewScore keeps the newest by its time.
  if (outcome !== 'gone' && record.score && typeof record.score === 'object') {
    const s = record.score as { at?: unknown };
    const { readScore } = await import('../peers/structured-reply.js');
    const score = readScore(record.score);
    if (score) {
      const { noteReviewScore } = await import('../sessions/session-send-core.js');
      await noteReviewScore(taskId, score, 'complete', { at: typeof s.at === 'string' ? s.at : undefined });
    }
  }
  // What the close said (offline-merge/carried-report.ts): written while the close this record made stands and
  // no report was written since, also on a replay (an earlier drain that stopped between the two writes).
  if (outcome !== 'gone' && record.report) {
    const { applyCarriedReport } = await import('./carried-report.js');
    await applyCarriedReport(taskId, record.report, ctx.at);
  }
  if (outcome === 'applied') ctx.result.replayed++; else ctx.result.skipped++;
}

/** A new id for a create whose id was taken: the writer's own (task-row-fold.ts mintTaskId). */
async function remintId(): Promise<string> {
  const [crypto, { mintTaskId }] = await Promise.all([import('node:crypto'), import('./task-row-fold.js')]);
  return mintTaskId(Date.now(), (n) => crypto.randomBytes(n).toString('hex'));
}

/** The value a field has on a task addTask just made (the base of the fields set after it). */
function bornValue(field: string): unknown {
  return field === 'phase' ? 'TODO' : field === 'status' ? 'todo' : '';
}

/** The fields addTask takes itself; the rest land through applyFields after the row exists. */
const CREATE_FIELDS = new Set(['title', 'description', 'priority', 'due_date', 'start_date', 'end_date', 'tags', 'sprint', 'project', 'group_id', 'parent_task_id', 'focus_tier', 'pinned']);

/**
 * Whether the task's maker asked for local only, as its record says it. Two writers dropped that choice
 * without a word: a companion from before CREATES_SAY_NOT_LOCAL, and a host from before
 * `follower-create-local-v1`, whose quick start is local by default online (replica/ask-launch.ts) and
 * whose record is a person's (`device`). A record of theirs that
 * does not say is held off outside services (AddTaskInput localUnknown). A session's create on a host
 * that asks for local only is refused there, so one without a word was not asked. `private`: its maker
 * called the task private, which online holds it in every project (AddTaskInput private_asked). The companion's own
 * `localOnly` is never its maker's ask: a task above it was local there.
 */
function localChoiceOf(ctx: V2Context, record: V2Record): { source?: 'local'; private_asked?: true; localUnknown?: true; localAbove?: true } {
  if (record.private === true) return { source: 'local', private_asked: true };
  if (record.localOnly === true) return ctx.hostKey === COMPANION_HANDOVER_HOST ? { localAbove: true } : { source: 'local' };
  if (record.notLocal === true || record.asAbove === true) return {};
  const kind = (record.actor as { kind?: unknown } | undefined)?.kind;
  // A routine's run a host started: local, as every routine's run is online (routines/run-start-deps.ts).
  if (kind === 'trigger') return { source: 'local' };
  return kind === 'device' || ctx.hostKey === COMPANION_HANDOVER_HOST ? { localUnknown: true } : {};
}

async function applyTaskCreate(ctx: V2Context, record: V2Record): Promise<void> {
  const minted = String(record.taskId ?? '');
  const fields = (record.fields ?? {}) as Record<string, unknown>;
  // Its `inheritedProject` (a project a session's create took from its caller on the host) is never
  // read: the caller rule files the task under its caller where the caller is now (task-row-fold.ts FoldPlacement).
  const placement = (record.placement ?? {}) as { parentTaskId?: string; project?: string; groupId?: string; tier?: string };
  const bad = unqueueableFields(fields);
  if (bad.length) throw new RefusedWrite(`${bad.join(', ')} can only be set while the Mac answers; the task was not created`);
  if (!minted) throw new RefusedWrite('task-create without the id the writer minted');
  await opWriteFields(record, fields);
  // A keyed create's id comes from its key, so whoever made the task first, this server before it was
  // away, another host or the companion, made this very one: the same mark is the same task, asked twice.
  // Only with the key itself: the mark and the id are in the row every host reads.
  const mark = provenCreateMark(record);
  if (!mark && record.createdByKey !== undefined) log.session.warn('offline handover: a create names a key it does not prove; it is taken as a task of its own', { host: ctx.hostKey, taskId: minted, seq: record.seq, opId: record.opId });
  // A re-mint an earlier drain made (this batch or one before a stop or a restart) is durable.
  let id = resolveTaskId(ctx.hostKey, minted, ctx.remap);
  let existing = await exactTask(id);
  const same = (t: { created_by_op?: string }) => !!t.created_by_op && (t.created_by_op === record.opId || t.created_by_op === mark);
  // What is above it decides how private it is, whatever the record says: one that is not here yet is waited
  // for, and a task filed without it is local.
  const above = existing && same(existing) ? null
    : await aboveCreate(record.actor, placement.parentTaskId ? resolveTaskId(ctx.hostKey, placement.parentTaskId, ctx.remap) : undefined, placement.project);
  if (above?.is === 'unknown' && !ctx.waitedOut) throw new WaitsApart(`the task ${id} waits: ${above.missing} is not known on ${thisMachine()} yet`, { notYet: true, thenTaken: true });
  if (existing && !same(existing)) {
  // A collision: another task holds the id. The new id is in the ledger and the entry on
  // disk BEFORE the task exists, so a retry after any failure finds this same id.
  const fresh = await remintId();
  const entry = { ...entryBase(record), kind: 'create-collision' as const, taskId: fresh, reason: `the id ${minted} was taken here; the task is ${fresh}` };
  ctx.conflicts.addDurable([entry]);
  try {
    recordRemap(ctx.hostKey, WALNUT_HOME, minted, fresh);
  } catch (err) {
    ctx.conflicts.retract([entry]);
    throw err;
  }
  ctx.remap.set(minted, fresh);
  id = fresh;
  existing = null;
}
  // That this journal's record is that task, kept before it exists as a re-mint is: its session and its
  // later writes are the task's, whoever made the row (made-while-away.ts madeBy).
  if (mark && id === minted) recordRemap(ctx.hostKey, WALNUT_HOME, minted, minted);
  // The one that lost its key to another payload is a task of its own, under its op alone.
  if (!existing) await createTask(ctx, record, id, fields, placement, above ?? { is: 'open' }, id === minted ? mark : undefined);
  // The fields addTask does not take (note, summary, phase, unread, ...), merged like a
  // task-fields write over the born row and idempotent by the op key: a replay after this
  // write failed (or a crash before it) still lands them, once.
  const rest: Record<string, FieldWrite> = {};
  for (const [k, v] of Object.entries(fields)) if (!CREATE_FIELDS.has(k) && v !== undefined) rest[k] = { base: bornValue(k), value: v };
  const restOutcome = Object.keys(rest).length ? await applyFields(ctx, record, id, rest, opKeyOf(ctx, record)) : 'skipped';
  if (!existing || restOutcome === 'applied') ctx.result.replayed++; else ctx.result.skipped++;
  if (!existing) log.session.info('offline handover: task created while away is here', { host: ctx.hostKey, taskId: id, mintedId: minted, seq: record.seq, opId: record.opId });
}

/**
 * addTask with the id (minted or re-minted), placement and the create rules re-run with
 * the actor's caller (create-rules.ts, the same helper the online create route calls;
 * journal-actor.ts createCaller): a device or a trigger gets the human defaults (pinned by
 * default), a plugin job an outside caller's (the same defaults), a session the caller
 * rule (its depth cap, an ask's project, the caller's tier, the title brake, the folder
 * beside the caller).
 */
async function createTask(
  ctx: V2Context, record: V2Record, id: string, fields: Record<string, unknown>,
  placement: { parentTaskId?: string; project?: string; groupId?: string; tier?: string }, above: Awaited<ReturnType<typeof aboveCreate>>, mark?: string,
): Promise<void> {
  const { decidePlacement, createTimeFolder } = await import('../sessions/caller-placement.js');
  const { applyCreateRules, placeBesideCaller, ProjectElsewhereError } = await import('../sessions/create-rules.js');
  const req = {
    ...(typeof placement.project === 'string' ? { project: placement.project } : {}),
    ...(placement.groupId ? { group_id: placement.groupId } : {}),
  };
  const { caller, pluginOnly } = await createCaller(record.actor);
  const decision = decidePlacement(req, caller);
  // A parent the record names wins over the caller's own task, for a paired device as before. A
  // session's or a plugin job's create online takes its parent from the caller rule alone (the
  // create routes read none from the body), so a named one is not honoured for them here either.
  const kind = (record.actor as { kind?: unknown } | undefined)?.kind;
  if (placement.parentTaskId && kind !== 'session' && kind !== 'plugin-job') decision.parentTaskId = resolveTaskId(ctx.hostKey, placement.parentTaskId, ctx.remap);
  // On disk before the task exists (its created_by_op makes a redrain skip the create),
  // and taken back when addTask fails: each retry would list it again.
  let parentEntry: ConflictEntry | undefined;
  if (decision.parentTaskId && !(await exactTask(decision.parentTaskId))) {
    parentEntry = { ...entryBase(record), kind: 'parent-refused', taskId: id, field: 'parent_task_id', replica: decision.parentTaskId, reason: `the parent task ${decision.parentTaskId} is not on ${thisMachine()}; the task is top level and kept local` };
    delete decision.parentTaskId;
  } else if (above.is === 'unknown') {
    parentEntry = { ...entryBase(record), kind: 'parent-refused', taskId: id, field: 'parent_task_id', ...(placement.parentTaskId ? { replica: placement.parentTaskId } : {}), reason: `${above.missing} did not reach ${thisMachine()}, so whether the task is private is not known; it is kept local until you send it` };
  }
  if (parentEntry) ctx.conflicts.addDurable([parentEntry]);
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  let rules: Awaited<ReturnType<typeof applyCreateRules>>;
  try {
    // A create queued away never carries user_words (the host does not queue them), so a
    // worker's create naming another project is refused here as online without them.
    rules = await applyCreateRules({
      title: String(fields.title ?? 'Untitled'), description: str(fields.description), pinned: fields.pinned, focus_tier: placement.tier,
      ...(typeof placement.project === 'string' ? { project: placement.project } : {}),
    }, caller, decision);
  } catch (err) {
    if (parentEntry) ctx.conflicts.retract([parentEntry]);
    if (err instanceof ProjectElsewhereError) {
      throw new RefusedWrite(`${err.message} It was asked while the Walnut server was away and was not created; create it again now.`);
    }
    const { SubtaskLimitError } = await import('../sessions/subtask-limits.js');
    if (err instanceof SubtaskLimitError) throw new RefusedWrite(err.message);
    throw err;
  }
  let groupId = decision.group_id;
  if (groupId && !(await pairValidator())(decision.project ?? '', groupId)) groupId = undefined;
  // The folder a worker's create records as its task's (its caller's, as online; a host's
  // queued create carries no launch hints, so only the caller's own folder can give one).
  const stampedFolder = await createTimeFolder(req, caller, decision).catch(() => undefined);
  const { addTask, InvalidFocusTierError } = await import('../task-manager.js');
  // The born row has no field times to stamp (a new row is not a change of one); the
  // fields merged over it below are stamped at the record's time by applyFields.
  const input = {
    title: rules.title,
    ...(str(rules.description) ? { description: String(rules.description) } : {}),
    ...(str(fields.priority) ? { priority: fields.priority as never } : {}),
    ...(decision.project !== undefined ? { project: decision.project } : {}),
    ...(groupId ? { group_id: groupId } : {}),
    ...(decision.parentTaskId ? { parent_task_id: decision.parentTaskId } : {}),
    ...(str(fields.due_date) ? { due_date: String(fields.due_date) } : {}),
    ...(str(fields.start_date) ? { start_date: String(fields.start_date) } : {}),
    ...(str(fields.end_date) ? { end_date: String(fields.end_date) } : {}),
    ...(Array.isArray(fields.tags) ? { tags: fields.tags.map(String) } : {}),
    // A program's run (types.ts PLUGIN_RUN_TAG) a plugin's job created while away keeps its marker, as
    // the online create keeps it for a plugin's own call (sessions/plugin-run.ts); anyone else's is dropped.
    ...(Array.isArray(fields.tags) && isPluginRunTask({ tags: fields.tags.map(String) }) && kind === 'plugin-job' ? { program_run: true } : {}),
    ...(str(fields.sprint) ? { sprint: String(fields.sprint) } : {}),
    ...(stampedFolder ?? {}),
    ...(pluginOnly ? { plugin_only: pluginOnly } : {}),
    // What is above it, whose own choice it would have taken (a subtask of a local task is local), did not come: nobody can say.
    ...localChoiceOf(ctx, record),
    ...(parentEntry ? { localAbove: true as const, ...(record.localOnly !== true && record.private !== true ? { localUnknown: true as const } : {}) } : above.is === 'kept' ? { localAbove: true as const } : {}),
    explicitId: id,
    ...(mark ?? record.opId ? { createdByOp: mark ?? record.opId } : {}),
    // The moment it was made where it was made (a phone's task keeps its time).
    ...(Number.isFinite(ctx.at) && ctx.at > 0 ? { createdAt: new Date(ctx.at).toISOString() } : {}),
  };
  let created: Awaited<ReturnType<typeof addTask>>['task'];
  try {
    try {
      created = (await addTask({ ...input, ...rules.tier })).task;
    } catch (err) {
      // An INHERITED custom tier deleted since: Satellite instead, as the route does. A session's
      // queued tier is its caller's too (the host placed it by the caller rule: replica/away-create-placement.ts).
      if (!((rules.tierInherited || kind === 'session') && rules.tier.focus_tier && err instanceof InvalidFocusTierError)) throw err;
      created = (await addTask({ ...input, pinned: true })).task;
    }
  } catch (err) {
    if (parentEntry) ctx.conflicts.retract([parentEntry]);
    const { TaskIdTakenError } = await import('../task-manager.js');
    if (err instanceof TaskIdTakenError) throw err;
    // addTask's own validation (unknown tier, a folder of another project): the Mac's answer.
    throw new RefusedWrite(err instanceof Error ? err.message : String(err));
  }
  const who = actorRules(record.actor);
  const humanTouchAt = who.person ? created.created_at
    : !who.opStrict && typeof record.humanTouchAt === 'string' ? record.humanTouchAt : undefined;
  if (humanTouchAt) await (await import('../recent-task-touch.js')).recordRecentTaskTouch(created.id, 'mobile', humanTouchAt);
  // Best-effort, as online: a failure leaves the task standalone in its project.
  await placeBesideCaller(decision, caller, created, 'offline-handover');
  // A cut session title is refined in the background as the online create does (only
  // while the task still wears the cut; never throws, never holds the drain).
  if (rules.titleShortenedFrom) {
    const { refineShortTitle } = await import('../sessions/task-title-brake.js');
    void refineShortTitle(created.id, rules.title, rules.titleShortenedFrom, str(fields.description));
  }
}

/** Anchor placement in the pinned order; a missing anchor appends at the end. Never in the letter. */
async function applyTaskMove(ctx: V2Context, record: V2Record): Promise<void> {
  const id = v2TaskIdOf(record, ctx.remap, ctx.hostKey) ?? '';
  const task = await exactTask(id);
  if (!task) { ctx.result.skipped++; return; }
  const tm = await import('../task-manager.js');
  let moved = false;
  // A move's writes stamp updated_at on the drain's clock: freeze the moved row's field-time
  // fallback first (task-field-times.ts frozenFieldTimes), as a drained field write does.
  const freeze = () => tm.updateTaskRaw(id, (cur) => {
    const frozen = frozenFieldTimes(cur);
    return frozen ? { field_at: frozen } : null;
  });
  const tier = typeof record.tier === 'string' ? record.tier : undefined;
  if (tier && (task.focus_tier ?? '') !== tier) {
    try { await freeze(); await tm.setFocusTier(id, tier); moved = true; } catch (err) {
      log.session.info('offline handover: a queued move to a tier was not applied', { host: ctx.hostKey, taskId: id, tier, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const anchor = (record.anchor ?? null) as { after?: string; before?: string } | null;
  const fresh = await exactTask(id);
  if (anchor && fresh?.pinned) {
    const pinned = (await tm.listTasks({})).filter((t) => t.pinned).sort((a, b) => (a.pin_order ?? 0) - (b.pin_order ?? 0)).map((t) => t.id);
    const order = pinned.filter((x) => x !== id);
    const ref = anchor.after ?? anchor.before;
    const refId = ref ? resolveTaskId(ctx.hostKey, ref, ctx.remap) : undefined;
    const at = refId ? order.indexOf(refId) : -1;
    if (at === -1) order.push(id); else order.splice(anchor.after ? at + 1 : at, 0, id);
    if (order.join(',') !== pinned.join(',')) { await freeze(); await tm.reorderPins(order); moved = true; }
  }
  if (moved) ctx.result.replayed++; else ctx.result.skipped++;
}

/** A Board write made away: replayed through the op, whose version checks decide. */
async function applyBoard(ctx: V2Context, record: V2Record): Promise<void> {
  const op = String(record.op ?? '');
  if (!op.startsWith('board_')) throw new RefusedWrite(`not a Board op: ${op || '(none)'}`);
  const { executeOp } = await import('../../ops/index.js');
  // The board's task by the id the Mac holds: an away create re-minted here, or answered
  // under the Mac's own id, is named by the id the host minted (as task-fields records are).
  const args = { ...((record.args ?? {}) as Record<string, unknown>) };
  if (typeof args.task === 'string' && args.task) args.task = resolveTaskId(ctx.hostKey, args.task, ctx.remap);
  // A try after one whose answer was lost meets that try's writes (src/lib/op-call-id.ts).
  const callId = record.opId ? journalCallId(ctx.hostKey, record.opId, record.rev ?? 1) : undefined;
  const r = await executeOp(op, args, { ...(await actorOptions(ctx.hostKey, record.actor)), ...(callId ? { callId } : {}) });
  if (!r.ok) throw replayFailure(r);
  ctx.result.replayed++;
  log.session.info('offline handover: board write applied', { host: ctx.hostKey, op, boardTaskId: args.task, seq: record.seq, opId: record.opId });
}

/**
 * A paired device that removed itself while the Mac was away (WP10): the same revoke the
 * device's own sign-out makes online (its push tokens and its copies go with it). Always
 * safe on drain: a device already gone is a no-op, and only the device itself may name
 * itself (a record for another device is refused, the answer the same call online gets).
 */
async function applyDeviceRevoke(ctx: V2Context, record: V2Record): Promise<void> {
  const deviceId = String(record.deviceId ?? '');
  if (!deviceId) throw new RefusedWrite('device-revoke without a device id');
  if (record.actor?.kind !== 'device' || record.actor.deviceId !== deviceId) {
    throw new RefusedWrite('a device may only remove itself while your Mac is away');
  }
  const { readRegistry } = await import('../device-store.js');
  const row = (await readRegistry()).devices.find((d) => d.id === deviceId);
  if (!row) {
    ctx.result.skipped++;
    log.session.info('offline handover: a device removed while away was already gone', { host: ctx.hostKey, deviceId, seq: record.seq, opId: record.opId });
    return;
  }
  const { revokePairingAs } = await import('../device-auth.js');
  const { LOCAL_ACTOR } = await import('../device-actor.js');
  // The device's own word (checked above), replayed by this Mac on its behalf.
  await revokePairingAs(row.name, { by: LOCAL_ACTOR });
  ctx.result.replayed++;
  log.session.info('offline handover: a device removed itself while away, revoked here', { host: ctx.hostKey, deviceId, name: row.name, seq: record.seq, opId: record.opId });
}

/** Apply one v2 record. Throws RefusedWrite for the Mac's refusals, anything else for a retry. */
export async function applyV2(ctx: V2Context, record: V2Record): Promise<void> {
  switch (record.kind) {
    case 'task-fields': return applyTaskFields(ctx, record);
    case 'task-create': return applyTaskCreate(ctx, record);
    case 'task-move': return applyTaskMove(ctx, record);
    case 'board': return applyBoard(ctx, record);
    case 'device-revoke': return applyDeviceRevoke(ctx, record);
    case 'note': return applyNote(ctx, record);
    // A new ask the host started while this Mac was away (WP12).
    case 'session': return (await import('./apply-session.js')).applySession(ctx, record);
    // A session metadata patch the cloud companion took while away (stage 3b).
    case 'session-meta': return (await import('./apply-session-meta.js')).applySessionMeta(ctx, record);
    // An inbox flag the human set on the cloud companion while away (stage 3c).
    case 'inbox-state': return (await import('./apply-inbox-state.js')).applyInboxState(ctx, record);
    // A chat turn the cloud companion answered itself while away (stage 3e).
    case 'chat-turn': return (await import('./apply-chat-turn.js')).applyChatTurn(ctx, record);
    // MEMORY.md or USER.md saved on the cloud companion while away (stage 4d).
    case 'memory': return (await import('./apply-memory.js')).applyMemory(ctx, record);
    // Stage 4d: a note moved or renamed on the companion.
    case 'note-move': return (await import('./apply-note-move.js')).applyNoteMove(ctx, record);
    // Stage 4d: a picture pasted into a note on the companion.
    case 'note-attachment': return (await import('./apply-note-attachment.js')).applyNoteAttachment(ctx, record);
    // Stage 4d: a chat made, renamed, pinned or deleted on the companion.
    case 'conversation-edit': return (await import('./apply-conversation-edit.js')).applyConversationEdit(ctx, record);
    // A session's letter to the user a host saved while this Mac was away.
    case 'letter': return (await import('./apply-letter.js')).applyLetter(ctx, record);
    // A task's MEMORY.md write a host saved while away: merged onto the file as it stands (apply-agent-memory.ts).
    case 'agent-memory': return (await import('./apply-agent-memory.js')).applyAgentMemoryWrite(ctx, record, v2TaskIdOf(record, ctx.remap, ctx.hostKey) ?? '');
    // The human's reply to a letter, or the option picked on it, on the cloud companion while away.
    case 'inbox-reply':
    case 'inbox-reply-pictures':
    case 'inbox-reply-direct': return (await import('./apply-inbox-reply.js')).applyInboxReply(ctx, record);
    // A start asked while away that its writer could not run: kept, and run after the drain (asked-starts.ts).
    case 'start-asked': return (await import('./asked-starts.js')).applyStartAsked(ctx, record as never);
    // A start the companion kept, called off: its task was closed there before this Mac took the start.
    case 'start-dropped': return (await import('./asked-starts.js')).applyStartDropped(ctx, record as never);
    // A start of this Mac's own task the companion gave to one machine: that machine is read before the task starts here.
    case 'start-given': return (await import('./given-starts.js')).applyStartGiven(ctx, record);
    // A person's send the companion delivered to its session without this Mac: filed in its Threads.
    case 'session-send-direct': return (await import('./apply-session-send-direct.js')).applySessionSendDirect(ctx, record);
    // What a person did to a session through the companion while it led its host: done once here too.
    case 'session-act': return (await import('./apply-session-act.js')).applySessionAct(ctx, record);
    // The state of an ask the companion keeps for a host it led: this Mac's read-only mirror of it.
    case 'approval-state': return (await import('./apply-approval-state.js')).applyApprovalState(ctx, record);
    // The person's answer to an ask of this Mac's own, given on the companion while this Mac was away.
    case 'approval-answer': return (await import('./apply-approval-answer.js')).applyApprovalAnswer(ctx, record);
    default: throw new Error(`unknown journal kind ${record.kind}`);
  }
}

/** A note written while away (section 6): merged by offline-merge/notes.ts, its conflicts lettered. */
async function applyNote(ctx: V2Context, record: V2Record): Promise<void> {
  if (!ctx.conn) throw new Error('a note record needs its host link for the bodies');
  const notes = await import('./notes.js');
  const deps = await notes.macNoteDeps(ctx.hostKey, ctx.conn);
  const out = await notes.applyNoteRecord(deps, { conflicts: (entries) => ctx.conflicts.addDurable(entries) }, record as unknown as import('./notes.js').NoteRecordLike, ctx.at);
  log.session.info('offline handover: note record applied', { host: ctx.hostKey, seq: record.seq, opId: record.opId, path: out.path, action: out.action, copies: out.copies, conflicts: out.entries.length });
  if (out.action === 'noop') ctx.result.skipped++; else ctx.result.replayed++;
}

/** Is the device that made a record still paired with this Mac? */
export async function devicePaired(deviceId: string): Promise<boolean> {
  const { readRegistry } = await import('../device-store.js');
  const reg = await readRegistry();
  return reg.devices.some((d) => d.id === deviceId && d.kind !== 'machine');
}
