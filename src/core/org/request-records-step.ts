/**
 * Step `in_request`: a card stored before its Requests were records gets them, and each message the id of the one it is in (request-records.ts).
 * The Requests are those the card draws today, so nothing he sees changes, and nothing else of the card does. Where two merged cards are drawn
 * as one Request and two sides or more had a titled Request of their own, each titled side gets one, and the card is named (`beside`). Messages in no Request of the
 * card stay without one and are named (`none`), as is a card whose Requests, read back from what would be stored, are not the ones drawn
 * (`apart`): it stays as it is. Asked again, it puts right a card an older release wrote on since, or a way
 * back left half done. A start never makes it again once its note says made (thread-shapes.ts): after a way back by hand
 * it is made again by hand, and until then each card written gets its records with that write (withRecords). Pure.
 */
import { drawnRequests } from './request-groups.js';
import { requestsApart, seenIn, withRecords } from './request-records.js';
import { isRaw, movedAs, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { validReplies } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

export interface RecordsPut { made: Raw; requests: number; messages: number; wip: number; none: string[]; apart?: true; /** Two merged cards drawn as one Request, each with a titled Request of its own (request-records.ts byCard). */ beside?: true; open: boolean }

export function recordsPut(kept: Raw, read: ReadBy, now: number): RecordsPut {
  const t = read(kept), out: RecordsPut = { made: kept, requests: 0, messages: 0, wip: 0, none: [], open: !kept.closed };
  if (!t || t.movedTo || t.mergedInto) return out;
  const at = new Date(now).toISOString(), made = withRecords(t, { was: t, at, moves: true, earlier: new Map((t.reqs ?? []).map((r) => [r.id, r])), seen: seenIn([t]) });
  out.none = [made.opener, ...made.messages].flatMap((h, i) => [...(i ? [h] : []), ...validReplies((h as { replies?: unknown } | undefined)?.replies)]).flatMap((x) => (x && !(x as { in?: string }).in ? [x.id ?? ''] : []));
  if (made === t) return out;
  if (!asDrawn(made)) return { ...out, apart: true };
  if (requestsApart(made as never).length > drawnRequests(made as never).length) out.beside = true;
  out.made = movedAs(kept, t as unknown as Raw, made as unknown as Raw);
  out.requests = made.reqs?.length ?? 0; out.wip = made.reqs?.filter((r) => r.said === 'wip').length ?? 0;
  withHeads(out.made, (h) => { out.messages += [h, ...repliesIn(h)].filter((x) => isRaw(x) && typeof x.in === 'string').length; return h; });
  return out;
}

/** What is stored says of each message of his the very Request the card draws it in. */
function asDrawn(t: OrgThread): boolean {
  const of = new Map(t.messages.map((m) => [m.id, (m as { in?: string }).in]));
  return requestsApart(t as never).every(({ ids }) => new Set(ids.filter((id) => of.has(id)).map((id) => of.get(id))).size <= 1);
}
/** `t` without what the step puts on it. */
export const withoutRecords = (t: Raw): Raw => { const { reqs: _r, ...rest } = withHeads(t, ({ in: _in, ...h }) => ({ ...h, ...(Array.isArray(h.replies) ? { replies: h.replies.map((r) => { if (!isRaw(r)) return r; const { in: _of, ...x } = r; return x; }) } : {}) })); return rest; };

type On = { node: string; thread: string };
export interface RecordsReport { open: Put; closed: Put; /** Messages in no Request, by card. */ none: Array<On & { ids: string[] }>; apart: On[]; beside: On[] }
interface Put { threads: number; requests: number; messages: number; /** Requests the agent is still to answer or at work on. */ wip: number }
export function recordsReportOf<T extends On>(threads: ReadonlyArray<{ at: T; is: { records?: RecordsPut } }>): RecordsReport {
  const its = threads.flatMap(({ at, is }) => (is.records ? [{ node: at.node, thread: at.thread, ...is.records }] : []));
  const put = (open: boolean): Put => its.filter((x) => x.open === open && x.requests).reduce<Put>((n, x) => ({ threads: n.threads + 1, requests: n.requests + x.requests, messages: n.messages + x.messages, wip: n.wip + x.wip }), { threads: 0, requests: 0, messages: 0, wip: 0 });
  return { open: put(true), closed: put(false), none: its.filter((x) => x.none.length).map(({ node, thread, none }) => ({ node, thread, ids: none })), apart: its.filter((x) => x.apart).map(({ node, thread }) => ({ node, thread })), beside: its.filter((x) => x.beside).map(({ node, thread }) => ({ node, thread })) };
}
