/**
 * Words that stand on the card already answer another message of his too (threads_request_response): a card line of no words whose request names
 * both, request="#2 #3". A line's words answer the message it names alone (request-place.ts requestLines), and his newer one goes on waiting; the
 * agent is told so (unnamed-answer.ts whichText) and says it with that line, never by writing the answer again. The reply then names both (`for`), so
 * it is drawn once, where it stands.
 *
 * Only a line that says nothing else of them does it: one with a title, an emoji or owed="yes" is about where the matter stands, and one with a single
 * number, or none, marks and moves nothing. Its state says only what it says: work goes on, or is done. And only where one of those named has words of
 * the agent that stand as its answer and another, asked before they were said, waits: what was said before he asked is no answer to it. Else the line is
 * one whose words the turn said before it (reply-card-earlier.ts). Pure but for the time.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { replyPartText } from './reply-part.js';
import { withNumbers } from './request-by-id.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { isPointerThread, isTold, requestKey, splitRequestKey, type ThreadReply } from './thread-requests.js';
import { requestAt } from './thread-requests-said.js';
import { reachedAt } from './thread-reply-standing.js';
import type { OrgThread } from './threads-model.js';
import { namedAlone, waitsOnceBack, type WaitingRequest } from './unnamed-answer.js';

/** The numbers line `c`, one of no words, title or emoji that owes nothing, names where it says so on `t`; else none. */
export function namesToo(t: OrgThread | undefined, c: CardTag): number[] | undefined {
  if (!t || c.merge || c.state === 'needs' || replyPartText(c.part) || c.emoji || c.owed || c.requestTitle !== undefined) return undefined;
  const nos = withNumbers(t, c).continues;
  return nos && nos.length > 1 && withAnswerToo(t, nos) ? nos : undefined;
}

/** Of the messages line `c`, one of no words that ends its Request, names with others, those that still wait: no answer that stands there was said after them. */
export function namedStillWaits(t: OrgThread, c: CardTag): WaitingRequest[] {
  const nos = (c.state === 'done' || c.state === 'answered') && !replyPartText(c.part) ? withNumbers(t, c).continues ?? [] : [], keys = nos.length > 1 ? new Set(nos.flatMap((n) => requestAt(new Edit(t), n)?.key ?? [])) : new Set<string>();
  const its = (t.messages as readonly Msg[]).filter((m) => m.req !== undefined && keys.has(requestKey(m.req, m.reqNode))), waits = new Set(waitsOnceBack(t as never, its.map((m) => m.id)));
  return [...new Map(its.filter((m) => waits.has(m.id)).map((m) => [requestKey(m.req!, m.reqNode), { req: m.req!, id: m.id }])).values()];
}

/** `t` with the answer that stands under one of his messages `nos` said to answer those of them that wait and were asked before it; null: none has one, or there is none such. `at`: when it is said so. */
export function withAnswerToo(t: OrgThread, nos: readonly number[], at = new Date().toISOString()): OrgThread | null {
  if (t.closed || isPointerThread(t)) return null;
  const e = new Edit(t), keys = [...new Set(nos.flatMap((n) => requestAt(e, n)?.key ?? []))];
  const stands = (r: ThreadReply): boolean => r.kind !== 'ask' && !r.noAnswer && !isTold(r);
  const said = keys.flatMap((key) => (e.head(key)?.replies() ?? []).filter(stands).map((r) => ({ key, r }))).reduce<{ key: string; r: ThreadReply } | undefined>((a, b) => (a && a.r.at > b.r.at ? a : b), undefined);
  if (!said) return null;
  const node = splitRequestKey(said.key).node, its = (t.messages as readonly Msg[]).filter((m) => m.req !== undefined && !m.reactsTo && (m.reqNode ?? '') === (node ?? '') && keys.includes(requestKey(m.req, m.reqNode)));
  const waits = new Set(waitsOnceBack(t as never, its.map((m) => m.id))), more = its.flatMap((m) => (waits.has(m.id) && said.r.at > reachedAt(m) ? [m.req!] : []));
  if (!more.length) return null;
  const head = e.head(said.key)!, named = [...new Set([...(said.r.for ?? []), ...more])].sort((a, b) => a - b);
  head.set({ replies: head.replies().map((r) => (r.name === said.r.name ? { ...r, for: named } : r)) });
  namedAlone(e, t as never, [{ keys: [said.key, ...named.map((n) => requestKey(n, node))], byLine: true }], at);
  return e.t;
}
