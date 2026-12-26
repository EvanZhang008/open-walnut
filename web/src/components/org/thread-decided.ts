/**
 * What he decided stays where he decided it (threads_keys_below; 2026-12-24, the user: "just keep whatever it
 * is, you just gray out"). A decision ends as he answers it: the thread the server hands back holds no
 * decision, so the box he pressed in went from the card, at the answer's arrival or in the middle of the
 * session's turn, and what was under it came up under his eyes, or a box of new words was drawn over it.
 *
 * So a decision box he answered is a picture: the box and its parts as the card drew them at his press, kept
 * on the card, in that place, for as long as the list holds any stay on it, whatever that stay turns into
 * (greyed, live again with news, acknowledged): what was drawn above it then is above it, and everything
 * else the card draws, however it is timed, is under it. The decision is drawn live again only when the
 * thread still asks that very question with no answer of his holding it (his send was refused). The stay
 * over (his Clear all, a card drawn anew), the card is what the thread says.
 *
 * Kept per drawn card, in its list (its store of stays): a card whose boxes are drawn anew in the stay finds it
 * again, and a thread drawn as many items (the Time view) has it only in the one he pressed in.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { draftHash } from '@/utils/drafts';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { standsIn } from '../../../../src/core/org/thread-text-stands';
import { DECISION_BOX, answersDecision, type Stay } from './ack-stay';
import type { AckStaysStore } from './ack-stay-store';
import { besideDecided } from './beside-decided';
import { asAsked, asksHim } from './kept-question';
import { typedIn, type StaySent } from './stay-sent';
import type { CardBox } from './thread-card-boxes-model';
import type { DecisionParts } from './thread-decision-box';

type Box = CardBox<OrgThreadMessage>;

/** One decision he answered on a card: its box and parts as drawn at his press, from the row then. */
export interface Decided {
  row: OrgThread; box: Box; parts: DecisionParts;
  /** The place it is drawn in, one element from before his press on: 'decision', then one a question asked after it. */
  place: string;
  /** The places of what was drawn above it, and of all that was drawn beside it. */
  above: ReadonlySet<string>; beside: ReadonlySet<string>;
  /** His messages drawn beside it with no words of the node under them, by key. */
  bare: ReadonlyMap<string, Box>;
  /** What the stay says he did, and the option he picked (none: his own words). */
  word?: string; pick?: string;
  /** What he typed for it, kept once the thread has it too. */
  typed?: StaySent;
}
/** A box as the card draws it, by its place; `decided`: the picture of one he answered, `live` while his answer still holds the card. */
export interface Placed { place: string; b: Box; decided?: Decided; live?: boolean }
/** What a card drew last: read as his press starts a stay, which can file his answer in the same commit. */
export interface LastDrawn { placed: readonly Placed[]; /** The read boxes beside them. */ earlier?: readonly Box[]; parts: DecisionParts }

/** One he answered that the thread is past: no question open, and no answer of his on its way. */
export const isPast = (p: Placed | undefined): boolean => !!p?.decided && !p.live;

/** Of each list, by the drawn card's own id (useLeaveCard.ts ThreadCardId). */
const KEPT = new WeakMap<AckStaysStore, Map<string, Decided[]>>();

/** The question a thread asks, one it keeps open too, told from every other one it asks. */
const questionOf = (of: OrgThread): string => { const t = asAsked(of); return JSON.stringify([t.askId ?? null, t.ask_id ?? null, t.heldAsk?.id ?? null, t.needsAt ?? null, t.ask ?? null]); };

/** The box key a decision's Reply keeps its words under: the question's own, the same as it waits, once he answered it and beside the next one. The box's place is another question's by then (2026-12-26: half a sentence went on under each of two). Pure. */
export const replyKeyOf = (of: OrgThread): string => `${DECISION_BOX}:${draftHash(questionOf(of))}`;

/** The thread asks him another question than the one `s` answers. Pure. */
export const asksAnew = (s: Stay | undefined, t: OrgThread): boolean => answersDecision(s) && asksHim(t) && !t.closed && questionOf(t) !== questionOf(s!.row);

/** A decision he answered stands on the drawn card `card` of the list `store`: words he left in its Reply are still in sight there. */
export const decidedStands = (store: AckStaysStore, card: string | undefined): boolean => !!card && !!KEPT.get(store)?.get(card)?.length;

/**
 * Box `b` only says what the picture of `d` says: the words a letter or a Board choice came with are one box with its
 * choices while it waits, and a box of their own once he answered in words of his own (2026-12-25: the letter stood there
 * a second time under his answer). One with news for him, or that stood beside it at his press, is drawn. Pure.
 */
function inPicture(d: Decided, b: Box): boolean {
  if (b.kind === 'decision' || d.beside.has(b.key) || b.messages.length || b.ack || b.unread || b.live || b.more?.length || !b.text?.trim()) return false;
  return saysIt(d, b.text);
}

