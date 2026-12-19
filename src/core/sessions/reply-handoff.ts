/**
 * A reply to a request that carries another one goes to the asker of that other one.
 *
 * Main asks a lead (rq-A); the lead hands the work to a worker with `hands_on: rq-A`, so its own
 * ask (rq-B) carries rq-A (session-requests.ts linkHandoffs). The worker answers rq-B, and that
 * answer used to reach the lead only: the lead then relayed it to Main by hand, rebuilt it from a
 * file when the reply had scrolled out of its context, or forgot (2026-10-30 org review: five
 * relays in one evening). Now the answer goes straight to Main as the answer to rq-A, both
 * requests settle, and the lead hears one line saying where it went.
 *
 * It goes past the lead only when that is plainly what the lead meant: the request it answers
 * carries exactly one request with no answer yet (awaitsAnswer), and that request has no other carrier
 * (two workers each doing half of it, one answered already or not, means the lead combines).
 * A task answering the carried request itself settles the ask that handed it on the same way
 * (`directCarriers`). A worker whose lead's task is complete is refused (refuseSendToCompleteParent)
 * unless its answer goes up past that lead to an asker still there. The same
 * holds up a chain (Main to a lead to a worker to a helper), at most MAX_CHAIN steps. When the
 * outermost asker is gone, or its task is complete, the answer goes to the outermost asker that
 * still reads (the lead, when none past it does).
 *
 * A request settled WITHOUT an answer still waits for one (session-request-status.ts: a turn
 * end's or a close's notice, overdue), so the chain passes it and the answer settles it late.
 * 2026-12-18: a lead closed its task while its worker held four requests of two askers
 * handed on; the close's notice settled each, the worker's answer four hours
 * later stopped at the lead, and the explanation the first asker was promised was lost. A withdrawn
 * request was taken back while its asker carries on (a team stop), but its asker is nobody when
 * that asker's task closed (subtask-notices.ts quietCompletedParent): the chain passes those, and
 * the worker's answer to its closed lead goes past it (session-send-core.ts replyOnce).
 */
import type { SessionRequest } from '../session-requests.js';
import { REPLY_TO_STATUS } from '../session-request-status.js';
import type { ReplyDestination } from './reply-routing.js';

/** The longest chain followed: a task's subtasks sit at most 3 levels deep. */
export const MAX_CHAIN = 4;

export type Who = { title?: string | null; taskId?: string | null };
/** How a task is named in Walnut's lines: "Title" (task id), or what is known of it. */
export const named = (w: Who, fallback: string): string =>
  w.title ? `"${w.title}"${w.taskId ? ` (${w.taskId})` : ''}` : (w.taskId ?? fallback);

const NONE: ReadonlySet<string> = new Set();

/**
 * Whether `r` still waits for an answer an answer up a chain gives it: it has none yet (by the one
 * status table, so a new status must say it), and it was not taken back. `closed`: the asker
 * sessions whose task is complete, whose withdrawn requests nobody took back. Pure.
 */
export function awaitsAnswer(r: SessionRequest | undefined, closed: ReadonlySet<string> = NONE): r is SessionRequest {
  if (!r) return false;
  const to = (REPLY_TO_STATUS as Record<string, string>)[r.status];
  if (to === undefined || to === 'answered') return false;
  return r.status !== 'withdrawn' || closed.has(r.fromSessionId);
}

/**
 * The requests an answer to `answered` also answers, nearest first, outermost last; empty when
 * it answers only itself. `closed` as awaitsAnswer's. Pure.
 */
export function answerChain(answered: SessionRequest, rows: readonly SessionRequest[], closed: ReadonlySet<string> = NONE): SessionRequest[] {
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  const out: SessionRequest[] = [];
  let cur = answered;
  for (let i = 0; i < MAX_CHAIN; i++) {
    const carried = (cur.carries ?? []).map((id) => byId.get(id)).filter((r) => awaitsAnswer(r, closed));
    if (carried.length !== 1) break;
    const up = carried[0]!;
    if (out.some((r) => r.id === up.id) || up.id === answered.id) break;
    // Another ask carries it too, open or answered: each answer is a part, and the asker in between combines them.
    if ((up.carriedBy ?? []).some((c) => c.id !== cur.id && !!byId.get(c.id) && byId.get(c.id)!.status !== 'withdrawn')) break;
    out.push(up);
    cur = up;
  }
  return out;
}

export interface OnwardAnswer {
  /** The requests this answer also settles, outermost last. */
  chain: SessionRequest[];
  /** The outermost one: its asker gets the answer. */
  final: SessionRequest;
  /** Where that asker reads it now (reply-routing.ts). */
  destination: ReplyDestination;
}

/**
 * The askers, among the withdrawn requests up `answered`'s chain (itself included), whose task is
 * complete: nobody took those back, the asker closed (awaitsAnswer).
 */
