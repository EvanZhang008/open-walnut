/**
 * His messages that ask one question again (experiment threads_request_response). The agent says so on
 * its card line, same="#57"; Walnut never guesses it from his words. Stored as one pointer on his
 * message, `sameAs`: the message it is the same question as (request-words-write.ts writes it). His
 * numbers stay and every answer stays under the message it answers, so taking the pointer off gives
 * back exactly what was there.
 *
 * headsOf is the ONE reading of those pointers: which requests are one question, and which message heads
 * it. Only the card that draws a Request with its Responses asks it: a status, a count and his
 * Acknowledge go by each stored request, so none of them changes with a grouping. The union is between
 * requests: his messages that share a number are one request already, so a pointer on any of them speaks
 * for all of them. A pointer to a message that is not on this thread (moved, split off, never here), to
 * his own request, to a message that opened no request, or round in a circle joins nothing: that request
 * is its own head, and the stored field stays. Pure, browser-safe.
 */

/** What this reads of his message. */
export interface AskedMessage { id: string; req?: number; reqNode?: string; reactsTo?: unknown; sameAs?: string }

const NO_HEADS: ReadonlyMap<string, string> = new Map();

/** Each message of a question he asked in several requests, by id: the id of the first message of the request that heads it. Pure. */
export function headsOf(messages: readonly AskedMessage[]): ReadonlyMap<string, string> {
  if (!messages.some((m) => m.sameAs !== undefined)) return NO_HEADS;
  const requestOf = (m: AskedMessage) => `${m.reqNode ?? ''}#${m.req}`;
  const asks = messages.filter((m) => m.req !== undefined && !m.reactsTo);
  const byId = new Map(asks.map((m) => [m.id, m]));
  const first = new Map<string, string>();
  const to = new Map<string, string>();
  for (const m of asks) {
    const own = requestOf(m);
    if (!first.has(own)) first.set(own, m.id);
    const target = typeof m.sameAs === 'string' ? byId.get(m.sameAs) : undefined;
    if (target && requestOf(target) !== own) to.set(own, requestOf(target));
  }
  const headOf = (own: string): string => {
    const seen = new Set([own]);
    let at = own;
    for (let next = to.get(at); next !== undefined; next = to.get(at)) {
      if (seen.has(next)) return own;
      seen.add(next);
      at = next;
    }
    return at;
  };
  const headed = new Map([...first.keys()].map((own) => [own, headOf(own)]));
  const joined = new Set([...headed].filter(([own, head]) => own !== head).map(([, head]) => head));
  const out = new Map<string, string>();
  for (const m of asks) {
    const head = headed.get(requestOf(m))!;
    if (joined.has(head)) out.set(m.id, first.get(head)!);
  }
  return out;
}

/** Where he typed a message: the box and the replies of it he named. */
interface TypedIn { re?: string; reReplies?: readonly string[] }
/** What a message says of the decision its words answered (ThreadMessage.took), and the questions put to him under it. */
interface WithAsks extends AskedMessage, TypedIn { took?: { askId?: string }; replies?: ReadonlyArray<{ kind?: string; at?: string; askId?: string }> }
/**
 * His message the decision `askId` was asked under, the newest asking of it (no id kept: the newest question with none):
 * the Request the decision stands in. None for one no message of his holds. Pure.
 */
export function askedUnder(messages: readonly WithAsks[], askId: string | undefined): string | undefined {
  let found: { id: string; at: string } | undefined;
  for (const m of messages) if (!m.reactsTo) for (const r of m.replies ?? []) if (r.kind === 'ask' && r.askId === askId && (r.at ?? '') >= (found?.at ?? '')) found = { id: m.id, at: r.at ?? '' };
  return found?.id;
}
/**
 * Where his message `m` was typed: the box it names, else the decision its words answered, in the Request that asked it
 * (2026-12-26: his answer in his own words, and what he typed on under it, were each a "Message" of no Request after a
 * reload). The number it gets, the question it is read under and the page's guess of both ask here. Pure.
 */
export function typedAt<M extends WithAsks>(messages: readonly WithAsks[], m: M): M {
  const re = m.re || !m.took ? undefined : askedUnder(messages, m.took.askId);
  return re && re !== m.id ? { ...m, re } : m;
}
/**
 * His message `m` may join the request of `prev` right before it: a line typed in no box, which goes by time, or one
 * typed in `prev`'s own box, or in the same box as `prev` (same `re` and the same reply names). Words typed in another
 * box belong to the question of that box, whatever stands before them (2026-12-26: his Reply in Request 1 went under
 * Request 2, asked later and not answered yet). Pure.
 */
export function joinsAfter(prev: TypedIn & { id: string }, m: TypedIn): boolean {
  if (!m.re) return !m.reReplies?.length;
  const a = prev.reReplies ?? [], b = m.reReplies ?? [];
  return (prev.id === m.re && !b.length) || (prev.re === m.re && a.length === b.length && b.every((n) => a.includes(n)));
}

/** What the page knows of the messages on a thread when he sends another. */
type OnThread = WithAsks & { answer?: unknown };
/**
 * The request his words `m`, typed in a box, will be in once filed (thread-requests-write.ts numberRequests), for the page
 * that draws them before the server has them: the one before them, while nothing answered it, else one of their own, whose
 * number is a guess that only this thread's others do not have. Unnumbered they were drawn as a Request in the Request
 * (2026-12-25: a second name and a second "No reply yet", 59 px that went away once they were filed). Pure.
 */
export function requestToBe(messages: readonly OnThread[], m: TypedIn): { req: number; reqNode?: string; joins?: true } {
  const prev = messages[messages.length - 1];
  const waits = (r: OnThread) => !messages.some((x) => x.req === r.req && x.reqNode === r.reqNode && (!!x.answer || !!x.replies?.length));
  if (prev?.req !== undefined && !prev.reactsTo && joinsAfter(typedAt(messages, prev), m) && waits(prev)) return { joins: true, req: prev.req, ...(prev.reqNode ? { reqNode: prev.reqNode } : {}) };
  return { req: Math.max(0, ...messages.map((x) => x.req ?? 0)) + 1 };
}
