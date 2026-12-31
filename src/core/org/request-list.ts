/**
 * The Requests of a thread as an agent reads them, by what heads each. Apart from request-place.ts, which decides where a message goes:
 * every `walnut` command loads this one (ops/org-answer-shapes.ts), so it takes in no part of the threads store or its model at run time.
 */
import { drawnRequests, FIRST_POST, type DrawnRequest } from './request-groups.js';
import { headsOf } from './same-question.js';
import type { Msg } from './thread-requests-edit.js';
import { validReplies, type RequestThread } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

/** A Request by what heads it: `no` is the number an agent names it by. `title`: none, the first post's with none of its own. */
export interface PlacedRequest { head: string; /** Headed by a message the agent opened it with: no number of his is under it. */ own?: true; /** The first post's. */ post?: true; no?: number; title?: string; ids: readonly string[] }

/** The first post as its own Request reads it. */
type Post = { id?: string; req?: number; n?: number; replies?: unknown };
export const postOf = (t: OrgThread): Post | undefined => t.opener as Post | undefined;

/** What each Request of `t` is told apart by, read once for them all: read anew for each, a card of 1,000 messages took 0.36 s of every reading. */
function placer(t: OrgThread): (r: DrawnRequest) => PlacedRequest {
  const msgs = t.messages as readonly Msg[], byId = new Map([...msgs].reverse().map((m) => [m.id, m])), heads = headsOf(msgs), replies = new Map([...msgs.flatMap((m) => m.replies ?? []), ...validReplies(postOf(t)?.replies)].reverse().map((x) => [x.id, x]));
  return (r) => {
    // By the message its title is on: a line that only leans on it is no head to point at, or what points there leaves it.
    const its = r.ids.flatMap((id) => byId.get(id) ?? []), own = its.find((m) => m.asks?.trim()) ?? its[0], opened = r.first ? undefined : r.ids.find((id) => id.startsWith('rp-'));
    const head = r.first ? postOf(t)?.id ?? FIRST_POST : opened ?? heads.get(own!.id) ?? own!.id;
    const by = opened ? replies.get(opened)?.n : r.first ? postOf(t)?.req : byId.get(head)?.req;
    return { head, ...(opened ? { own: true as const } : {}), ...(r.first ? { post: true as const } : {}), ...(by === undefined ? {} : { no: by }), ...(r.title ? { title: r.title } : {}), ids: r.ids };
  };
}

/** The Requests of `t`, by when each was first asked; words of his no agent titled are in none. Pure. */
export const requestsOn = (t: OrgThread): PlacedRequest[] => drawnRequests(t as unknown as RequestThread).filter((r) => r.n > 0).map(placer(t));
