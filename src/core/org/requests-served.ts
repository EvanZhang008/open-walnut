/**
 * `requests` on every thread the threads routes serve a client that draws it (experiment threads_request_response;
 * 2026-12-25, for the phone): the Requests of the thread, each with the ids of his messages in it, in the thread's order,
 * its title, and the one line about it where that says more than the title. The web works the same out from the thread
 * itself; the phone keeps no copy of the grouping (request-groups.ts), it draws this.
 *
 * Read off the thread as it is sent, so a title that changed is another answer (threads-known-digest.ts,
 * threads-delta-answer.ts). Additive: absent with the switch off, and on a thread where no agent has titled any.
 */
import { log } from '../../logging/index.js';
import { requestResponseNow } from './request-response-switch.js';
import { namedAs, requestGroups } from './request-groups.js';
import type { RequestThread } from './thread-requests.js';

export interface ServedRequest { ids: string[]; title: string; about?: string }

/** The titled Requests of `t`, by when each was first asked. Pure. */
export function servedRequests(t: RequestThread): ServedRequest[] {
  const byId = new Map(t.messages.map((m) => [m.id, m]));
  return requestGroups(t).flatMap((g) => {
    const { title, about } = namedAs(g, byId);
    return title ? [{ ids: g.ids, title, ...(about ? { about } : {}) }] : [];
  });
}

/** `{ requests }` of one thread, or nothing: the switch is off, it has none, or it cannot be read (logged: a read never fails on it). */
export function requestsField(t: object): { requests?: ServedRequest[] } {
  const x = t as RequestThread;
  // Most threads have no title, and cost no grouping.
  if (!requestResponseNow() || !Array.isArray(x.messages) || !x.messages.some((m) => m.asks)) return {};
  try {
    const requests = servedRequests(x);
    return requests.length ? { requests } : {};
  } catch (err) {
    log.task.warn('org thread requests: not grouped', { threadId: x.id, error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}
