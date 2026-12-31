/**
 * What an answer in words says when it is an option and his own words with it: the option's label, and under it
 * what he had typed for that decision (answer-fields.tsx). Written here and read back here, so the page that sent
 * one message says both parts of it: the option marked, his words where he typed them (stay-sent.ts). Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import type { LeaveHow } from './thread-left';
import { isDecisionAck } from '../../../../src/core/org/decision-ack';
import { optionWithin } from '../../../../src/core/org/thread-repick';

/** The one message of an option and his words. */
export const optionWithWords = (label: string, words: string): string => (words.trim() ? `${label}\n\n${words.trim()}` : label);

/** An answer that picks an option, in its two parts. Pure. */
export function optionAndWords(said: string): { label: string; words: string } {
  const i = said.indexOf('\n\n');
  return i < 0 ? { label: said, words: '' } : { label: said.slice(0, i), words: said.slice(i + 2) };
}

/** What his answer was, whichever way the decision was asked (the task's own options, a decision letter's, a Board choice's): the option he picked (`pick`, its label in `text`) with the words of his own that went with it, or his words alone. `pressed`: he pressed it, or ticked those `said` joins; else a label he typed whole is his choice, as the server keeps it (optionWithin). Said otherwise, the card would read "Replied" till it is drawn anew and "Chose" after. Pure. */
export function pressSaid(row: Pick<OrgThread, 'options' | 'letter' | 'choice'>, how: LeaveHow, said?: string, pressed = how === 'choice'): { text: string; pick?: true; words?: string } {
  const text = said?.trim() ?? '';
  // His Acknowledge of the question picks nothing and says nothing of his own.
  if (isDecisionAck(text)) return { text: '' };
  if (pressed) { const { label, words } = optionAndWords(text); return { text: label, pick: true, ...(words ? { words } : {}) }; }
  const labels = [...(row.options ?? []), ...(row.letter?.options ?? []), ...(row.choice?.options ?? [])].map((o) => o.label);
  const named = how === 'answer' || how === 'reply' ? optionWithin(text, labels) : undefined;
  return named === undefined ? { text } : { text: named, pick: true };
}
