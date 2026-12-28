/**
 * A source in the words of the stored card. What a card says is asked of src/core/org/thread-said.ts now (`cardSays(t)?.text`, `answerTo(m)?.text`),
 * and a guard that finds its readers by the field's own name (`t.reply`, `m.answer?.text`) would no longer see one. It reads its sources through
 * this, so a new reader is found whichever way it is written. Only calls on a plain name are told; what a name was given is not followed.
 */
const ON = String.raw`\(([\w$]+(?:\.[\w$]+|\[[^\]]*\]!?)*)\)`

export const asStored = (source: string): string => source
  .replace(new RegExp(String.raw`\bcardSays${ON}[?!]?\.text\b`, 'g'), '$1.reply')
  .replace(new RegExp(String.raw`\bcardSays${ON}[?!]?\.at\b`, 'g'), '$1.replyAt')
  .replace(new RegExp(String.raw`\bcardSays${ON}[?!]?`, 'g'), '$1.reply')
  .replace(new RegExp(String.raw`\banswerTo${ON}\?\.`, 'g'), '$1.answer?.')
  .replace(new RegExp(String.raw`\banswerTo${ON}!\.`, 'g'), '$1.answer.')
  .replace(new RegExp(String.raw`\b(?:answerTo|markedAnswer)${ON}!?`, 'g'), '$1.answer')
