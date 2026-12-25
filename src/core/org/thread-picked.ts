/**
 * A decision he settled by a choice, as its asking message keeps it: when, and which one (`acted.pick`; 2026-12-26, the
 * page must not guess from words what he picked, and on a letter's or a Board choice's thread there was only the line
 * "You answered: ..."). THE one writer of `how: 'choice'` (tests/core/org/thread-picked-guard.test.ts): his press and his
 * words on a decision (thread-requests-write.ts), a letter or Board choice he answered (held-thread-model.ts), another
 * pick after it, and one he took back before it went (thread-take-back.ts). No pick is kept where he answered in words of
 * his own, or another task answered for him. Pure.
 */
import { choicesIn, choicesOf, type AskChoice, type Picked } from './thread-ask-choices.js';
import { holdsHeld, markOf, type HeldKind } from './held-marks.js';
import { personsReply } from './thread-answer-facts.js';
import { optionOf, pickOf, type RepickThread } from './thread-repick.js';
import { askStands, type ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

/** The asking message `r`, settled at `at` by the choice `pick`, or by words of his own (none). */
export function choseOn(r: ThreadReply, at: string, pick: Picked | undefined): ThreadReply {
  return { ...r, acted: { at, how: 'choice', ...(pick ? { pick: { ...(pick.id ? { id: pick.id } : {}), label: pick.label } } : {}) } };
}

/** The choice of `r` with this label. */
const labelled = (r: ThreadReply, label: string | undefined): Picked | undefined => (label === undefined ? undefined : choicesOf(r).find((c) => c.label === label));

/** The same, `r` settled by a choice already with no word of which one: when it was stays. */
export const pickAdded = (r: ThreadReply, at: string, pick: Picked): ThreadReply => choseOn(r, r.acted?.at ?? at, pick.id ? pick : labelled(r, pick.label) ?? pick);

/** The choice of `r` his message `m` is, alone or with words of his under it. */
export const pickedIn = (r: ThreadReply, m: Pick<ThreadMessage, 'text' | 'delivery'>): Picked | undefined =>
  (personsReply(m) ? labelled(r, optionOf(m.text, choicesOf(r).map((c) => c.label))) : undefined);

const withReplies = (t: OrgThread, f: (r: ThreadReply) => ThreadReply): OrgThread => {
  const on = <T extends { replies?: ThreadReply[] }>(h: T): T => { const next = h.replies?.map(f); return next?.some((r, i) => r !== h.replies![i]) ? { ...h, replies: next } : h; };
  const opener = t.opener && on(t.opener), messages = t.messages.map(on);
  return opener !== t.opener || messages.some((m, i) => m !== t.messages[i]) ? { ...t, ...(opener ? { opener } : {}), messages } : t;
};

/** The message that asks the letter or Board choice of `t`: the one with the item's choices, else the one the thread waits on for it. */
function itemQuestion(t: OrgThread, kind: HeldKind): ThreadReply | undefined {
  const asks = [t.opener, ...t.messages].flatMap((h) => h?.replies ?? []).filter((r) => r.kind === 'ask' && !r.options?.length);
  const its = JSON.stringify(choicesIn(markOf(t, kind) as Parameters<typeof choicesIn>[0]));
  return asks.find((r) => JSON.stringify(r.choices) === its) ?? (holdsHeld(t, kind) ? asks.filter((r) => askStands(r, t)).pop() : undefined);
}

/** How a letter or Board choice ended, as far as its question keeps it: his pick, and what the item's own page asks now (`asks`). */
interface ItemEnd { kind: string; pick?: Picked; asks?: string }

const plain = (words: string): string => words.replace(/\s+/g, ' ').trim();

/**
 * `pick`, when it answers the question `q` of a letter or Board choice: a Board's page may ask something else under the
 * same id later, and a pick on that is none on this question. The page still asks it in the same words (`asks`): any
 * option there is one of it, its label reworded or itself added since. In other words, or unknown: one `q` was asked
 * with, by its label. An answer kept with no label says the option's id.
 */
export function pickOffered(q: Pick<ThreadReply, 'ask' | 'text' | 'choices' | 'options'>, pick: Picked | undefined, asks: string | undefined): Picked | undefined {
  const choices = choicesOf(q), same = !!asks && [q.ask, q.text].some((w) => typeof w === 'string' && plain(w) === plain(asks));
  return pick && (same || !choices.length || choices.some((c) => c.label === pick.label || (pick.id === pick.label && c.id === pick.id))) ? pick : undefined;
}

/** `t` with the question of its letter or Board choice settled as the item ended (`end`). */
export function itemPicked(t: OrgThread, kind: HeldKind, end: ItemEnd, at: string): OrgThread {
  const q = itemQuestion(t, kind);
  return q ? withReplies(t, (r) => (r === q ? choseOn(r, at, pickOffered(r, pickIn(end), end.asks)) : r)) : t;
}

/** The option of his that an item's end names; none when he wrote back, or it was not he who answered. */
export const pickIn = (end: ItemEnd): Picked | undefined => (end.kind === 'his' ? end.pick : undefined);

/** The letter or Board choice of `t`, over already, was answered again (`end`), and what its question keeps of his pick is not so any more. One with no act on it (an older release ended it, or another task answered first) is left as it is: the two cannot be told apart here. */
export function itemPickMoved(t: OrgThread, kind: HeldKind, end: ItemEnd): boolean {
  if (end.kind !== 'his' && end.kind !== 'for_him') return false;
  const q = itemQuestion(t, kind), acted = q?.acted, kept = acted?.pick, now = pickIn(end);
  if (!q || (now && !pickOffered(q, now, end.asks))) return false;
  return acted?.how === 'choice' && (kept && (kept.id ?? kept.label)) !== (now && (now.id ?? now.label));
}

/** `t` with each decision whose changed pick he took back before it went holding the pick before it again. */
export function pickBefore(t: OrgThread): OrgThread {
  return withReplies(t, (r) => {
    const { acted } = r;
    if (r.kind !== 'ask' || acted?.how !== 'choice') return r;
    const gone = t.messages.find((m) => m.repick && m.delivery?.withdrawn && m.at === acted.at && (m.repick.askId ?? r.askId) === r.askId);
    const was = gone && pickOf(r, t.messages as unknown as RepickThread['messages']);
    return was ? choseOn(r, was.by.at, labelled(r, was.label)) : r;
  });
}
