/**
 * The read side of a list's stays (ack-stay.ts holds the model and his presses): news that ends a
 * stay once the list reads its rows (settleStays), the rows the list draws for its greyed and kept
 * cards (drawStays), and what leaves when a card's minute is over (releaseIds, releaseBoxes).
 *
 * Pure: the hook (useAckStay.tsx) holds the model and its clock.
 */
import { summaryAt, waitsForAnswer } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { replyOfBox } from '../../../../src/core/org/thread-requests';
import { summaryAsIn } from '../../../../src/core/org/which-message';
import { keepEqual } from '@/utils/keep-equal';
import { answerTakenBack, asAsked, askCame, asksAsIn, asksHim, withGave, type AskedRow } from './kept-question';
import type { StayHold } from './thread-moves';
import { REPLIED_WORD, choseWord } from './stay-words';
import { cameForHim, leftOnPress } from './thread-pressed';
import { withRepicks } from './pick-change';
import { pickedSince } from './picked-since';
import { endOf, freshMinutes, inOrderOf, lastEnd } from './ack-stay-ends';
import { ACK_STAY_MS, DECISION_BOX, NO_STAYS, ackedNow, answeredByMark, answeredWithMark, cardGreyed, choseSince, gaveOf, greyedAgain, greyedOn, greysSome, hisDoing, newerForHim, placeAfterUndo, placeOf, placeOnly, placeWithReads, readBase, refuseChoice, readOf, rowOf, undoAnswered, undoAtOnce, undoRefused, undoStay, withSummaryOf, type AckStays, type FiledPress, type Stay } from './ack-stay';

/** `id` is no longer greyed, its card and its boxes: news on it. The others keep their minutes. Pure. */
export function dropStay(m: AckStays, id: string): AckStays {
  if (!m.stays.has(id)) return m;
  const stays = new Map(m.stays);
  stays.delete(id);
  return stays.size ? { ...m, stays } : NO_STAYS;
}

/** The server refused to put a message aside: the place that press held (ack-stay-place.ts stayAside) is as before it, or gone. Pure. */
export function asideRefused(m: AckStays, id: string, was: Stay | undefined): AckStays {
  const s = m.stays.get(id);
  if (!s || !placeOnly(s)) return m;
  return was ? { ...m, stays: new Map(m.stays).set(id, was) } : dropStay(m, id);
}

/**
 * The model once the list reads `live` (the node's rows as the store draws them; `listed`: the ids
 * his view lists among them now): every greyed card with news leaves the set (see above; with
 * `every`, a list that holds every press, its grey ends but its place holds till his next input: placeOf),
 * one whose Acknowledge shows filed is marked so. `away`: the held cards whose own read answered with
 * another thread or none (stay-row-read.ts foldReads). `m` itself when nothing changed.
 * `needs` (a list that holds every press): the row needs him now (its group is one of his). News on a held card
 * never moves it: it is drawn live in its kept place only while it needs him, else it stays greyed there, its new
 * words drawn; a held card drawn live that needs him no more greys again. So no live card stands in a group the
 * server no longer has it in. `needs` null: he has no Clear all key (threads_ack_clear off), so nothing would let
 * such a grey go: the ways out are as before the one stay, his act from elsewhere ends the stay and news leaves
 * only its place held, live, till his next input. Pure.
 */
