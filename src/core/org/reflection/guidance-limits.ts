/**
 * The limits a guidance line sets, and whether a rewrite keeps them (guidance-compact.ts refuses a compaction, and
 * guidance-merge.ts a merge, that drops one). Each limit is read as its core: the negation and what it negates (in
 * English up to three words after it, in Chinese "bu" and up to four characters after it, its other negations read as
 * "bu"). A freedom is no limit ("no need to ask", "not only", "no longer", "without asking"; Chinese "no need", "not",
 * "others", "especially", "has no way to"). Said shorter, a limit keeps its core; dropped or turned into a permission,
 * it does not. Pure.
 */

const QUOTE = `["\u201c\u201d\u300c\u300d\u300e\u300f']`;
const OPEN_Q = `["\u201c\u300c\u300e']`;
const CLOSE_Q = `["\u201d\u300d\u300f']`;
/**
 * A strong "do not" before "use" (bie yong, bu yao yong, bu neng yong, jin zhi yong) is always a limit: read as
 * "bu shi yong", so the freedom "bu yong" (no need to) never takes it (review of the 12-14 diff: "never use pronouns"
 * set no limit).
 */
const STRONG_USE_RE = /(?:\u4e0d\u8981|\u4e0d\u80fd|\u4e0d\u5f97|\u4e0d\u8bb8|\u4e0d\u51c6|\u522b\u518d|\u5207\u52ff|\u7981\u6b62|\u4e25\u7981|(?<!\u7279)\u522b|\u52ff)\u7528/g;
// "Mei" before "fa" or "ban fa" (cannot, no way to) says what follows, never a limit (2026-12-14 audit: "the reader
// has no way to pick" was read as one). "Bie" is "do not" only on its own: in a word ("elsewhere", "others", "other
// kinds", "difference", "each", "level", "kind", "tell apart") it negates nothing (2026-12-16 audit: "never move it
// elsewhere" gave the core "not where", and a merge that kept the limit was refused); "bie chu li" is "do not handle".
const BIE_WORD_BEFORE = '\u7279\u533a\u5206\u544a\u7ea7\u7c7b\u8bc6\u5dee\u4e2a\u6027\u8fa8\u9274\u79bb\u9001\u9053\u5224\u6d3e';
const BIE_WORD_AFTER = '\u7684\u4eba\u6837\u626d\u540d\u5885\u81f4\u53f7\u9488\u79f0\u5bb6';
const ZH_NEG_RE = new RegExp(String.raw`(?:\u4e0d\u8981|\u4e0d\u80fd|\u4e0d\u5f97|\u4e0d\u518d|\u4e0d\u8bb8|\u522b\u518d|\u5207\u52ff|\u7981\u6b62|\u4e25\u7981|\u6ca1\u6709|\u6ca1(?![\u6cd5\u529e])|(?<![${BIE_WORD_BEFORE}])\u522b(?![${BIE_WORD_AFTER}]|\u5904(?!\u7406))|\u52ff)`, 'g');
/** "Bu yong" before these is "no need to" (ask, wait, mind, answer...): a freedom. */
const FREE_USE = '(?:\u95ee|\u7b49(?!\u5f85)|\u7ba1|\u518d|\u56de|\u62c5\u5fc3|\u7406|\u505a|\u8bf4|\u544a\u8bc9|\u901a\u77e5|\u6279|\u786e\u8ba4|\u62a5|\u6025|\u7279\u610f|\u4e13\u95e8)';
/**
 * "Bu yong" is a limit ("do not use") only before a list of things ("pronouns or bare ids", "words of this kind"),
 * never before a verb of asking or waiting (review of the 12-14 diff: "no need to ask him or his boss" read as one).
 */
