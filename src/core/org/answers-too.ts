/**
 * Words that stand on the card already answer another message of his too (threads_request_response): a card line of no words whose request names
 * both, request="#2 #3". A line's words answer the message it names alone (request-place.ts requestLines), and his newer one goes on waiting; the
 * agent is told so (unnamed-answer.ts whichText) and says it with that line, never by writing the answer again. The reply then names both (`for`), so
 * it is drawn once, where it stands.
 *
 * Only where one of those named has an answer and another, asked before it, waits: what was said before he asked is no answer to it. Else the line is
 * one whose words the turn said before it (reply-card-earlier.ts). Pure.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { withNumbers } from './request-by-id.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { isAnswerToHim, isPointerThread, isTold, requestKey, splitRequestKey, type ThreadReply } from './thread-requests.js';
import { requestAt } from './thread-requests-said.js';
import { reachedAt } from './thread-reply-standing.js';
import type { OrgThread } from './threads-model.js';
import { waitsOnceBack } from './unnamed-answer.js';

/** The numbers line `c`, one of no words, names where it says so on `t`; else none. */
export function namesToo(t: OrgThread | undefined, c: CardTag): number[] | undefined {
  const nos = t && withNumbers(t, c).continues;
  return nos && nos.length > 1 && withAnswerToo(t, nos) ? nos : undefined;
}

/** `t` with the answer that stands under one of his messages `nos` said to answer those of them that wait and were asked before it; null: none has one, or there is none such. */
export function withAnswerToo(t: OrgThread, nos: readonly number[]): OrgThread | null {
  if (t.closed || isPointerThread(t)) return null;
  const e = new Edit(t), keys = [...new Set(nos.flatMap((n) => requestAt(e, n)?.key ?? []))];
  const stands = (r: ThreadReply): boolean => isAnswerToHim(r) && r.kind !== 'ask' && !r.noAnswer && !isTold(r);
  const said = keys.flatMap((key) => (e.head(key)?.replies() ?? []).filter(stands).map((r) => ({ key, r }))).reduce<{ key: string; r: ThreadReply } | undefined>((a, b) => (a && a.r.at > b.r.at ? a : b), undefined);
  if (!said) return null;
  const node = splitRequestKey(said.key).node, its = (t.messages as readonly Msg[]).filter((m) => m.req !== undefined && !m.reactsTo && (m.reqNode ?? '') === (node ?? '') && keys.includes(requestKey(m.req, m.reqNode)));
  const waits = new Set(waitsOnceBack(t as never, its.map((m) => m.id))), more = its.flatMap((m) => (waits.has(m.id) && said.r.at > reachedAt(m) ? [m.req!] : []));
  if (!more.length) return null;
  const head = e.head(said.key)!, named = [...new Set([...(said.r.for ?? []), ...more])].sort((a, b) => a - b);
  head.set({ replies: head.replies().map((r) => (r.name === said.r.name ? { ...r, for: named } : r)) });
  return e.t;
}