export function settleStays(m: AckStays, live: readonly OrgThread[] | null, listed: ReadonlySet<string>, every = false, away: ReadonlySet<string> = NO_IDS, needs: ((row: OrgThread) => boolean) | null = NEEDS_HIM, now = Date.now()): AckStays {
  if (!m.stays.size || !live) return m;
  let next: Map<string, Stay> | null = null;
  const edit = () => (next ??= new Map(m.stays)), again: string[] = [], regrey = (id: string, s: Stay) => { edit().set(id, s); again.push(id); };
  for (const [id, s] of m.stays) {
    // His press on its last box is out: the server's answer decides it (boxPressAnswered). So does his
    // Undo still out (`undoOut`): the card stays drawn as before his press, whatever is read meanwhile.
    // His Undo of one box of a card greyed whole (`undoing`) waits the same way.
    if (s.pending || s.undoOut || s.undoing) continue;
    const row = rowOf(live, s.row);
    // Its row gone (a closed thread of a task below, off a lead's list): a card drawn as at his press
    // stays so, and one held for its place stays drawn as it was last read till it lets go (heldRowOf),
    // unless its thread left for good (placeLost).
    if (!row) { if (!heldRowOf(s) || placeLost(m, id, s, away)) edit().delete(id); continue; }
    // His Undo took effect (the list reads the thread open again: not closed, nor still snoozed by his
    // Snooze it takes back): a close the list reads from now on is its node's, never his own press's
    // (review r2 m2). A later read that holds his Snooze again (the one he took back, filed after a read
    // from before it) makes the drop after it his once more (QA 2026-12-10 r3).
    const his = !!row.closed || row.snoozed?.by === 'human';
    if (s.undone && s.ownClose && !his) { const { ownClose: _o, ...rest } = s; edit().set(id, rest); continue; }
    if (s.undone && !s.ownClose && placeOnly(s) && row.snoozed?.by === 'human') { edit().set(id, { ...s, ownClose: true }); continue; }
    // He took his choice back before anything read it (Discard on a message that did not go): the decision is his again.
    if (choiceTakenBack(s, row)) { const back = choiceBack(row, s, every && !!needs); if (back) edit().set(id, back); else edit().delete(id); continue; }
    // A question asked since is his at once, whoever asked it and in whatever words: one the card only holds is no part of the thread's own times. Read before
    // his own act: where the page reads that act and the question in one go, the question came after it.
    const asked = (!needs || needs(row)) && askCame(row, s.row);
    // His own act on the card since (his question from the chat, his reply on it) ends its stay at once,
    // its place too: the card is filed where the list now holds it (the lead, 2026-12-10). Only news
    // that is not his ends nothing more than the grey. A stay his own words made reads them below.
    if (s.gone && hisDoing(s.gone === s.row, row)) { edit().delete(id); continue; }
    // On a list that holds every press his act from elsewhere is one more press on the same stay: greyed where it stands.
    // A card with only parts greyed greys whole for it only when nothing on it is left his beside them (partLeft, the
    // reading every press asks: ack-stay.ts elseWaits): else what he greyed stays greyed, the rest stays live with its keys, and his
    // words are that stay's (2026-12-24: his Reply to one answer, his words filed, greyed the whole card "Replied" with another
    // answer unread, its Acknowledge gone).
    if (hisActSince(s, row) && !(asked && every && !s.gone)) {
      // His pick on the question he answered here, made in another window, is what the card says now.
      const chose = pickedSince(s.row, row), word = chose ? choseWord(chose.text) : s.word;
      if (!every || !needs || s.gone) edit().delete(id);
      else if (!s.whole && partLeft(row, s)) edit().set(id, chose && s.said ? choseSince(row, s, word) : withHisWords(s, row));
      else regrey(id, greyedAgain(row, s, word ?? REPLIED_WORD));
      continue;
    }
    // Only its place is held (news ended its grey): it stays till his next input (letPlacesGo), drawn live, its newest row kept for when the list lets it go.
    // A read of the same row (a new object, the thread not changed since) changes nothing: the model stays the same.
    if (placeOnly(s)) {
      if (needs && s.news && !needs(row)) regrey(id, greyedAgain(row, s));
      else if (row !== s.row && row.updatedAt !== s.row.updatedAt) edit().set(id, { ...s, row, ...gaveOf(s, row) });
      continue;
    }
    if (answeredByMark(s, row)) { if (every) edit().set(id, placeOf(row, s)); else edit().delete(id); continue; }
    // News ends a stay: on a list that holds every press, its grey only (placeOf), never its place.
    const gone = () => {
      if (!every) edit().delete(id);
      else if (!needs) edit().set(id, placeOf(row, s));
      else if (needs(row)) edit().set(id, { ...placeWithReads(row, s), news: true });
      else if (s.whole) edit().set(id, readOn(row, s, listed.has(id)));
      else regrey(id, greyedAgain(row, s));
    };
    // A card with greyed boxes is drawn live: only news on a greyed box's own question takes that box out.
    // One kept in its place by his words is his again only with something new for him on it: listed
    // before the server filed his words (a send held while a host is away) is no news.
    // His choice greyed it: his own words filed since are no news, only something newer for him (stayChose).
    const changed = s.said ? newerForHim(row, s.row, s.base) || asked : readBase(row) !== s.base || asked || cameForHim(row, s.row, s.base);
    // Listed again after his choice was filed is no reopen: his words did it (news only by `changed`, above).
    const back = s.kept ? listed.has(id) && changed : !s.said && s.filed && listed.has(id);
    // The time he snoozed it to is over (the list holds it again, by the snooze he set here and no older one): it needs him, whatever came on it.
    const due = !!s.snoozed && s.filed && listed.has(id) && !!row.snoozed && row.snoozed.until !== s.snoozed.was;
    // His answer closed it and his words, filed a moment later, open it again (a letter he wrote back on): his doing, no news.
    // Nor is his own press, taken off the list by the page's guess and back in it with the server's answer: what came stands beside what he read.
    const beside = changed && every && !!needs && needs(row) && keepsAsSeen(s, row);
    const news = !beside && (((s.whole || !!s.said) && changed) || back || due || (!s.said && s.done && !ackedNow(row)));
    if (news) { gone(); continue; }
    // A box he pressed as of a time he saw stays greyed as he saw it, whatever came on it since (its picture: seen).
    const boxes = s.whole ? s.boxes : new Set([...s.boxes].filter((b) => s.seen?.has(b) || !boxNews(b, s.row, row)));
    if (!s.whole && !boxes.size) { gone(); continue; }
    const filed = s.filed || !listed.has(id);
    const done = s.done || ackedNow(row);
    // What took it out of the list, as its row says it now (gone-stay.ts goneWords).
    const reads = s.gone && readOf(row) !== readOf(s.gone) ? row : s.gone;
    if (filed !== s.filed || done !== s.done || boxes.size !== s.boxes.size || reads !== s.gone) edit().set(id, { ...s, filed, done, boxes, ...(reads ? { gone: reads } : {}) });
  }
  const stays: ReadonlyMap<string, Stay> = next ?? m.stays;
  return stays.size ? freshMinutes(next ? { ...m, stays } : m, again, now) : NO_STAYS;
}

