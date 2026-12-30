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
 * (`directCarriers`). A worker whose lead's task is complete is refused (admitCompleteTarget, unless forced)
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
 * that asker's task closed (`withdrawnFor: 'asker_closed'`, subtask-notices.ts quietCompletedParent):
 * the chain passes those, and the worker's answer to its closed lead goes past it
 * (session-send-core.ts replyOnce).
 */
import type { SessionRequest } from '../session-requests.js';
import { answersLate } from '../session-request-status.js';
import type { ReplyDestination } from './reply-routing.js';

/** The longest chain followed: a task's subtasks sit at most 3 levels deep. */
export const MAX_CHAIN = 4;

export type Who = { title?: string | null; taskId?: string | null };
/** How a task is named in Walnut's lines: "Title" (task id), or what is known of it. */
export const named = (w: Who, fallback: string): string =>
  w.title ? `"${w.title}"${w.taskId ? ` (${w.taskId})` : ''}` : (w.taskId ?? fallback);

/**
 * Whether `r` still waits for an answer that comes up a chain: it has none yet (pending, or
 * settled without one: session-request-status.ts answersLate), and it was not taken back. A
 * withdrawn row was taken back unless its asker's task closed (`withdrawnFor`). Pure.
 */
export function awaitsAnswer(r: SessionRequest | undefined): r is SessionRequest {
  if (!r) return false;
  if (r.status === 'withdrawn') return r.withdrawnFor === 'asker_closed';
  return r.status === 'pending' || answersLate(r.status);
}

/**
 * The requests an answer to `answered` also answers, nearest first, outermost last; empty when
 * it answers only itself. Pure.
 */
export function answerChain(answered: SessionRequest, rows: readonly SessionRequest[]): SessionRequest[] {
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  const out: SessionRequest[] = [];
  let cur = answered;
  for (let i = 0; i < MAX_CHAIN; i++) {
    const carried = (cur.carries ?? []).map((id) => byId.get(id)).filter(awaitsAnswer);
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

/** Where an answer to `answered` goes past its own asker, or null to deliver as before. Never throws. */
export async function onwardAnswer(answered: SessionRequest, replierSessionId: string): Promise<OnwardAnswer | null> {
  try {
    if (!awaitsAnswer(answered) || !answered.carries?.length) return null;
    const { listAllSessionRequests } = await import('../session-requests.js');
    const chain = answerChain(answered, await listAllSessionRequests());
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
 *
 * `answered`: the requests that one call has answered so far (performReplies answers the askers
 * themselves first). Two calls are two answers, whatever their words: neither copy says who decides.
 * `passed`: the asks in between, nearest first. `nearer` is the request of the nearest of their
 * askers that got this answer itself, `nearerAsks` the asks in `passed` that asker made (by task,
 * whichever session made them): it decides on each.
 */
export async function nearerAsker(passed: readonly SessionRequest[], answered: readonly string[]): Promise<{ nearer?: SessionRequest; nearerAsks?: string[] }> {
  if (!passed.length || !answered.length) return {};
  const { listAllSessionRequests } = await import('../session-requests.js');
  const direct = (await listAllSessionRequests()).filter((r) => answered.includes(r.id) && !r.forwardedTo);
  if (!direct.length) return {};
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const tasks = new Map<string, string>();
  for (const sid of new Set([...passed, ...direct].map((r) => r.fromSessionId))) tasks.set(sid, (await getSessionByClaudeId(sid).catch(() => undefined))?.taskId ?? sid);
  const askerOf = (r: SessionRequest): string => tasks.get(r.fromSessionId)!;
  for (const ask of passed) {
    const nearer = direct.find((r) => r.id !== ask.id && askerOf(r) === askerOf(ask));
    if (nearer) return { nearer, nearerAsks: passed.filter((r) => askerOf(r) === askerOf(nearer)).map((r) => r.id) };
  }
  return {};
}

/** In the farther asker's copy: the nearer asker has this answer too and handles it. */
export function handledByNearerLine(nearer: Who): string {
  const who = named(nearer, 'the task you asked');
  return `${who} asked this task too and got this same answer: ${who} decides what follows and tells the user. `
    + 'You need not decide anything here or tell the user.';
}

/** To the nearer asker, in place of wentPastLine: it read the answer itself, so it is the one who decides. */
export function youDecideLine(opts: { replier: Who; yours: string; final: string; finalAsker: Who }): string {
  const to = named(opts.finalAsker, 'the original asker');
  return `${named(opts.replier, 'The task you asked')} answered your ${opts.yours} (it carried ${opts.final}) with this same answer: `
    + `${to} got it as the answer to ${opts.final} and is told you handle it. You decide what follows and tell the user; ${to} does not.`;
}
