/**
 * The thread check (experiment threads_audit, 2026-11-25, the user: "by default it should rely on
 * the agent. But we have an extra agent that scans once, maybe Haiku, periodically"). Every
 * AUDIT_EVERY_MS each node that keeps Threads and has open ones is read once, one node at a time:
 * the rules of thread-audit-rules.ts find stale, thin and unasked cards and pick candidate pairs,
 * and ONE fast-model call per node says which pairs are one subject. Its cards waiting on him are
 * read for content they refer to and do not show (thread-audit-whole.ts, a few calls, kept by signature). A fourth source nominates
 * pairs by meaning (thread-audit-meaning.ts: one more call, only when the node's cards changed).
 * It reports: the node hears what is new in one note, each finding with the call that fixes it,
 * and fixes it itself; with threads_auto_merge on, a pair judged one subject that a second read
 * calls mergeable is merged by Walnut (thread-audit-merge.ts). Every judged pair is on record
 * (thread-dup-record.ts).
 * A repeat or an unasked decision changes what he sees, so that note goes into the node's session
 * (under the source `thread-audit`, as the re-check sends: an idle node starts a turn, a running one
 * gets it at the turn's end, a wait it interrupts comes back): an unasked decision always, repeats at
 * most once in 30 minutes; otherwise it rides its next message as stale and thin ones do
 * (status-riding.ts, thread-audit-tell.ts), carried into the next such note while unread and told
 * again when a restart lost it. What it found,
 * told and saw fixed is counted per day (thread-audit-store.ts): the measure of the other parts.
 *
 * A node is also read soon after its threads changed (SOON_MS after an answer landed, a line was
 * written or threads were joined; at most once per SOON_FLOOR_MS a node), when it holds two or more
 * cards he can see: two cards on one matter then wait minutes for the node's merge, not the clock's
 * six hours (2026-11-26, real use: a second card on a matter he had just asked about stood 84
 * minutes until the clock came by). While he is in that node's chat the read waits, since its note
 * wakes the node. New threads gather too: 5 opened that show on a node, or 30 minutes after the
 * first, read it (thread-audit-buffer.ts). Before any read of a node, its cards that say one reply are
 * made one thread (thread-one-reply.ts): the one change the check makes itself, by rule, no model.
 *
 * Leader only, never on an ephemeral server, with the switch read at every pass (off stops it with
 * no restart), skipped while background AI is off (backgroundAiDisabled) and while the org is off.
 * No model (none set up, a timeout, a test run): the rule findings still go. The model reads only
 * titles, asks and one summary sentence of the node's own tree; the log line holds counts only.
 */
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import type { SessionRecord, Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { snoozedNow } from './thread-view.js';
import { experimentalEnabled } from '../experimental.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import {
  AUDIT_JUDGE_SYSTEM, MAX_PAIRS, PASS_CALLS, judgeInput, pairSigEitherHash, pairSigHash, pickToTell, readJudgement, repeatCandidates, repeatFinding,
  ruleFindings, type AuditFinding, type PairVerdict, type RepeatCandidate,
} from './thread-audit-rules.js';
import { cardCheckOn } from './thread-one-matter.js';
import { emptyNode, keptApart, readAudit, recordPass, settleTold, updateAudit, verdictHolds, zeroKinds, type KindCounts, type NodeAudit } from './thread-audit-store.js';
import { THREAD_AUDIT_SOURCE, auditRead, auditSeamSet, newMarker, setAuditReadOverride } from './thread-audit-call.js';
import { proposeByMeaning } from './thread-audit-meaning.js';
import { mergeSamePairs } from './thread-audit-merge.js';
import { mergeReach } from './thread-tree-merge.js';
import { judgedEntry, settleOutcomes } from './thread-dup-record.js';
import { reasonWords } from './thread-dup-words.js';
import { auditMessage, rideStatus, tell, tellMode, type Delivery } from './thread-audit-tell.js';
import { bufferPassed, clearBuffers, gatherOpened } from './thread-audit-buffer.js';
import { offcardToldMeanwhile, wholeFindings } from './thread-audit-whole.js';
import { standing } from './thread-audit-stands.js';
import { clearNotes, loadNotes, lockNode, noteState, reviewNotes, rowsDelivered, threadsChangedOn, unlockNode, withSent } from './thread-audit-outstanding.js';
import { marksOnly } from '../../lib/threads-change.js';

