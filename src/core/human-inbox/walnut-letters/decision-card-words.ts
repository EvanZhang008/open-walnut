/**
 * The line under the title and the description of a decision letter's card (letter-threads.ts), written as
 * the card opens: Walnut opens it, so no task writes them (2026-12-25: they were missing, and the task
 * whose card it is had to fill them in by hand). The description outlives the answer, so it says what the card is and
 * never that it still asks, nor the question, which is the card's title.
 */
import { latestFits } from '../../../lib/thread-latest.js';
import type { ByLang, LetterLang } from './languages.js';

export interface CardLabel { tldr: string; description: string }
interface Option { label: string; recommended?: boolean }

const WORDS: ByLang<{ pick: (options: string) => string; pickOf: (n: number, best?: string) => string; reply: string; description: (task: string) => string }> = {
  en: {
    pick: (options) => `Waits for your pick: ${options}`,
    pickOf: (n, best) => `Waits for your pick of ${n}${best ? `; recommended: ${best}` : ''}`,
    reply: 'Waits for your answer',
    description: (task) => `A decision for the task "${task}", which wrote you a letter about it.\nDone when: you answer on this card or in its letter, and the task goes on.`,
  },
  zh: {
    pick: (options) => `等你选：${options}`,
    pickOf: (n, best) => `等你选，共 ${n} 个选项${best ? `，推荐：${best}` : ''}`,
    reply: '等你回答',
    description: (task) => `任务「${task}」要的一个决定，它为这件事给你写了信。\n做好的样子：你在这张卡上或那封信里回答了，任务接着做。`,
  },
};

/** `task`: the title of the task that sent the letter. The line always fits a card whole. Pure. */
export function decisionCardLabel(lang: LetterLang, letter: { options: readonly Option[] }, task: string): CardLabel {
  const w = WORDS[lang];
  const options = [...letter.options].sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended));
  const best = options.find((o) => o.recommended)?.label;
  const lines = options.length ? [w.pick(options.map((o) => o.label).join(' / ')), w.pickOf(options.length, best), w.pickOf(options.length)] : [w.reply];
  return { tldr: lines.find((l) => latestFits(l)) ?? lines.at(-1)!, description: w.description(task) };
}
