/**
 * A card where many replies wait for him to read (2026-12-27, the user: three or more, and he wants one summary in place of
 * the pieces). Walnut counts them and tells the task that holds the card, with the call that puts one reply in their place
 * (thread_update `covers`, thread-covered.ts). What the summary says is the agent's: nothing here reads a reply's words, and
 * the hint quotes none.
 *
 * Counted: his to read by the status rule (unread-here.ts), over the whole card, its first post too, for `covers` settles the
 * whole card. Not counted: words that only tell how the work goes, his decisions, what he read, what he put aside. So three in one
 * Request and one in each of three Requests are the same pile. No pile on a card he put aside, nor while a question of his waits there.
 *
 * When: with the next message the task gets (hint `threads-pile`). At the Stop check the third reply is not filed yet: `covers`
 * could not name it, and each telling would cost a turn. A task that sleeps or is complete gets no message, so no hint.
 * Again for a card only when PILE more came since it was told, or a day passed and the pile still stands.
 */
import { coversNow } from './thread-keep-one.js';
import { requestGroups } from './request-groups.js';
import type { RequestThread } from './thread-requests.js';
import { questionOwed, type Status5Thread } from './thread-status5.js';
import { snoozedNow } from './thread-view.js';
import type { OrgThread } from './threads-model.js';
import { unreadHere } from './unread-here.js';

/** So many replies he has not read are a pile: his number. */
export const PILE = 3;
/** At most so many cards in one hint: each is a summary to write beside the work the message is about. */
export const PILES_TOLD_MAX = 2;
const AGAIN_MS = 24 * 3_600_000;

/** The unread replies of one card, by Request (`req`: the number of its first message; none: under the card's first post), each by its time. */
export interface UnreadPile { id: string; title: string; n: number; parts: Array<{ req?: number; at: string[] }>; newest: string }

/** The messages on `t` he still has to read (unread-here.ts), when they are a pile; else null. Pure. */
export function pileOf(t: OrgThread, now: number): UnreadPile | null {
  // His Snooze: a summary is news, and would bring the card back. A question of his that waits: its answer comes first, and a summary would stand as one.
  if (t.closed || t.movedTo || t.mergedInto || snoozedNow(t, now) || questionOwed(t as unknown as Status5Thread)) return null;
  const { read } = unreadHere(t, now);
  if (read.length < PILE) return null;
  const by = new Map(t.messages.map((m) => [m.id, m] as const));
  const post = read.filter((x) => !x.under || !by.has(x.under)).map((x) => x.at);
  const parts = requestGroups(t as unknown as RequestThread).map((g) => ({ req: g.ids.map((id) => by.get(id)?.req).find((n) => n !== undefined), at: read.filter((x) => !!x.under && g.ids.includes(x.under)).map((x) => x.at) }));
  const all = [...(post.length ? [{ at: post }] : []), ...parts.filter((p) => p.at.length).map(({ req, at }) => ({ ...(req !== undefined ? { req } : {}), at }))];
  return { id: t.id, title: t.title, n: read.length, parts: all, newest: coversNow(t, now) };
}

/** What a session was told: card -> the newest reply its hint named, and when it was told. The hint's identity (hint-registry.ts), as one line. */
type Told = Map<string, { newest: string; at: string }>;
const readTold = (key: string | undefined): Told => new Map((key ?? '').split(' ').flatMap((x) => { const [id, newest, at] = x.split('@'); return id && newest && at ? [[id, { newest, at }] as const] : []; }));

/** The piles to tell now, the largest first, and the identity that says they were told; null when none is due. `toldKey`: that identity as last told. Pure. */
export function pilesDue(piles: readonly UnreadPile[], toldKey: string | undefined, now: number): { due: UnreadPile[]; key: string } | null {
  const told = readTold(toldKey);
  const isDue = (p: UnreadPile): boolean => {
    const was = told.get(p.id);
    return !was || now - Date.parse(was.at) >= AGAIN_MS || p.parts.flatMap((x) => x.at).filter((at) => at > was.newest).length >= PILE;
  };
  const due = piles.filter(isDue).sort((a, b) => b.n - a.n || a.newest.localeCompare(b.newest)).slice(0, PILES_TOLD_MAX);
  if (!due.length) return null;
  const at = new Date(now).toISOString();
  // A card that is no pile any more is forgotten: a new pile there is told anew.
  const kept = piles.flatMap((p) => { const was = told.get(p.id); return due.includes(p) ? [`${p.id}@${p.newest}@${at}`] : was ? [`${p.id}@${was.newest}@${was.at}`] : []; });
  return { due, key: kept.join(' ') };
}

const minute = (at: string): string => at.slice(5, 16).replace('T', ' ');
const where = (p: UnreadPile): string => p.parts.map((x) => `${x.req === undefined ? 'its first post' : `#${x.req}`}: ${x.at.length} (${x.at.map(minute).join(', ')})`).join('; ');

/**
 * The hint's words for `piles`. A summary he can take in at a glance (2026-12-27, the user: what happened along the way "is
 * not needed", give him one summary; 2026-12-28, his lead: four things and no more). The words before asked for every number
 * and every point of an earlier summary, "rather longer than cut", and cards grew to 4,300 characters of steps, timings and
 * corrections. The replies it stands for stay on the card, folded, so nothing is lost by leaving the way there out. Pure.
 */
export function pileText(piles: readonly UnreadPile[]): string {
  const each = piles.map((p) => `- ${p.id} ${JSON.stringify(p.title)}, ${p.n} replies: ${where(p)}. thread_get {"id":"${p.id}","unread":true}, then thread_update {"id":"${p.id}","reply":"...","covers":"${p.newest}"}`).join('\n');
  return `replies pile up unread, and he has to read them one by one. On ${piles.length === 1 ? 'the card below' : 'each card below'} write one that takes their place: he wants to see at a glance where it stands, and the old ones stay folded on the card for when he wants the way there. `
    + 'Read those replies whole first, with the thread_get it names. Then write these four and nothing else: where it stands now, in the first line or two; each question he asked, headed "You asked: ...", with its answer in a line or two; what is not done, went wrong or still may; what he has to decide. '
    + 'Leave out the steps, the measurements along the way, what was corrected since, and what is over and he was told: he would have to dig the four out of it. '
    + 'Then go through his own messages on the card and the old replies once more for those four alone, an earlier summary too: a question of his, a failure or a risk you drop is one he does not know to look for. '
    + 'A title names in a few words what he asked for, never what was found: where he asked for more there than that of the card or of a Request says, give a more general one in the same call: "title":"...", "request":{"in":"#<its number>","title":"..."}. A decision that waits there stays as it is, beside yours.\n'
    + each;
}
