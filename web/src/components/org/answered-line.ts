/**
 * The one line a decision he answered folds to (2026-12-26, the user's lead: the reply under it repeats what he asked, so the
 * whole question over it is not wanted): the question, and at its end what he answered. One line for each decision, never a
 * count of them; drawn by request-folds.tsx RunFold. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { firstWords } from './card-field-target';
import { besidePick } from './decision-answer';
import type { Each } from './request-each';
import { ACK_WORD, choseWord, REPLIED_WORD } from './stay-words';
import { picturesWord } from './stay-words-sent';
import type { CardBox } from './thread-card-boxes-model';
import { hisWords } from './thread-card-text';

interface Answered { p: Pick<CardBox<OrgThreadMessage>, 'text' | 'answered' | 'chose'>; each: Pick<Each, 'ask' | 'ended'> }
/** More words than any line holds: the line cuts them itself. */
const WORDS = 40;

/** It is a decision, and he answered it: by a pick or in his own words. An older wording of one is none: it is one decision, and one line. */
export const isAnswered = ({ p, each }: Answered): boolean => !!p.answered?.length || (each.ended?.how === 'replied' && !each.ended.reworded);

/** The question it asked, else the first words of what asked it. */
export const askedLine = ({ p, each }: Answered): string => firstWords(each.ask?.trim() || (p.text ?? ''), WORDS);

/** What a line of several says of one at its end: the option he chose, or that his answer did not reach the agent; never his own words, which are in the line, open (2026-12-28, the user, over eight lines of three replies of his: "why so verbose"). */
export const answeredShort = ({ p, each: { ended } }: Answered): string => { const pick = p.chose?.pick ?? ended?.pick; return ended?.lost ?? (pick ? choseWord(pick) : ''); };

/** What he answered: "Chose On Monday", with the words he sent with it, "Replied: <his words>", or how many pictures where he sent those alone. An answer that did not reach the agent says that in its place. */
export function answeredLine(t: OrgThread, { p, each: { ended } }: Answered): string {
  if (ended?.lost) return ended.lost;
  const m = p.answered?.[0], pick = p.chose?.pick ?? ended?.pick, did = pick ? choseWord(pick) : ended?.acked ? ACK_WORD : REPLIED_WORD;
  const words = m && (firstWords(besidePick(hisWords(m, t), pick), WORDS) || (m.images?.length ? picturesWord(m.images.length) : ''));
  return words ? `${did}: ${words}` : did;
}
