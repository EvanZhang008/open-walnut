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
// has no way to pick" was read as one).
const ZH_NEG_RE = /(?:\u4e0d\u8981|\u4e0d\u80fd|\u4e0d\u5f97|\u4e0d\u518d|\u4e0d\u8bb8|\u522b\u518d|\u5207\u52ff|\u7981\u6b62|\u4e25\u7981|\u6ca1\u6709|\u6ca1(?![\u6cd5\u529e])|(?<!\u7279)\u522b(?![\u7684\u4eba])|\u52ff)/g;
/** "Bu yong" before these is "no need to" (ask, wait, mind, answer...): a freedom. */
const FREE_USE = '(?:\u95ee|\u7b49(?!\u5f85)|\u7ba1|\u518d|\u56de|\u62c5\u5fc3|\u7406|\u505a|\u8bf4|\u544a\u8bc9|\u901a\u77e5|\u6279|\u786e\u8ba4|\u62a5|\u6025|\u7279\u610f|\u4e13\u95e8)';
/**
 * "Bu yong" is a limit ("do not use") only before a list of things ("pronouns or bare ids", "words of this kind"),
 * never before a verb of asking or waiting (review of the 12-14 diff: "no need to ask him or his boss" read as one).
 */
const ZH_NOT_RE = new RegExp(String.raw`(?<!\u8981)\u4e0d(?![\u540c\u65ad\u5c11\u4e45\u8fc7\u4ec5\u4f46\u7136\u7ba1\u8bba\u6b62\u662f\u5fc5\u8981])(?!\u7528${FREE_USE})(?!\u7528(?![^\uff0c\u3002\uff1b,;]{1,6}?(?:\u6216|\u3001|\u8fd9\u7c7b|\u8fd9\u79cd|\u90a3\u79cd|\u4e4b\u7c7b)))([\u4e00-\u4e0c\u4e0e-\u9fff]{1,4})`, 'g');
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

/** The line's Chinese as the limit check reads it: a strong "do not use" marked, the other negations read as "bu". */
const zhOf = (text: string): string => text.replace(STRONG_USE_RE, '\u4e0d\u4f7f\u7528').replace(ZH_NEG_RE, '\u4e0d');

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
 * Whether a rewrite keeps a limit's core: in English one of its words with a negation at most three words before it
 * in one clause; in Chinese a negation of the same first character, or of two characters of it in a row (review of the
 * 12-13 diff: a negation anywhere in the line, or one character shared, let "never do X" become "do X only when
 * needed"). A "do not use" keeps only by what it is about: two characters of it in a row. Pure.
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
  return [...zhOf(text).replace(QUOTE_MARKS_RE, '').matchAll(ZH_NOT_KEPT_RE)]
    .some((m) => (!use && m[1]![0] === want[0]) || pairs.some((p) => (!use || p !== '\u4f7f\u7528') && m[1]!.includes(p)));
}