async function closedAskersUp(answered: SessionRequest, rows: readonly SessionRequest[]): Promise<Set<string>> {
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  const withdrawn = new Map<string, SessionRequest>();
  let level: SessionRequest[] = [answered];
  for (let i = 0; i <= MAX_CHAIN && level.length; i++) {
    for (const r of level) if (r.status === 'withdrawn') withdrawn.set(r.id, r);
    level = level.flatMap((r) => (r.carries ?? []).map((id) => byId.get(id)).filter((x): x is SessionRequest => !!x && !withdrawn.has(x.id) && x.id !== answered.id));
  }
  const closed = new Set<string>();
  if (!withdrawn.size) return closed;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const taskOf = new Map<string, string>();
  for (const sid of new Set([...withdrawn.values()].map((r) => r.fromSessionId))) {
    const taskId = (await getSessionByClaudeId(sid).catch(() => undefined))?.taskId;
    if (taskId) taskOf.set(sid, taskId);
  }
  const { listTasksByIds } = await import('../task-manager.js');
  const tasks = await listTasksByIds([...new Set(taskOf.values())]).catch(() => []);
  const done = new Set(tasks.filter((t) => t.phase === 'COMPLETE').map((t) => t.id));
  for (const [sid, taskId] of taskOf) if (done.has(taskId)) closed.add(sid);
  return closed;
}

