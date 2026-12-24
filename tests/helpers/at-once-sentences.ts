/**
 * Sentences of the default instructions as they read today, for tests that change one: the one an entry
 * of src/core/sessions/at-once-rules.ts declares, or any other. Taken from the text, never copied into a
 * test, so rewording the instructions fails a test only when an entry no longer finds its rule.
 */
import { AT_ONCE_RULES, opensWith } from '../../src/core/sessions/at-once-rules.js'
import { sentencesOf } from '../../src/core/sessions/instruction-diff.js'

const unlisted = (s: string) => s.replace(/^\s*(?:[-*]\s+)?/, '')
const allOf = (text: string) => text.split('\n').flatMap(sentencesOf).map(unlisted)
const declared = (s: string) => AT_ONCE_RULES.some((r) => opensWith(s, r))

/** What to do when no sentence opens with an entry's words. */
export const repoint = (id: string): string => {
  const rule = AT_ONCE_RULES.find((r) => r.id === id)
  return `src/core/sessions/at-once-rules.ts: no sentence opens with the words of the entry '${id}' ("${rule?.opening}"). `
    + 'Point its opening at the sentence that carries the rule now; remove the entry only if the rule itself is gone.'
}

/** The sentences of `text` the entry `id` declares. */
export const atOnceSentences = (text: string, id: string): string[] => allOf(text).filter((s) => AT_ONCE_RULES.some((r) => r.id === id && opensWith(s, r)))
/** The one sentence of `text` the entry `id` declares. */
export function atOnceSentence(text: string, id: string): string {
  const [found] = atOnceSentences(text, id)
  if (!found) throw new Error(repoint(id))
  return found
}

const inLongBullets = (text: string, wanted: (line: string[]) => string[]): string[] =>
  text.split('\n').filter((l) => l.startsWith('- ') && l.length >= 400).map(sentencesOf)
    .flatMap((line) => wanted(line.slice(1))).filter((s) => s.endsWith('.') && text.split(s).length === 2)
/** Every sentence of the long bullets of `text`, but the one each opens with. */
export const bulletSentences = (text: string): string[] => inLongBullets(text, (line) => line)
/** Those a change of which waits for the day's notice: no declared rule, and in no line that is one whole. */
export const plainSentences = (text: string): string[] => {
  const whole = AT_ONCE_RULES.filter((r) => r.line)
  const lines = text.split('\n').filter((l) => sentencesOf(l).some((s) => whole.some((r) => opensWith(s, r))))
  return inLongBullets(text, (line) => line.filter((s) => !declared(s))).filter((s) => !lines.some((l) => l.includes(s)))
}
