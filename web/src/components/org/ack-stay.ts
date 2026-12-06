/**
 * An acknowledged card stays in its list (experiment threads_ack_stays): his Acknowledge turns the
 * card grey where it stands, its words still readable, and nothing on the list moves. One timer per
 * list, ACK_STAY_MS long, starts again at every further Acknowledge in that list; when it runs out,
 * every greyed card of the list leaves together, in one motion (leave-motion.ts, ack-stay-release.ts).
 *
 * The server hears each Acknowledge at once, as before (useAckStay.tsx): a greyed card is only this
 * list's own picture of a card that is acknowledged already, drawn from the row as it stood at his
 * click. Leaving the list (another node, a reload) drops every picture with the list.
 *
 * A greyed card that gets news is news again, as a copy held by the close motion is (a card drawn
 * again takes its copy away at once): it leaves the set, the others keep their timer, and the card is
 * drawn as the list now holds it. News: a change he reads (changedForHimAt, his Acknowledge's own
 * close left out), the thread gone, his write refused, or the thread back for him after the server
 * had filed his Acknowledge (a reopen).
 *
 * Pure: the hook (useAckStay.tsx) holds the model and its clock.
 */
import { changedForHimAt } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';

/** How long greyed cards stay after his last Acknowledge in the list (ms). */
export const ACK_STAY_MS = 180_000;

/**
 * One greyed card: the row as it stood at his click, what he had read on it then, whether the list
 * has since shown it out of his view (`filed`) and acknowledged (`done`: closed, or held as known).
 */
export interface Stay { row: OrgThread; base: string; filed: boolean; done: boolean }

/**
 * The greyed cards of one list, by thread id, and when they leave (Date.now() ms; null: none): the
 * end the latest press that counted set. `presses`: each press's end by its thread id, kept after
 * news takes its card out (that press still counted), dropped when its write is refused.
 */
export interface AckStays { readonly stays: ReadonlyMap<string, Stay>; readonly deadline: number | null; readonly presses: ReadonlyMap<string, number> }

export const NO_STAYS: AckStays = { stays: new Map(), deadline: null, presses: new Map() };

/** It stands acknowledged: closed, or held since his Acknowledge (ack_means_known). Pure. */
const ackedNow = (t: OrgThread): boolean => !!t.closed || !!t.ackedAt;

/** What he reads on a thread, his Acknowledge's own close left out (it moves `closed.at`). Pure. */
function readBase(t: OrgThread): string {
  const { closed: _closed, ...rest } = t;
  return changedForHimAt(rest);
}

/** His Acknowledge of `row` (as the list drew it): it greys, and the timer starts again at `now`. Pure. */
export function stayAcked(m: AckStays, row: OrgThread, now: number): AckStays {
  const stays = new Map(m.stays);
  const was = stays.get(row.id);
  stays.set(row.id, was ?? { row, base: readBase(row), filed: false, done: false });
  const deadline = now + ACK_STAY_MS;
  return { stays, deadline, presses: new Map(m.presses).set(row.id, deadline) };
}

/**
 * `id` is no longer greyed: news on it (the timer goes on for the others), or `refused`, his write
 * refused: a press that never counted, so the timer's end it replaced stands again, unless a later
 * press set another since. The timer ends with the last card. Pure.
 */
export function dropStay(m: AckStays, id: string, refused = false): AckStays {
  if (!m.stays.has(id)) return m;
  const stays = new Map(m.stays);
  stays.delete(id);
  if (!stays.size) return NO_STAYS;
  if (!refused) return { ...m, stays };
  const presses = new Map(m.presses);
  presses.delete(id);
  return { stays, presses, deadline: Math.max(...presses.values()) };
}

/**
 * The model once the list reads `live` (the node's rows as the store draws them; `listed`: the ids
 * his view lists among them now): every greyed card with news leaves the set (see above), one whose
 * Acknowledge shows filed is marked so. `m` itself when nothing changed. Pure.
 */
export function settleStays(m: AckStays, live: readonly OrgThread[] | null, listed: ReadonlySet<string>): AckStays {
  if (!m.stays.size || !live) return m;
  let next: Map<string, Stay> | null = null;
  const edit = () => (next ??= new Map(m.stays));
  for (const [id, s] of m.stays) {
    const row = live.find((t) => t.id === id);
    const news = !row || readBase(row) !== s.base || (s.filed && listed.has(id)) || (s.done && !ackedNow(row));
    if (news) { edit().delete(id); continue; }
    const filed = s.filed || !listed.has(id);
    const done = s.done || ackedNow(row);
    if (filed !== s.filed || done !== s.done) edit().set(id, { ...s, filed, done });
  }
  if (!next) return m;
  const stays: Map<string, Stay> = next;
  return stays.size ? { ...m, stays } : NO_STAYS;
}

/** The rows the list draws: each greyed card as it stood at his click, in its place; `rows` itself with none. Pure. */
export function drawStays(rows: OrgThread[] | null, m: AckStays): OrgThread[] | null {
  if (!rows || !m.stays.size) return rows;
  return rows.map((t) => m.stays.get(t.id)?.row ?? t);
}

/** How many of `list` are greyed. Pure. */
export function stayedIn(list: readonly { id: string }[], m: AckStays): number {
  if (!m.stays.size) return 0;
  let n = 0;
  for (const t of list) if (m.stays.has(t.id)) n++;
  return n;
}

/** The thread ids that leave when the timer runs out, in the set's order. Pure. */
export const releaseIds = (m: AckStays): string[] => [...m.stays.keys()];