/** Where an answer to `answered` goes past its own asker, or null to deliver as before. Never throws. */
export async function onwardAnswer(answered: SessionRequest, replierSessionId: string): Promise<OnwardAnswer | null> {
  try {
    if (!answered.carries?.length) return null;
    const { listAllSessionRequests } = await import('../session-requests.js');
    const rows = await listAllSessionRequests();
    const closed = await closedAskersUp(answered, rows);
    if (!awaitsAnswer(answered, closed)) return null;
    const chain = answerChain(answered, rows, closed);
    const { resolveReplyDestination } = await import('./reply-routing.js');
    const { listTasksByIds } = await import('../task-manager.js');
    // The outermost asker that still reads it: one gone or closed passes the answer to the next one in.
    for (let i = chain.length - 1; i >= 0; i--) {
      const final = chain[i]!;
      const dest = await resolveReplyDestination(final.fromSessionId, { exclude: [replierSessionId] });
      if (!dest) continue;
      if (dest.session.taskId) {
        const [task] = await listTasksByIds([dest.session.taskId]);
        if (!task || task.phase === 'COMPLETE') continue;
      }
      return { chain: chain.slice(0, i + 1), final, destination: dest };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The open asks of `callerTaskId` that carry `answered`, when that task answers it directly
 * (session-send-core.ts isTarget lets it): each one is settled by that answer. Pure.
 */
export function directCarriers(answered: SessionRequest, callerTaskId: string | undefined, rows: readonly SessionRequest[]): SessionRequest[] {
  if (!callerTaskId) return [];
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  return (answered.carriedBy ?? [])
    .filter((c) => c.taskId === callerTaskId)
    .map((c) => byId.get(c.id))
    .filter((r): r is SessionRequest => awaitsAnswer(r) && r.toTaskId === callerTaskId);
}

/** The one line an asker the answer went past reads. */
export function wentPastLine(opts: {
  replier: { title?: string | null; taskId?: string | null };
  /** The asker's own request, the one that carried `final`. */
  yours: string;
  final: SessionRequest;
  finalAsker: { title?: string | null; taskId?: string | null };
}): string {
  const who = named(opts.replier, 'The task you asked');
  const to = opts.finalAsker.title ? `"${opts.finalAsker.title}"` : 'the original asker';
  const read = opts.replier.taskId ? `; task_history ${opts.replier.taskId} shows it` : '';
  return `${who} answered your ${opts.yours}, which carried ${opts.final.id}: Walnut gave the answer straight to ${to} as the answer to ${opts.final.id}, and both are settled. Nothing to relay${read}.`;
}

/**
 * Two askers of one chain read the same full answer (2026-12-08, the org reflection): Main asked
 * the Walnut lead (rq-A), the lead handed it on (rq-B carries rq-A) and asked the worker one more
 * thing itself (rq-C). The worker answered rq-B and rq-C in one task_send, so the answer went to
 * Main as the answer to rq-A and to the lead as the answer to rq-C; within a minute both told the
 * user they had decided the same thing. Then the asker nearest the worker (the lead) decides what
 * follows and tells the user; the farther one (Main) reads the answer marked as handled.
 * The rows below are the answers' fingerprints (session-requests.ts answerDigest), so the same
 * holds when the worker sends the two in separate calls, in either order.
 */
const answeredBy = (r: SessionRequest, by: { sessionId: string; taskId?: string }): boolean =>
  r.toSessionId === by.sessionId || (!!by.taskId && r.toTaskId === by.taskId);
const recent = (r: SessionRequest, now: number, windowMs: number): boolean =>
  !!r.answeredAt && now - Date.parse(r.answeredAt) <= windowMs;

interface MarkInput {
  digest: string;
  by: { sessionId: string; taskId?: string };
  now: number;
  windowMs: number;
  /** Who asked, by task (a lead that moved to a new session is the same asker); its session id when it has none. */
  askerOf: (sessionId: string) => string;
  /** The requests one task_send answers together (performReplies): related whenever they were asked. */
  together?: readonly string[];
}

/**
 * A direct answer with these words from this replier to the asker of one of `passed` (the
 * chain's asks in between, nearest first), asked since that ask handed the work on: the nearest
 * that read it is the one who decides. Pure.
 */
export function sameAnswerNearer(rows: readonly SessionRequest[], passed: readonly SessionRequest[], opts: MarkInput): SessionRequest | undefined {
  const direct = rows.filter((r) => !r.forwardedTo && !r.sameAnswerAs && r.answerDigest === opts.digest
    && answeredBy(r, opts.by) && recent(r, opts.now, opts.windowMs));
  for (const ask of passed) {
    const hit = direct.find((r) => r.id !== ask.id && opts.askerOf(r.fromSessionId) === opts.askerOf(ask.fromSessionId)
      && (!!opts.together?.includes(r.id) || Date.parse(r.createdAt) >= Date.parse(ask.createdAt)));
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Another request of `request`'s asker, handed on to this replier, whose answer with these
 * words already went past it to the chain's outer asker (`deliveredTo`, as the answer to
 * `forwardedTo`). Pure.
 */
export function sameAnswerFarther(rows: readonly SessionRequest[], request: SessionRequest, opts: MarkInput): SessionRequest | undefined {
  const asker = opts.askerOf(request.fromSessionId);
  return rows.find((r) => r.id !== request.id && !!r.forwardedTo && !!r.deliveredTo
    && Date.parse(request.createdAt) >= Date.parse(r.createdAt)
    && r.answerDigest === opts.digest && opts.askerOf(r.fromSessionId) === asker && opts.askerOf(r.deliveredTo) !== asker
    && answeredBy(r, opts.by) && recent(r, opts.now, opts.windowMs));
}

/**
 * What an answer about to go out means for a chain it is part of (performReply): going past the
 * asks in between (`passed`: up the chain, or past the asks that handed a request on to the task
 * answering it directly), the nearest of their askers that read these words itself (`nearer`);
 * going to an asker with none, its handed-on request these words already went past (`farther`).
 */
export async function chainAnswerMarks(request: SessionRequest, passed: readonly SessionRequest[], opts: Omit<MarkInput, 'askerOf'>): Promise<{
  nearer?: SessionRequest; farther?: SessionRequest;
  /** The asks in `passed` the nearer asker made (by task, whichever session made them): it decides on each. */
  nearerAsks?: string[];
}> {
  const { listAllSessionRequests } = await import('../session-requests.js');
  const rows = (await listAllSessionRequests()).filter((r) => r.answerDigest === opts.digest);
  if (!rows.length) return {};
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const tasks = new Map<string, string>();
  for (const sid of new Set([request.fromSessionId, ...passed.map((r) => r.fromSessionId), ...rows.flatMap((r) => [r.fromSessionId, r.deliveredTo ?? ''])])) {
    if (sid) tasks.set(sid, (await getSessionByClaudeId(sid).catch(() => undefined))?.taskId ?? sid);
  }
  const input: MarkInput = { ...opts, askerOf: (sid) => tasks.get(sid) ?? sid };
  if (!passed.length) return { farther: sameAnswerFarther(rows, request, input) };
  const nearer = sameAnswerNearer(rows, passed, input);
  if (!nearer) return {};
  const who = input.askerOf(nearer.fromSessionId);
  return { nearer, nearerAsks: passed.filter((r) => input.askerOf(r.fromSessionId) === who).map((r) => r.id) };
}

/** In the farther asker's copy: the nearer asker has this answer too and handles it. */
export function handledByNearerLine(nearer: Who): string {
  const who = named(nearer, 'the task you asked');
  return `${who} asked this task too and got this same answer: ${who} decides what follows and tells the user. `
    + 'You need not decide anything here or tell the user.';
}

/** To the farther asker, after the fact: the nearer asker got the same answer later and handles it. */
export function nearerGotItTooLine(opts: { nearer: Who; replier: Who; final: string }): string {
  const who = named(opts.nearer, 'The task you asked');
  return `${who} got the same answer from ${named(opts.replier, 'the task it handed your request to')} as your answer to ${opts.final}: `
    + `${who} decides what follows and tells the user. You need not decide anything here or tell the user.`;
}

/** To the nearer asker, in place of wentPastLine: it read the answer itself, so it is the one who decides. */
export function youDecideLine(opts: { replier: Who; yours: string; final: string; finalAsker: Who }): string {
  const to = named(opts.finalAsker, 'the original asker');
  return `${named(opts.replier, 'The task you asked')} answered your ${opts.yours} (it carried ${opts.final}) with this same answer: `
    + `${to} got it as the answer to ${opts.final} and is told you handle it. You decide what follows and tell the user; ${to} does not.`;
}
