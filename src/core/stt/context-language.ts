/**
 * Which language a transcription came back in, counted the way speech is: one
 * unit per Chinese character (or kana) and one per English word.
 *
 * Why: Qwen3-ASR sometimes writes a Chinese take as an English translation,
 * which can also get the meaning wrong. A single word of the context list can
 * trigger it, and so can the last piece of a phone take, which may start
 * mid-sentence on English words. Heard again with the language set to Chinese,
 * such a take comes back as said; a take spoken in English stays English.
 *
 * It can also translate only part of a take: English sentences first, then a
 * line in Chinese, so the take as a whole does not read as English. Mixed speech
 * is expected to have only short runs of English words between Chinese ones,
 * while a translated stretch is a paragraph, so a long run marks a translation.
 */

const CJK_CHAR = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/gu
const LATIN_WORD = /[A-Za-z][A-Za-z']*/g

/** Share of the text's units that are CJK characters, with the unit count. */
export function cjkShare(text: string): { share: number; units: number } {
  const cjk = text.match(CJK_CHAR)?.length ?? 0
  const latin = text.match(LATIN_WORD)?.length ?? 0
  const units = cjk + latin
  return { share: units ? cjk / units : 0, units }
}

/** A sentence or more of English with next to no Chinese in it. */
export function readAsEnglish(text: string): boolean {
  const { share, units } = cjkShare(text)
  return units >= 6 && share < 0.2
}

/** Mostly Chinese, the English words of mixed speech included. */
export function readAsChinese(text: string): boolean {
  const { share, units } = cjkShare(text)
  return units >= 4 && share >= 0.5
}

/** The most English words in a row with no Chinese between them. */
export function longestEnglishRun(text: string): number {
  let best = 0
  let run = 0
  for (const unit of text.match(/[A-Za-z][A-Za-z']*|[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/gu) ?? []) {
    run = /^[A-Za-z]/.test(unit) ? run + 1 : 0
    if (run > best) best = run
  }
  return best
}

/** English words in a row that mark a translated stretch inside a Chinese take. */
export const TRANSLATED_RUN_WORDS = 30

/** Worth hearing again as Chinese: all English, or Chinese with a paragraph of English in it. */
export function mayBeTranslated(text: string): boolean {
  if (readAsEnglish(text)) return true
  return (text.match(CJK_CHAR)?.length ?? 0) > 0 && longestEnglishRun(text) >= TRANSLATED_RUN_WORDS
}

/** The Chinese hearing is the take as said: Chinese, and clearly more of it than the first. */
export function chineseHearingWins(first: string, zh: string): boolean {
  return readAsChinese(zh) && cjkShare(zh).share >= cjkShare(first).share + 0.15
}
