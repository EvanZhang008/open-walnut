/**
 * How a question the node put to him ended, message by message, as the server says it (`status5.ended`): `replied`, he
 * answered it, by an option (its label here) or in words of his own; `history`, it was withdrawn or another took its
 * place, and he pressed nothing. THE one reader, for the word a message says and for the options drawn under it: his
 * answer read "Acknowledged" once the page was drawn anew, as if he had only read the question (2026-12-25). A server
 * from before serves none, and the page then says what it said. Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import { liveHeld } from '../../../../src/core/org/held-marks';
import { asksNow } from '../../../../src/core/org/kept-served';
import { ackedWithoutPick } from '../../../../src/core/org/thread-picked';
import { pickLabelOf } from '../../../../src/core/org/thread-repick';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { isLost, type MayBeLost } from '../../../../src/core/org/thread-line-over';
import { OPENER_KEY } from '../../../../src/core/org/thread-status5';
import { ACK_WORD, REPLIED_WORD, choseWord } from './stay-words';

export type EndedHow = 'replied' | 'history';
/** Keyed as `status5.messages` and `status5.boxes` are: a reply's rp-, the first post's own id, `opener`. */
export type EndedMessages = Record<string, EndedHow>;
export interface Ended { how: EndedHow; /** The label of the option he picked; none: words of his own. */ pick?: string; /** He acknowledged it, nothing chosen (decision-ack.ts). */ acked?: true; /** Another question came after it. */ newer?: true; /** That one is the same letter or Board choice, put in other words. */ again?: true; /** The very same question was put again under another message of his (one decision id). */ same?: true; /** The same question was put in other words after it, and those hold his answer. */ reworded?: true; /** His answer did not reach the agent: what is said in its place (thread-line-over.ts LostAnswer). */ lost?: string }

type Holder = { id?: string; replies?: ThreadReply[] };
const holdersOf = (t: Pick<OrgThread, 'opener' | 'messages'>): Holder[] => [...(t.opener ? [t.opener as Holder] : []), ...(t.messages as readonly Holder[])];

export { asksNow };

/** What put the same question as `r` among the replies `beside` it: one put otherwise names the one it took the place of. */
export function sameQuestion(r: ThreadReply, beside: readonly ThreadReply[]): ThreadReply[] {
  const all = [r];
  for (let i = 0; i < all.length; i++) {
    const x = all[i]!;
    for (const y of beside) if (y.kind === 'ask' && !all.includes(y) && ((!!x.replaces && x.replaces === y.name) || (!!y.replaces && y.replaces === x.name) || (!!x.askId && x.askId === y.askId))) all.push(y);
  }
  return all;
}

/**
 * The option he picked on the question `r`: as it keeps it, else as the one it took the place of does, else, for a choice from
 * before a question kept one, as his message names it. An older wording never says a pick he made on a newer one: it may not have
 * had that option at all. Pure.
 */
const pickedOn = (t: Pick<OrgThread, 'messages' | 'opener'>, r: ThreadReply, beside: readonly ThreadReply[]): string | undefined => {
  const same = sameQuestion(r, beside), on = same.find((x) => x.acted?.pick);
  return on ? (on === r || on.at < r.at ? on.acted!.pick!.label : undefined) : same.map((x) => pickLabelOf(x, t)).find(Boolean);
};

/** `r` asks the letter or Board choice `t` still holds, by its very choices: another decision ends that item, so a live one asked twice is one question put in new words (held-over.ts). */
const sameItem = (t: OrgThread, r: ThreadReply): boolean => (['letter', 'choice'] as const).some((kind) => liveHeld(t as never, kind)
  && JSON.stringify(r.choices?.map((c) => c.label)) === JSON.stringify(t[kind]?.options?.map((o) => o.label)));

