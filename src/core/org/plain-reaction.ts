/**
 * A message of his that only reacts to what the node said ("looks good, thanks", "ok, got it"), read
 * by rule, never by a model (threads_reply_is_card, review round 3, S4). With the switch in force a
 * message that is not one is filed as reading nothing before it (threads-model.ts readsNothingNow),
 * and a holding answer is not owed past one (thread-answer-facts.ts mayFillHeld). The older, narrower
 * reading (thread-question.ts isPlainReaction) still decides everything the switch does not reach.
 *
 * A plain reaction is short (at most REACTION_MAX characters), asks nothing (no question mark), holds
 * at least one approval or thanks phrase, and nothing is left once those phrases, the filler words,
 * a tester's label and the punctuation are taken out. No imports: the web bundles it through
 * thread-answer-facts.ts.
 *
 * The phrases are the class, not one sample (QA 2026-12-10: an "ok, thanks" carrying the label a
 * tester puts on every message of a data copy was numbered as a new request with a reply box): the
 * common acknowledgements and thanks in both languages he writes, and short mixes of the two.
 * tests/core/org/plain-reaction.test.ts holds the rows each way.
 */

/** The longest message that may still be a plain reaction. */
export const REACTION_MAX = 60;

/** Approval and thanks phrases, English (whole words). */
const APPROVAL = [
  'thank you very much', 'thank you so much', 'thanks very much', 'thanks so much', 'thanks a lot', 'thank you',
  'that works', 'looks good', 'sounds good', 'all good', 'got it', 'works', 'thanks', 'thank', 'thx', 'ty',
  'much appreciated', 'appreciate it', 'appreciated', 'thank u', 'makes sense', 'no problem', 'no worries', 'will do',
  'well done', 'good job', 'great job', 'nice one', 'all right', 'i see', 'gotcha', 'understood', 'alright', 'cheers',
  'awesome', 'excellent', 'wonderful', 'brilliant', 'roger', 'right', 'okie', 'okey', 'np',
  'okay', 'ok', 'kk', 'k', 'yes', 'yep', 'yeah', 'sure', 'fine', 'good', 'great', 'nice', 'cool', 'perfect',
  'lgtm', 'done', 'noted', 'thanks again', 'thank you again',
];
/** The same in Chinese (as escapes: the repository keeps ASCII source). */
const APPROVAL_ZH = [
  '\u592a\u597d\u4e86', '\u77e5\u9053\u4e86', '\u660e\u767d\u4e86', '\u6ca1\u95ee\u9898', '\u8f9b\u82e6\u4e86',
  '\u597d\u7684', '\u597d\u561e', '\u53ef\u4ee5', '\u6536\u5230', '\u8c22\u8c22', '\u591a\u8c22', '\u611f\u8c22',
  '\u660e\u767d', '\u5b8c\u6210', '\u641e\u5b9a', '\u4e0d\u9519', '\u5f88\u597d', '\u662f\u7684', '\u5bf9\u7684',
  // "thank you" (two forms) / "thanks a lot" / "thanks so much" / "understood" / "got it" / "ok" (two soft forms) /
  // "thanks for the work" / "perfect" / "impressive"
  '\u8c22\u8c22\u4f60', '\u8c22\u8c22\u60a8', '\u975e\u5e38\u611f\u8c22', '\u592a\u611f\u8c22', '\u4e86\u89e3', '\u61c2\u4e86',
  '\u597d\u6ef4', '\u597d\u54d2', '\u8f9b\u82e6', '\u5b8c\u7f8e', '\u5389\u5bb3',
  // "thanks" (one character) / "like" / "great"
  '\u8c22', '\u8d5e', '\u68d2',
  '\u597d', '\u884c', '\u5bf9', '\u55ef',
  // "ok" with the soft particle: the particle alone asks ("done ne"), so only this whole form reads as one.
  '\u597d\u7684\u5462',
];
/** Words that carry nothing of their own beside an approval. */
// Never a word that turns an approval into an ask ("yes, again", "done again", "so done": review r1, M1).
const FILLER = ['to me', 'for me', "that's", "it's", 'that', 'it', 'this', 'all', 'now', 'then', 'very'];
/** Chinese particles that carry nothing of their own beside an approval. */
// Never the question particle ("done ne" asks whether it is done: review r1, M1); "ok ne" is a phrase of its own.
const FILLER_ZH = ['\u4e86', '\u554a', '\u5440', '\u5427', '\u54c8', '\u5566', '\u54e6', '\u5662', '\u563f'];
/**
 * The label a tester puts on his messages on a copy of data ("(test data)", "[test]", and the same in
 * Chinese, in either bracket form): it says nothing of the message.
 */
const TEST_LABEL = /[([\uff08\u3010]\s*(?:test(?: data)?|\u6d4b\u8bd5(?:\u6570\u636e)?)\s*[)\]\uff09\u3011]/g;
/** Approving emoji: thumbs up, OK hand, check marks, folded hands, party, heart, hundred, smiles, clapping, raised hands, a handshake. */
const EMOJI = /\ud83d\udc4d|\ud83d\udc4c|\u2705|\u2714|\ud83d\ude4f|\ud83c\udf89|\u2764|\ud83d\udcaf|\ud83d\ude0a|\ud83d\ude42|\ud83d\ude00|\ud83d\ude01|\ud83d\ude03|\ud83d\ude04|\u263a|\ud83e\udd70|\ud83d\udc4f|\ud83d\ude4c|\ud83e\udd1d/g;
/** What an emoji may carry: the emoji presentation selector and a skin tone. */
const EMOJI_MODIFIER = /\ufe0f|\ud83c[\udffb-\udfff]/g;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
/** Longest first, so a shorter phrase never splits a longer one ("thank" in "thank u"). */
const longestFirst = (words: readonly string[]): string[] => [...words].sort((a, b) => b.length - a.length);
const wholeWords = (words: readonly string[]): RegExp => new RegExp(String.raw`(?<![a-z0-9'])(?:${longestFirst(words).map(escape).join('|')})(?![a-z0-9'])`, 'g');
const APPROVAL_RE = wholeWords(APPROVAL);
const APPROVAL_ZH_RE = new RegExp(longestFirst(APPROVAL_ZH).join('|'), 'g');
const FILLER_RE = wholeWords(FILLER);
const FILLER_ZH_RE = new RegExp(FILLER_ZH.join('|'), 'g');
/** A question mark, ASCII or full width. */
const ASKS = /[?\uff1f]/;
/** Punctuation and spacing, ASCII and the full-width forms a Chinese keyboard types. */
const PUNCT = /[\s.,;:!~\-()'"\u3001\u3002\uff0c\uff01\uff1b\uff1a\u2026\uff5e]+/g;

/** `text` only reacts to what came before it: an ok, a thanks, a "looks good" (the rule above). Pure. */
export function readsAsPlainReaction(text: string): boolean {
  const s = text.normalize('NFKC').toLowerCase().replace(TEST_LABEL, ' ').trim();
  if (!s || s.length > REACTION_MAX || ASKS.test(s)) return false;
  let approved = false;
  const take = (re: RegExp) => (x: string): string => x.replace(re, () => { approved = true; return ' '; });
  const left = [take(APPROVAL_RE), take(APPROVAL_ZH_RE), take(EMOJI)]
    .reduce((x, f) => f(x), s)
    .replace(EMOJI_MODIFIER, '')
    .replace(FILLER_RE, ' ')
    .replace(FILLER_ZH_RE, ' ')
    .replace(PUNCT, '');
  return approved && left === '';
}
