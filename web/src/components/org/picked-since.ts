/**
 * He answered a question on a card and then picked an option of it in another window: the card he answered on stands greyed
 * with his first answer, and what he chose last is what it must say. The one reading of that, from the thread as it is: by the
 * greyed box (thread-decided.ts), by the stay that holds the card (ack-stay-draw.ts settleStays) and by the Time view, which leaves out what that box says (thread-time-model.ts). His words are never compared.
 */
import type { OrgThread } from '@/api/org-threads';
import { personsReply } from '../../../../src/core/org/thread-answer-facts';
import { pickOf, type RepickThread } from '../../../../src/core/org/thread-repick';
import { answersIn, besidePick } from './decision-answer';
import { asAsked } from './kept-question';
import type { StaySent } from './stay-sent';

/** The ids his answer to the question `row` asks him names it by. */
export const askIdsOf = (row: OrgThread): (string | undefined)[] => [asAsked(row).askId, row.ask_id, row.heldAsk?.id];

/** The option he picked last on the question `row` asked him, and the message it is, where `t` has it from another one than his first answer since that row; undefined: that answer stands. Pure. */
function pickSince(row: OrgThread, t: OrgThread): ReturnType<typeof pickOf> {
  const ids = askIdsOf(row), had = new Set(row.messages.map((m) => m.id));
  for (const [ask, said] of answersIn(t)) {
    if (!ask.askId || !ids.includes(ask.askId)) continue;
    const first = said.filter((m) => !had.has(m.id) && personsReply(m)).sort((a, b) => a.at.localeCompare(b.at))[0];
    const last = first && pickOf(ask, t as RepickThread);
    if (last && last.by.id !== first.id && !had.has(last.by.id)) return last;
  }
  return undefined;
}

/** That pick, as a send of his. Pictures that went with it stand with their own message, and its words with them. Pure. */
export function pickedSince(row: OrgThread, t: OrgThread): StaySent | undefined {
  const last = pickSince(row, t);
  if (!last) return undefined;
  const said = last.by.text ?? '', words = last.by.images?.length ? said : besidePick(said, last.label);
  return { text: last.label, pictures: 0, pick: true, accepted: true, ...(words !== said && words.trim() ? { words: words.trim() } : {}) };
}

/** The message of his that the question `row` asked him says once he answered it, of those `t` has and did not (`had`) then: what he picked last, else his first. An agent's is never his. Pure. */
export const saidByAnswer = (row: OrgThread, had: ReadonlySet<string>, t: OrgThread): string | undefined => pickSince(row, t)?.by.id ?? t.messages.find((m) => !had.has(m.id) && personsReply(m))?.id;