/**
 * The answer this stay holds was taken back (kept-question.ts answerTakenBack): it is no choice any more. An answer he gave on
 * another card (`there`) has no message here: that very question asked again is that answer taken back. Pure.
 */
function choiceTakenBack(s: Stay, now: OrgThread): boolean {
  if (!s.said || !asksHim(now) || now.closed) return false;
  return s.there ? asAsked(now).askId === asAsked(s.row).askId && asAsked(now).ask === asAsked(s.row).ask : answerTakenBack(s.row, now);
}

/**
 * The stay `s` once he took its choice back: undone as a choice the server refused (refuseChoice), the boxes he greyed beside
 * it kept. With none, on a list that holds every press (`holds`), its place alone, drawn live: his Discard moves no card. Null: no stay is left. Pure.
 */
function choiceBack(row: OrgThread, s: Stay, holds: boolean): Stay | null {
  const left = refuseChoice({ ...NO_STAYS, stays: new Map([[row.id, s]]) }, row.id, undefined, !s.whole).stays.get(row.id);
  // The words taken back stand on the thread: they were that press, no news and never an act of his after it (hisActSince).
  if (left) return withHisWords({ ...left, base: readBase(row), filed: false, done: false, ...(holds ? { kept: true as const } : {}) }, row);
  return holds ? placeOf(row, { ...s, word: undefined, said: undefined, decided: undefined }) : null;
}

const NO_IDS: ReadonlySet<string> = new Set();
const NEEDS_HIM = (): boolean => true;

/** A card greyed whole that news came on and that does not need him: still greyed, what came drawn on it (greyedLive), read as of `row`. Pure. */
function readOn(row: OrgThread, s: Stay, listed: boolean): Stay {
  const { sent: _sent, ...rest } = s;
  return { ...rest, base: readBase(row), filed: !listed, done: ackedNow(row) };
}

/**
 * A card held only for its place, its row no longer in the list, whose thread is not there to draw
 * any more (2026-12-12 review 2 finding 1: a merged card stayed drawn from its last read, live keys on
 * a merged id, beside the thread it went into, till his next input). Its own read answered with
 * another thread or none (`away`): it leaves at once. A thread of the node itself, never read on its
 * own (missingStays): it leaves at the end of its minute, at once when that is over (endOf null: only
 * his input held it). A thread of a task below whose own read still answers it keeps its place. Pure.
 */
function placeLost(m: AckStays, id: string, s: Stay, away: ReadonlySet<string>): boolean {
  return placeOnly(s) && (away.has(id) || (!s.row.owner && endOf(m, id) === null));
}

/**
 * A message of his on `now` that the stay's row `s.row` did not hold, his words still waiting for their
 * answer (a message read with its answer at once is the node's post on the card, news: newerForHim),
 * other than the words his presses on the card filed (`pressWords`: his choice, his reply, his Follow up from
 * the card or a box are the press itself). Whatever the press: an Approve, a Deny, a Snooze or his ×
 * file none, so his question from the chat after them is his act, and a second question of his after a
 * Follow up is too: a card that stayed greyed would hide that question till its stay ends (review M2).
 * A message the node brought in (a merge, a split) is not his act (review M3). Pure.
 */
export function hisActSince(s: Stay, now: OrgThread): boolean {
  const had = new Set(s.row.messages.map((x) => x.id));
  const fresh = now.messages.filter((x) => !had.has(x.id) && !x.answer && !broughtIn(x));
  // Every message in the words of a press is that press (the page's own copy of it and the server's alike);
  // each press whose words show in none stands for one other message (the server may file a choice under
  // its option's own words, or a reply on a task below as that thread holds it). A choice the server
  // filed (`chose`) uses up one such press like any other message, never more: a second message of his
  // beside it is his act, and so is a choice filed from another surface (review r2 m1).
  const sent = s.pressWords ?? [];
  const texts = new Set(fresh.map((x) => x.text.trim()));
  const left = fresh.filter((x) => !sent.includes(x.text.trim()));
  return left.length > sent.filter((w) => !texts.has(w)).length;
}

/**
 * Something on `now` is still his beside the boxes his presses greyed, each as he saw it (thread-pressed.ts leftOnPress:
 * one the node wrote anew since asks him again). A box greyed with no time shown is his press only while it says what it said then. Pure but for the clock.
 */
const partLeft = (now: OrgThread, s: Stay): boolean => leftOnPress(now, greyedOn(s).filter((p) => p.at || !boxNews(p.id, s.row, now))).his;

/**
 * The stay `s` with every message of his that `now` holds and its row did not counted as its own press (`pressWords`):
 * his act greyed nothing more (settleStays: an answer on the card is still unread), so it ends nothing either. Pure.
 */
