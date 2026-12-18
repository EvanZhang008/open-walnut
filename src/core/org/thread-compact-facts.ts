/**
 * Compact, the check of the model's words (experiment `threads_compact`; rule 7 of thread-compact.ts):
 * the combined reply may neither lose a fact of the newest reply nor hold one no reply gave. A fact is
 * what a reader would act on and a rewording must keep as written:
 *
 *   link     `http(s)://...`, to its end, less the sentence's own end mark;
 *   path     rooted (/, ~/, ./, ../), three or more folders deep, or ending in a file extension,
 *            with its line suffix when it has one: "src/pump.ts:42" is one fact, and another line is
 *            another fact. "and/or", a fraction and a date are no path;
 *   number   a whole run of digits with its inner marks ("3,456", "0.4.2", "12/09", "03:05"), never a
 *            part of a longer one, so "5 min" is not found in "15 min" nor "$30" in "$300". With its
 *            unit when it has one: a sign (%, a degree, a currency), Latin letters written onto it
 *            ("2GB"), a known unit after one space or hyphen ("40 minutes" and "40 min" are the same
 *            fact), or letters of another script written onto it or after one space (otherUnit: the
 *            first letter in a script written without spaces between words, else the word). An
 *            ordinary Latin word after a space is never a unit ("#482 merged" is the number 482). A
 *            number counts as a fact with a unit, after `#`, or with two or more digits; a lone digit
 *            ("3 of them") does not.
 *
 * Both ways are checked (compactWords):
 *   kept      every fact of the newest reply is in the model's words;
 *   not made  every link, path and NUMBER the model's words write is in some reply they were written
 *             from, a lone digit too ("3 tests failed" never becomes "2 tests failed"). Only a list
 *             marker at the start of a line ("1." "2)") is no number of the words. A path the model
 *             writes without its line is found in the same path written with one.
 * Else the newest reply's own words stand in.
 *
 * Known and left as they are: a sign before a number is not read ("-15%" and "+15%" compare the
 * same), a path two folders deep with no file extension is no fact, and a link is compared in lower case.
 *
 * Every pattern here reads a token once: the words are split on white space first, a token longer
 * than FACT_TOKEN_MAX holds no fact (a pasted blob is no sentence), and no pattern can run over the
 * same characters twice, so an answer of any length is read in time that grows with its length
 * (2026-12-15 review: a run of 20,000 letters took 1.5 s in the patterns this file replaced).
 * Pure, no node-only import: the page reads thread-compact.ts, which reads this file.
 */

/** The longest combined words a model may write. */
export const COMPACT_TEXT_MAX = 4000;
/** A token longer than this is read for no fact. */
export const FACT_TOKEN_MAX = 512;

