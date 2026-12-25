/**
 * A decision he settled by a choice, as its asking message keeps it: when, and which one (`acted.pick`; 2026-12-26, the
 * page must not guess from words what he picked, and on a letter's or a Board choice's thread there was only the line
 * "You answered: ..."). THE one writer of `how: 'choice'` (tests/core/org/thread-picked-guard.test.ts): his press and his
 * words on a decision (thread-requests-write.ts), a letter or Board choice he answered (held-thread-model.ts), another
 * pick after it, and one he took back before it went (thread-take-back.ts). No pick is kept where he answered in words of
 * his own, or another task answered for him. Pure.
 */
import { choicesIn, choicesOf, type Picked } from './thread-ask-choices.js';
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

/** `t` with the question of its letter or Board choice settled by his `pick` there. */
export function itemPicked(t: OrgThread, kind: HeldKind, pick: Picked | undefined, at: string): OrgThread {
  const q = itemQuestion(t, kind);
  return q ? withReplies(t, (r) => (r === q ? choseOn(r, at, pick) : r)) : t;
}

/** The option of his that an item's end names; none when he wrote back, or it was not he who answered. */
export const pickIn = (end: { kind: string; pick?: Picked }): Picked | undefined => (end.kind === 'his' ? end.pick : undefined);

/** The letter or Board choice of `t`, over already, was answered again (`end`), and what its question keeps of his pick is not so any more. One with no act on it (an older release ended it, or another task answered first) is left as it is: the two cannot be told apart here. */
export function itemPickMoved(t: OrgThread, kind: HeldKind, end: { kind: string; pick?: Picked }): boolean {
  if (end.kind !== 'his' && end.kind !== 'for_him') return false;
  const acted = itemQuestion(t, kind)?.acted, kept = acted?.pick, now = pickIn(end);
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
