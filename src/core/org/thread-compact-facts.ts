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

const URL_RE = /https?:\/\/[^\s<>()[\]"'`]+/g;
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
  return NO_SPACES_RE.test(run) ? letters[0]! : letters.slice(0, UNIT_MAX).join('').toLowerCase();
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
interface Scan { facts: Set<string>; wrote: Set<string>; gives: Set<string> }

/** `answer`: the words are a model's, so a list marker at the start of a line is no number of theirs. */
function scan(text: string, answer = false): Scan {
  const facts = new Set<string>();
  const wrote = new Set<string>();
  const gives = new Set<string>();
  const fact = (key: string): void => { facts.add(key); wrote.add(key); gives.add(key); };
  const plain: string[] = [];
  for (const token of (answer ? text.replace(LIST_MARKER_RE, ' ') : text).split(/\s+/)) {
    if (!token || token.length > FACT_TOKEN_MAX) continue;
    const rest = token.replace(URL_RE, (u) => { fact(noEnd(u).toLowerCase()); return ' '; });
    plain.push(rest.replace(PIECE_RE, (piece) => {
      const p = pathOf(piece);
      if (!p) return piece;
      fact(`${p.path}${p.line}`);
      gives.add(p.path);
      return ' ';
    }));
  }
  for (const m of plain.join(' ').matchAll(NUMBER_RE)) {
    const before = m[1]?.trim();
    const unit = unitOf(m[3], m[4], m[5], m[6]);
    const digits = m[2]!.replace(/\D/g, '').length;
    const key = `${before && before !== '#' ? before : ''}${m[2]!}${unit}`;
    wrote.add(key);
    gives.add(key);
    if (unit || before || digits >= 2) facts.add(key);
  }
  return { facts, wrote, gives };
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
 * The checked words: the model's answer when it is not empty, at most COMPACT_TEXT_MAX, holds every
 * fact of the NEWEST part (what stands now is never lost) and writes no link, path or number that no
 * part gave, a lone digit too (nothing invented, nothing changed); else the fallback, the newest
 * part's own words, whole. With the fallback the fold still shows every part. Pure.
 */
export function compactWords(parts: ReadonlyArray<{ text: string }>, answer: string | null): { text: string; model: boolean } {
  const newest = parts[parts.length - 1]?.text ?? '';
  const fallback = { text: newest, model: false };
  const said = answer?.trim() ?? '';
  if (!said || said.length > COMPACT_TEXT_MAX) return fallback;
  const has = scan(said, true);
  for (const f of scan(newest).facts) if (!has.wrote.has(f)) return fallback;
  const given = new Set<string>();
  for (const p of parts) for (const f of scan(p.text).gives) given.add(f);
  for (const f of has.wrote) if (!given.has(f)) return fallback;
  return { text: said, model: true };
}
