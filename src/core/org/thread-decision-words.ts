/**
 * What his words on a decision card mean for the decision (experiment threads_answer_before_ask,
 * thread-held-ask.ts): they ask about it (it is set aside), ask for its choices (it goes back), decide
 * it (it ends), or put it off. By form, in English and Chinese, no model. A miss costs little on
 * purpose: words read as nothing leave the node to act on them as before. Pure.
 * Guard: tests/core/org/thread-decision-words.test.ts.
 */
import { asksQuestion, isReactionOnly } from './thread-question.js';

const clean = (s: string): string => s.replace(/https?:\/\/\S+|`[^`]*`/g, ' ').normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
const clauses = (s: string): string[] => s.split(/\n+/).flatMap((l) => clean(l).split(/[,.;!?\u3002\u3001]+/)).map((c) => c.trim()).filter(Boolean);

/** He does not follow it, with no question's form: "I am confused", "makes no sense" (kan bu dong, mei dong, bu ming bai, bu li jie, yi tou wu shui, li jie bu liao, gao bu qing, bu qing chu). */
const CONFUSED = new RegExp(String.raw`\b(?:confus(?:ed|ing)|lost me|makes? no sense|(?:do(?:n't| not)|did(?:n't| not)|can(?:'t|not)) (?:get|understand|follow|see (?:why|what|how))|no idea what|not (?:clear|sure what)|explain|elaborate|tell me more|(?:show|tell|give) me\b.{0,20}\b(?:differences?|details?|reasons?|background|comparison)|compare)\b`
  + '|\u770b\u4e0d(?:\u61c2|\u660e\u767d)|\u542c\u4e0d\u61c2|\u6ca1(?:\u770b|\u542c|\u641e)?(?:\u61c2|\u660e\u767d)|\u4e0d(?:\u592a|\u662f\u5f88|\u5f88)?(?:\u660e\u767d|\u7406\u89e3|\u61c2|\u6e05\u695a)|\u7406\u89e3\u4e0d\u4e86|\u641e\u4e0d(?:\u6e05|\u61c2)|\u4e00\u5934\u96fe\u6c34|\u89e3\u91ca(?:\u4e00\u4e0b|\u4e0b)|\u8bf4\u660e\u4e00\u4e0b|\u8bb2\u8bb2|\u8bf4\u8bf4\u770b', 'i');
/** A question too short to stand alone in a chat, plain on the card it is typed on: "why", "how so", "really?" (wei shen me, wei sha, sha, shen me, zen me). */
const SHORT_ASK = /^(?:why|how|what|which|who|huh|wdym)(?:\s+\w+)?[.!]*$|^(?:\u4e3a\u4ec0\u4e48|\u4e3a\u5565|\u5565|\u4ec0\u4e48|\u600e\u4e48)|\?\s*$/i;

/** His words ask about the decision, or say he does not follow it: he is not deciding yet. */
export function asksAboutDecision(text: string): boolean {
  const t = clean(text);
  return !!t && (asksQuestion(t) || CONFUSED.test(t) || SHORT_ASK.test(t));
}

/** Words that turn a clause naming the choices into a complaint or a no ("why show me the options again", "don't ..."). */
const EN_NOT = /\b(?:don't|do not|dont|didn't|did not|stop|never|no need|without|why|keeps?|not|instead of)\b/i;
/** The same: bie, bu yao (never yao bu yao), bu yong, bu xiang, bu xu yao, xian bu, wei shen me, wei sha, zen me you, gan ma, you gei, hai zai, lao shi, yi zhi. */
const ZH_NOT = /\u522b|(?<!\u8981)\u4e0d\u8981|\u4e0d\u7528|\u4e0d\u60f3|\u4e0d\u9700\u8981|\u5148\u4e0d|\u4e3a\u4ec0\u4e48|\u4e3a\u5565|\u600e\u4e48\u53c8|\u5e72\u561b|\u53c8(?:\u7ed9|\u628a|\u653e|\u62ff|\u663e\u793a|\u5f39)|\u8fd8\u5728|\u8001\u662f|\u4e00\u76f4|\u6ca1(?:\u8ba9|\u53eb)/;
/** Only small words stand between the verb and the choices, and nothing after them: "show me the difference between the options" asks about them. */
const EN_CHOICES = new RegExp(String.raw`\b(?:show|give|send|list|bring|put|pull|see|get|(?:(?:can|could|may) i|let me) have|display|reopen|restore)(?:\s+(?:me|us|back|up|out|again|the|my|those|these|all|your|both|that|this|same|a|of|two|three|four|five|\d))*\s+(?:options?|choices?|buttons?|decision)(?:\s+(?:again|back|up|please|pls|now|once|more|and thanks|thanks))*(?:\s+so (?:i|that)\b.*)?$`
  + String.raw`|^(?:the\s+)?(?:options|choices|buttons)(?:\s+(?:again|back|please|pls|now))+$|\bwhat (?:are|were) (?:the|my|our) (?:options|choices)(?:\s+again)?$`
  + String.raw`|^(?:(?:ok|okay|alright|now|then|and|so)\s+)*(?:let me|i'll|i will|i want to|i'd like to|i am ready to|i'm ready to|ready to) (?:decide|choose|pick)(?:\s+(?:now|one|it|again|please))*$|\bask me (?:again|now)$`, 'i');
/** xuan xiang, xuan ze (as a thing), an niu, xuan dan, at the clause's end after a verb of showing, or before one; which choices there are; or "let me choose", "I will pick now", "ask me again". */
const ZH_THING = '(?:\u9009\u9879|\u9009\u62e9(?!\u4e00\u4e2a)|\u6309\u94ae|\u9009\u5355)';
const ZH_SHOW = '(?:\u7ed9\u6211(?!\u7684)|\u770b(?!\u4e86|\u5230|\u8fc7)|\u5217|\u653e|\u62ff|\u663e\u793a|\u5c55\u793a|\u53d1|\u8c03|\u6446|\u8d34)';
const ZH_TAIL = '(?:\u5427|\u4e86|\u5457|\u554a|\u5462|\u5417|\u4e00\u4e0b|\u4e00\u904d|\u51fa\u6765|\u56de\u6765|\u7ed9\u6211)*$';
const ZH_CHOICES = new RegExp(`${ZH_SHOW}.{0,8}${ZH_THING}${ZH_TAIL}|${ZH_THING}.{0,6}${ZH_SHOW}[\u770b\u51fa\u56de\u6765\u4e00\u4e0b\u904d]*${ZH_TAIL}`
  + `|\u6709(?:\u54ea\u4e9b|\u4ec0\u4e48)(?:\u9009\u9879|\u9009\u62e9)${ZH_TAIL}`
  + '|(?:\u8ba9\u6211|\u6211\u6765|\u6211\u73b0\u5728(?:\u6765|\u8981|\u60f3)?|\u6211\u60f3(?:\u597d\u4e86)?\u6765?)(?:\u9009|\u5b9a|\u51b3\u5b9a)(?:\u4e00\u4e0b|\u5427|\u4e86)*$|\u518d\u95ee\u6211(?:\u4e00\u904d|\u4e00\u6b21|\u5427)*$');

/** He asks to see the choices again (or says he will pick now): the one thing that brings a decision back. A complaint that they came back is not. */
export function asksForChoices(text: string): boolean {
  return clauses(text.replace(/\bwhy (?:not|don't you)\b/gi, ' ')).some((c) => (EN_CHOICES.test(c) && !EN_NOT.test(c)) || (ZH_CHOICES.test(c) && !ZH_NOT.test(c)));
}

/** Later, not now (xiang xiang, kao lv, deng, bu ji, zai shuo, hui tou, wan dian). */
const LATER = new RegExp(String.raw`^(?:(?:ok|okay|hmm+|well)\s+)?(?:let me think|i(?:'ll| will| need to| want to) think|i(?:'ll| will) (?:decide|get back)|not now|not yet|later|hold on|wait|give me (?:a|some))\b`
  + '|^(?:\u55ef|\u597d|\u90a3)?(?:\u6211|\u8ba9\u6211)?(?:\u518d|\u5148)?(?:\u60f3\u60f3|\u60f3\u4e00\u4e0b|\u8003\u8651|\u7b49(?!\u4e8e)|\u4e0d\u6025|\u56de\u5934|\u665a\u70b9|\u7a0d\u540e)', 'i');
/** He puts the decision off, asking nothing: it stays set aside, as he left it. */
export function putsOff(text: string): boolean {
  return LATER.test(clean(text)) && !asksForChoices(text) && !asksAboutDecision(text);
}

/** pi zhun, tong yi, jiu xuan/yong/an, xuan with what (never xuan xiang, xuan ze, or xuan alone), an/zhao ni/tui jian, jiu zhe yang, ju jue, bu pi, suan le, bu zuo le, qu zuo ba, ding le. */
const ZH_DECIDES = /\u6279\u51c6(?!\u6d41\u7a0b|\u7684\u8bdd)|\u540c\u610f(?!\u7684\u8bdd)|\u5c31(?:\u9009|\u7528|\u6309(?!\u4e2d\u6587|\u82f1\u6587)|\u8fd9\u4e48|\u8fd9\u6837)|(?<![\u5019\u9996\u7b5b\u6311])\u9009(?!\u9879|\u62e9|\u4ec0\u4e48|\u54ea|\u4e0d|\u5b8c|\u4e00\u4e0b)[^\s\u5427\u4e86\u5462\u554a]|(?:\u6309|\u7167)(?:\u4f60(?!\u7684\u7406\u89e3)|\u63a8\u8350|\u7b2c)|\u62d2\u7edd|\u4e0d\u6279|\u7b97\u4e86(?!\u4e00\u4e0b|\u7b97)|\u4e0d\u505a\u4e86|(?:\u53bb)?\u505a\u5427|\u4e0a\u5427|\u5b9a\u4e86/;
const EN_DECIDES = new RegExp(String.raw`^(?:(?:ok|okay|yes|yeah|yep|sure|no|please|then|let's|just|i|i'll|i will|we|so)\s+)*(?:approved?|agreed?|(?:go ahead|do it|do that)(?!\s+(?:in|as|again|and (?:show|tell|explain|send me))\b)|ship it|proceed|send (?:it|them)(?!\s+(?:to\s+)?(?:me|here|back|in|as|again)\b)|reject(?:ed)?|decline|cancel(?: it)?|drop it`
  + String.raw`|(?:go (?:with|for)|pick|choose)\s+(?!one$|me\b|up\b|between\b)\S+|take\s+(?:the|option|number|both|all)\b(?!\s+(?:look|time)))`, 'i');
/** A yes with nothing after it but its own kind: "yes I read it" decides nothing. */
const BARE_YES = /^(?:yes|yep|yeah)(?:\s+(?:yes|please|sure|ok|okay|sir))*$/i;
/** Two ways at once (or, hai shi), or an if (de hua): the opening words of such a question decide nothing. */
const OPEN_ENDED = /\bor\b|\u8fd8\u662f|\u7684\u8bdd/i;
/** Not decided, or not now, said so: "I have not approved it", "before I approve", "I'll pick later", "drafts first" (hai mei, mei you, xian bie, xian bu, bu xuan, deng wo, ru guo, yao shi, wan shang, jin wan, ming tian, hui tou, xia ci, zhi hou, zai xuan). */
const NOT_YET = /\b(?:not|haven't|hasn't|didn't|don't|before|until|unless|if|once|when|later|tomorrow|tonight|soon|next week|but|risky|shouldn't|first$)|\bafter i\b|\u8fd8\u6ca1|(?:\u6279\u51c6|\u540c\u610f)\u524d|\u4e4b\u524d|\u540e\u679c|\u597d\u50cf|\u6ca1\u6709|\u6ca1(?=\u6279|\u540c|\u9009|\u5b9a)|\u5148\u522b|\u5148\u4e0d|\u4e0d\u9009|\u4e0d\u540c\u610f\u4e5f|\u7b49\u6211|\u5982\u679c|\u8981\u662f|\u665a\u4e0a|\u4eca\u665a|\u660e\u5929|\u56de\u5934|\u4e0b\u6b21|\u4e4b\u540e|\u518d\u9009|\u518d\u5b9a|\u5e2e\u6211/i;

/** `label` stands in `t` as whole words (both cleaned, lower case). */
const holdsLabel = (t: string, label: string): boolean => {
  const at = t.indexOf(label);
  return at >= 0 && !/[a-z0-9]/.test(/^[a-z0-9]/.test(label) ? t[at - 1] ?? '' : '') && !/[a-z0-9]/.test(/[a-z0-9]$/.test(label) ? t[at + label.length] ?? '' : '');
};

/**
 * He decides it in his own words ("approve, I will click it in the review page"), or names one of its
 * choices. Never a bare ok or thanks. With a question in the same message only its opening words
 * count ("approve. When does it land?"): a yes further on may be about something he asked. Pure.
 */
export function decidesInWords(text: string, options?: ReadonlyArray<{ label: string }>): boolean {
  // An option he pressed with words of his own under it (web answer-fields.tsx optionWithWords): decided, whatever the words ask.
  const first = text.trim().split('\n', 1)[0]!.trim();
  if ((options ?? []).some((o) => o.label.trim() === first)) return true;
  if (asksForChoices(text)) return false;
  const t = clean(text).toLowerCase();
  const labels = (options ?? []).map((o) => clean(o.label).toLowerCase()).filter((l) => l.length >= 2);
  if (labels.includes(t)) return true;
  const deciding = (c: string): boolean => (EN_DECIDES.test(c) || ZH_DECIDES.test(c)) && !NOT_YET.test(c);
  const parts = clauses(text);
  const but = parts.some((c) => /^(?:but|\u4f46|\u4e0d\u8fc7)/i.test(c));
  if (asksAboutDecision(text)) return !but && !OPEN_ENDED.test(clean(text)) && !/^[^,.;!\u3002]*\?/.test(clean(text)) && !!parts[0] && !asksAboutDecision(parts[0]) && deciding(parts[0]);
  // A short label ("No", "Yes") is the whole clause, never a word in one ("no rush").
  if (labels.some((l) => (l.length <= 3 ? parts.some((c) => c.toLowerCase() === l) : t.length <= l.length + 24 && holdsLabel(t, l)) && !NOT_YET.test(t))) return true;
  return parts.some((c) => deciding(c)) && !but || (parts.length === 1 && BARE_YES.test(parts[0]!));
}

/** Something he wants before he decides: "tell me the price of both first", "send me the quote", "show me the plan before I pick" (xian gaosu wo, xian gei wo, xian rang wo kan, xian kan/cha/wen). */
const WANTS_FIRST = new RegExp(String.raw`\bfirst$|\bbefore (?:i|we) (?:decide|choose|pick|say|answer)\b|^(?:(?:ok|okay|and|but|please|pls|can you|could you)\s+)*(?:tell|show|send|give) me\b|^(?:i )?need (?:more|to (?:see|know))\b`
  + '|^(?:\u4f60)?\u5148(?:\u544a\u8bc9|\u7ed9\u6211|\u53d1|\u8ba9\u6211\u770b|\u770b|\u67e5|\u95ee)', 'i');

/**
 * His words on a decision card may be his answer to it: he decides in words (decidesInWords), or
 * says something that neither asks, puts off, only reacts, nor wants something first ("Hazel.").
 * For a reader that acts on the answer (card-pointer.ts): a question back is never one. Pure.
 */
export function mayAnswerDecision(text: string, options?: ReadonlyArray<{ label: string }>): boolean {
  if (decidesInWords(text, options)) return true;
  return !isReactionOnly(text) && !asksAboutDecision(text) && !asksForChoices(text) && !putsOff(text)
    && !clauses(text).some((c) => WANTS_FIRST.test(c));
}
