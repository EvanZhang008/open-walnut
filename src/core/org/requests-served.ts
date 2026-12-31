/**
 * `requests` on every thread the threads routes serve a client that draws it (experiment threads_request_response;
 * 2026-12-25, for the phone): the Requests of the thread, each with the ids of his messages in it, in the thread's order,
 * its title, and the one line about it where that says more than the title. The web works the same out from the thread
 * itself; the phone keeps no copy of the grouping (request-groups.ts), it draws this.
 *
 * Read off the thread as it is sent, so a title that changed is another answer (threads-known-digest.ts,
 * threads-delta-answer.ts). Additive: absent with the switch off, and on a thread with no first post where no agent has titled any.
 *
 * On a card that keeps its Requests (`reqs`, request-records.ts) each also says where it stands, read off the card's status as it is
 * sent (Status5): what waits for him there is that one judge's (unansweredOf), never a second one. A Request nobody titled goes in
 * `requests_untitled`, for a client that asks a title of each entry of `requests`. A card stored before says none of it.
 */
import { log } from '../../logging/index.js';
import { requestResponseNow } from './request-response-switch.js';
import { drawnRequests, FIRST_POST } from './request-groups.js';
import { askingUnder } from './same-question.js';
import { DECISION_KEY, pickedOf, type Status5, type ThreadStatus5 } from './thread-status5.js';
import { validReplies, type RequestThread } from './thread-requests.js';
import { snoozedNow } from './thread-view.js';
import type { RequestRecord } from './thread-types.js';

/**
 * Where a Request stands. `id`, `n`: its record's; each message and reply of the card names it in `in`. `unread`, `choices`: the agent's
 * messages there he has not read, and the decisions there that wait for his choice. `at_work`: the agent said so, or a message of his there
 * still waits for an answer, or a choice of his there for the agent to act on. `with`: the tasks it was handed to whose result has not come.
 */
export interface ServedFacts { id: string; n: number; says: ThreadStatus5; unread: number; choices: number; at_work: boolean; with?: string[] }
/** `first`: the thread's first post's (its id here is `opener`) that has no title yet and is called what the thread is: a card that says that already does not say it again. */
export interface ServedRequest extends Partial<ServedFacts> { ids: string[]; title: string; about?: string; first?: true }
/** One no agent has titled. */
export type UntitledRequest = ServedFacts & { ids: string[] };

type Kept = RequestThread & { reqs?: RequestRecord[]; closed?: unknown };
type Said = Pick<Status5, 'messages' | 'unanswered'>;

/** What the Request of the ids `ids` says on `t`, by its status `s` at `now`; `last`: it is the one going on, where a decision asked under no message of his is drawn. None on a card with no records. Pure. */
export function servedFacts(t: RequestThread, s: Said, now: number): (ids: readonly string[], last: boolean) => ServedFacts | undefined {
  const { reqs, closed, opener } = t as Kept;
  if (!Array.isArray(reqs) || !reqs.length) return () => undefined;
  const under = askingUnder(t as never), picked = closed ? new Set<string>() : new Set(pickedOf(t as never));
  return (ids, last) => {
    const its = new Set(ids), his = t.messages.filter((m) => its.has(m.id)), postIn = its.has(FIRST_POST) ? (opener as { in?: string } | undefined)?.in : undefined;
    const r = reqs.find((x) => its.has(x.id) || x.id === postIn || his.some((m) => m.in === x.id));
    if (!r) return undefined;
    const said = [...(its.has(FIRST_POST) ? validReplies(opener?.replies) : []), ...his.flatMap((m) => validReplies(m.replies))].flatMap((x) => (x.id ? [s.messages[x.id]] : []));
    const asked = s.messages[DECISION_KEY] === 'decide' && (under === undefined || !t.messages.some((m) => m.id === under) ? last : its.has(under)) ? 1 : 0;
    const unread = said.filter((x) => x === 'read').length, choices = said.filter((x) => x === 'decide').length + asked;
    // At work too while the agent has not acted on a choice of his there (the same judge's pickedOf), as it is on an answer it owes him.
    const at_work = !closed && (r.said === 'wip' || ids.some((id) => s.unanswered?.includes(id) || picked.has(id)));
    const says: ThreadStatus5 = closed ? 'done' : snoozedNow(t as never, now) ? 'wait' : choices ? 'decide' : unread ? 'read' : at_work ? 'wip' : r.said === 'snoozed' ? 'wait' : 'done';
    return { id: r.id, n: r.n, says, unread, choices, at_work, ...(r.with?.length && !closed ? { with: r.with } : {}) };
  };
}

/** The first post's Request and the titled ones of `t`, by when each was first asked. Pure. */
export function servedRequests(t: RequestThread): ServedRequest[] {
  return drawnRequests(t, t, true).flatMap(({ ids, title: named, about, first }) => {
    const title = named ?? (first ? (t as { title?: string }).title?.trim() : undefined);
    // `first` says the title is the card's. With one of its own it goes without, and names the card's own words too, which a client adds by that mark alone.
    return title ? [{ ids: first && named ? [...new Set([...ids, 'description'])] : ids, title, ...(about ? { about } : {}), ...(first && !named ? { first } : {}) }] : [];
  });
}

/** The Requests of `t` with what each says by its status `s`: the titled ones as servedRequests has them, and the untitled. Pure. */
export function requestsWithFacts(t: RequestThread, s: Said, now: number): { requests: ServedRequest[]; untitled: UntitledRequest[] } {
  const all = drawnRequests(t, t, !(t as Kept).reqs?.length), facts = servedFacts(t, s, now), requests: ServedRequest[] = [], untitled: UntitledRequest[] = [];
  all.forEach(({ ids, title: named, about, first }, i) => {
    const title = named ?? (first ? (t as { title?: string }).title?.trim() : undefined), says = facts(ids, i === all.length - 1);
    if (title) requests.push({ ids: first && named ? [...new Set([...ids, 'description'])] : ids, title, ...(about ? { about } : {}), ...(first && !named ? { first } : {}), ...says });
    else if (says) untitled.push({ ids, ...says });
  });
  return { requests, untitled };
}

/** `{ requests, requests_untitled }` of one thread, or nothing: the switch is off, it has none, or it cannot be read (logged: a read never fails on it). `status5`: its status as it is sent, for what each says. */
export function requestsField(t: object, status5?: Said, now: number = Date.now()): { requests?: ServedRequest[]; requests_untitled?: UntitledRequest[] } {
  const x = t as RequestThread;
  // A thread with neither costs no grouping.
  if (!requestResponseNow() || !Array.isArray(x.messages) || !(x.opener || (x as Kept).reqs?.length || x.messages.some((m) => m.asks || m.replies?.some((r) => r.asks)))) return {};
  try {
    if (status5) {
      const { requests, untitled } = requestsWithFacts(x, status5, now);
      return { ...(requests.length ? { requests } : {}), ...(untitled.length ? { requests_untitled: untitled } : {}) };
    }
    const requests = servedRequests(x);
    return requests.length ? { requests } : {};
  } catch (err) {
    log.task.warn('org thread requests: not grouped', { threadId: x.id, error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}