function withHisWords(s: Stay, now: OrgThread): Stay {
  const had = new Set(s.row.messages.map((x) => x.id));
  const sent = new Set(s.pressWords ?? []);
  const more = now.messages.filter((x) => !had.has(x.id) && !x.answer && !broughtIn(x) && !sent.has(x.text.trim())).map((x) => x.text.trim());
  return more.length ? { ...s, pressWords: [...(s.pressWords ?? []), ...more] } : s;
}

/**
 * A message the node brought onto the thread from elsewhere (a merge, a split): words typed there, no act
 * on this card. A post filed through the API (`via: 'import'`) is his question from the chat: his act. Pure.
 */
const broughtIn = (x: OrgThread['messages'][number]): boolean => !!x.mergedFrom || x.via === 'split';

/**
 * What came on the card is beside what he read on it: each box this stay greys is one he pressed as of a time he saw, a reply by
 * its own name, words the node wrote over since (the server keeps those as a reply of their own: 2026-12-26, the box under his
 * pointer went as the server took his press) or a message nothing came on. They stay greyed as he saw them (`seen`), the rest
 * live. Replies alone go by placeWithReads, and a message that holds what came is his again. Pure.
 */
function keepsAsSeen(s: Stay, now: OrgThread): boolean {
  const all = [...s.boxes];
  return !s.whole && !s.place && !s.said && all.some((b) => !replyOfBox(b)) && all.every((b) => s.seen?.has(b) && (b === 'description' || !!replyOfBox(b) || !boxNews(b, s.row, now)));
}

/** News on the greyed box `ack` itself since `was` (its answer changed or is gone, its node entry rewritten). Pure. */
function boxNews(ack: string, was: OrgThread, now: OrgThread): boolean {
  // The decision box he chose on: news on it is news for him on the card (settleStays, newerForHim).
  if (ack === DECISION_BOX) return false;
  // An approval's box: the approvals store holds its news, never the thread (ThreadApprovals.tsx).
  if (ack.startsWith('approval:')) return false;
  // One answer by its own name: what comes after it has another.
  if (replyOfBox(ack)) return false;
  if (ack === 'opener') return now.opener?.at !== was.opener?.at || now.opener?.text !== was.opener?.text;
  if (ack === 'description') return summaryAt(now) !== summaryAt(was);
  const a = was.messages.find((x) => x.id === ack);
  const b = now.messages.find((x) => x.id === ack);
  return !a || !b || a.answer?.at !== b.answer?.at || a.answer?.text !== b.answer?.text;
}

/**
 * The marks one read writes beside each message's own (threads-model.ts recordReaction: his reaction
 * time and the known mark through what he read). Undone with the messages' marks or not at all: the
 * messages as at his press under the live reaction time read LESS than either (thread-view.ts
 * exchangesOf: a reaction since voids the node's known mark), so an exchange read before his press
 * opened as a box of its own on a card his choice greyed (2026-12-11 r14: +74 px with no news).
 */
const READ_MARKS = ['reactedAt', 'known'] as const satisfies readonly (keyof OrgThread)[];

/**
 * `live` with every read made since `was` (his first press on it) undone: each message's read mark,
 * the node entries' and the thread's own read marks (READ_MARKS) as they stood then. Its greyed boxes
 * stay drawn where they were; anything new is drawn as it comes. `live` itself when nothing was read
 * since. Pure.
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
  const marks = READ_MARKS.filter((k) => JSON.stringify(live[k] ?? null) !== JSON.stringify(was[k] ?? null));
  if (!read && !entries && !marks.length) return live;
  const out = { ...live, messages } as OrgThread;
  if (entries) { if (was.entriesRead) out.entriesRead = was.entriesRead; else delete out.entriesRead; }
  for (const k of marks) { if (was[k] === undefined) delete out[k]; else (out as unknown as Record<string, unknown>)[k] = was[k]; }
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
 * The live row `t` of a card held by his choice or reply (`said`) without his own words filed since that
 * still wait for their answer, holding words under them ("on it") included (waitsForAnswer): the field's
 * place shows them (stay-said.tsx), and a real answer draws them (news for him ends the grey first:
 * settleStays). Drawn from what the card holds now (2026-12-11, the lead), so this is the one filter of
 * his owed words on it (greyedLive). Pure.
 */
function withoutOwed(t: OrgThread, s: Stay): OrgThread {
  const had = new Set(s.row.messages.map((m) => m.id));
  const waiting = (m: OrgThread['messages'][number]) => !had.has(m.id) && waitsForAnswer(t, m) && !answeredWithMark(m);
  return t.messages.some(waiting) ? { ...t, messages: t.messages.filter((m) => !waiting(m)) } : t;
}

/**
 * A stay whose card is drawn from its live row (greyedLive) after his choice or reply on its decision
 * (`said`): greyed whole. Its boxes keep nothing new above the decision box he pressed in
 * (thread-box-held-above.ts, main's 57a67b0d9d). Here every card greyed whole is drawn live (D1), a
 * box press of his still out included, so the hold follows that draw; an Acknowledge-whole stay
 * pressed no decision box and holds nothing. Pure.
 */