/** A link runs to white space, a bracket or quote, or a full-width mark of a sentence in Chinese or Japanese (none is in a link). */
const URL_RE = /https?:\/\/[^\s<>()[\]"'`\u3001\u3002\uff01\uff08\uff09\uff0c\uff1a\uff1b\uff1f\u300c\u300d\u300a\u300b\u300e\u300f\u3010\u3011\u2014\u2026]+/g;
/** A run of the characters a path is written with (and the colon of a line suffix). */
const PIECE_RE = /[\w.@+~/:-]+/g;
const PATH_OK = /^(?:~|\.{1,2})?\/?(?:[\w.@+-]+\/)+[\w.@+-]*$/;
/**
 * A number with what is written around it: `#` or a currency before; then a sign, Latin letters
 * written onto it, one Latin word after a space or hyphen, or a run of letters of another script
 * written onto it or after one space.
 */
const NUMBER_RE = /([#$€£¥]\s?)?(\d+(?:[.,:/-]\d+)*)(?:\s?(%|°\s?[CcFf]?)|([A-Za-zµ]+)|[ -]([A-Za-zµ]+)| ?((?:(?!\p{sc=Latin})\p{L})+))?/gu;
/** A script written without spaces between words: what follows a number there is told by its first letter. */
const NO_SPACES_RE = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
/** The general measure word of Chinese, written between a number and its noun or left out. */
const GENERAL_MEASURE = '\u4e2a';
/**
 * Letters that begin a unit of two: "\u516c\u91cc" (km) and "\u516c\u65a4" (kg), "\u5c0f\u65f6"
 * (hours), "\u5206\u949f" (minutes) and "\u5206" (points), "\u4e07\u5143" and "\u4e07\u7f8e\u5143",
 * "\u6642\u9593" and "\uc2dc\uac04" (hours, in Japanese and Korean) against a time of the day.
 */
const UNIT_PREFIX = '\u516c\u5c0f\u6beb\u5398\u5343\u767e\u4e07\u4ebf\u7f8e\u661f\u5206\u6642\uc2dc';
/** "Month": after the measure word a span of months, else a month of the year. */
const MONTH = '\u6708';
/** A list marker at the start of a line ("1." "2)"): no number of the words it stands before. */
const LIST_MARKER_RE = /^[ \t]*\d{1,2}[.)](?=[ \t]|$)/gm;

/** Known units by every way they are written, each with the one form it is compared in. */
const UNITS = new Map<string, string>();
for (const names of [
  'ms msec millisecond milliseconds', 's sec secs second seconds', 'min mins minute minutes', 'h hr hrs hour hours',
  'd day days', 'wk wks week weeks', 'mo month months', 'y yr yrs year years', 'am', 'pm', '% percent pct',
  'b byte bytes', 'kb', 'mb', 'gb', 'tb', 'pb', 'kib', 'mib', 'gib', 'tib',
  'mm', 'cm', 'm meter meters metre metres', 'km', 'in inch inches', 'ft', 'yd', 'mi mile miles',
  'mg', 'g gram grams', 'kg', 'lb lbs', 'oz', 'ml', 'l liter liters litre litres', 'gal',
  'c', 'f', 'k', 'v', 'w', 'kw', 'kwh', 'mw', 'hz', 'khz', 'mhz', 'ghz',
  'px', 'pt', 'em', 'rem', 'fps', 'rpm', 'bps', 'kbps', 'mbps', 'gbps', 'qps', 'rps', 'x',
  'usd dollar dollars', 'eur euro euros', 'gbp', 'cent cents',
]) { const all = names.split(' '); for (const n of all) UNITS.set(n, all[0]!); }
/** Units that are ordinary words after a space ("3 in the bed"): a unit only written onto the number. */
const ONLY_ATTACHED: ReadonlySet<string> = new Set(['in']);
/** Letters written onto a number that are no unit ("the 2nd bed"). */
const ORDINALS: ReadonlySet<string> = new Set(['st', 'nd', 'rd', 'th']);
/** The longest unit kept as written. */
const UNIT_MAX = 12;

const END_MARKS = '.,;:!?';
/** `s` less the sentence's own end marks (walked from the end: no pattern runs over them twice). */
function noEnd(s: string): string {
  let n = s.length;
  while (n > 0 && END_MARKS.includes(s[n - 1]!)) n--;
  return n === s.length ? s : s.slice(0, n);
}

/**
 * A piece of a token is a path: rooted, deep, or naming a file, and holding a letter. `path`: as
 * compared; `line`: its line suffix (":42", ":42:7"), '' with none.
 */
function pathOf(piece: string): { path: string; line: string } | null {
  const whole = noEnd(piece);
  const line = /(?::\d+){1,2}$/.exec(whole)?.[0] ?? '';
  const p = line ? whole.slice(0, -line.length) : whole;
  if (!PATH_OK.test(p) || !/[A-Za-z]/.test(p)) return null;
  const rooted = /^(?:~|\.{1,2})?\//.test(p);
  const deep = p.split('/').filter(Boolean).length >= 3;
  const file = /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(p);
  return rooted || deep || file ? { path: p.toLowerCase(), line } : null;
}

/**
 * Letters of another script after a number, as its unit is compared: the first letter in a script
 * written without spaces between words (what follows it is the sentence, not the unit), else the
 * word, in lower case, cut to UNIT_MAX letters.
 */
function otherUnit(run: string): string {
  const letters = [...run];
  if (!NO_SPACES_RE.test(run)) return letters.slice(0, UNIT_MAX).join('').toLowerCase();
  // A letter that only begins a unit ("\u516c\u91cc" km, "\u516c\u65a4" kg, "\u5c0f\u65f6" hour): the unit is its two letters.
  if (UNIT_PREFIX.includes(letters[0]!) && letters.length > 1) return `${letters[0]}${letters[1]}`;
  // The general measure word before a noun is no unit of its own: "2\u4e2a\u665a\u4e0a" is the "2\u665a" a reply wrote.
  if (letters[0] !== GENERAL_MEASURE || letters.length < 2) return letters[0]!;
  // With "month" the measure word says a span ("3 months"), without it a month of the year.
  return letters[1] === MONTH ? `${GENERAL_MEASURE}${MONTH}` : letters[1]!;
}

/** The unit of one number as compared, or '' for none. `other`: letters of a script other than Latin, onto it or after one space. */
function unitOf(sign: string | undefined, onto: string | undefined, after: string | undefined, other: string | undefined): string {
  if (sign) return sign === '%' ? '%' : sign.replace(/[°\s]/g, '').toLowerCase() || '°';
  if (onto) {
    const u = onto.toLowerCase();
    return ORDINALS.has(u) ? '' : UNITS.get(u) ?? u.slice(0, UNIT_MAX);
  }
  if (other) return otherUnit(other);
  const u = after?.toLowerCase();
  return u && !ONLY_ATTACHED.has(u) ? UNITS.get(u) ?? '' : '';
}

/**
 * What some words hold, each as compared. `facts`: what a rewording must keep. `wrote`: everything
 * they write that must come from somewhere (the facts, and every number, a lone digit too). `gives`:
 * what words written from them may write (`wrote`, and a path with a line also as the path alone).
 */
interface Scan {
  facts: Set<string>; wrote: Set<string>; gives: Set<string>; kinds: Map<string, FactKind>;
  /** Each fact and written number as the words write it, for a second read told what it missed. */
  shown: Map<string, string>;
}

/** What kind of thing a fact or a written number is: what a log line of a failed check names, never the words. */
export type FactKind = 'link' | 'path' | 'number' | 'digit';

/** `answer`: the words are a model's, so a list marker at the start of a line is no number of theirs. */
function scan(text: string, answer = false): Scan {
  const facts = new Set<string>();
  const wrote = new Set<string>();
  const gives = new Set<string>();
  const kinds = new Map<string, FactKind>();
  const shown = new Map<string, string>();
  const fact = (key: string, kind: FactKind, as: string): void => { facts.add(key); wrote.add(key); gives.add(key); kinds.set(key, kind); if (!shown.has(key)) shown.set(key, as); };
  const plain: string[] = [];
  for (const token of (answer ? text.replace(LIST_MARKER_RE, ' ') : text).split(/\s+/)) {
    if (!token || token.length > FACT_TOKEN_MAX) continue;
    const rest = token.replace(URL_RE, (u) => { fact(noEnd(u).toLowerCase(), 'link', noEnd(u)); return ' '; });
    plain.push(rest.replace(PIECE_RE, (piece) => {
      const p = pathOf(piece);
      if (!p) return piece;
      fact(`${p.path}${p.line}`, 'path', noEnd(piece));
      gives.add(p.path);
      return ' ';
    }));
  }
  const joined = plain.join(' ');
  for (const m of joined.matchAll(NUMBER_RE)) {
    const before = m[1]?.trim();
    // Digits written onto Latin letters, or after one hyphen or underscore, are a piece of a name (a
    // commit "3fa9c21b07", an id "th-58a1c3", a part "PX-220", a version "v2"): the letter is a part
    // of the fact ("v2" is not "v3", even a lone digit), and a word of another script after it is the
    // sentence's, never its unit; so is a number after `#` ("#482"). Without this the same id read
    // "07" plus a Chinese word before that word, and "07" alone before a comma: a fact lost
    // (2026-12-17 probe). A Latin unit after it still counts ("PX-220 mm").
    const name = before ? undefined : /[A-Za-z][-_]?$/.exec(joined.slice(Math.max(0, m.index! - 2), m.index!))?.[0].toLowerCase();
    const glued = before === '#' || name !== undefined;
    // A time of the day or a date with its year ("09:11", "2026-12-17") counts no word of another script after it:
    // in Chinese that is the sentence's next word ("09:11 \u8fd0\u884c", where English says "at
    // 09:11"), and 8 of 8 good Chinese words of a 2026-12-17 probe were refused for it.
    const when = /^\d{1,2}:\d{2}(?::\d{2})?$/.test(m[2]!) || /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(m[2]!);
    const unit = glued || when ? unitOf(m[3], m[4], m[5], undefined) : unitOf(m[3], m[4], m[5], m[6]);
    const digits = m[2]!.replace(/\D/g, '').length;
    const key = `${name ?? (before && before !== '#' ? before : '')}${m[2]!}${unit}`;
    wrote.add(key);
    gives.add(key);
    const counts = !!(unit || before || name || digits >= 2);
    if (counts) facts.add(key);
    // As written, for a second read: a piece of a name as its whole name ("3fa9c21b07", never "07"),
    // else with its unit and never with a word after it that is none ("2 said").
    if (!shown.has(key)) shown.set(key, glued || /[\w-]/.test(joined[m.index! + m[0].length] ?? '') ? nameAt(joined, m.index!) : unit && !when ? noEnd(m[0].trim()) : `${m[1] ?? ''}${m[2]!}`);
    if (!kinds.has(key)) kinds.set(key, counts ? 'number' : 'digit');
  }
  return { facts, wrote, gives, kinds, shown };
}

/** The name a number at `at` is a piece of: the run of letters, digits and `#-_.` around it. */
function nameAt(text: string, at: number): string {
  let a = at;
  let b = at;
  while (a > 0 && /[\w#-]/.test(text[a - 1]!)) a--;
  while (b < text.length && /[\w.-]/.test(text[b]!)) b++;
  return noEnd(text.slice(a, b));
}

/**
 * The facts of some words the combined reply must keep: every link, every file path with its line and
 * every number with its unit, each as compared (lower case; a unit in its one form: "40 minutes"
 * reads "40min"). Pure.
 */
export function factsOf(text: string): string[] {
  return [...scan(text).facts];
}

/**
 * Why words were refused. `facts`: what was lost or made, as the words wrote it, each once: for a
 * second read only, never for a log line (it is his replies' text).
 */
/** `cause`: a node's words gave, under the line naming the thread's replies, a cause no reply gave (thread-compact-run.ts). */
export interface CompactMiss { why: 'empty' | 'long' | 'lost' | 'made' | 'cause'; kinds: FactKind[]; count: number; facts: string[] }

/**
 * Why the model's words were not taken (compactWords), or null when they are: `empty` (no words),
 * `long` (over COMPACT_TEXT_MAX), `lost` (a fact of the NEWEST part is not in them), `made` (they
 * write a link, path or number no part gave; `also`: other words they may write from, the thread's
 * title). `kinds`: the kinds of the facts lost or made, and
 * `count` how many, so a log line can say what failed without the words. Pure.
 */
export function compactWordsMiss(parts: ReadonlyArray<{ text: string }>, answer: string | null, also: readonly string[] = []): CompactMiss | null {
  const newest = parts[parts.length - 1]?.text ?? '';
  const said = answer?.trim() ?? '';
  if (!said) return { why: 'empty', kinds: [], count: 0, facts: [] };
  if (said.length > COMPACT_TEXT_MAX) return { why: 'long', kinds: [], count: 0, facts: [] };
  const has = scan(said, true);
  const kindsOf = (keys: string[], from: Scan): FactKind[] => [...new Set(keys.map((k) => from.kinds.get(k) ?? 'number'))].sort();
  const want = scan(newest);
  const lost = [...want.facts].filter((f) => !has.wrote.has(f));
  const shownOf = (keys: string[], from: Scan): string[] => [...new Set(keys.map((k) => from.shown.get(k) ?? k))];
  if (lost.length) return { why: 'lost', kinds: kindsOf(lost, want), count: lost.length, facts: shownOf(lost, want) };
  const given = new Set<string>();
  for (const t of [...parts.map((p) => p.text), ...also]) for (const f of scan(t).gives) given.add(f);
  const made = [...has.wrote].filter((f) => !given.has(f));
  return made.length ? { why: 'made', kinds: kindsOf(made, has), count: made.length, facts: shownOf(made, has) } : null;
}

/**
 * The checked words: the model's answer when it is not empty, at most COMPACT_TEXT_MAX, holds every
 * fact of the NEWEST part (what stands now is never lost) and writes no link, path or number that no
 * part gave, a lone digit too (nothing invented, nothing changed); else the fallback, the newest
 * part's own words, whole. With the fallback the fold still shows every part. Pure.
 */
export function compactWords(parts: ReadonlyArray<{ text: string }>, answer: string | null, also: readonly string[] = []): { text: string; model: boolean } {
  if (compactWordsMiss(parts, answer, also)) return { text: parts[parts.length - 1]?.text ?? '', model: false };
  return { text: answer!.trim(), model: true };
}
