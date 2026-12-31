/**
 * What `covers` on a thread_update means, and what its answer says of it. The writer names it, so nothing is read off the card's state
 * (2026-12-29: a time was taken for one Request's while a decision waited, and six unread replies of other Requests stayed, untold):
 *  - a time: every reply he has not read on the thread up to it;
 *  - `#480 <time>`: what he has not read up to that time in the Request his message #480 is in; the message's own id (tm-...), or `opener`
 *    for the first post, names it where no number does alone (ask-beside-reply.ts hands it). A Request with no time is refused: what came
 *    after the writer read it would be held unseen.
 * What stays up to that time is named with why, so a writer never takes the thread for read when it is not. Pure.
 */
import { drawnRequests, FIRST_POST } from './request-groups.js';
import { asideNow } from './thread-message-fields.js';
import { isTold, requestKey, splitRequestKey, validReplies, type RequestThread, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { requestAt } from './thread-requests-said.js';
import { decisionSettled } from './decision-mark.js';
import type { OrgThread } from './threads-model.js';
import { unreadHere } from './unread-here.js';
import { SUMMARY_KEY } from './thread-status5.js';

const REQUEST = /^(#[1-9]\d{0,8}|tm-[A-Za-z0-9-]{1,64}|opener)(?:\s+(\S+))?$/u;

/** `covers` as sent: the Request it names (`ref`), if any, and its time ('' where it gives none). Pure. */
export function coversSaid(covers: string): { ref?: string; time: string } {
  const m = REQUEST.exec(covers.trim());
  return m ? { ref: m[1]!, time: m[2] ?? '' } : { time: covers };
}

/** One Request of a card, known by a message of his in it (`under`; none: the first post): whether what stands under a message is of it. Pure. */
export function requestHolding(t: OrgThread, under: string | undefined): (under: string | undefined) => boolean {
  const at = under ?? FIRST_POST, ids = new Set(drawnRequests(t as unknown as RequestThread).find((g) => g.ids.includes(at))?.ids ?? [at]);
  return (x) => ids.has(x ?? FIRST_POST);
}

const keyOfMessage = (x: object | undefined): string => { const { req, reqNode } = (x ?? {}) as { req?: number; reqNode?: string }; return req === undefined ? '' : requestKey(req, reqNode); };

/** The Request `ref` names on `t` (#n, a message id of his, `opener`): its place there ('' for a first post with no number), and what is of it. Null for none there. Pure. */
export function requestNamed(t: OrgThread, ref: string): { key: string; holds: (under: string | undefined) => boolean } | null {
  if (ref === 'opener') return t.opener ? { key: keyOfMessage(t.opener), holds: requestHolding(t, undefined) } : null;
  if (ref.startsWith('tm-')) { const m = t.messages.find((x) => x.id === ref); return m ? { key: keyOfMessage(m), holds: requestHolding(t, m.id) } : null; }
  const at = requestAt(new Edit(t), Number(ref.slice(1)));
  if (!at || at.meant) return null;
  const m = t.messages.find((x) => keyOfMessage(x) === at.key);
  return m || keyOfMessage(t.opener) === at.key ? { key: at.key, holds: requestHolding(t, m?.id) } : null;
}

/** How `covers` names the Request of his message `under` (none: the first post) on `t`: by its number where that names it, else by the message's id. Pure. */
export function requestRef(t: OrgThread, under: string | undefined): string {
  const m = under ? t.messages.find((x) => x.id === under) : undefined, key = keyOfMessage(under ? m : t.opener), ref = key ? `#${splitRequestKey(key).req}` : '';
  return ref && requestNamed(t, ref)?.holds(under) ? ref : under ?? 'opener';
}

/** Each reply on `t` with the message of his it stands under (none: the first post). */
const placed = (t: OrgThread): Array<{ r: ThreadReply; key: string; under?: string }> => [t.opener, ...t.messages].flatMap((h) => {
  const { req, reqNode, replies, id } = (h ?? {}) as { req?: number; reqNode?: string; replies?: unknown; id?: string };
  return validReplies(replies).map((r) => ({ r, key: req === undefined ? '' : requestKey(req, reqNode), ...(h !== t.opener && id ? { under: id } : {}) }));
});

/** At most this many left ones are named. */
const NAMED_MAX = 12;

/**
 * What the write's own answer says: how many he had not read are held now, and each that he still has up to that time, by its name, with why.
 * `was`: the thread before the write, `now`: after it, `ms`: the write's time. Pure.
 */
export function coveredNote(was: OrgThread, now: OrgThread, covers: string, ms: number): string {
  const { ref, time } = coversSaid(covers), until = time ? Date.parse(time) : ms, left = new Set(unreadHere(now, ms).read.map((x) => x.id));
  // The card's own words are no reply a covers holds: a decision's stay its own (thread-covered.ts coveredOn).
  const held = new Set(unreadHere(was, ms).read.filter((x) => x.id !== SUMMARY_KEY && !left.has(x.id)).map((x) => x.id)).size, had = new Set(placed(was).map(({ r }) => r.id));
  const own = ref === undefined ? undefined : requestNamed(now, ref)?.holds;
  const stays = placed(now).flatMap(({ r, key, under }) => {
    if (!had.has(r.id) || Date.parse(r.at) > until || isTold(r)) return [];
    const why = r.kind === 'ask' ? (decisionSettled(r) ? '' : 'a decision that waits on him') : r.acted ? '' : asideNow(r, now.opener, ms) ? 'he put it aside' : !left.has(r.id ?? '') ? '' : own && !own(under) ? 'another Request' : 'still to read';
    return why ? [{ name: key ? `${key} ${r.name}` : r.name, why }] : [];
  });
  const by = new Map<string, string[]>();
  for (const { name, why } of stays.slice(0, NAMED_MAX)) by.set(why, [...(by.get(why) ?? []), name]);
  const more = stays.length > NAMED_MAX ? `; ${stays.length - NAMED_MAX} more` : '';
  return `covers: ${held ? `${held} he had not read ${held === 1 ? 'is' : 'are'} held by that reply now.` : 'nothing he had not read is held by it.'}${by.size ? ` Not held: ${[...by].map(([why, names]) => `${names.join(', ')} (${why})`).join('; ')}${more}.` : ''}`;
}