export const drawnLive = (s: Stay): boolean => !!s.said && s.whole;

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
  // down under him (a session's live answer drawn as the update box above it would shift it).
  // A box his Follow up greyed ("Followed up") is drawn live too: his words a new box at the card's end
  // at once, the focus in its field, nothing above the box he pressed moving, the card growing below
  // (such words are not held until the stay ends: they show as soon as they are sent).
  const drawn = rows.map((t) => { const s = m.stays.get(t.id); return s && rowOf(rows, s.row) === t ? drawnRow(t, s) : t; });
  for (const s of m.stays.values()) { const p = rowOf(rows, s.row) ? null : heldRowOf(s); if (p) drawn.push(p); }
  return drawn;
}

/**
 * What a stay's card draws of its live row, kept while both are the same objects: another card's press draws nothing in it
 * (thread-item-same.ts). And where the row draws as at his press, it is that very row: his press going out, and the server's
 * answer that it took it, change nothing he sees on the card and draw it no second time.
 */
const drawnRows = new WeakMap<Stay, { live: OrgThread; row: OrgThread }>();
/** The row last drawn for a press, by the row it was made on: a stay is a new object at each step of the server's answer, the card the same. */
const lastRows = new WeakMap<OrgThread, OrgThread>();
function drawnRow(t: OrgThread, s: Stay): OrgThread {
  const kept = drawnRows.get(s);
  if (kept?.live === t) return kept.row;
  const was = kept?.row ?? lastRows.get(s.row) ?? s.row, now = withAnswered(t, s, rowDrawn(t, s));
  const row = keepEqual(was, now) === was ? was : now;
  drawnRows.set(s, { live: t, row });
  lastRows.set(s.row, row);
  return row;
}
/** `drawn` with each question beside its decision's box he answered while he looks still where it asked him, on another card or here (gaveOf); where another pick of his goes is what the live thread `t` says. */
function withAnswered(t: OrgThread, s: Stay, drawn: OrgThread): OrgThread {
  const { gave } = gaveOf(s, s.undoOut ? undefined : t);
  return gave ? withRepicks(withGave(drawn, gave), t) : drawn;
}
function rowDrawn(t: OrgThread, s: Stay): OrgThread {
  if (placeOnly(s)) return s.undoOut || (t.closed && !s.row.closed && s.ownClose) ? s.row : t;
  if (s.whole) return greyedLive(t, s);
  const p = pictureOf(s);
  return p ? withMarked(withRepicks(withLeft(p, t), t), t) : s.kept ? inPlace(asAtPress(t, s.row), s.row, askCame(t, s.row) ? ASKED_FIELDS : PLACE_FIELDS) : asAtPress(t, s.row);
}

type Filed = { id?: string; name: string; kind?: string; acted?: unknown };
/**
 * `live` with what he did on each message of the node since `was` undone, as asAtPress undoes the older read marks: the lists
 * read what is for him by these acts too (thread-view.ts unreadByActs), so with the act his press filed a list with no groups
 * had nothing for him on the card and dropped it as the server took the press, with its minute and its Undo. For a card greyed
 * whole; on one with greyed boxes an act says which of its other messages he is done with. A question keeps his answer: while he
 * looks he can change what he picked by it (thread-repick.ts). `live` itself when there is none. Pure.
 */
function actsAsAtPress(live: OrgThread, was: OrgThread): OrgThread {
  const named = (head: string | undefined, r: Filed): string => r.id ?? `${head ?? ''} ${r.name}`;
  const heads = (t: OrgThread) => [...t.messages, ...(t.opener ? [t.opener] : [])] as unknown as Array<{ id?: string; replies?: readonly Filed[] }>;
  const open = new Set(heads(was).flatMap((m) => (m.replies ?? []).filter((r) => !r.acted && r.kind !== 'ask').map((r) => named(m.id, r))));
  const undone = <M>(head: M): M => {
    const m = head as { id?: string; replies?: readonly Filed[] };
    if (!m.replies?.some((r) => r.acted && open.has(named(m.id, r)))) return head;
    return { ...m, replies: m.replies.map((r) => { if (!r.acted || !open.has(named(m.id, r))) return r; const { acted: _acted, ...rest } = r; return rest; }) } as M;
  };
  const messages = live.messages.map(undone), opener = live.opener && undone(live.opener);
  return opener === live.opener && messages.every((m, i) => m === live.messages[i]) ? live : { ...live, messages, ...(opener ? { opener } : {}) };
}

/**
 * A card greyed whole is drawn from its LIVE row, greyed (the 2026-12-11 03:10Z amendment, D1): what
 * came on it during the stay is drawn into it, never the old look at his press. It keeps the group and
 * list the row at his press had (inPlace), its boxes where they stood (asAtPress: a read since folds
 * nothing away under his eyes), and takes the live row's own height; the scroll anchor keeps
 * what he looks at still when that height changes (useScrollAnchor.ts). A row his own press closed
 * is drawn as at the press (a closed card draws no grey); the words his choice or reply filed wait for the
 * stay's end (withoutHisWords). His words from a box's own field are drawn at once (drawStays).
 * A card another's write took out of what waits on him (`gone`: the node took its ask back) keeps its decision
 * as it stood the same way his own choice does (CHOICE_FIELDS): the write that moved it took its choices off the
 * row, and drawn without them the greyed card got shorter and its neighbours moved (2026-12-24, QA: 54 px at
 * 1440 wide, 94 and 117 px at 390). The message that asked it stands as it did too (asksAsIn): the question is drawn once. Pure.
 */
