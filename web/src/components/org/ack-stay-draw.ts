/**
 * The read side of a list's stays (ack-stay.ts holds the model and his presses): news that ends a
 * stay once the list reads its rows (settleStays), the rows the list draws for its greyed and kept
 * cards (drawStays), and what leaves when the list's one timer runs out (releaseIds, releaseBoxes).
 *
 * Pure: the hook (useAckStay.tsx) holds the model and its clock.
 */
import { summaryAt, waitsForAnswer } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import type { StayHold } from './thread-moves';
import { DECISION_BOX, NO_STAYS, ackedNow, cardGreyed, newerForHim, placeOf, placeOnly, readBase, type AckStays, type Stay } from './ack-stay';

/** `id` is no longer greyed, its card and its boxes: news on it. The timer goes on for the others, and ends with the last. Pure. */
export function dropStay(m: AckStays, id: string): AckStays {
  if (!m.stays.has(id)) return m;
  const stays = new Map(m.stays);
  stays.delete(id);
  return stays.size ? { ...m, stays } : NO_STAYS;
}

/**
 * The model once the list reads `live` (the node's rows as the store draws them; `listed`: the ids
 * his view lists among them now): every greyed card with news leaves the set (see above; with
 * `every`, a list that holds every press, its grey ends but its place holds till his next input: placeOf),
 * one whose Acknowledge shows filed is marked so. `away`: the held cards whose own read answered with
 * another thread or none (stay-row-read.ts foldReads). `m` itself when nothing changed. Pure.
 */
export function settleStays(m: AckStays, live: readonly OrgThread[] | null, listed: ReadonlySet<string>, every = false, away: ReadonlySet<string> = NO_IDS): AckStays {
  if (!m.stays.size || !live) return m;
  let next: Map<string, Stay> | null = null;
  const edit = () => (next ??= new Map(m.stays));
  for (const [id, s] of m.stays) {
    // His press on its last box is out: the server's answer decides it (boxPressAnswered).
    if (s.pending) continue;
    const row = live.find((t) => t.id === id);
    // Its row gone (a closed thread of a task below, off a lead's list): a card drawn as at his press
    // stays so, and one held for its place stays drawn as it was last read till it lets go (heldRowOf),
    // unless its thread left for good (placeLost).
    if (!row) { if (!heldRowOf(s) || placeLost(m, id, s, away)) edit().delete(id); continue; }
    // Only its place is held (news ended its grey): it stays till his next input (letPlacesGo), drawn live, its newest row kept for when the list lets it go.
    // A read of the same row (a new object, the thread not changed since) changes nothing: the model stays the same.
    if (placeOnly(s)) { if (row !== s.row && row.updatedAt !== s.row.updatedAt) edit().set(id, { ...s, row }); continue; }
    // News ends a stay: on a list that holds every press, its grey only (placeOf), never its place.
    const gone = () => { if (every) edit().set(id, placeOf(row, s)); else edit().delete(id); };
    // A card with greyed boxes is drawn live: only news on a greyed box's own question takes that box out.
    // One kept in its place by his words is his again only with something new for him on it: listed
    // before the server filed his words (a send held while a host is away) is no news.
    // His choice greyed it: his own words filed since are no news, only something newer for him (stayChose).
    const changed = s.said ? newerForHim(row, s.row, s.base) : readBase(row) !== s.base;
    // Listed again after his choice was filed is no reopen: his words did it (news only by `changed`, above).
    const back = s.kept ? listed.has(id) && changed : !s.said && s.filed && listed.has(id);
    const news = ((s.whole || !!s.said) && changed) || back || (s.done && !ackedNow(row));
    if (news) { gone(); continue; }
    // A box he pressed as of a time he saw stays greyed as he saw it, whatever came on it since (its picture: seen).
    const boxes = s.whole ? s.boxes : new Set([...s.boxes].filter((b) => s.seen?.has(b) || !boxNews(b, s.row, row)));
    if (!s.whole && !boxes.size) { gone(); continue; }
    const filed = s.filed || !listed.has(id);
    const done = s.done || ackedNow(row);
    if (filed !== s.filed || done !== s.done || boxes.size !== s.boxes.size) edit().set(id, { ...s, filed, done, boxes });
  }
  if (!next) return m;
  const stays: Map<string, Stay> = next;
  return stays.size ? { ...m, stays } : NO_STAYS;
}

const NO_IDS: ReadonlySet<string> = new Set();

