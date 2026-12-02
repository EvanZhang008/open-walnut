/**
 * What the safeguard switch says to the USER: its timeline line, the error it hands back. These follow
 * the user's letter language like every sentence Walnut writes for him (walnut-letters/languages.ts;
 * 2026-12-02 org review: the user read an English refusal on his Chinese chat and nothing in Chinese
 * said what Walnut did about it). What it tells the session and the lead stays English (agents read it).
 *
 * A model's name, a flag ([cyber]) and an error a host returned are kept as they came.
 */
import type { ByLang, LetterLang } from '../human-inbox/walnut-letters/languages.js'

export interface SafeguardWords {
  /** The timeline line of a switch: which model, and why. */
  switched: (from: string, to: string, count: number, category?: string) => string
  /** After `switched`: what went to the new model. */
  resent: (n: number) => string
  carryOn: string
  /** The refused streak, as the error leads with it. */
  refused: (count: number, category?: string) => string
  capReached: (max: number) => string
  noneLeft: (tried: string) => string
  /** After the error: what the user can do. */
  nextStep: string
  /** The same, when these words already went out again once and were refused again. */
  nextStepNoCarry: string
  /** The switch could not run (a host away, a stop): `why` is Walnut's code word, kept as is. */
  notSwitched: (count: number, why: string) => string
  /** The switch failed with an error the code returned, kept as it came. */
  couldNotSwitch: (count: number, error: string) => string
  /** Switched, but the note with the words did not go out. */
  noteNotSent: (line: string, error: string) => string
  /** Words that got no answer earlier went out again once the session worked. */
  carried: (n: number) => string
}

const flag = (category?: string) => (category ? ` ([${category}])` : '')
/** One refusal switches a session that family refused lately: "again", not "1 turns in a row". */
const enTimes = (count: number) => (count === 1 ? 'refused this session again' : `refused ${count} turns in a row`)
const zhTimes = (count: number) => (count === 1 ? '再次拒答了这个会话' : `连续拒答了 ${count} 次`)

export const SAFEGUARD_WORDS: ByLang<SafeguardWords> = {
  en: {
    switched: (from, to, count, category) => `Walnut switched this session from ${from} to ${to}: ${from}'s safeguards ${enTimes(count)}${flag(category)}.`,
    resent: (n) => `It resent the ${n === 1 ? 'message' : `${n} messages`} that got no answer.`,
    carryOn: 'It asked the session to carry on.',
    refused: (count, category) => `The model's safeguards ${enTimes(count)}${flag(category)}.`,
    capReached: (max) => `Walnut already switched its model ${max} times today, and the safeguards still refuse it.`,
    noneLeft: (tried) => `Walnut found no other model to move it to (tried: ${tried || 'none'}).`,
    nextStep: 'The words stay owed: Walnut sends them again after the next turn that works. Rephrase the request, or start a new session for this task.',
    nextStepNoCarry: 'Walnut already sent these words again once. Rephrase the request, or start a new session for this task.',
    notSwitched: (count, why) => `The model's safeguards refused ${count} turns in a row, and Walnut did not switch its model (${why}).`,
    couldNotSwitch: (count, error) => `The model's safeguards refused ${count} turns in a row, and Walnut could not switch its model: ${error}`,
    noteNotSent: (line, error) => `${line} Its note to the session could not be sent: ${error}`,
    carried: (n) => `The session works again: Walnut sent it the ${n === 1 ? 'message' : `${n} messages`} the safeguards had refused.`,
  },
  zh: {
    switched: (from, to, count, category) => `Walnut 已把这个会话从 ${from} 换到 ${to}：${from} 的安全检查${zhTimes(count)}${flag(category)}。`,
    resent: (n) => `没得到回答的 ${n} 条消息已重新发出。`,
    carryOn: '已让会话接着做。',
    refused: (count, category) => `模型的安全检查${zhTimes(count)}${flag(category)}。`,
    capReached: (max) => `Walnut 今天已经换了 ${max} 次模型，安全检查仍然拒答。`,
    noneLeft: (tried) => `Walnut 找不到还能换的模型（已试：${tried || '无'}）。`,
    nextStep: '这些话没丢：会话下一次正常回答后，Walnut 会再发一次。也可以换个说法，或为这个任务开一个新会话。',
    nextStepNoCarry: 'Walnut 已经把这些话重发过一次。请换个说法，或为这个任务开一个新会话。',
    notSwitched: (count, why) => `模型的安全检查连续拒答了 ${count} 次，Walnut 没有换模型（${why}）。`,
    couldNotSwitch: (count, error) => `模型的安全检查连续拒答了 ${count} 次，Walnut 换模型失败：${error}`,
    noteNotSent: (line, error) => `${line} 但给会话的说明没能发出：${error}`,
    carried: (n) => `会话恢复正常：Walnut 已把之前被拒的 ${n} 条消息重新发给它。`,
  },
}

export function safeguardWords(lang: LetterLang): SafeguardWords {
  return SAFEGUARD_WORDS[lang] ?? SAFEGUARD_WORDS.en
}
