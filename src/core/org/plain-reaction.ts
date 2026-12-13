/**
 * A message of his that only reacts to what the node said ("looks good, thanks", "ok, got it"), read
 * by rule, never by a model (threads_reply_is_card, review round 3, S4). With the switch in force a
 * message that is not one is filed as reading nothing before it (threads-model.ts readsNothingNow),
 * and a holding answer is not owed past one (thread-answer-facts.ts mayFillHeld). The older, narrower
 * reading (thread-question.ts isPlainReaction) still decides everything the switch does not reach.
 *
 * A plain reaction is short (at most REACTION_MAX characters), asks nothing (no question mark), holds
 * at least one approval or thanks phrase, and nothing is left once those phrases, the filler words
 * and the punctuation are taken out. No imports: the web bundles it through thread-answer-facts.ts.
 */

/** The longest message that may still be a plain reaction. */
export const REACTION_MAX = 60;

/** Approval and thanks phrases, English (whole words). Longer phrases first, so a shorter one never splits them. */
const APPROVAL = [
  'thank you very much', 'thank you so much', 'thanks very much', 'thanks so much', 'thanks a lot', 'thank you',
  'that works', 'looks good', 'sounds good', 'all good', 'got it', 'works', 'thanks', 'thank', 'thx', 'ty',
  'okay', 'ok', 'kk', 'k', 'yes', 'yep', 'yeah', 'sure', 'fine', 'good', 'great', 'nice', 'cool', 'perfect',
  'lgtm', 'done', 'noted',
];
/** The same in Chinese (as escapes: the repository keeps ASCII source). Longer first. */
const APPROVAL_ZH = [
  '\u592a\u597d\u4e86', '\u77e5\u9053\u4e86', '\u660e\u767d\u4e86', '\u6ca1\u95ee\u9898', '\u8f9b\u82e6\u4e86',
  '\u597d\u7684', '\u597d\u561e', '\u53ef\u4ee5', '\u6536\u5230', '\u8c22\u8c22', '\u591a\u8c22', '\u611f\u8c22',
  '\u660e\u767d', '\u5b8c\u6210', '\u641e\u5b9a', '\u4e0d\u9519', '\u5f88\u597d', '\u662f\u7684', '\u5bf9\u7684',
  '\u597d', '\u884c', '\u5bf9', '\u55ef',
];
/** Words that carry nothing of their own beside an approval. */
const FILLER = ['to me', 'for me', 'that', 'it', 'this', 'all', 'now', 'then'];
/** Chinese particles that carry nothing of their own beside an approval. */
const FILLER_ZH = ['\u4e86', '\u554a', '\u5440', '\u5427', '\u54c8', '\u5566', '\u54e6'];
/** Approving emoji: thumbs up, OK hand, check marks, folded hands, party, heart, hundred, a smile. */
const EMOJI = /\ud83d\udc4d|\ud83d\udc4c|\u2705|\u2714|\ud83d\ude4f|\ud83c\udf89|\u2764|\ud83d\udcaf|\ud83d\ude0a|\ud83d\ude42/g;
/** What an emoji may carry: the emoji presentation selector and a skin tone. */
const EMOJI_MODIFIER = /\ufe0f|\ud83c[\udffb-\udfff]/g;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
const wholeWords = (words: readonly string[]): RegExp => new RegExp(String.raw`(?<![a-z0-9'])(?:${words.map(escape).join('|')})(?![a-z0-9'])`, 'g');
const APPROVAL_RE = wholeWords(APPROVAL);
const APPROVAL_ZH_RE = new RegExp(APPROVAL_ZH.join('|'), 'g');
const FILLER_RE = wholeWords(FILLER);
const FILLER_ZH_RE = new RegExp(FILLER_ZH.join('|'), 'g');
/** A question mark, ASCII or full width. */
const ASKS = /[?\uff1f]/;
/** Punctuation and spacing, ASCII and the full-width forms a Chinese keyboard types. */
const PUNCT = /[\s.,;:!~\-()'"\u3001\u3002\uff0c\uff01\uff1b\uff1a\u2026\uff5e]+/g;

/** `text` only reacts to what came before it: an ok, a thanks, a "looks good" (the rule above). Pure. */
export function readsAsPlainReaction(text: string): boolean {
  return onlyPhrases(text, [APPROVAL_RE, APPROVAL_ZH_RE, EMOJI]);
}

/**
 * Thanks and receipt phrases, English (whole words) and Chinese (escapes: thanks, many thanks, received,
 * understood, got it): the words of his act on an answer (threads_settle_seen_own, threads-model.ts
 * actOnAnswered). A bare consent word (yes, sure, ok, fine, done) is none: it may say yes to something.
 * Every way he says he has it counts, several in a row too ("ok, understood, thanks.": QA r33, the
 * receipt word "understood" was missing in English). Chinese, longer first: understood (three forms),
 * thanks for the trouble, thanks, many thanks, grateful, received, got it (two forms), know, understand,
 * and the bare thank character, which takes the particles after it ("thanks la"); every Chinese phrase
 * must take the whole message with the companions (onlyPhrases), so "do not know" is never his act.
 */
const THANKS = [
  'thank you very much', 'thank you so much', 'thanks very much', 'thanks so much', 'much appreciated', 'appreciate it',
  'thanks a lot', 'thanks again', 'many thanks', 'thank you', 'thank u', 'makes sense', 'appreciated', 'understood',
  'got it', 'thanks', 'thank', 'thx', 'tks', 'ty', 'noted', 'cheers', 'roger',
];
const THANKS_ZH = [
  '\u77e5\u9053\u4e86', '\u660e\u767d\u4e86', '\u6653\u5f97\u4e86', '\u8f9b\u82e6\u4e86', '\u8c22\u8c22', '\u591a\u8c22',
  '\u611f\u8c22', '\u6536\u5230', '\u660e\u767d', '\u4e86\u89e3', '\u61c2\u4e86', '\u6653\u5f97', '\u77e5\u9053', '\u8c22',
];
const THANKS_RE = wholeWords(THANKS);
const THANKS_ZH_RE = new RegExp(THANKS_ZH.join('|'), 'g');
/**
 * A receipt word said twice in a row ("understood understood" in Chinese reads "look into it a bit",
 * a request in common use: review r33 r1, m2) is no act; a thanks word said twice is still a thanks.
 * The receipt words: every thanks phrase but a thanks itself (thank, thx, tks, ty, cheers, appreciate,
 * and in Chinese the thank character and thanks for the trouble).
 */
const IS_THANKS_WORD = /thank|thx|tks|^ty$|cheers|appreciat|\u8c22|\u8f9b\u82e6/;
const RECEIPTS = [...THANKS, ...THANKS_ZH].filter((w) => !IS_THANKS_WORD.test(w));
const DOUBLED_RECEIPT = new RegExp(String.raw`(?<![a-z0-9'])(${RECEIPTS.map(escape).join('|')})[\s.,;:!~\-\u3001\u3002\uff0c\uff01\uff1b\uff1a\u2026\uff5e]*\1(?![a-z0-9'])`);
/**
 * Consent words: they may say yes to an offer ("yes, thanks" to "I can add it if you want"), so they never
 * ride with a thanks in his act (review r31 r2, M1). In Chinese (escapes): can do, fine, yes, right, right.
 * The ok words stay companions: "ok, thanks" is his act (the owner's rule).
 */
const CONSENT = new Set(['yes', 'yep', 'yeah', 'sure', 'fine', 'done', 'k', 'kk', 'perfect']);
const CONSENT_ZH = new Set(['\u53ef\u4ee5', '\u884c', '\u662f\u7684', '\u5bf9', '\u5bf9\u7684']);
/** The approval words that may ride with a thanks in his act: every approval word but a consent. */
const COMPANION_RE = wholeWords(APPROVAL.filter((w) => !CONSENT.has(w)));
const COMPANION_ZH_RE = new RegExp(APPROVAL_ZH.filter((w) => !CONSENT_ZH.has(w)).join('|'), 'g');

/**
 * `text` thanks him or says it got the answer, and holds nothing else but approval words that consent
 * to nothing ("ok, thanks", "got it, cheers"): never a bare consent ("yes", "ok"), never a consent with
 * a thanks ("yes, thanks", "sure, thanks"). Only for his act; readsAsPlainReaction keeps every approval
 * word. Pure.
 */
export function readsAsThanks(text: string): boolean {
  const s = text.normalize('NFKC').trim().toLowerCase();
  if (!s.match(THANKS_RE) && !s.match(THANKS_ZH_RE)) return false;
  if (DOUBLED_RECEIPT.test(s)) return false;
  return onlyPhrases(text, [THANKS_RE, THANKS_ZH_RE, COMPANION_RE, COMPANION_ZH_RE, EMOJI]);
}

/** `text` is short, asks nothing, holds one of `phrases` and nothing left once they, the filler words and the punctuation are taken out. Pure. */
function onlyPhrases(text: string, phrases: readonly RegExp[]): boolean {
  const s = text.normalize('NFKC').trim().toLowerCase();
  if (!s || s.length > REACTION_MAX || ASKS.test(s)) return false;
  let approved = false;
  const take = (re: RegExp) => (x: string): string => x.replace(re, () => { approved = true; return ' '; });
  const left = phrases.map(take)
    .reduce((x, f) => f(x), s)
    .replace(EMOJI_MODIFIER, '')
    .replace(FILLER_RE, ' ')
    .replace(FILLER_ZH_RE, ' ')
    .replace(PUNCT, '');
  return approved && left === '';
}