/**
 * A card held only for its place, its row no longer in the list, whose thread is not there to draw
 * any more (2026-12-12 review 2 finding 1: a merged card stayed drawn from its last read, live keys on
 * a merged id, beside the thread it went into, till his next input). Its own read answered with
 * another thread or none (`away`): it leaves at once. A thread of the node itself, never read on its
 * own (missingStays): it leaves at the list's timer, at once when that has run (`deadline` null: only
 * his input held it). A thread of a task below whose own read still answers it keeps its place. Pure.
 */
function placeLost(m: AckStays, id: string, s: Stay, away: ReadonlySet<string>): boolean {
  return placeOnly(s) && (away.has(id) || (!s.row.owner && m.deadline === null));
}

/** News on the greyed box `ack` itself since `was` (its answer changed or is gone, its node entry rewritten). Pure. */
function boxNews(ack: string, was: OrgThread, now: OrgThread): boolean {
  // The decision box he chose on: news on it is news for him on the card (settleStays, newerForHim).
  if (ack === DECISION_BOX) return false;
  // An approval's box: the approvals store holds its news, never the thread (ThreadApprovals.tsx).
  if (ack.startsWith('approval:')) return false;
  if (ack === 'opener') return now.opener?.at !== was.opener?.at || now.opener?.text !== was.opener?.text;
  if (ack === 'description') return summaryAt(now) !== summaryAt(was);
  const a = was.messages.find((x) => x.id === ack);
  const b = now.messages.find((x) => x.id === ack);
  return !a || !b || a.answer?.at !== b.answer?.at || a.answer?.text !== b.answer?.text;
}

/**
 * `live` with every read made since `was` (his first press on it) undone: each message's read mark
 * and the node entries' as they stood then. Its greyed boxes stay drawn where they were; anything new
 * is drawn as it comes. `live` itself when nothing was read since. Pure.
 */
export function asAtPress(live: OrgThread, was: OrgThread): OrgThread {
  const then = new Map(was.messages.map((x) => [x.id, x]));
  let read = false;
  const messages = live.messages.map((x) => {
    const w = then.get(x.id);
    if (!w || w.readAt === x.readAt) return x;
    read = true;
    const { readAt: _readAt, ...rest } = x;
    return w.readAt ? { ...rest, readAt: w.readAt } : rest;
  });
  const entries = JSON.stringify(live.entriesRead ?? null) !== JSON.stringify(was.entriesRead ?? null);
  if (!read && !entries) return live;
  const out = { ...live, messages } as OrgThread;
  if (entries) { if (was.entriesRead) out.entriesRead = was.entriesRead; else delete out.entriesRead; }
  return out;
}

/**
 * The card as it stood at his press, when the stay draws it so: greyed whole, its last box pressed
 * (`pending`), or his choice on its decision (`said`, the decision box alone greyed included). Null
 * for a card drawn live with greyed boxes. Pure.
 */
function pictureOf(s: Stay): OrgThread | null {
  return s.whole ? s.row : s.pending ? s.pending.row : s.said ? s.row : null;
}

/**
 * The row a held card is drawn from once the list holds it no more: its picture (above), or, for a
 * card held only for its place (news ended its grey: placeOf), the row last read of it. A card held
 * for its place never disappears before the stay ends, whatever the news made of it on the list
 * (2026-12-11: the answer to his reply ended the grey, and a read that no longer listed the thread
 * would have taken the card away under his eyes). Pure.
 */
function heldRowOf(s: Stay): OrgThread | null {
  return pictureOf(s) ?? (placeOnly(s) ? s.row : null);
}

/**
 * A card held by his choice or reply (`said`), drawn from its live row `t` (2026-12-11, the lead: a
 * card he replied on is drawn from what it holds now, never the row frozen at his press): what came on
 * it is drawn, in the place it had (inPlace), its reads since undone (asAtPress: no box goes behind
 * Earlier, the card never gets shorter) and his own words filed since left out while they wait for an
 * answer, holding words included (waitsForAnswer; the field's place shows them: stay-said.tsx; news for him ends the grey first: settleStays). Pure.
 */
export function heldLive(t: OrgThread, s: Stay): OrgThread {
  const had = new Set(s.row.messages.map((m) => m.id));
  // Holding words under them ("on it") are no answer: his words still wait, and the field's place shows them.
  const waiting = (m: OrgThread['messages'][number]) => !had.has(m.id) && waitsForAnswer(t, m);
  const kept = t.messages.some(waiting) ? { ...t, messages: t.messages.filter((m) => !waiting(m)) } : t;
  return inPlace(asAtPress(kept, s.row), s.row, HELD_FIELDS);
}