const ZH_NOT_RE = new RegExp(String.raw`(?<!\u8981)\u4e0d(?![\u540c\u65ad\u5c11\u4e45\u8fc7\u4ec5\u4f46\u7136\u7ba1\u8bba\u6b62\u662f\u5fc5\u8981])(?!\u7b49\u4e8e|\u4e00\u6837|\u6210\u7acb|\u77e5\u9053)(?!\u7528${FREE_USE})(?!\u7528(?![^\uff0c\u3002\uff1b,;]{1,6}?(?:\u6216|\u3001|\u8fd9\u7c7b|\u8fd9\u79cd|\u90a3\u79cd|\u4e4b\u7c7b)))([\u4e00-\u4e0c\u4e0e-\u9fff]{1,4})`, 'g');
/** Whose thing a "do not use" names before the thing itself. */
const USE_OWNER_RE = /^\s*(?:\u4ed6\u4eec\u7684|\u4ed6\u7684|\u5979\u7684|\u4f60\u7684|\u6211\u7684|\u522b\u4eba\u7684|\u4ed6|\u5979|\u7684)/;
/** A strong "do not use" before a word in Latin letters. */
const USE_WORD_RE = /\u4e0d\u4f7f\u7528\s*([A-Za-z][\w-]{1,20})/g;
/** In a rewrite, any "bu" with what follows (quote marks left out). */
const ZH_NOT_KEPT_RE = /(?<!\u8981)\u4e0d(?![\u540c\u65ad\u5c11\u4e45\u8fc7\u4ec5\u4f46\u7136\u7ba1\u8bba\u6b62\u662f\u5fc5\u8981])([\u4e00-\u4e0c\u4e0e-\u9fff]{1,4})/g;
/** "Do not use" a quoted word: its core is the word's first characters (2026-12-14 audit: "do not use 'wait cap'"). */
const USE_QUOTED_RE = new RegExp(String.raw`\u4e0d(?:\u4f7f)?\u7528\s*${OPEN_Q}([^"\u201d\u300d\u300f']{1,12})${CLOSE_Q}`, 'g');
/**
 * Quoted spans this short are a label or an incident's words ("do it or not", "a fix was off"), never a limit the line
 * sets, unless they forbid something themselves ("he said 'keep off production'": review of the 12-14 diff).
 */
