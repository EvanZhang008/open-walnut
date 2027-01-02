/**
 * The user's last answer on a thread, in one line: "Chose Larch", with the words sent with it, or "Replied: <the words>". A lighter
 * card (threads_light_card) says it in its head till the agent writes anew (thread-tldr.ts), folded or open.
 */
import { useMemo } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { lastDecided } from '../../../../src/core/org/thread-line-over';
import { pickLabelOf } from '../../../../src/core/org/thread-repick';
import { firstWords } from './card-field-target';
import { answersIn, besidePick } from './decision-answer';
import { useLightCard } from './light-card';
import { choseWord, REPLIED_WORD } from './stay-words';
import { picturesWord } from './stay-words-sent';
import { hisWords } from './thread-card-text';

/** More words than any line holds: the line cuts them itself. */
const WORDS = 40;

export interface LastAnswer { says: string; at: string }

/** What was answered last on `t`, and when; none: nothing was, or it did not reach the agent. */
export function lastAnswerOf(t: OrgThread): LastAnswer | undefined {
  const r = lastDecided(t);
  if (!r) return undefined;
  const pick = pickLabelOf(r, t), m = answersIn(t).get(r)?.[0], did = pick ? choseWord(pick) : REPLIED_WORD;
  const words = m && (firstWords(besidePick(hisWords(m, t), pick), WORDS) || (m.images?.length ? picturesWord(m.images.length) : ''));
  return { says: words ? `${did}: ${words}` : did, at: r.acted.at };
}
/** The same for the line of a lighter card; today's card has none. */
export function useLastAnswer(t: OrgThread | null | undefined): LastAnswer | undefined {
  const on = useLightCard();
  return useMemo(() => (on && t ? lastAnswerOf(t) : undefined), [on, t]);
}