export { THREAD_AUDIT_SOURCE, auditMessage };
const HOUR = 3_600_000;
/** How often one node is checked, how often the clock looks, and how many nodes one look checks. */
export const AUDIT_EVERY_MS = 6 * HOUR;
const TICK_MS = 15 * 60_000;
const FIRST_TICK_MS = 5 * 60_000;
const NODES_PER_TICK = 12;
/** How soon after a node's threads changed it is read, and how long it is then left alone. */
export const SOON_MS = 90_000;
export const SOON_FLOOR_MS = 10 * 60_000;
/**
 * While he is in the node's chat (or was within this long) the soon read waits: its note wakes the
 * node, and that turn would run ahead of his next words there (review 2026-11-27). Asked again
 * every SOON_QUIET_MS, for SOON_QUIET_MAX_MS at most: past that it reads anyway.
 */
export const SOON_QUIET_MS = 5 * 60_000;
export const SOON_QUIET_MAX_MS = 30 * 60_000;
/** The changes after which two of a node's cards may say one thing: an answer landed, a line was written, threads were joined. */
const SOON_KINDS: ReadonlySet<string> = new Set(['answered', 'updated', 'merged']);
const BUS_NAME = 'org-thread-audit';

/** Test seam of the pair judge: a vitest run never reaches a real model (the call fails, the rule findings still go). The other reads: setAuditReadOverride. */
export function setAuditJudgeOverride(fn: ((input: string) => Promise<string>) | null): void { setAuditReadOverride('judge', fn); }
export { setAuditReadOverride };

export async function threadAuditOn(): Promise<boolean> {
  try {
    const { getConfig } = await import('../config-manager.js');
    return experimentalEnabled((await getConfig()).experimental, 'threads_audit');
  } catch {
    return false;
  }
}

export interface AuditResult {
  taskId: string;
  ran: boolean;
  why?: 'off' | 'org_off' | 'follower' | 'no_task' | 'no_threads' | 'busy' | 'failed';
  found: KindCounts;
  told: AuditFinding[];
  fixed: KindCounts;
  /** woke: the note started a turn; rode: it waits for the node's next message; failed: nothing told (tried next pass). */
  delivery: Delivery;
  pairs: number;
  /** Pairs Walnut made one card this pass (threads_auto_merge). */
  merged: number;
  calls: number;
  callMs: number;
}

const idle = (taskId: string, why: AuditResult['why']): AuditResult =>
  ({ taskId, ran: false, why, found: zeroKinds(), told: [], fixed: zeroKinds(), delivery: 'none', pairs: 0, merged: 0, calls: 0, callMs: 0 });
const sigOf = pairSigHash;
/** The same, either card first (a pair kept apart: thread-audit-store.ts keptApart). */
const eitherOf = pairSigEitherHash;

/** The model's verdicts on `pairs` (null each where it gave none, all null with no answer), and whether a call was made and how long it took. */
async function judgePairs(pairs: readonly RepeatCandidate[], taskId: string): Promise<{ verdicts: Array<{ verdict: PairVerdict; reason: string } | null> | null; called: boolean; ms: number }> {
  const r = await auditRead('judge', { system: AUDIT_JUDGE_SYSTEM, input: judgeInput(pairs, newMarker()), taskId });
  return { verdicts: r.text === null ? null : readJudgement(r.text, pairs.length), called: r.called, ms: r.ms };
}

/**
 * The told repeats a pass can neither find nor call fixed: not judged this pass (past the cap, no
 * answer), or one card's task not read (its tree read failed, or it fell out of the tree): only a
 * card closed on the node, or both cards read open and no longer one subject, is fixed. Pure.
 */
export function standingRepeats(told: NodeAudit['told'], unjudged: ReadonlySet<string>, ownIds: ReadonlySet<string>, ownOpen: ReadonlySet<string>, treeOpen: ReadonlySet<string> | null): Set<string> {
  const out = new Set<string>();
  for (const [key, v] of Object.entries(told)) {
    if (v.kind !== 'repeat') continue;
    if (unjudged.has(key) || !treeOpen) { out.add(key); continue; }
    const ids = key.slice('repeat:'.length).split('+');
    const bothOpen = ids.every((id) => treeOpen.has(id));
    // The node's own card of the pair closed, merged away or gone from its file.
    const nodeSide = v.on ?? ids.filter((id) => ownIds.has(id));
    const ownGone = !nodeSide.length || nodeSide.some((id) => !ownOpen.has(id));
    if (!bothOpen && !ownGone) out.add(key);
  }
  return out;
}

