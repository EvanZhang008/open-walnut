/**
 * An answer under a message of his that the requests layer says the node has replaced (experiment
 * threads_requests; thread-requests.ts ThreadReply `replaces`): every reply holding its words is
 * named by a later reply's `replaces` in the same request, so the node's current word on it is that
 * later reply. The card that draws his messages and their answers (thread-view.ts exchangesOf, with
 * threads_reply_is_card in force) reads it as history, as it reads holding words a later result
 * replaced (thread-answer-facts.ts holdReplaced): the request view folds it under the newer reply's
 * Earlier, and the card never draws it beside that reply.
 *
 * QA 2026-12-10 (a real session with threads_reply_said on): after a line with replaces="#2" the
 * store kept A1 under A2, but the card drew A1's answer box beside the corrected one, before and after
 * a reload. A run with replaces="#1" drew one only because he had read A1 before the correction.
 *
 * Read from the raw records (the replies on his messages and on the first post), so this file imports
 * nothing of the requests layer (thread-requests.ts imports thread-view.ts). A reply holds an
 * answer's words as the layer files them (thread-requests-replies.ts: the same words, or a longer
 * reply holding them whole). Pure.
 */

/** Shorter words are held only when they are the same words, never inside another reply. */
const HOLDS_MIN = 40;

interface RawReply { name: string; text: string; kind?: string; replaces?: string }

const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

function rawReplies(x: object | undefined): RawReply[] {
  const v = (x as { replies?: unknown } | undefined)?.replies;
  if (!Array.isArray(v)) return [];
  return v.filter((r): r is RawReply => !!r && typeof r === 'object' && typeof (r as RawReply).name === 'string' && typeof (r as RawReply).text === 'string');
}

/** Reply `r` holds words `w` (already normalized): the same words, or a longer reply holding them whole. */
function holdsWords(r: RawReply, w: string): boolean {
  const x = norm(r.text);
  return x === w || (w.length >= HOLDS_MIN && x.includes(w));
}

/**
 * Every reply holding the words of `answer` (at least one) is replaced in its request: the node
 * corrected that answer (a decision is never one of them). False on a thread no reply names. Pure.
 */
export function answerReplacedInRequests(t: { messages?: readonly object[]; opener?: object }, answer: { text: string } | undefined): boolean {
  const w = answer?.text ? norm(answer.text) : '';
  if (!w) return false;
  let held = 0;
  for (const holder of [t.opener, ...(t.messages ?? [])]) {
    const rs = rawReplies(holder);
    if (!rs.some((r) => r.replaces)) {
      // A request with no correction: any reply here holding the words keeps them current.
      if (rs.some((r) => r.kind !== 'ask' && holdsWords(r, w))) return false;
      continue;
    }
    for (const r of rs) {
      if (r.kind === 'ask' || !holdsWords(r, w)) continue;
      if (!rs.some((x) => x !== r && x.replaces === r.name)) return false;
      held++;
    }
  }
  return held > 0;
}
