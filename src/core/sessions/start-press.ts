/**
 * One press that starts a session, sent more than once: the phone's New Session (POST /api/v1/sessions)
 * and a task's start (POST /api/v1/tasks/:id/start) name the press in `x-walnut-op-id`, and the app
 * sends the same id again when the answer was lost and the person presses once more.
 *
 * A start that reaches this server by HTTP is kept to one by the op-id middleware. What is here:
 *   - what a press asked for (`pressAsked`), kept beside its answer, so the same id with other words,
 *     another folder or another host is refused and never answered with the first start;
 *   - a launch the cloud companion relays over its bridge, which passes no middleware here
 *     (`relayedOncePerPress`): the same ledger, the same key and the same answers as the direct one, so
 *     a relay whose answer was lost starts nothing twice, also when the phone asks this server next.
 */
import { WALNUT_HOME } from '../../constants.js';
import { CUT_BY_STOP_WORDS, LOCAL_HOST, lookupApplied, recordApplied, reserveOp, type LedgerOutcome } from '../offline-merge/ledger.js';
import { fingerprint } from '../task-create-key.js';

export const LAUNCH_ROUTE = 'POST /api/v1/sessions';
const START_ROUTE_RE = /^POST \/api\/v1\/(?:sessions|tasks\/[^/]+\/start)\/?$/i;
const OP_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ASKED_RE = /^[0-9a-f]{64}$/;

/** What a start's request asked for, whatever order its fields came in; undefined for any other write. */
export function pressAsked(route: string, body: unknown): string | undefined {
  return START_ROUTE_RE.test(route) ? fingerprint(body ?? {}) : undefined;
}

/** Whether `first`, answered under the same id, was another start. One that kept no ask (an older row, a drain's) is not told apart. */
export function isOtherPress(first: LedgerOutcome, asked: string | undefined): boolean {
  return asked !== undefined && first.asked !== undefined && first.asked !== asked;
}

export const OTHER_PRESS_CODE = 'op_id_reused';
export function otherPressWords(id: string): string {
  return `x-walnut-op-id ${id} was already used for a start that asked for something else. Nothing was started; send a new id for this one.`;
}

/** A relayed launch's answer, as the bridge carries it (mobile-launch.ts handleLaunchRelayRequest). */
export type RelayReply =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; error: string; errorKind: string; details?: Record<string, unknown> };

/** The press as the companion names it in the relay's params; an older one names none. */
function pressOf(raw: unknown): { id: string; asked: string } | null {
  const { id, asked } = (raw ?? {}) as { id?: unknown; asked?: unknown };
  return typeof id === 'string' && OP_ID_RE.test(id) && typeof asked === 'string' && ASKED_RE.test(asked) ? { id, asked } : null;
}

/** Runs a relayed launch once for its press; the same press again is answered with the first one's answer. */
export async function relayedOncePerPress(raw: unknown, run: () => Promise<RelayReply>): Promise<RelayReply> {
  const press = pressOf(raw);
  if (!press) return run();
  const route = LAUNCH_ROUTE;
  const key = { hostKey: LOCAL_HOST, home: WALNUT_HOME, opId: press.id, rev: 1 };
  for (;;) {
    const seen = lookupApplied(key);
    if (seen) return answerOf(seen, press);
    const held = reserveOp(key, { route });
    if (!held.owner) {
      const first = await held.wait;
      // Null: the first one started nothing, and this one may.
      if (first) return answerOf(first, press);
      continue;
    }
    let kept: LedgerOutcome | null = null;
    try {
      const reply = await run();
      if (reply.ok) {
        kept = {
          outcome: 'applied', status: 201, body: JSON.stringify(reply.result), contentType: 'application/json; charset=utf-8',
          source: 'http', route, asked: press.asked,
        };
        recordApplied(key, kept);
      }
      return reply;
    } finally {
      held.finish(kept);
    }
  }
}

function answerOf(first: LedgerOutcome, press: { id: string; asked: string }): RelayReply {
  if ((first.route && first.route !== LAUNCH_ROUTE) || isOtherPress(first, press.asked)) {
    return { ok: false, error: otherPressWords(press.id), errorKind: OTHER_PRESS_CODE };
  }
  if (first.outcome === 'cut') return { ok: false, error: CUT_BY_STOP_WORDS, errorKind: 'op_cut_by_restart' };
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(first.body ?? '{}') as Record<string, unknown>; } catch { /* said as a refusal below */ }
  if (first.outcome === 'applied' && typeof body.taskId === 'string') return { ok: true, result: body };
  const { code, message } = (body.error ?? {}) as { code?: unknown; message?: unknown };
  return {
    ok: false,
    error: typeof message === 'string' ? message : 'This start was already answered, and its answer was not kept. Look for its task before you start it again.',
    errorKind: typeof code === 'string' ? code : 'conflict',
  };
}