/**
 * One pass for one node: its findings, what is new told in one note, its counts recorded. With the
 * switch off, on a follower, or while a pass of the same node runs, it does nothing. Never throws.
 */
export async function auditNode(taskId: string, opts: { now?: number; tasks?: readonly Task[] } = {}): Promise<AuditResult> {
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return idle(taskId, 'follower');
  if (!(await threadAuditOn())) return idle(taskId, 'off');
  // With the org off no node is told anything (its sends are blocked): no pass, no count.
  if (!(await (await import('./org-enabled.js')).isOrgEnabled())) return idle(taskId, 'org_off');
  // One writer of the node's audit state at a time (a review of its notes on their way: thread-audit-outstanding.ts).
  if (!lockNode(taskId)) return idle(taskId, 'busy');
  try {
    const now = opts.now ?? Date.now();
    const all = opts.tasks ?? await (await import('../task-manager.js')).taskStoreSnapshot();
    const task = all.find((t) => t.id === taskId);
    const { keepsThreads } = await import('./keeps-threads.js');
    if (!task || !keepsThreads(task)) return idle(taskId, 'no_task');
    const { readThreads } = await import('./threads-store.js');
    const mine = (await readThreads(taskId)).threads;
    const own = mine.filter((t) => !t.closed && !t.movedTo);
    if (!own.length) return idle(taskId, 'no_threads');
    // This pass reads what gathered since the last one (thread-audit-buffer.ts).
    bufferPassed(taskId);
    const { treeOpenThreads } = await import('./thread-same-subject.js');
    // A tree that could not be read finds no repeat and fixes none (standingRepeats).
    const tree = await treeOpenThreads(taskId, [...new Set(own.flatMap((t) => t.tasks ?? []))]).catch(() => null);
    // The tasks its cards name, so a card whose task ended after it was written is found (thread-upkeep.ts).
    const rules = ruleFindings(own, taskId, now, all);
    const state: NodeAudit = (await readAudit()).nodes[taskId] ?? emptyNode();
    // Its cards waiting on him that refer to what they do not show: by meaning, each verdict kept by the card's signature.
    const whole = await wholeFindings(own, taskId, state.whole, now, () => !homeWritesStopped());
    let calls = whole.calls;
    let callMs = whole.ms;
    // Pairs by meaning: one call of the pass's budget, only when the node's cards changed since the last proposal.
    const meaning = tree ? await proposeByMeaning(taskId, tree, state.proposal, now, true) : null;
    if (meaning?.called) calls++;
    callMs += meaning?.ms ?? 0;
    // The tasks this node's merge_into reaches: a pair with a card elsewhere is never told (no call merges it).
    const reach = tree ? await mergeReach(taskId) : undefined;
    const candidates = tree ? repeatCandidates(taskId, tree, now, meaning?.pairs, reach) : [];
    const judged = { ...state.judged };
    // A pair the node kept apart on purpose acts only while threads_card_check is on: with it off, its record is inert (the pair is judged and told as today).
    const apart = (await cardCheckOn()) ? (c: RepeatCandidate) => keptApart(judged[c.key], eitherOf(c)) : () => false;
    // A pair whose cards read as when it was judged keeps its verdict: no second call.
    const fresh = candidates.filter((c) => !verdictHolds(judged[c.key], sigOf(c), now) && !apart(c));
    const at = new Date(now).toISOString();
    // One list of MAX_PAIRS at a time, at most PASS_CALLS calls; a list with no answer ends it, and what is left waits for the next pass.
    let asked = 0;
    let read = 0;
    while (calls < PASS_CALLS && asked < fresh.length) {
      // Each further list asks first: a leader switch's stop or the switch turned off ends the pass where it is.
      if (asked > 0 && (homeWritesStopped() || !(await threadAuditOn()))) break;
      const ask = fresh.slice(asked, asked + MAX_PAIRS);
      const answer = await judgePairs(ask, taskId);
      asked += ask.length;
      callMs += answer.ms;
      if (answer.called) calls++;
      if (!answer.verdicts) break;
      read += ask.length;
      ask.forEach((c, i) => { const v = answer.verdicts?.[i]; if (v) judged[c.key] = judgedEntry(c, v, sigOf(c), at, judged[c.key]); });
    }
    const same: Array<{ c: RepeatCandidate; f: AuditFinding }> = [];
    const unjudged = new Set<string>();
    for (const c of candidates) {
      const j = judged[c.key];
      // A pair the node kept apart on purpose (threads_card_check) is neither told nor merged while both cards read so.
      if (apart(c)) continue;
      if (verdictHolds(j, sigOf(c), now)) {
        // No finding for a pair the merge refuses both ways (a verdict kept from before one card began to wait on him).
        const f = j.verdict === 'same' ? repeatFinding(c, j.reason ?? '', now) : null;
        if (f) same.push({ c, f });
      }
      else unjudged.add(c.key);
    }
    // threads_auto_merge: what a second read calls mergeable is merged by Walnut (one call of the same PASS_CALLS); the rest is told, with why it was left.
    const step = await mergeSamePairs({ task, all, same, judged, sig: sigOf, now, canCall: !homeWritesStopped() && calls < PASS_CALLS });
    if (step.called) calls++;
    callMs += step.ms;
    const repeats = same.filter(({ c }) => !step.merged.has(c.key)).map(({ c, f }): AuditFinding => {
      const h = step.held.get(c.key);
      return h ? { ...f, held: reasonWords(h.code, h.detail, true) } : f;
    });
    const treeOpen = tree ? new Set(tree.flatMap((b) => b.threads.filter((t) => !t.closed && !t.movedTo).map((t) => t.id))) : null;
    const unsettled = standingRepeats(state.told, unjudged, new Set(mine.map((t) => t.id)), new Set(own.map((t) => t.id)), treeOpen);
    for (const key of whole.unjudged) unsettled.add(key);
    const files = new Map<string, { threads: OrgThread[] }>((tree ?? []).map((b) => [b.task.id, { threads: [...b.threads] }])).set(taskId, { threads: [...mine] });
    // Only what stands now is found: a finding naming a card closed, merged or moved is never told (thread-audit-stands.ts).
    const found: AuditFinding[] = [...standing([...repeats, ...whole.findings, ...rules], files).stand];
    // Its notes on their way: one naming a card that no longer stands is taken back, and what of it stands is told again here.
    const reviewed = await reviewNotes(taskId, state, files);
    const prior = reviewed.node;
    // The last riding note: still in its slot (pending), or gone with no message that carried it (lost, a restart).
    const ride = await rideStatus(prior.ride);
    const still = new Set(found.map((f) => f.key));
    const without = (keys: ReadonlySet<string>) => Object.fromEntries(Object.entries(prior.told).filter(([k]) => !(keys.has(k) && still.has(k))));
    // A lost note's findings, and a taken-back note's, still found are told again, whatever way this note goes.
    const again = new Set([...ride.lost, ...reviewed.retell.map((f) => f.key), ...(prior.again ?? [])]);
    let toldBefore = again.size ? without(again) : prior.told;
    // A card's writer told by the owed read while this pass made its calls (card-owed.ts): not told twice.
    const toldMeanwhile = await offcardToldMeanwhile(taskId, pickToTell(found, toldBefore, now), whole.marks);
    const toPick = (): AuditFinding[] => pickToTell(found, toldBefore, now).filter((f) => !toldMeanwhile.has(f.key));
    let toTell = toPick();
    // An unasked decision always goes into the session; a repeat does at most once in WAKE_GAP_MS; any other note rides (thread-audit-tell.ts).
    const mode = toTell.length ? await tellMode(task, toTell, prior, now) : 'ride';
    // A riding note replaces the last one in its slot: what of that one is pending and still found goes in it again.
    if (toTell.length && mode === 'ride' && ride.pending.size) {
      for (const k of ride.pending) again.add(k);
      toldBefore = without(again);
      toTell = toPick();
    }
    const sent = toTell.length ? await tell(task, standing(toTell, files).stand, mode) : { delivery: 'none' as const };
    const delivery = sent.delivery;
    const told = delivery === 'woke' || delivery === 'rode' ? toTell : [];
    const settled = settleTold({ ...prior, told: toldBefore, judged }, found, unsettled, told, now);
    if (delivery === 'woke') {
      settled.node.wokeAt = at;
      if ('qm' in sent && sent.qm && sent.sid) settled.node.sent = withSent(prior.sent, { sid: sent.sid, qm: sent.qm, at, findings: told });
    }
    if (delivery === 'rode' && 'sid' in sent && sent.sid) settled.node.ride = { sid: sent.sid, keys: told.map((f) => f.key), ...(sent.token ? { token: sent.token } : {}), findings: told };
    // The last ride ends once nothing of it waits in its slot and what it lost was told again (or is fixed).
    else if (prior.ride && !ride.pending.size && (told.length || ![...ride.lost].some((k) => still.has(k)))) delete settled.node.ride;
    // What was to be told again is told now, or no longer found.
    delete settled.node.again;
    if (meaning?.proposal) settled.node.proposal = meaning.proposal;
    if (Object.keys(whole.marks).length) settled.node.whole = whole.marks; else delete settled.node.whole;
    // His record: what came of each judged pair (one card, told, or left with why).
    settled.node.judged = settleOutcomes(settled.node.judged, { now, node: taskId, current: new Set(same.map(({ c }) => c.key)), told: settled.node.told, merged: step.merged, held: step.held, files });
    // Told again only because its note was unread or lost: one finding, counted told once.
    const reported = told.filter((f) => !again.has(f.key));
    await updateAudit((cur) => recordPass(cur, taskId, settled.node, { found, reported, fixed: settled.fixed, calls, callMs }, now));
    noteState(taskId, settled.node);
    const result: AuditResult = { taskId, ran: true, found: countKinds(found), told, fixed: settled.fixed, delivery, pairs: candidates.length, merged: step.merged.size, calls, callMs };
    log.task.info('thread audit: pass', { taskId, found: result.found, told: told.length, fixed: settled.fixed, pairs: candidates.length, byMeaning: meaning?.pairs.length ?? 0, judged: read, merged: step.merged.size, calls, callMs, delivery });
    return result;
  } catch (err) {
    log.task.warn('thread audit: pass failed for a node', { taskId, error: err instanceof Error ? err.message : String(err) });
    return idle(taskId, 'failed');
  } finally {
    unlockNode(taskId);
  }
}

