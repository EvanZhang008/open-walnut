/**
 * The Request that words of his with no title of their own stand in: the one they say they are about (`reactsTo`, `onQuestion`), else the one
 * going on as he wrote them, the newest there was. Words he only just wrote have no title for minutes, and in a box of their own beside the
 * Requests they said nothing of what they belong to. By the ids and times of the store, never by the words. With no Request on the card: none, a
 * plain message by its time. Asked for a message whose question has no title (request-runs.ts cardHeads) and for one that asks nothing
 * (request-home.ts). Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import type { OnQuestion } from '../../../../src/core/org/thread-message-types';
import { FIRST_POST, newestRequestAt } from '../../../../src/core/org/request-groups';
import { requestKey, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { RequestHead } from './request-runs';

export type Holds = { id: string; at: string; req?: number; reqNode?: string; reactsTo?: { req: number; reqNode?: string }; onQuestion?: OnQuestion; replies?: ThreadReply[] };
type Heads = ReadonlyMap<string, RequestHead>;

/** What a reply can be stored under: his messages, and the first post. */
export function holdersOf(t: OrgThread): Holds[] {
  const post = t.opener as Omit<Holds, 'id'> | undefined;
  return [...(t.messages as readonly Holds[]), ...(post ? [{ ...post, id: FIRST_POST }] : [])];
}

/** The Request `m` says it is about. */
function aboutOf(t: OrgThread, titled: (id: string | undefined) => RequestHead | undefined, m: Holds): RequestHead | undefined {
  const on = m.onQuestion, to = m.reactsTo;
  if (!on && !to) return undefined;
  const all = holdersOf(t), key = to && requestKey(to.req, to.reqNode);
  const numbered = key === undefined ? undefined : all.find((x) => x.req !== undefined && requestKey(x.req, x.reqNode) === key)?.id;
  const asked = on?.askId === undefined ? undefined : all.flatMap((x) => (x.replies ?? []).flatMap((r) => (r.askId === on.askId ? [{ at: r.at, under: x.id }] : []))).sort((a, b) => a.at.localeCompare(b.at)).pop()?.under;
  return titled(numbered) ?? titled(on?.under) ?? titled(asked);
}

const numberedIn = (heads: Heads) => (id: string | undefined): RequestHead | undefined => { const h = id === undefined ? undefined : heads.get(id); return h?.n ? h : undefined; };

/** The numbered Request going on at `when`: the newest there was, else the first there is; none: the card has none. One an agent opened with a message of its own is going on from that message's time. */
export function goingOn(t: OrgThread, heads: Heads, when: string): RequestHead | undefined {
  if (![...heads.values()].some((h) => h.n)) return undefined;
  const titled = numberedIn(heads);
  const said = [...t.messages, ...holdersOf(t).flatMap((x) => (x.replies ?? []).flatMap((r) => (r.id && heads.has(r.id) ? [{ id: r.id, at: r.at }] : [])))].sort((a, b) => a.at.localeCompare(b.at));
  return titled(newestRequestAt({ messages: said }, when, (id) => titled(id)?.n));
}

/** The Request his words `m` stand in, of the numbered ones in `heads`. */
export function wordsHome(t: OrgThread, heads: Heads, m: Holds): RequestHead | undefined {
  return aboutOf(t, numberedIn(heads), m) ?? goingOn(t, heads, m.at);
}
