/**
 * Where each Request of a card stands, as the card draws it (requests-served.ts): for the numbers and the check of the changes made to
 * older cards (thread-one-shape.ts countThread, thread-step-check.ts standsOtherwise). A card that keeps no Requests yet is asked by
 * the records its next write would give it (request-records.ts). Pure.
 */
import { requestsWithFacts, type ServedFacts } from './requests-served.js';
import { seenIn, withRecords } from './request-records.js';
import type { RequestThread } from './thread-requests.js';
import { status5Of, type Status5, type Status5Thread } from './thread-status5.js';
import type { OrgThread } from './threads-model.js';

/** One Request, by his first message in it, or the first post. */
export type RequestStand = Pick<ServedFacts, 'says' | 'unread' | 'choices' | 'at_work'> & { of: string };

/** `t` with its Requests as its next write keeps them. */
export const recordedAnew = (t: OrgThread, now: number): OrgThread => withRecords(t, { was: t, at: new Date(now).toISOString(), moves: true, earlier: new Map((t.reqs ?? []).map((r) => [r.id, r])), seen: seenIn([t]) });

/** `s`: its status, where it is known. `of`: the card whose records it is asked by when it keeps none, for a card before a change and after it. */
export function requestsStand(t: OrgThread, now: number, s: Status5 = status5Of(t as unknown as Status5Thread, now), of: OrgThread = t): RequestStand[] {
  const { requests, untitled } = requestsWithFacts((t.reqs?.length ? t : { ...t, reqs: (of.reqs?.length ? of : recordedAnew(of, now)).reqs }) as unknown as RequestThread, s, now);
  return [...requests, ...untitled].flatMap(({ ids, says, unread, choices, at_work }) => (says ? [{ of: ids[0]!, says, unread: unread!, choices: choices!, at_work: at_work! }] : []));
}
