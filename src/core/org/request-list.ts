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

function placed(t: OrgThread, r: DrawnRequest): PlacedRequest {
  // By the message its title is on: a line that only leans on it is no head to point at, or what points there leaves it.
  const its = (t.messages as readonly Msg[]).filter((m) => r.ids.includes(m.id)), own = its.find((m) => m.asks?.trim()) ?? its[0], opened = r.first ? undefined : r.ids.find((id) => id.startsWith('rp-'));
  const head = r.first ? postOf(t)?.id ?? FIRST_POST : opened ?? headsOf(t.messages as readonly Msg[]).get(own!.id) ?? own!.id;
  const by = opened ? [...(t.messages as readonly Msg[]).flatMap((m) => m.replies ?? []), ...validReplies(postOf(t)?.replies)].find((x) => x.id === opened)?.n : r.first ? postOf(t)?.req : (t.messages.find((m) => m.id === head) as Msg | undefined)?.req;
  return { head, ...(opened ? { own: true as const } : {}), ...(r.first ? { post: true as const } : {}), ...(by === undefined ? {} : { no: by }), ...(r.title ? { title: r.title } : {}), ids: r.ids };
}

/** The Requests of `t`, by when each was first asked; words of his no agent titled are in none. Pure. */
export const requestsOn = (t: OrgThread): PlacedRequest[] => drawnRequests(t as unknown as RequestThread).filter((r) => r.n > 0).map((r) => placed(t, r));
