/**
 * What a card that asks the user shows him beyond its question, and whether its lettered choices
 * say what they are (ask-clarity.ts refuses a card that lacks either). 2026-11-29, the user, on two
 * Needs you cards within ten minutes: each showed its question twice and nothing else, one with
 * buttons "do A" and "B: ..." and no word of what A was, on a design nobody linked. Pure.
 */
import type { ChoiceShape } from './ask-clarity.js';

/** At most this much of each text is read: the checks run on the server's event loop. */
export const SCAN_MAX = 4_000;

/** A text's weight: its characters without spaces, a CJK character counted as two. */
export function weight(text: string): number {
  const t = text.replace(/\s+/g, '');
  const cjk = (t.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length;
  return t.length + cjk;
}

/** The first sentence of a text's first non-blank line, Markdown marks off. Pure. */
export function firstSentence(text: string): string {
  const t = text.trim().split('\n').find((l) => l.trim()) ?? '';
  const m = /^.*?[?\uff1f.!\u3002\uff01](?=\s|$|[^?\uff1f.!\u3002\uff01])/u.exec(t.trim());
  return (m ? m[0] : t).trim().replace(/^[#>*\-\s]+/, '');
}

/**
 * What he reads under the question carries at least this much (letters and digits, a CJK character
 * counted as two; about three words): a clause of its own passes ("It takes 5 minutes."), the question
 * said again, "Please decide" or a bare "I recommend yes" does not. Whether it is enough to decide on
 * is the other checks' question; this one finds a card with nothing under its question. A sentence
 * that carries a number is a fact and counts NUMBER_BONUS more (review 2026-11-29: a short Chinese
 * reason with its number, six characters and "40", fell one short).
 */
export const BACKGROUND_MIN = 15;
const NUMBER_BONUS = 3;
/** A question this long carries its own reason in its one sentence: nothing need stand under it. */
export const SELF_CONTAINED_MIN = 100;

/**
 * What a card shows him: the lines that are its question (its title, then its ask: the last one is
 * the question he reads) and everything he reads under them (the summary, the detail, each choice's own line).
 */
export interface CardShown { headlines: readonly string[]; body: readonly string[] }

/** A path or link: the thing itself to look at counts as background. */
export const PATH_OR_LINK = /https?:\/\/[^\s"'<>)]{1,300}|(?:^|[^\w/.~-])~?\/[^\s"'<>)]{1,300}/;

/** A text as compared: letters and digits only, lower case. */
const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Its sentences: split at a sentence's end and at a line's end; a dot inside a number, a path or a name splits nothing. */
export function sentencesOf(text: string): string[] {
  return text.slice(0, SCAN_MAX).split(/(?<=[\u3002\uff01\uff1f!?\uff1b;])|\n+|(?<=\.)\s+/u).map((x) => x.trim()).filter(Boolean);
}

/**
 * Text a card quotes, which is never the asker's own question: a fenced block, a blockquote line, a
 * quoted message (a quote of QUOTE_MIN characters or more; a shorter one is a name: the "Export" button).
 * Bounded: the input is at most SCAN_MAX.
 */
const QUOTE_MIN = 20;
const QUOTED = new RegExp([
  '```[\\s\\S]{0,4000}?```', '^[ \\t]*>.*$',
  `"[^"\\n]{${QUOTE_MIN},600}"`, `\\u201c[^\\u201d\\n]{${QUOTE_MIN},600}\\u201d`, `\\u300c[^\\u300d\\n]{${QUOTE_MIN},600}\\u300d`, `\\u300e[^\\u300f\\n]{${QUOTE_MIN},600}\\u300f`,
].join('|'), 'gm');
/** The text with what it quotes taken off (QUOTED). Pure. */
export function unquoted(text: string): string {
  return text.slice(0, SCAN_MAX).replace(QUOTED, ' ');
}

/**
 * The question a card asks, as the place and looks rules read it (2026-12-01: a full card was refused
 * for looks because "above" stood in the message it quoted and "button" in another paragraph): its
 * title and its ask; a card with no ask, its title and the first sentence under it. Never the body. Pure.
 */
export function questionOfCard(shown: CardShown): string {
  const heads = shown.headlines.filter((h) => h.trim());
  if (heads.length > 1) return heads.join('\n');
  return [...heads, firstSentence(shown.body[0] ?? '')].filter((x) => x.trim()).join('\n');
}

/** The share of `a`'s character pairs that `b` holds too: a sentence said again in other words keeps most of them. */
function pairsShared(a: string, b: string): number {
  if (a.length < 2) return b.includes(a) ? 1 : 0;
  const have = new Set<string>();
  for (let i = 0; i + 2 <= b.length; i++) have.add(b.slice(i, i + 2));
  let hit = 0;
  for (let i = 0; i + 2 <= a.length; i++) if (have.has(a.slice(i, i + 2))) hit++;
  return hit / (a.length - 1);
}

/** A sentence that asks: it ends as a question, or opens one. */
const ASKS = /[?\uff1f]\s*$|\u8981\u4e0d\u8981|\u662f\u5426|\u5417[\s\u3002]*$|\u54ea(?:\u4e2a|\u4e00|\u79cd)|^(?:should|shall|do|does|can|may|which|what|whether|would|is|are) /i;

/**
 * How much he reads on the card beyond its question: the body's sentences once the question said
 * again is taken out of them (the same words, a part of them, or nearly all of their character
 * pairs), each sentence counted once. Pure.
 */
export function backgroundBeyond(shown: CardShown): number {
  const heads = shown.headlines.map(plain).filter((h) => h.length >= 4);
  const seen = new Set<string>();
  let left = 0;
  for (const sentence of shown.body.flatMap(sentencesOf)) {
    let p = plain(sentence);
    for (const h of heads) p = p.split(h).join('');
    if (!p || seen.has(p) || heads.some((h) => h.includes(p) || pairsShared(p, h) >= 0.8)) continue;
    seen.add(p);
    left += weight(p) + (/\d/.test(p) ? NUMBER_BONUS : 0);
  }
  return left + (shown.body.some((b) => PATH_OR_LINK.test(b.slice(0, SCAN_MAX))) ? BACKGROUND_MIN : 0);
}

/** The card shows its question and nothing more: nothing under it but the question again or a few words, and the question no sentence that carries its own reason. Pure. */
export function showsOnlyItsQuestion(shown: CardShown): boolean {
  if (backgroundBeyond(shown) >= BACKGROUND_MIN) return false;
  return weight(plain(shown.headlines[shown.headlines.length - 1] ?? '')) < SELF_CONTAINED_MIN;
}

/** The card as it is shown when a door names no parts: its question is the sentence that asks (else the first), the rest is under it. */
export function shownBy(question: string, detail: string, choices: readonly ChoiceShape[]): CardShown {
  const sentences = sentencesOf(question);
  const asks = sentences.find((x) => ASKS.test(x)) ?? sentences[0] ?? '';
  return { headlines: [asks], body: [question, detail, ...choices.map((c) => c.detail ?? '')] };
}

/** The card shows its question and nothing more: what it lacks, in the refusal's words. */
export const NO_BACKGROUND = 'the card says too little to decide on: under its question it only says the question again, or a few words. '
  + 'The user has not seen this work: under the question say what it is about, what you recommend and why, and what each choice '
  + 'does, with the evidence by absolute path or link (a thread: reply, or summary="..." in its card line; a task\'s ask: ask_more; a letter: its body).';

/** Option nouns a letter or number follows (Chinese: a scheme, an option, a way of doing it; English: "Option A", "Plan B"). English ones keep their case: "plan a meeting" names nothing. */
const NOUN_ZH = '\\u65b9\\u6848|\\u9009\\u9879|\\u505a\\u6cd5';
const NOUN_EN = '[Oo]ption|[Pp]lan|[Aa]pproach|[Vv]ariant|[Aa]lternative|[Dd]esign';
/**
 * A choice named by a letter or a number alone: after an option noun, or (a capital letter) after
 * the Chinese for "do it by", "pick", "use" or "recommend". A number counts only after "option" or
 * a Chinese option noun ("design 2 pages" and "use 2 hosts" name nothing); "A/B" is a test, not a choice.
 */
const LETTERED = new RegExp(
  `(?:${NOUN_ZH})\\s*([A-Ha-h]|\\d|[\\u4e8c\\u4e09\\u56db\\u7532\\u4e59\\u4e19]|\\u4e00(?![\\u81f4\\u6837\\u8d77\\u76f4\\u5b9a\\u822c\\u4e9b\\u4e0b\\u65e6\\u5171\\u4e2a\\u79cd\\u6761]))(?![A-Za-z0-9]|\\/[A-Za-z])`
  + '|(?:\\u6309|\\u9009|\\u7528|\\u63a8\\u8350)\\s*([A-H])(?![A-Za-z0-9]|\\/[A-Za-z])'
  + `|\\b(?:${NOUN_EN})\\s+([A-H])\\b(?!\\/[A-Za-z])`
  + '|\\b[Oo]ption\\s+(\\d)\\b', 'gu');
/** A label that is a capital letter and nothing more ("A", "B."), or opens with one and its own words ("A: one row"). */
const LETTER_LABEL = /^\s*[(\uff08\[]?([A-H])[)\uff09\]]?\s*(?:[.:\uff1a\u3001)\uff09-]|$)/u;

/** The letters or numbers a text names choices by. */
function letteredIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.slice(0, SCAN_MAX).matchAll(LETTERED)) out.push((m[1] ?? m[2] ?? m[3] ?? m[4]).toUpperCase());
  return out;
}

/** The names a choice's label gives it. */
function keysOf(label: string): string[] {
  const bare = LETTER_LABEL.exec(label);
  return [...new Set([...letteredIn(label), ...(bare ? [bare[1]] : [])])];
}

/** Words after a choice's name that say nothing of what it is: a verb of deciding, a joiner, a reason ("do A", "A or B", "A because ..."). */
const NO_MEANING = /^(?:\u505a|\u5417|\u6765|\u529e|\u8fd8\u662f|\u6216|\u548c|\u4e0e|\u8ddf|\u5427|\u5462|\u4e5f|\u90fd|\u66f4|\u6700|\u6bd4\u8f83|\u56e0\u4e3a|\u6240\u4ee5|\u5c31\u884c|\u5c31\u597d|\u5373\u53ef|\u7684\u8bdd|(?:or|and|vs|because|since|so|but|as|for|too|then)\b)/i;
const PICK_WORDS = /[(\uff08]?(?:recommended|my pick|\u6211\u7684\u63a8\u8350|\u63a8\u8350)[)\uff09]?/gi;
/** What opens a choice's meaning after its name; a list line ("A. ...", "A) ...") also opens with a dot, a bracket or a pause mark. */
const MEANS = /^\s*(?:[-:\uff1a=\u2014\u2013(\uff08|]|\u5c31\u662f|\u662f(?![\u5426\u4e0d])|\u5373|\u6307|(?:is|means)\b)\s*/;
const MEANS_IN_LIST = /^\s*(?:[-.:\uff1a=\u2014\u2013(\uff08)\uff09\u3001|]|\u5c31\u662f|\u662f(?![\u5426\u4e0d])|\u5373|\u6307|(?:is|means)\b)\s*/;
/** Marks that open a meaning and say nothing: emphasis left open around the name ("**A:** one row"), a table's bar, a quote. */
const LEAD_MARKS = /^[\s*_`|"\u201c\u300c\u300e]+/;
/** What may stand before a name that opens its line: a list mark, a quote, a heading's hashes, a table's bar. */
const LINE_OPENS = /(?:^|\n)[ \t>*\u2022|#-]*$/;

/** A line that opens with a choice's name: "B: ...", "Option 2. ...", "C) ...". */
const OTHER_CHOICE_OPENS = new RegExp(`^(?:(?:${NOUN_ZH}|${NOUN_EN})\\s*)?(?:[A-Ha-h]|\\d{1,2})[*_\`"\\u201d\\u300d]*\\s*[.)\\uff09\\u3001:\\uff1a|]`, 'u');

/**
 * Whether `text` says what the choice named `key` is: its name (after an option noun, or the capital
 * letter alone), then what it is in the same sentence, a few words at least. "By plan A?", "A or B"
 * and "I recommend A, with the three changes" say nothing of it. Lenient on purpose: a refusal that
 * is wrong keeps a clear question from him. The ways a reply writes its choices all count (review
 * 2026-11-29: each was refused): "**A:** one row", a table row "| A | one row |", a numbered list
 * "1. one row" for "Option 1", and with `nextLine` a name on a line of its own ("### Option A",
 * "A:") whose meaning is the line under it.
 */
function explains(text: string, key: string, nextLine = false): boolean {
  const t = text.slice(0, SCAN_MAX * 2);
  const letter = /^[A-H]$/.test(key);
  const k = letter ? `[${key}${key.toLowerCase()}]` : key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Marks around the name ("**A**", a quoted "A"); a bracket after it is left for the meaning ("B) a list per machine").
  const open = '[*_`"\\u201c\\u300c]*';
  const close = '[*_`"\\u201d\\u300d]*';
  const named = `((?:${NOUN_ZH}|${NOUN_EN})\\s*${open}${k})`;
  // A letter alone; a number only where it opens a list line ("1. one row", "2) a list").
  const alone = letter ? `|(?<![\\p{L}\\p{N}])${open}${key}` : `|(?<=(?:^|\\n)[ \\t>*\\u2022|-]{0,8})${k}(?=[.)\\uff09\\u3001:\\uff1a])`;
  for (const m of t.matchAll(new RegExp(`(?:${named}${alone})${close}(?![A-Za-z0-9])`, 'gu'))) {
    const from = m.index + m[0].length;
    const rest = t.slice(from, from + 400).split('\n');
    // What the same line says after the name: the next line is another choice's.
    let tail = rest[0]!;
    const inList = LINE_OPENS.test(t.slice(Math.max(0, m.index - 12), m.index));
    const means = (inList ? MEANS_IN_LIST : MEANS).exec(tail);
    if (means) tail = tail.slice(means[0].length);
    // "A good plan" is an article: a letter alone counts when a mark opens its meaning or CJK follows.
    else if (!m[1] && tail.trim() && !/^\s*[\u3400-\u9fff]/.test(tail)) continue;
    tail = tail.replace(LEAD_MARKS, '');
    // The name stands on a line of its own (a heading, "A:"): its meaning is the line under it.
    if (!tail.trim() && nextLine && (inList || means)) {
      tail = (rest.slice(1).find((l) => l.trim()) ?? '').replace(LEAD_MARKS, '').replace(/^[-\u2022>#\s]+/, '').replace(LEAD_MARKS, '');
      // The line under it opens with another choice's name ("- A" then "- B: one card per machine"): that is B's meaning, not A's.
      if (OTHER_CHOICE_OPENS.test(tail)) continue;
    }
    if (!/^[\p{L}\p{N}]/u.test(tail) || NO_MEANING.test(tail)) continue;
    const said = tail.split(/[\u3002;\uff1b\n?\uff1f!\uff01]|\.(?:\s|$)/u)[0].replace(PICK_WORDS, '');
    if (weight(plain(said)) >= 8) return true;
  }
  return false;
}

/**
 * A choice named by a letter or number that nothing he reads explains, as { label, key }, or null.
 * The names are read from the buttons and the question; the meaning may stand anywhere on the card
 * (the question, the rest, a choice's own line, or its own label: "B: list it per machine"). Pure.
 */
export function unexplainedOption(question: string, detail: string, choices: readonly ChoiceShape[]): { label: string; key: string } | null {
  const body = [question, detail].join('\n');
  const all = [body, ...choices.map((c) => (c.detail?.trim() ? `${c.label}: ${c.detail}` : c.label))].join('\n');
  // A choice's own line says what a click does: the name on its label is explained there.
  const known = new Set(choices.filter((c) => weight(plain(c.detail ?? '')) >= 8).flatMap((c) => keysOf(c.label)));
  const names = [...choices.flatMap((c) => keysOf(c.label).map((key) => ({ label: c.label, key }))), ...letteredIn(question).map((key) => ({ label: firstSentence(question), key }))];
  for (const n of names) {
    if (known.has(n.key)) continue;
    known.add(n.key);
    // A name on a line of its own is explained by the line under it only in his text: under a label stands another choice.
    if (!explains(body, n.key, true) && !explains(all, n.key)) return n;
  }
  return null;
}

/** Words for how a thing on screen looks or is laid out: with lettered choices they make a design pick. */
const LOOKS = /\b(?:UI|layout|mock-?up|look and feel|redesign)\b|\u6837\u5b50|\u5916\u89c2|\u5e03\u5c40|\u6837\u5f0f|\u754c\u9762|\u914d\u8272|\u8bbe\u8ba1\u7a3f|\u8bbe\u8ba1\u56fe/i;

/**
 * What a card with lettered choices lacks to be read alone, each in the refusal's words (the three
 * of 2026-11-29 are named together, so one send-back says everything):
 *   - a pick between lettered designs of something on screen carries no design page;
 *   - a choice is named by a letter or number nothing on the card explains.
 */
export function letteredLacks(question: string, detail: string, choices: readonly ChoiceShape[], hasPicture: boolean): string[] {
  const out: string[] = [];
  const front = [question, ...choices.map((c) => c.label)];
  const letters = [...new Set(front.flatMap(letteredIn))];
  if (letters.length && front.some((x) => LOOKS.test(x)) && !hasPicture) {
    out.push(`it has them pick between designs (${letters.join(', ')}) of something on screen and shows no design page: put the page's absolute path `
      + 'on the card (one HTML page with every option pictured, your pick on top), with its review in design_review (thread_update or thread_create carry it).');
  }
  const unnamed = unexplainedOption(question, detail, choices);
  if (unnamed) {
    out.push(`"${unnamed.label}" names ${unnamed.key}, and nothing on the card says what ${unnamed.key} is: say what each option is in a line of its `
      + 'own on the card (or as that choice\'s own line), so they can pick without reading back.');
  }
  return out;
}