/** How the message under `key` ended; undefined: it did not, it asked nothing, or the server does not say. `r`: its reply, when the caller has it. */
export function endedOf(t: OrgThread & { status5?: object & { ended?: EndedMessages } }, key: string | undefined, r?: ThreadReply): Ended | undefined {
  const how = key === undefined ? undefined : t.status5?.ended?.[key];
  if (how === 'history') {
    // Another took its place where it was asked under the same words of his, or, under others, where the write that filed it ended this one (one time for both).
    const on = holdersOf(t).find((h) => h.replies?.some((x) => (r ? x === r : x.id === key)) || (h === t.opener && (key === OPENER_KEY || key === h.id)));
    const old = r ?? on?.replies?.find((x) => x.id === key), at = old?.at ?? t.opener?.at ?? '';
    // The same question put again under another message of his: it waits, or ended, there (2026-12-29: the older one said "No longer asked" while his answer was still wanted).
    if (old?.askId && holdersOf(t).some((h) => h !== on && h.replies?.some((x) => x.kind === 'ask' && x.askId === old.askId && x.at > at))) return { how, same: true };
    const newer = on?.replies?.filter((x) => x.kind === 'ask' && x.at > at) ?? [], over = old?.acted?.how === 'legacy' ? old.acted.at : undefined;
    const taken = !!over && over > at && holdersOf(t).some((h) => h.replies?.some((x) => x !== old && x.kind === 'ask' && x.filedAt === over));
    return { how, ...(newer.length || taken ? { newer: true } : {}), ...(newer.some((x) => sameItem(t, x)) && (!old?.choices || sameItem(t, old)) ? { again: true } : {}) };
  }
  if (how !== 'replied') return undefined;
  const on = holdersOf(t).find((h) => (r ? h.replies?.includes(r) : h.replies?.some((x) => x.id === key)) || (h === t.opener && (key === OPENER_KEY || key === h.id)));
  const replies = on?.replies ?? [], asked = r ?? replies.find((x) => x.id === key);
  // Told of the first post itself: the question is that post, kept as a reply under it.
  const pick = (asked && pickedOn(t, asked, replies)) ?? (replies.some((x) => x.id === key) ? undefined : replies.filter((x) => x.kind === 'ask').map((x) => pickLabelOf(x, t)).find(Boolean));
  const same = asked ? sameQuestion(asked, replies) : replies, lost = same.some((x) => isLost(t, x)) ? (t as MayBeLost).lost!.word : undefined;
  return { how, ...(asked && same.some((x) => x.at > asked.at) ? { reworded: true } : {}), ...(pick ? { pick } : same.some(ackedWithoutPick) ? { acked: true } : {}), ...(lost ? { lost } : {}) };
}

/** What a question the agent took back says of it, whole: its word and the agent's own reason. */
export const NO_LONGER_ASKED = 'No longer asked';

/** Why the question his card `row` asked is asked no more on it now (`t`), in the agent's words; none: it gave no reason, or asks on. Pure. */
export function takenBackWhy(row: Pick<OrgThread, 'opener' | 'messages'>, t: Pick<OrgThread, 'opener' | 'messages'>): string | undefined {
  const all = (x: Pick<OrgThread, 'opener' | 'messages'>) => holdersOf(x).flatMap((h) => h.replies ?? []);
  const was = all(row);
  return all(t).filter((r) => r.voidWhy && !was.some((x) => x.voidWhy && x.name === r.name && x.at === r.at)).at(-1)?.voidWhy;
}

/** What a message that ended so says of itself: his answer, with the option he picked, or why it asks him no more. */
export const endedWord = ({ how, pick, acked, newer, again, same, lost }: Ended): string => (lost ? lost : how === 'history' ? (same ? 'Asked again' : again ? 'Asked again in new words' : newer ? 'Replaced by a newer question' : NO_LONGER_ASKED) : acked ? ACK_WORD : pick ? `${REPLIED_WORD} (${choseWord(pick)})` : REPLIED_WORD);

/** Box `b` holds a question he is asked that has no decision box (request-decided.ts withQuestionAtHome). Pure. */
export const asksInBox = (b: { asks?: true; more?: ReadonlyArray<{ asks?: true }> }): boolean => !!b.asks || !!b.more?.some((x) => x.asks);