const SHORT_QUOTE_RE = new RegExp(String.raw`${OPEN_Q}([^"\u201d\u300d\u300f']{1,9})${CLOSE_Q}`, 'g');
const QUOTED_LIMIT_RE = /\u4e0d\u8981|\u4e0d\u80fd|\u4e0d\u5f97|\u4e0d\u8bb8|\u4e0d\u51c6|\u522b|\u52ff|\u7981\u6b62|\u4e25\u7981|\b(?:never|don't|do not)\b/i;
const QUOTE_MARKS_RE = new RegExp(QUOTE, 'g');
const EN_NEG = String.raw`(?:never|not|no|don't|do not|nor|cannot|can't|won't|shouldn't|mustn't|must not)`;
const EN_NOT_RE = new RegExp(String.raw`\b${EN_NEG}\s+(?!(?:only|just|longer|matter|need|more than)\b)((?:[\w'-]+\s*){1,4})`, 'gi');
/** Small words a limit's core leaves out. */
const EN_SMALL = new Set('to be the a an it its him his her them they he she you your ever on in of for at by and or with any'.split(' '));

/**
 * "Bu" between a verb and its result says what can or cannot be done ("cannot fill", "cannot find", "cannot log in"),
 * never a limit (2026-12-15 audit: "where it cannot be filled in, say what is missing" was read as a limit, and the only
 * merge of a full guidance was refused for dropping it). Read as "de", the form that says it can. A word before "bu"
 * that is an adverb, a pronoun or a modal is no verb ("also not", "he does not"); a result word before a Latin word
 * is none ("not to prod"). The words of direction (up, down, move, open, out) are never read so: "do not touch it for
 * now" and "not live yet" end in them and are limits (review of the 12-15 diff).
 */
const POTENTIAL_RE = /(?<=[\u4e00-\u9fff])(?<![\u4e5f\u90fd\u5c31\u8fd8\u5e76\u7edd\u4ece\u6c38\u51b3\u518d\u53ef\u53c8\u5374\u624d\u800c\u4f46\u662f\u82e5\u5982\u8981\u80fd\u4f1a\u8be5\u5fc5\u522b\u6211\u4f60\u4ed6\u5979\u5b83\u4eec\u4eba\u8fd9\u90a3\u8c01\u4e14\u9700\u66fe\u5df2\u4ecd\u5c1a\u5f88\u592a\u6700\u66f4\u8d8a\u5343\u4e07\u5b8c\u597d\u5148\u6682\u5f8b])\u4e0d(?=(?:\u4e86(?!\u89e3)|\u5230|\u5b8c|\u61c2|\u6e05|\u89c1)(?!\s*[A-Za-z]))/g;
/**
 * A bare "mei" that opens a condition ("with no X, then") or describes a thing ("the ones not checked", "a tool he has
 * not heard of") says when or which, never a limit itself; a "bu" there is a limit still ("never refute what he did not
 * say", "not touching production is enough": review of the 12-15 diff) (2026-12-15 audit: "with no new progress, send no new card" read a limit into "no
 * new progress"). Read as "fei"; a strong "do not" keeps its limit.
 */
const ZH_COND_RE = /\u6ca1\u6709?(?=[^\uff0c\u3002\uff1b\u3001,;\s"\u201c\u201d\u300c\u300d]{1,8}?(?:\u5c31|\u4e4b\u524d|\u4ee5\u524d)|[\u4e00-\u9fff]{1,4}\u7684)/g;
/** The line's Chinese as the limit check reads it: a strong "do not use" marked, the other negations read as "bu". */
const zhOf = (text: string): string => text.replace(POTENTIAL_RE, '\u5f97').replace(ZH_COND_RE, '\u975e').replace(STRONG_USE_RE, '\u4e0d\u4f7f\u7528').replace(ZH_NEG_RE, '\u4e0d');

export function limitCoresOf(line: string): string[] {
  const used = [...zhOf(line).matchAll(USE_QUOTED_RE)].map((m) => `\u4e0d\u7528${m[1]!.slice(0, 3)}`);
  const zh = zhOf(line.replace(SHORT_QUOTE_RE, (all, inner: string) => (QUOTED_LIMIT_RE.test(inner) ? all : '\u201c\u201d')));
  const en = [...line.matchAll(EN_NOT_RE)].map((m) => m[1]!.toLowerCase().split(/\s+/).filter((w) => w.length >= 3 && !EN_SMALL.has(w)).slice(0, 3))
    .filter((ws) => ws.length).map((ws) => `not ${ws.join(' ')}`);
  // "X bu X" asks a question ("do it or not"), it sets no limit; a bare "do not use" is the quoted word's (used).
  // A "do not use" is about its object, a possessive skipped ("his browser", "his account", "his name": review of the
  // 12-14 diff, where "do not use his browser" was kept by any "not ... his").
  const zhCores = [...zh.matchAll(ZH_NOT_RE)].filter((m) => zh[m.index! - 1] !== m[1]![0]).map((m) => {
    const use = /^\u4e0d\u4f7f?\u7528/.exec(m[0])?.[0];
    if (!use) return m[0];
    // "When it cannot be used" says when, it forbids nothing.
    if (/^\s*(?:\u7684\u65f6\u5019|\u7684\u65f6|\u65f6)/.test(zh.slice(m.index! + use.length))) return '';
    const obj = /^[\u4e00-\u4e0c\u4e0e-\u9fff]{1,3}/.exec(zh.slice(m.index! + use.length).replace(USE_OWNER_RE, ''))?.[0];
    return obj ? `\u4e0d\u7528${obj}` : '';
  }).filter(Boolean);
  // A strong "do not use" of a word in Latin letters ("never use emoji as labels"): its core is that word.
  const words = [...zh.matchAll(USE_WORD_RE)].map((m) => `\u4e0d\u7528 ${m[1]!.toLowerCase()}`);
  return [...used, ...zhCores, ...words, ...en];
}

/**
 * The limit as the node reads it in a refusal: the clause of the line that sets the core, in the line's own words,
 * never the core alone (2026-12-16 audit: refusals named "not where" and "not stack the bottom mach", pieces of no
 * sentence, and the node could not tell which limit it had dropped). Pure.
 */
export function limitShownOf(line: string, core: string): string {
  const clause = line.split(/[\uff0c\u3002\uff1b\uff1a\uff01\uff1f,;:!?\n]|\.(?:\s|$)/).map((c) => c.trim()).find((c) => c && limitCoresOf(c).includes(core));
  return clause ? clause.slice(0, 80) : core;
}

/**
 * Whether a rewrite keeps a limit's core: in English one of its words with a negation at most three words before it
 * in one clause; in Chinese a negation of the same first character, its verb (review of the 12-13 diff: a negation
 * anywhere in the line let "never do X" become "do X only when needed"; 2026-12-18 audit: two characters of it in a row
 * later in the core let the verb change). A "do not use" keeps only by what it is about: two characters of it in a row. Pure.
 */
export function keepsLimit(core: string, text: string): boolean {
  // English: in one clause of the rewrite, a negation with one of the core's words at most three words after it.
  if (core.startsWith('not ')) {
    const words = core.slice(4).split(' ');
    return text.split(/[;,.:!?]/).some((cl) => words.some((w) => new RegExp(String.raw`\b${EN_NEG}\s+(?:\S+\s+){0,2}["'(]?${w.replace(/[^\w'-]/g, '')}`, 'i').test(cl)));
  }
  const word = /^\u4e0d\u7528 (\S+)$/.exec(core)?.[1];
  if (word) return new RegExp(String.raw`\u4e0d(?:\u4f7f)?\u7528\s*${word.replace(/[^\w-]/g, '')}`, 'i').test(zhOf(text).replace(QUOTE_MARKS_RE, ''));
  // A "do not use" keeps by its object, close after a negated "use" in the rewrite ("never use his browser").
  const obj = /^\u4e0d\u7528([\u4e00-\u4e0c\u4e0e-\u9fff]+)$/.exec(core)?.[1];
  if (obj) return new RegExp(String.raw`\u4e0d\u4f7f?\u7528(?!${FREE_USE})[^\uff0c\u3002\uff1b,;]{0,6}?${obj.slice(0, 2)}`).test(zhOf(text).replace(QUOTE_MARKS_RE, ''));
  const want = core.slice(1);
  const pairs = [...want].slice(0, -1).map((ch, k) => ch + want[k + 1]!);
  const use = want.startsWith('\u7528') || want.startsWith('\u4f7f\u7528');
  // The negation keeps its verb: the same first character after a modal ("will", "may", "should", "again"), or, said
  // with "ba" (the object first), the verb anywhere after it. A later pair alone is another verb (2026-12-18 audit:
  // "never hide the blank space" became "never leave blank space" and read as kept by "blank"; review of that diff:
  // "will not hide" and "not ba the blank space hide" are the same limit). A "do not use" keeps by what it is about,
  // a pair of it in a row.
  const verb = verbOf(want);
  const zh = zhOf(text).replace(QUOTE_MARKS_RE, '');
  return [...zh.matchAll(ZH_NOT_KEPT_RE)].some((m) => {
    if (use) return pairs.some((p) => p !== '\u4f7f\u7528' && m[1]!.includes(p));
    const got = verbOf(m[1]!);
    // A core said with "ba" holds the object, its verb past the core's few characters: kept by two of them in a row
    // (review of the gate 20 diff: its last character is no verb).
    if (verb.startsWith(BA)) return pairs.some((p) => !p.startsWith(BA) && m[1]!.includes(p));
    // A rewrite said with "ba": the verb anywhere in the rest of its clause.
    if (got.startsWith(BA)) return zh.slice(m.index! + 1).split(/[\uff0c\u3002\uff1b,;]/)[0]!.includes(verb[0]!);
    return !!verb && got[0] === verb[0];
  });
}

/**
 * Modals before the verb of a Chinese negation (will, may, should, allowed, go, about to, again, want, can, must), never
 * the first character of a verb they start (dedupe, remove, apply, ask for, ability, get: review of the gate 20 diff).
 */
const ZH_MODAL_RE = /^(?:(?![\u53bb\u5e94\u8981\u80fd\u5f97][\u91cd\u6389\u9664\u7528\u6c42\u529b\u5230])[\u4f1a\u53ef\u5e94\u51c6\u53bb\u5c06\u518d\u8981\u80fd\u5f97\u8be5])+/;
/** "Ba": the object comes before the verb. */
const BA = '\u628a';
/** What a negation negates, its modals left out ("will not again pop up" is "pop up"). Pure. */
const verbOf = (span: string): string => span.replace(ZH_MODAL_RE, '') || span;