export function greyedLive(given: OrgThread, s: Stay): OrgThread {
  if (given.closed && !s.row.closed) return withLeft(s.row, given);
  const acts = actsAsAtPress(given, s.row), live = s.gone ? asksAsIn(acts, s.row) : acts;
  const fields = s.said || s.gone ? CHOICE_FIELDS : PLACE_FIELDS;
  // His words from a box's own field (`drawn`) are shown by no field: drawn as filed, never hidden till the stay's end.
  if (s.drawn) return inPlace(asAtPress(live, s.row), s.row, fields);
  return withoutHisWords(inPlace(asAtPress(s.said ? withoutOwed(withSummaryOf(live, s.row), s) : live, s.row), s.row, fields), s);
}

/**
 * `drawn` without the words his press on the card filed that nothing answers yet (`pressWords`, his choice as
 * the server files it: `chose`): they are the press itself, which the label says ("Followed up", "Chose
 * ..."), and drawn they would grow the card under his hand (QA 2026-12-10, +155 px). They show when the
 * stay ends, or once the node answers them (news for him). Anything else new on it is drawn. Pure.
 */
function withoutHisWords(drawn: OrgThread, s: Stay): OrgThread {
  const sent = new Set(s.pressWords ?? []);
  if (!sent.size && !s.said) return drawn;
  const was = new Set(s.row.messages.map((x) => x.id));
  const messages = drawn.messages.filter((x) => was.has(x.id) || !!x.answer || (!(s.said && x.chose) && (answeredWithMark(x) || !sent.has(x.text.trim()))));
  return messages.length === drawn.messages.length ? drawn : { ...drawn, messages };
}

/** `picture`, a card or its decision as at his press, with what he wrote since that a mark answered (answeredWithMark): said where he wrote it, the emoji on it. His pick is said by its own box. Pure. */
export function withMarked(picture: OrgThread, live: OrgThread): OrgThread {
  const had = new Set(picture.messages.map((m) => m.id)), more = live.messages.filter((m) => !had.has(m.id) && !m.chose && answeredWithMark(m));
  return more.length ? { ...picture, messages: [...picture.messages, ...more] } : picture;
}

type Snoozable = { id?: string; snoozed?: unknown; replies?: Snoozable[] };
/** `picture` with each stored message of the node put aside, or not, as on `live`: its status says when it comes back. */
function withSnoozedAs(picture: OrgThread, live: OrgThread): OrgThread {
  const all = (t: OrgThread) => [...(t.messages as Snoozable[]), ...(t.opener ? [t.opener as Snoozable] : [])].flatMap((m) => [m, ...(m.replies ?? [])]);
  const until = new Map(all(live).map((r) => [r.id, r.snoozed]));
  if (all(picture).every((r) => !r.id || !until.has(r.id) || until.get(r.id) === r.snoozed)) return picture;
  const as = <T extends Snoozable>(r: T): T => ({ ...r, ...(r.id && until.has(r.id) ? { snoozed: until.get(r.id) } : {}), ...(r.replies ? { replies: r.replies.map(as) } : {}) });
  return { ...picture, messages: (picture.messages as Snoozable[]).map(as), ...(picture.opener ? { opener: as(picture.opener as Snoozable) } : {}) } as unknown as OrgThread;
}

/**
 * The picture of a card drawn as at his press, with the store's mark of his press on the live row
 * (`left`, thread-left.ts), so the mark does not come only when the stay lets the card go: the lists
 * read a mark that comes as his own leave and draw no line where the card stood (thread-moves.ts
 * ackedBetween), and the stay's end is no leave of his (QA 2026-12-10: no line after a Follow up's
 * stay, where a Snooze left one); and with the status the server says of it now, which its head reads
 * (ConversationStatus.tsx useHeadStatus holds it by its own rule), a message put aside with its time. Pure.
 */
function withLeft(picture: OrgThread, live: OrgThread): OrgThread {
  const status5 = (t: OrgThread) => (t as { status5?: unknown }).status5;
  if (live.left === picture.left && status5(live) === status5(picture)) return picture;
  const out = { ...withSnoozedAs(picture, live), ...(status5(live) ? { status5: status5(live) } : {}) } as OrgThread;
  if (live.left) out.left = live.left; else delete out.left;
  return out;
}

