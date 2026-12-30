/**
 * `requests` on every thread the threads routes serve a client that draws it (experiment threads_request_response;
 * 2026-12-25, for the phone): the Requests of the thread, each with the ids of his messages in it, in the thread's order,
 * its title, and the one line about it where that says more than the title. The web works the same out from the thread
 * itself; the phone keeps no copy of the grouping (request-groups.ts), it draws this.
 *
 * Read off the thread as it is sent, so a title that changed is another answer (threads-known-digest.ts,
 * threads-delta-answer.ts). Additive: absent with the switch off, and on a thread with no first post where no agent has titled any.
 */
import { log } from '../../logging/index.js';
import { requestResponseNow } from './request-response-switch.js';
import { drawnRequests } from './request-groups.js';
import type { RequestThread } from './thread-requests.js';

/** `first`: the thread's first post's (its id here is `opener`) that has no title yet and is called what the thread is: a card that says that already does not say it again. */
export interface ServedRequest { ids: string[]; title: string; about?: string; first?: true }

/** The first post's Request and the titled ones of `t`, by when each was first asked. Pure. */
export function servedRequests(t: RequestThread): ServedRequest[] {
  return drawnRequests(t, t, true).flatMap(({ ids, title: named, about, first }) => {
    const title = named ?? (first ? (t as { title?: string }).title?.trim() : undefined);
    // `first` says the title is the card's. With one of its own it goes without, and names the card's own words too, which a client adds by that mark alone.
    return title ? [{ ids: first && named ? [...new Set([...ids, 'description'])] : ids, title, ...(about ? { about } : {}), ...(first && !named ? { first } : {}) }] : [];
  });
}

/** `{ requests }` of one thread, or nothing: the switch is off, it has none, or it cannot be read (logged: a read never fails on it). */
export function requestsField(t: object): { requests?: ServedRequest[] } {
  const x = t as RequestThread;
  // A thread with neither costs no grouping.
  if (!requestResponseNow() || !Array.isArray(x.messages) || !(x.opener || x.messages.some((m) => m.asks || m.replies?.some((r) => r.asks)))) return {};
  try {
    const requests = servedRequests(x);
    return requests.length ? { requests } : {};
  } catch (err) {
    log.task.warn('org thread requests: not grouped', { threadId: x.id, error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}