/**
 * A stay whose card is drawn from its live row (heldLive): greyed whole by his choice or reply on its
 * decision, no box press of his out. Its boxes keep nothing new above the decision box he pressed in
 * (thread-box-held-above.ts). Pure.
 */
export const drawnLive = (s: Stay): boolean => !!s.said && s.whole && !s.pending;

/** What says where a card held by his choice is drawn (its group, its order: updatedAt), that it waits on his decision, and what he had read (known), as at his press. */
const HELD_FIELDS = ['state', 'snoozed', 'ackedAt', 'ackPlaced', 'options', 'needsAt', 'ask', 'askId', 'ask_id', 'updatedAt', 'known', 'reactedAt'] as const satisfies readonly (keyof OrgThread)[];

/**
 * The rows the list draws: a card drawn as at his press (pictureOf) so, one with greyed boxes as
 * asAtPress, a kept one so too in the place it had (inPlace); `rows` itself with none. A card drawn
 * as at his press whose row the list no longer holds (a closed or answered thread of a task below,
 * settleStays), or one held for its place whose row it holds no more, is drawn all the same: the
 * groups order it where it stood. Pure.
 */
export function drawStays(rows: OrgThread[] | null, m: AckStays): OrgThread[] | null {
  if (!rows || !m.stays.size) return rows;
  // Drawn live only when greyed whole: with only the decision box greyed (an answer while another box
  // still waits) the card is drawn as at his answer, so words written on it meanwhile never push that box
  // down under him (2026-12-12: the session's live answer drawn as the update box above it, 178 px).
  const drawn = rows.map((t) => { const s = m.stays.get(t.id); return !s || placeOnly(s) ? t : drawnLive(s) ? heldLive(t, s) : pictureOf(s) ?? (s.kept ? inPlace(asAtPress(t, s.row), s.row) : asAtPress(t, s.row)); });
  const have = new Set(rows.map((t) => t.id));
  for (const [id, s] of m.stays) { const p = have.has(id) ? null : heldRowOf(s); if (p) drawn.push(p); }
  return drawn;
}

/**
 * The fields that say where a card is drawn, which his action can move while the card stays: his
 * words from a box (threads-model.ts fileMessage: the node's turn, a snooze ended), and his read of a
 * box with an answer still unread on the card (a new Acknowledge: `ackedAt` now, the node's earlier
 * placement `ackPlaced` no longer since it, so a card in Waiting would read Known: boxPressMoved).
 */
export const PLACE_FIELDS = ['state', 'snoozed', 'ackedAt', 'ackPlaced'] as const satisfies readonly (keyof OrgThread)[];

/** `drawn` in the group and list `was` (the row at his press) had: its `fields` as they were then. Pure. */
export function inPlace(drawn: OrgThread, was: OrgThread, fields: readonly (keyof OrgThread)[] = PLACE_FIELDS): OrgThread {
  if (fields.every((k) => drawn[k] === was[k])) return drawn;
  const out = { ...drawn } as Record<string, unknown>;
  for (const k of fields) { if (was[k] === undefined) delete out[k]; else out[k] = was[k]; }
  return out as unknown as OrgThread;
}

/** How many cards of `list` are greyed whole (a card with a greyed box is still one for him). Pure. */
export function stayedIn(list: readonly { id: string }[], m: AckStays): number {
  if (!m.stays.size) return 0;
  let n = 0;
  for (const t of list) if (cardGreyed(m, t.id)) n++;
  return n;
}

/** The cards that leave their place when the timer runs out (greyed whole, or kept by his words), in the set's order. Pure. */
export const releaseIds = (m: AckStays): string[] => [...m.stays].filter(([, s]) => s.whole || s.kept).map(([id]) => id);

/**
 * How the list holds the card `id` in its place (thread-moves.ts placesOf): `his`, his own press holds
 * it, greyed whole or by the boxes he pressed (`kept`), so when the stay lets it go to its real group
 * the move is his and leaves no "Moved to" line; `held`, any other stay: one that only holds its place
 * (news or his Undo ended its grey, drawn live), one with greyed boxes drawn live, one its node closed
 * (`closer`: the node's move keeps its "Moved to Done" line, node-close-stay.ts). Pure.
 */