function countKinds(list: readonly AuditFinding[]): KindCounts {
  const out = zeroKinds();
  for (const f of list) out[f.kind]++;
  return out;
}

let running = false;
/** When the clock last tried each node, in this process: a node with no open thread, or a pass whose write failed, waits its 6 hours too. */
const triedAt = new Map<string, number>();

/** The nodes due a check now, the longest unchecked first: neither recorded nor tried within AUDIT_EVERY_MS. Pure. */
export function dueNodes(ids: readonly string[], last: Readonly<Record<string, Pick<NodeAudit, 'lastPassAt'>>>, tried: ReadonlyMap<string, number>, now: number): string[] {
  const seen = (id: string) => Math.max(Date.parse(last[id]?.lastPassAt ?? '') || 0, tried.get(id) ?? 0);
  return ids.filter((id) => now - seen(id) >= AUDIT_EVERY_MS).sort((a, b) => seen(a) - seen(b));
}

/** One look of the clock: each node due a check (oldest first, at most NODES_PER_TICK), one at a time. Returns the nodes checked. */
export async function runThreadAuditPass(now = Date.now()): Promise<string[]> {
  const done: string[] = [];
  if (running) return done;
  running = true;
  try {
    const [{ isFollower }, { backgroundAiDisabled }, { isOrgEnabled }] = await Promise.all([
      import('../server-role.js'), import('../cheap-model.js'), import('./org-enabled.js'),
    ]);
    if (isFollower() || backgroundAiDisabled() || !(await threadAuditOn()) || !(await isOrgEnabled())) return done;
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const all = await taskStoreSnapshot();
    // The nodes Walnut's background reads look at (thread-read-nodes.ts): a stopped team's are not checked, as the re-check leaves them alone.
    const { nodesWalnutReads } = await import('./thread-read-nodes.js');
    const last = (await readAudit()).nodes;
    const nodes = nodesWalnutReads(all);
    for (const id of dueNodes(nodes, last, triedAt, now)) {
      if (done.length >= NODES_PER_TICK) break;
      // A leader switch's stop: a pass in flight (up to PASS_CALLS model calls a node, each further one asking first) writes no more audit state or notes (lib/leader-clocks.ts).
      if (homeWritesStopped()) break;
      // Read at every node: turning it off stops the pass where it is.
      await joinOneReply(id);
      readAt.set(id, Date.now());
      const r = await auditNode(id, { now, tasks: all });
      if (r.why === 'off' || r.why === 'org_off') break;
      // Tried: not again for AUDIT_EVERY_MS, even when it had no open thread or its counts were not written.
      if (r.why !== 'busy') triedAt.set(id, now);
      if (r.ran) done.push(id);
    }
  } catch (err) {
    log.task.warn('thread audit: the clock\'s pass failed', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    running = false;
  }
  return done;
}

/** Its cards that say one reply, made one thread (threads-store.ts joinOneReplyCards). Never throws: the read goes on. */
async function joinOneReply(taskId: string): Promise<void> {
  try {
    await (await import('./threads-store.js')).joinOneReplyCards(taskId);
  } catch (err) {
    log.task.warn('thread audit: cards that say one reply were not joined', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Two or more open cards of the node he can see (a result is in, or he must decide; not one put aside now): a pair that may say one thing. Pure. */
export function hasPairForHim(threads: ReadonlyArray<Pick<OrgThread, 'closed' | 'movedTo' | 'snoozed' | 'state' | 'messages'>>, now: number = Date.now()): boolean {
  return threads.filter((t) => !t.closed && !t.movedTo && (t.state === 'answered' || t.state === 'needs') && !snoozedNow(t, now)).length >= 2;
}

/** The nodes waiting for their soon read, when each node was last read (soon or by the clock), and since when a read has waited for him to leave the chat, in this process. */
const soon = new Map<string, ReturnType<typeof setTimeout>>();
const readAt = new Map<string, number>();
const heldSince = new Map<string, number>();

/** When a node whose threads changed at `now` is read: SOON_MS on, and never within SOON_FLOOR_MS of its last read. Pure. */
export function soonWait(lastReadAt: number | undefined, now: number): number {
  return Math.max(SOON_MS, (lastReadAt ?? 0) + SOON_FLOOR_MS - now);
}

/** A read of `taskId` in `wait` ms; false when one already waits (its changes until then are read together). */
function armSoon(taskId: string, wait: number, opts: SoonOptions = {}): boolean {
  if (soon.has(taskId)) return false;
  const timer = setTimeout(() => { soon.delete(taskId); void runThreadAuditSoon(taskId, Date.now(), opts); }, wait);
  timer.unref?.();
  soon.set(taskId, timer);
  return true;
}

/** A read of `taskId` soon; false when one already waits. */
export function auditSoon(taskId: string, now: number = Date.now()): boolean {
  return armSoon(taskId, soonWait(readAt.get(taskId), now));
}

/** A read of `taskId` soon for a card made unchecked (threads_card_check: the model gave no answer in time): no two-card floor. */
export function auditSoonUnchecked(taskId: string, now: number = Date.now()): boolean {
  return armSoon(taskId, soonWait(readAt.get(taskId), now), { buffered: true });
}

/** Is he in this node's chat at `now`, or was he within SOON_QUIET_MS (what he typed there, an attention heartbeat, a phone on its session)? */
async function heIsInChat(taskId: string, now: number): Promise<boolean> {
  const [{ getSessionsForTask }, { userInTaskChat }] = await Promise.all([import('../session-tracker.js'), import('./user-away.js')]);
  return userInTaskChat(taskId, await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]), SOON_QUIET_MS, now);
}

/** `buffered`: the read of new threads that gathered (thread-audit-buffer.ts): it needs no two cards of the node's own he can see, one of a task below may repeat its one. */
export interface SoonOptions { buffered?: boolean; /** Already asked again once after the node was busy. */ requeued?: boolean }

/**
 * The soon read of one node: under the clock's own conditions (leader, switch, org and background AI
 * on, the node keeps Threads, is not complete and its team not stopped), its cards that say one reply
 * are joined, and with two or more cards he can see (or `buffered`) it gets one pass, once he is out
 * of its chat. Null when it was not read. Never throws.
 */
export async function runThreadAuditSoon(taskId: string, now: number = Date.now(), opts: SoonOptions = {}): Promise<AuditResult | null> {
  try {
    const [{ isFollower }, { backgroundAiDisabled }, { isOrgEnabled }] = await Promise.all([
      import('../server-role.js'), import('../cheap-model.js'), import('./org-enabled.js'),
    ]);
    // Background AI off: no model to compare the cards with (a test's judge seam stands in for it).
    if (isFollower() || homeWritesStopped() || (!auditSeamSet() && backgroundAiDisabled()) || !(await threadAuditOn()) || !(await isOrgEnabled())) return null;
    // The store's own rows, read only: each turn's soon read copied the whole board (2026-12-15).
    const all = await (await import('../task-manager.js')).taskStoreSnapshot();
    const task = all.find((t) => t.id === taskId);
    const { keepsThreads } = await import('./keeps-threads.js');
    if (!task || !keepsThreads(task) || task.phase === 'COMPLETE' || task.plugin_only) return null;
    const { teamOf } = await import('../sessions/team-stop.js');
    if (all.some((root) => root.team_stop && teamOf(root, all).some((m) => m.id === taskId))) return null;
    await joinOneReply(taskId);
    if (!opts.buffered && !hasPairForHim((await (await import('./threads-store.js')).readThreads(taskId)).threads, now)) { heldSince.delete(taskId); return null; }
    // He is in this chat: the note would wake the node ahead of his next words. Asked again shortly, for so long.
    const since = heldSince.get(taskId) ?? now;
    if (now - since < SOON_QUIET_MAX_MS && await heIsInChat(taskId, now)) {
      heldSince.set(taskId, since);
      armSoon(taskId, SOON_QUIET_MS, opts);
      return null;
    }
    heldSince.delete(taskId);
    readAt.set(taskId, now);
    const r = await auditNode(taskId, { now, tasks: all });
    // The node was held by a review of its notes on their way (thread-audit-outstanding.ts): read once more shortly, never dropped.
    if (r.why === 'busy' && !opts.requeued) armSoon(taskId, SOON_MS, { ...opts, requeued: true });
    return r;
  } catch (err) {
    log.task.warn('thread audit: the soon read failed for a node', { taskId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** The clock running now, by the handle that started it. */
let clock: { first: ReturnType<typeof setTimeout>; every: ReturnType<typeof setInterval> } | null = null;

function stopClock(): void {
  if (!clock) return;
  clearTimeout(clock.first);
  clearInterval(clock.every);
  clock = null;
  bus.unsubscribe(BUS_NAME);
  for (const t of soon.values()) clearTimeout(t);
  soon.clear();
  clearBuffers();
  clearNotes();
}

/**
 * The clock, on the leader; nothing on an ephemeral server (its threads are a copy) or with
 * WALNUT_THREAD_AUDIT=0. A start replaces a clock left running (review 2026-11-25: one left by a
 * server stopped before its start ran made every later start a no-op), and a handle's stop stops
 * only its own clock.
 */
export function startThreadAudit(opts: { ephemeral?: boolean } = {}): { stop: () => void } {
  if (opts.ephemeral || process.env.WALNUT_THREAD_AUDIT === '0') return { stop: () => {} };
  stopClock();
  const tick = () => { void runThreadAuditPass(); };
  const mine = { first: setTimeout(tick, FIRST_TICK_MS), every: setInterval(tick, TICK_MS) };
  mine.first.unref?.();
  mine.every.unref?.();
  clock = mine;
  // The notes on their way to nodes, reviewed when a thread they name changes (thread-audit-outstanding.ts).
  void loadNotes();
  // A node whose threads changed is read soon, not at its next six hours; new threads gather first.
  bus.subscribe(BUS_NAME, (event) => {
    const d = event.data as { taskId?: string; kind?: string; threadId?: string; opened?: number; messageIds?: string[] } | undefined;
    if (event.name === EventNames.SESSION_MESSAGES_DELIVERED) { rowsDelivered(d?.messageIds); return; }
    // A turn's marks only (lib/threads-change.ts): no card changed, nothing to read again.
    if (marksOnly(d)) return;
    if (d?.taskId) threadsChangedOn(d.taskId);
    if (d?.taskId && d.kind && SOON_KINDS.has(d.kind)) auditSoon(d.taskId);
    if (d?.taskId && typeof d.opened === 'number' && d.opened > 0) void gatherOpened(d.taskId, d.threadId, d.opened);
  }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED, EventNames.SESSION_MESSAGES_DELIVERED] });
  return { stop: () => { if (clock === mine) stopClock(); } };
}

/** Tests: the nodes waiting for their soon read; and forget every wait and read time. */
export function threadAuditSoonWaiting(): string[] {
  return [...soon.keys()];
}
export function resetThreadAuditSoonForTests(): void {
  for (const t of soon.values()) clearTimeout(t);
  soon.clear();
  clearBuffers();
  clearNotes();
  readAt.clear();
  heldSince.clear();
}

/** Tests: whether a clock runs. */
export function threadAuditClockRuns(): boolean {
  return clock !== null;
}
