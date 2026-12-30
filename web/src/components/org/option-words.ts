/**
 * What an answer in words says when it is an option and his own words with it: the option's label, and under it
 * what he had typed for that decision (answer-fields.tsx). Written here and read back here, so the page that sent
 * one message says both parts of it: the option marked, his words where he typed them (stay-sent.ts). Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import type { LeaveHow } from './thread-left';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';

/** The one message of an option and his words. */
export const optionWithWords = (label: string, words: string): string => (words.trim() ? `${label}\n\n${words.trim()}` : label);

/** An answer that picks an option, in its two parts. Pure. */
export function optionAndWords(said: string): { label: string; words: string } {
  const i = said.indexOf('\n\n');
  return i < 0 ? { label: said, words: '' } : { label: said.slice(0, i), words: said.slice(i + 2) };
}

/** What his answer was, whichever way the decision was asked (the task's own options, a decision letter's, a Board choice's): the option he picked (`pick`, its label in `text`; a click, or an answer whose words are one of the card's options) with the words of his own that went with it, or his words alone. Pure. */
export function pressSaid(row: Pick<OrgThread, 'options' | 'letter' | 'choice'>, how: LeaveHow, said?: string): { text: string; pick?: true; words?: string } {
  const text = said?.trim() ?? '';
  // His Acknowledge of the question picks nothing and says nothing of his own.
  if (isDecisionAck(text)) return { text: '' };
  const { label, words } = optionAndWords(text);
  const labels = [...(row.options ?? []), ...(row.letter?.options ?? []), ...(row.choice?.options ?? [])].map((o) => o.label);
  if (how !== 'choice' && !(how === 'answer' && labels.includes(label))) return { text };
  return { text: label, pick: true, ...(words ? { words } : {}) };
}
