/**
 * Do these words of his ask for a close? The Threads benchmark's word rule (thread-benchmark-rules.ts
 * closeClass) for the part of a message an agent quoted to close a thread (`user_words`,
 * ThreadClosed.quoted): it tells a close he asked an agent for ("close this", "that one is done",
 * "no longer needed") from one an agent made on a plain reaction of his ("looks good, thanks").
 * It only counts; no close rests on it (the close's own checks are threads-model.ts checkClose and,
 * by a model, thread-seen-check.ts closeAsked).
 *
 * On the safe side, since a wrong yes inflates the number he asked for (review 2026-12-17):
 *   - a question is no request ("is it done?", "how close are we", a Chinese question particle),
 *     unless it is a request in the form of one ("can you close this?");
 *   - a negated close is none ("not done yet", "don't close it", "no need to close");
 *   - a verb of work (remove, delete, drop, finish, clean up) counts only with the thread as its
 *     object (it, this, that, them, this thread, these cards): "remove the debug flag" is work he
 *     asks for, not a close;
 *   - "close" counts as an order (close it, please close, you can close), never as "close to".
 * English and Chinese. Pure.
 */

const OBJ = String.raw`(?:it|this|that|them|these|those|both|all(?:\s+of\s+(?:it|them|these|those))?|(?:this|that|the|these|those|all|both)\s+(?:\w+\s+)?(?:one|ones|thread|threads|card|cards))`;
const DONE = String.raw`(?:done|finished|completed|complete|resolved|settled|closed)`;
const CLOSE = String.raw`(?:close|archive|dismiss)\b(?!\s+(?:to|enough)\b)`;
const WORK = String.raw`(?:remove|delete|drop|clear|kill|trash|finish|complete|wrap\s+up|clean\s*up)`;

const YES_EN = new RegExp([
  // An order to close, archive or dismiss: with the thread as its object, at the start, or after a word that makes it an order.
  String.raw`\b(?:close|archive|dismiss)\s+(?:out\s+|up\s+)?${OBJ}\b`,
  String.raw`^(?:(?:ok|okay|yes|yeah|sure|great|thanks|please|pls|then|now)[\s,.!]+)*${CLOSE}`,
  String.raw`\b(?:can|could|may|should|please|pls|then|just|go\s+ahead\s+and|let'?s)\s+(?:just\s+|now\s+|all\s+)?${CLOSE}`,
  // A verb of work, only with the thread as its object.
  String.raw`\b${WORK}\s+${OBJ}\b`,
  String.raw`\b(?:clean|clear|wrap)\s+${OBJ}\s+(?:up|out)\b`,
  String.raw`\bmark\s+${OBJ}\s+(?:as\s+)?${DONE}\b`,
  // It is done.
  String.raw`\b(?:is|are|it'?s|that'?s|this\s+is|we\s+are|we'?re|all|already|now)\s+(?:all\s+|now\s+|already\s+)?${DONE}\b`,
  String.raw`^(?:all\s+)?done\b`,
  String.raw`\b(?:we'?re|we\s+are|i'?m|i\s+am|that'?s|it'?s|all)\s+good\s+(?:here|now|on\s+this|with\s+(?:this|that|it))\b`,
  // No longer wanted.
  String.raw`\bno\s+longer\s+(?:needed|wanted|relevant|valid|an?\s+issue)\b`, String.raw`\bnot\s+needed\b`, String.raw`\b(?:don'?t|do\s+not)\s+need\s+${OBJ}\b`,
  String.raw`\bnever\s?mind\b`, String.raw`\bforget\s+(?:it|this|that|about\s+(?:it|this|that))\b`,
].join('|'), 'i');

/** A close said not to be: "not done", "don't close", "never finished", "isn't resolved", "no need to close". */
const NO_EN = new RegExp([
  String.raw`\b(?:not|don'?t|do\s+not|doesn'?t|isn'?t|aren'?t|wasn'?t|never|hasn'?t|haven'?t)\s+(?:\w+\s+){0,2}(?:close|archive|dismiss|remove|delete|drop|finish|complete|${DONE})\b`,
  String.raw`\bno\s+need\s+to\s+(?:close|archive|dismiss|remove|delete|drop)\b`,
].join('|'), 'i');
/** A question by its first word, with or without a question mark (he types fast, or speaks). */
const ASKS_EN = /^(?:is|are|was|were|did|does|has|have|what|why|how|when|where|who|which)\s/i;
/** A request in the form of a question: "can you close this?", "please archive it?". */
const REQUEST_EN = new RegExp(String.raw`\b(?:(?:can|could|would|will)\s+(?:you|u|we)\s+(?:please\s+|pls\s+|just\s+|go\s+ahead\s+and\s+)?|(?:please|pls)\s+)(?:close|archive|dismiss|mark|${WORK})\b`, 'i');

