/**
 * The mark an answer slot carries once it is a reply (thread-requests.ts RequestFields.answerFiled):
 * its time and a hash of its words, so new words written at the same time (a turn's part replaced by
 * its result) are filed too (review round 3, R3-1). A leaf, so the old card's reader of a correction
 * (thread-answer-replaced.ts, imported by thread-view.ts) reads it without the requests layer, which
 * imports thread-view.ts. Pure.
 */
export function answerMark(a: { at: string; text: string }): string {
  let h = 5381;
  for (let i = 0; i < a.text.length; i++) h = ((h * 33) ^ a.text.charCodeAt(i)) >>> 0;
  return `${a.at}#${h.toString(36)}`;
}