/**
 * The fields that say where a card is drawn, which his action can move while the card stays: his
 * words from a box (threads-model.ts fileMessage: the node's turn, a snooze ended), and his read of a
 * box with an answer still unread on the card (a new Acknowledge: `ackedAt` now, the node's earlier
 * placement `ackPlaced` no longer since it, so a card in Waiting would read Known: boxPressMoved), and
 * the task below a card came from (`owner`: a press the server files as no longer popped up here drops
 * it, and the card drew "You asked this task" and a title row of its own, 2026-12-11 r14: +23 px), and the
 * result it carries for his thread (`carries`: his Follow up on it is filed as no longer carrying one, and the
 * card dropped its Acknowledge, its answer row wrapping Snooze onto a line of its own, 2026-12-12: +36 px), and whether its
 * questions stand in their Requests with none in the decision's box (`noBox`: question-seats.ts). That goes with `state`: a card held as
 * asking him without it drew the question he had just answered in its Request once more in that box, under what he chose on the one before it (2027-01-01).
 */
type RowField = keyof AskedRow;
export const PLACE_FIELDS = ['state', 'noBox', 'snoozed', 'ackedAt', 'ackPlaced', 'owner', 'carries'] as const satisfies readonly RowField[];

/** The same on a card whose parts alone are greyed, once it asks him a question: that it asks is said by its state, and held as at his press the question was drawn nowhere. */
const ASKED_FIELDS = PLACE_FIELDS.filter((k) => k !== 'state' && k !== 'noBox');

/**
 * Beside PLACE_FIELDS, the fields his own choice changes on the decision (threads-model.ts: a thread that
 * leaves needs keeps no options; the task's ask, a letter or Board choice is marked done; the write's own time): a card his
 * choice greyed whole draws its decision as at his click, its choices where they stood with "Chose ..."
 * over them, never a decision drawn closed with a Follow up box under it (2026-12-11 r13: +74 to +84 px with
 * no news), and what he had read of it as at his press (`known`, `reactedAt`: 2026-12-11, its read marks and
 * order kept), and the question it kept open (`asked`: kept-question.ts heldAsAsked). News on it ends the stay (`said`), so nothing
 * the node wrote is hidden by them.
 */
export const CHOICE_FIELDS = [...PLACE_FIELDS, 'updatedAt', 'ask', 'options', 'needsAt', 'ask_id', 'askId', 'askedIn', 'heldAsk', 'reportAsk', 'letter', 'choice', 'known', 'reactedAt', 'asked'] as const satisfies readonly RowField[];

/** `drawn` in the group and list `was` (the row at his press) had: its `fields` as they were then. Pure. */
export function inPlace(drawn: OrgThread, was: OrgThread, fields: readonly RowField[] = PLACE_FIELDS): OrgThread {
  const out = { ...drawn } as AskedRow, then = was as AskedRow;
  if (fields.every((k) => out[k] === then[k])) return drawn;
  for (const k of fields) { if (then[k] === undefined) delete out[k]; else (out as unknown as Record<string, unknown>)[k] = then[k]; }
  // The task's question comes with the summary that stood under it.
  return out.heldAsk && out.heldAsk !== (drawn as AskedRow).heldAsk ? summaryAsIn(out, was) : out;
}

/** How many cards of `list` are greyed whole (a card with a greyed box is still one for him). Pure. */
export function stayedIn(list: readonly { id: string }[], m: AckStays): number {
  if (!m.stays.size) return 0;
  let n = 0;
  for (const t of list) if (cardGreyed(m, t.id)) n++;
  return n;
}

/** The cards that leave their place when their minute is over (greyed whole, or kept by his words), in the set's order. Pure. */
export const releaseIds = (m: AckStays): string[] => [...m.stays].filter(([, s]) => s.whole || s.kept).map(([id]) => id);

/**
 * How the list holds the card `id` in its place (thread-moves.ts placesOf): `his`, his own press holds
 * it, greyed whole or by the boxes he pressed (`kept`), so when the stay lets it go to its real group
 * the move is his and leaves no "Moved to" line; `held`, any other stay: one that only holds its place
 * (news or his Undo ended its grey, drawn live), one with greyed boxes drawn live, one another's write
 * took out of the list (`gone`: that move keeps its "Moved to Done" line, gone-stay.ts). A place held while his
 * Undo is out (`undoOut`) is his too: drawn as before his press, its move at a release is his Undo's. Pure.
 */
export function stayHold(m: AckStays, id: string): StayHold | undefined {
  const s = m.stays.get(id);
  if (!s) return undefined;
  return !s.gone && (s.undoOut || (!placeOnly(s) && (s.whole || !!s.kept))) ? 'his' : 'held';
}

/** The boxes that leave then, of cards that stay: `[thread id, ack id]`. Pure. */
export const releaseBoxes = (m: AckStays): Array<[string, string]> => [...m.stays].filter(([, s]) => !s.whole).flatMap(([id, s]) => [...s.boxes].map((b) => [id, b] as [string, string]));

/**
 * The one release of a list, by his Clear all (threads_ack_clear): every greyed
 * card and box of `m` lets go together (`ids`, `boxes`: what the close motion is told, ack-stay-release.ts),
 * a card that holds only its place too, and the list then holds none (`next`). Another list's stays are
 * another model, untouched. Pure.
 */
export function releaseAll(m: AckStays): { ids: string[]; boxes: Array<[string, string]>; next: AckStays } {
  return { ids: releaseIds(m), boxes: releaseBoxes(m), next: NO_STAYS };
}