const ZH_OBJ = '(?:\u8fd9\u4e2a|\u90a3\u4e2a|\u8fd9\u4e9b|\u90a3\u4e9b|\u8fd9\u6761|\u90a3\u6761|\u5b83\u4eec|\u5b83)'; // this one, that one, these, those, them, it
const ZH_THREAD = '(?:\u7ebf\u7a0b|\u5361\u7247|thread|card)';
const ZH_END = '(?:\u5427|\u4e86|\u6389|$|[\\s,.!\uff0c\u3002\uff01])'; // a closing particle, the end, a stop
const ZH_VERB = '(?:\u5220|\u6e05)(?:\u6389|\u9664|\u7406)*'; // delete, clear
const YES_ZH = new RegExp([
  '\u5173(?:\u6389|\u95ed|\u4e86|\u4e0a)', // close it
  '(?:\u53ef\u4ee5|\u5e2e\u6211|\u90fd|\u76f4\u63a5|\u5168\u90e8)\u5173', // you can close, close it for me, close them all
  '\u5f52\u6863', // archive
  // Delete or clear, only with the thread as its object, either side of the verb.
  `${ZH_VERB}${ZH_OBJ}?${ZH_THREAD}`,
  `${ZH_VERB}${ZH_OBJ}${ZH_END}`,
  `${ZH_OBJ}${ZH_THREAD}?(?:\u90fd|\u5168)?${ZH_VERB}${ZH_END}`,
  // already finished, this one is done
  `(?:\u5df2\u7ecf|\u90fd|${ZH_OBJ}|${ZH_THREAD})(?:\u5df2\u7ecf|\u90fd)?(?:\u5b8c\u6210|\u7ed3\u675f|\u641e\u5b9a)\u4e86?`,
  '^(?:\u5b8c\u6210|\u7ed3\u675f|\u641e\u5b9a)\u4e86',
  `(?:${ZH_OBJ}|\u8fd9\u6837)(?:\u5c31)?(?:\u53ef\u4ee5|\u884c|\u597d)\u4e86`, // this one is fine now
  '\u4e0d\u7528\u4e86', // no need any more
  '\u4e0d\u9700\u8981\u4e86', // not needed any more
  '\u7b97\u4e86', // forget it
].join('|'), 'i');
/** A close said not to be: do not, no need to, not yet, cannot, before a close word. */
const NO_ZH = /(?:\u4e0d\u8981|\u4e0d\u7528|\u4e0d\u5fc5|\u4e0d\u9700\u8981|\u5148\u522b|\u522b|\u8fd8\u6ca1|\u6ca1\u6709|\u6ca1|\u4e0d\u80fd)(?:\u6025\u7740|\u5148)?(?:\u5173|\u5220|\u6e05|\u5f52\u6863|\u5b8c\u6210|\u7ed3\u675f|\u641e\u5b9a)/;
/** A question: the particles at a clause's end, or "done or not". */
const ASKS_ZH = /[\u5417\u4e48](?:$|[\s,.!?\uff0c\u3002\uff01])|\u4e86\u6ca1|\u6709\u6ca1\u6709|\u662f\u5426|\u662f\u4e0d\u662f/;
const REQUEST_ZH = /(?:\u5e2e\u6211|\u9ebb\u70e6|\u8bf7)(?:\u628a)?.{0,6}(?:\u5173|\u5220|\u6e05|\u5f52\u6863)/;

/** `words` (the part of his message an agent quoted) ask for a close. Pure. */
export function asksToClose(words: string): boolean {
  const s = words.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!s || NO_EN.test(s) || NO_ZH.test(s)) return false;
  const question = s.includes('?') || ASKS_EN.test(s) || ASKS_ZH.test(s);
  if (question && !REQUEST_EN.test(s) && !REQUEST_ZH.test(s)) return false;
  return YES_EN.test(s) || YES_ZH.test(s);
}

/** The ends of a sentence in his words as keyed (thread-question.ts wordsKey: one line, full-width marks folded). */
const STOP = /[.!?;\u3002]/;

/**
 * The sentences of his the quote `[from, to)` is in, of a message's words as keyed (wordsKey): the
 * rule reads what he said around the words an agent picked, to the sentence's end (its question mark
 * too), never the rest of the message ("looks good, thanks. Next, remove the debug flag": quoting
 * the thanks reads the thanks). `floor`: where his own words begin in a card answer (before it is the
 * ask the agent wrote). Undefined when the span is not in the words. Pure.
 */
export function quotedSentences(key: string, from: number, to: number, floor = 0): string | undefined {
  if (!(from >= 0 && to > from && to <= key.length)) return undefined;
  const low = from >= floor ? floor : 0;
  let start = from;
  while (start > low && !STOP.test(key[start - 1])) start--;
  let end = to;
  while (end < key.length && !STOP.test(key[end - 1])) end++;
  while (end < key.length && STOP.test(key[end])) end++;
  return key.slice(start, end).trim();
}