/** Words without the marks of their look: the question is bold in the words the node wrote, plain on the card. */
const bare = (s: string): string => s.replace(/[*_`]+/g, '');

/** The question of the picture `d`, as the thread kept it at his press. */
const askedThen = (d: Decided): ThreadReply[] => [d.row.opener, ...(d.row.messages ?? [])].flatMap((m) => ((m as { replies?: ThreadReply[] } | undefined)?.replies ?? []).filter((r) => r.kind === 'ask' && !r.acted));
/** The ids the server says its status by. */
export const asksOf = (d: Decided): string[] => askedThen(d).flatMap((r) => r.id ?? []);

/** `text` says what the picture `d` of the decision says: its question and what stands with it, or the words the thread keeps it in. */
function saysIt(d: Decided, text: string): boolean {
  const { question } = d.parts, said = bare(text);
  const kept = askedThen(d).map((r) => r.text);
  const words = [d.row.title, d.row.ask, typeof question === 'string' ? question : '', d.parts.description, d.box.text].filter((w): w is string => !!w?.trim()).map(bare);
  return [...words, ...kept.map(bare)].some((w) => standsIn(said, w)) || standsIn(said, words.join('\n'));
}

/** His message the decision was asked under, while its picture stands: as he saw it at his press, for the question under it is the picture's (2026-12-25: said a second time there, it pushed the picture 38 px down). */
function bareBeside(d: Decided, b: Box): Box {
  // Where its answer stands was said there at his press (request-answered-at.ts): that line stays too, though the card asks nothing now.
  const at = d.bare.get(b.key)?.answeredAt;
  if (at && !b.answeredAt && b.messages.length && !b.text?.trim()) return { ...b, answeredAt: at };
  const was = b.messages.length && b.text?.trim() && !b.ack && !b.more?.length && !b.live ? d.bare.get(b.key) : undefined;
  if (!was || !saysIt(d, b.text!)) return b;
  const { decided: _d, chose: _c, ...rest } = b;
  return { ...rest, text: was.text, kind: was.kind, ...(was.waits !== undefined ? { waits: was.waits } : {}), ...(at ? { answeredAt: at } : {}) };
}

/** `earlier`, the read boxes behind those `placed`, without what the pictures there say. */
export const besidePictures = (placed: readonly Placed[], earlier: Box[]): Box[] => {
  const pictures = placed.flatMap((x) => x.decided ?? []);
  return pictures.length ? earlier.filter((b) => !pictures.some((d) => inPicture(d, b))).map((b) => pictures.reduce((x, d) => bareBeside(d, x), b)) : earlier;
};

/**
 * `drawn` with the decisions he answered on the drawn card `card` of thread `t` in their places, and what came since on a message one was
 * asked under in boxes of its own (beside-decided.ts): no two of them have one key. `before`: what the card drew before this.
 */
export function placeDecided(store: AckStaysStore, card: string, t: OrgThread, stay: Stay | undefined, drawn: readonly Box[], parts: DecisionParts, before: LastDrawn | null): Placed[] {
  let cards = KEPT.get(store);
  if (!stay) cards?.delete(card);
  const said = !!stay && answersDecision(stay);
  let kept = (stay && cards?.get(card)) || [];
  const place = (n: number): string => (n ? `${DECISION_BOX}:${n}` : DECISION_BOX);
  // A press is one record (its row: a new press is a new row): the same question answered again, his first answer refused, stands as the card is now.
  if (said && !kept.some((d) => d.row === stay.row)) {
    const was: LastDrawn = before ?? { placed: drawn.map((b) => ({ place: b.key, b })), parts };
    const i = was.placed.findIndex((x) => x.b.kind === 'decision' && !x.decided);
    if (i >= 0) {
      kept = kept.filter((d) => questionOf(d.row) !== questionOf(stay.row));
      kept.push({ row: stay.row, box: was.placed[i]!.b, parts: was.parts, place: place(kept.length), above: new Set(was.placed.slice(0, i).map((x) => x.place)), beside: new Set([...was.placed.map((x) => x.place), ...(was.earlier ?? []).map((b) => b.key)]), bare: new Map([...was.placed.map((x) => x.b), ...(was.earlier ?? [])].flatMap((b) => (b.kind !== 'decision' && b.messages.length && !b.text?.trim() ? [[b.key, b] as const] : []))) });
      if (!cards) KEPT.set(store, (cards = new Map()));
      cards.set(card, kept);
    }
  }
  const now = said ? kept.find((d) => questionOf(d.row) === questionOf(stay.row)) : undefined;
  if (now) {
    now.word = stay!.word;
    // An answer that does not need him takes what he sent off the stay (ack-stay-draw.ts readOn), never his pick.
    if (stay!.sent) now.pick = stay!.sent.pick ? stay!.sent.text : undefined;
    if (stay!.sent) now.typed = typedIn(stay!.sent);
  }
  // Refused: the thread asks him that same question, and nothing of his answers it.
  const asks = !said && asksHim(t) && !t.closed ? questionOf(t) : null;
  const shown = kept.filter((d) => questionOf(d.row) !== asks);
  const open = drawn.find((b) => b.kind === 'decision' && !now);
  let out: Placed[] = drawn.flatMap((b) => besideDecided(b, shown, t)).flatMap((b) => (b.kind !== 'decision' ? [{ place: b.key, b }] : now ? [] : [{ place: place(shown.length), b }]));
  for (const d of shown) {
    out = out.filter((x) => !!x.decided || !inPicture(d, x.b)).map((x) => { const b = x.decided ? x.b : bareBeside(d, x.b); return b === x.b ? x : { ...x, b }; });
    const live = d === now;
    // Its key names the words he left in its Reply: the question asked now has that name once there is one.
    const b = live || (!open && d === shown.at(-1)) ? d.box : { ...d.box, key: `${d.place}:decided` };
    out = [...out.filter((x) => d.above.has(x.place)), { place: d.place, b, decided: d, live }, ...out.filter((x) => !d.above.has(x.place))];
  }
  return out;
}