/** Every card a stay of `m` holds, greyed or live: each keeps the group and place it was drawn in till the stay ends (turn-groups.ts `placed`). Pure. */
export const heldIds = (m: AckStays): string[] => [...m.stays.keys()];

/** The cards of `m` that hold only their place (news ended their grey: placeOf), in the set's order. Pure. */
export const placedIds = (m: AckStays): string[] => [...m.stays].filter(([, s]) => placeOnly(s)).map(([id]) => id);

/**
 * His input in a Threads list in the cards `inside` (let-go-input.ts): every card that holds only its
 * place lets it go but those he acted in; `ids`, the cards let go (the close motion is told). `next`
 * is `m` itself when none goes. Pure.
 */
export function letPlacesGo(m: AckStays, inside: ReadonlySet<string>): { ids: string[]; next: AckStays } {
  // One whose Undo is still out (`undoOut`) keeps it till the server answers: let go now, the list's row (his press yet) would draw it.
  const ids = placedIds(m).filter((id) => !inside.has(id) && !m.stays.get(id)?.undoOut);
  return { ids, next: ids.reduce(dropStay, m) };
}

/**
 * The model after his Clear all (threads_ack_clear), or, with every other card in `out`, after the minute of a few
 * (stay-minute.ts), read from the model as it stands now: every stay
 * lets go (releaseAll) but a card whose write is still on its way (`out`: his press or his Undo not yet
 * answered, a press made in the same frame as the click) and one whose press on its last box is not
 * answered (`pending`). Those keep their stay and their presses' ends, and leave or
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
  return { ...told, next: { stays, deadline: lastEnd(presses), presses } };
}

/** The held cards his Undo of a Clear all brought back: each stands where it did (turn-groups.ts placesLeft). Pure. */
export const backIds = (m: AckStays): string[] => [...m.stays].filter(([, s]) => s.back).map(([id]) => id);

/**
 * The model with what a Clear all took (`went`) greyed again: his Undo of it. A card with a stay of its
 * own by now keeps that one, his newer act. A card that only held its place is live already. Each stays a whole minute from
 * `now`: back for what was left of its first one, it would go again before he had looked at it. His presses keep their order:
 * the keys stand again on the card he pressed last. Pure.
 */
export function putBack(m: AckStays, went: AckStays, now: number): AckStays {
  const stays = new Map(m.stays);
  for (const [id, s] of went.stays) if (!stays.has(id) && !placeOnly(s)) stays.set(id, { ...s, back: true });
  if (stays.size === m.stays.size) return m;
  const back = (key: string) => { const id = key.split('\n')[0]!; return !m.stays.has(id) && stays.has(id); };
  const all = inOrderOf(went.presses, new Map([...m.presses, ...[...went.presses].filter(([key]) => back(key))]));
  const presses = new Map([...all].map(([key, end]) => [key, back(key) ? now + ACK_STAY_MS : end] as const));
  return { stays, deadline: lastEnd(presses), presses };
}

/**
 * How many cards of `m` have something greyed: what his Clear all names. A card that only holds its place
 * (news or his Undo ended its grey: placeOf) is drawn live and is not counted, though it lets go with the
 * rest; one with the decision he answered still greyed on it is (2026-12-25: at the answer's arrival his Clear
 * all was gone from under the pointer). Pure.
 */
export const greyedCount = (m: AckStays): number => [...m.stays.values()].filter(greysSome).length;
/** How many of `went` an Undo of the Clear all puts back (putBack). Pure. */
export const backCount = (went: AckStays): number => [...went.stays.values()].filter((s) => !placeOnly(s)).length;

/** Whose Undo is still out (useAckStay `liveUndo`): kept past its minute till the server answers (undoAnswered, undoRefused). */
export const undoStillOut = (s: Stay): boolean => !!s.undoOut;

/**
 * His Undo of the press greying `id` (useAckStay undo), from the model he saw (`was`). `press`: the press
 * the server filed (none, or `snooze`: his Snooze's or an unfiled stay, dropped). `live`: the list makes
 * the card live at once (useAckStay `liveUndo`, the card's own press): `atOnce` is the model to draw now,
 * the card live in its place while the write is out (undoAtOnce), else null. `settle`: the model at the
 * server's answer (`ok` taken). `every`: the card keeps its place after (placeAfterUndo). Pure.
 */
export function undoSteps(was: AckStays, id: string, o: { press: FiledPress | undefined; snooze: boolean; live: boolean; every: boolean }): { atOnce: AckStays | null; settle: (m: AckStays, ok: boolean, now: number) => AckStays } {
  const take = (m: AckStays): AckStays => (o.snooze || !o.press ? dropStay(m, id) : undoStay(m, id, o.press));
  const undone = (m: AckStays): AckStays => (o.every ? placeAfterUndo(m, take(m), id) : take(m));
  const first = o.live ? undoAtOnce(was, take(was), id) : null;
  const atOnce = first?.stays.get(id)?.undoOut ? first : null;
  return {
    atOnce,
    settle: (m, ok, now) => (atOnce ? (ok ? undoAnswered(m, id, now) : undoRefused(m, was, id, now)) : ok ? undone(m) : m),
  };
}