export function stayHold(m: AckStays, id: string): StayHold | undefined {
  const s = m.stays.get(id);
  if (!s) return undefined;
  return !s.closer && !placeOnly(s) && (s.whole || !!s.kept) ? 'his' : 'held';
}

/** The boxes that leave then, of cards that stay: `[thread id, ack id]`. Pure. */
export const releaseBoxes = (m: AckStays): Array<[string, string]> => [...m.stays].filter(([, s]) => !s.whole).flatMap(([id, s]) => [...s.boxes].map((b) => [id, b] as [string, string]));

/**
 * The one release of a list, at its timer's end or by his Clear all (threads_ack_clear): every greyed
 * card and box of `m` lets go together (`ids`, `boxes`: what the close motion is told, ack-stay-release.ts),
 * a card that holds only its place too, and the list then holds none (`next`). Another list's stays are
 * another model, untouched. Pure.
 */
export function releaseAll(m: AckStays): { ids: string[]; boxes: Array<[string, string]>; next: AckStays } {
  return { ids: releaseIds(m), boxes: releaseBoxes(m), next: NO_STAYS };
}

/** The cards of `m` that hold only their place (news ended their grey: placeOf), in the set's order. Pure. */
export const placedIds = (m: AckStays): string[] => [...m.stays].filter(([, s]) => placeOnly(s)).map(([id]) => id);

/**
 * The release at the list's timer's end: as releaseAll, but a card that holds only its place (news
 * ended its grey) keeps it past the timer, till his next input elsewhere in a Threads list
 * (letPlacesGo; 2026-12-12, the lead: news never moves a card he pressed, and only his own input lets
 * it go, as a card past its turn: turn-groups.ts). Pure.
 */
export function releaseAtTimer(m: AckStays): { ids: string[]; boxes: Array<[string, string]>; next: AckStays } {
  const placed = [...m.stays].filter(([, s]) => placeOnly(s));
  if (!placed.length) return releaseAll(m);
  const rest: AckStays = { ...m, stays: new Map([...m.stays].filter(([, s]) => !placeOnly(s))) };
  return { ids: releaseIds(rest), boxes: releaseBoxes(rest), next: { stays: new Map(placed), deadline: null, presses: new Map() } };
}

/**
 * His input in a Threads list in the cards `inside` (let-go-input.ts): every card that holds only its
 * place lets it go but those he acted in; `ids`, the cards let go (the close motion is told). `next`
 * is `m` itself when none goes. Pure.
 */
export function letPlacesGo(m: AckStays, inside: ReadonlySet<string>): { ids: string[]; next: AckStays } {
  const ids = placedIds(m).filter((id) => !inside.has(id));
  return { ids, next: ids.reduce(dropStay, m) };
}

/**
 * The model after his Clear all (threads_ack_clear), read from the model as it stands now: every stay
 * lets go (releaseAll) but a card whose write is still on its way (`out`: his press or his Undo not yet
 * answered, a press made in the same frame as the click) and one whose press on its last box is not
 * answered (`pending`). Those keep their stay, the list's timer and their presses' ends, and leave or
 * come back once the answer is in, as without the key (2026-12-11 review item 1: an Undo in flight was
 * played leaving, then popped back live). `ids`, `boxes`: what the close motion is told. Pure.
 */
export function clearPast(m: AckStays, out: ReadonlySet<string>): { ids: string[]; boxes: Array<[string, string]>; next: AckStays } {
  const stays = new Map<string, Stay>();
  const gone = new Map<string, Stay>();
  for (const [id, s] of m.stays) (out.has(id) || s.pending ? stays : gone).set(id, s);
  const leaving: AckStays = { ...m, stays: gone };
  const told = { ids: releaseIds(leaving), boxes: releaseBoxes(leaving) };
  if (!stays.size) return { ...told, next: NO_STAYS };
  // A press's key is its card's id, or that id and the boxes it read (ack-stay.ts pressKey).
  const presses = new Map([...m.presses].filter(([key]) => stays.has(key.split('\n')[0]!)));
  return { ...told, next: { stays, deadline: m.deadline, presses } };
}

/**
 * How many cards of `m` stand greyed, whole or in a box: what his Clear all names. A card that only
 * holds its place (news or his Undo ended its grey: placeOf) is drawn live and is not counted, though
 * it lets go with the rest. Pure.
 */
export const greyedCount = (m: AckStays): number => [...m.stays.values()].filter((s) => !placeOnly(s)).length;
