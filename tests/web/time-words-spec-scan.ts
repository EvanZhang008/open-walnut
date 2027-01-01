/**
 * Finds a pattern in a browser test that pins a point in time to its dated form only
 * (tests/web/time-words-guard.test.ts, "browser tests take a near day in words").
 *
 * pointInTime (src/core/time-words.ts) writes a near day in words: "Today 7:49 AM", "yesterday
 * 9:40 PM", "tomorrow 8:00 AM", and "Nov 20, 9:40 PM" only for another day. A pattern that takes only
 * the dated form is right for a time days away and wrong for one the run itself made, so its test
 * goes red only on the day such a time first reaches it. 2026-12-16, main CI run 49742568419:
 * settings-help-short.spec.ts told a record row by /^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s?[AP]M$/
 * (written 2026-11-23, before the words came on 2026-11-27); a record from that run read
 * "Today 7:49 AM", and the spec measured it as a setting.
 */
import ts from 'typescript';
import { walk } from './css-scan';

/** A digit in a pattern: \d or [0-9]. */
const D = String.raw`(?:\\d|\[0-9\])`;
/** A digit's count: {1,2}, {2}, +, ?, or a second digit ("\d\d?"). */
const N = String.raw`(?:\{\d(?:,\d?)?\}|[+?*]|${D})*`;
/** A month and day: "[A-Z][a-z]{2} \d", "[JFMASOND][a-z]{2}", "\w+ \d", "\w{3} \d", "(Jan|Feb...)". */
const MONTH = new RegExp(String.raw`\[A-Z\]\[a-z\](?:\{\d(?:,\d?)?\}|[+*])|\[A-Za-z\]\{3\}|\[JFMASOND\]|\\w(?:\+|\{3\}) ${D}|\((?:\?:)?Jan\|`);
/** A clock: "\d{1,2}:\d{2}", "\d\d?:\d\d", "[0-9]+:[0-9]+". */
const CLOCK = new RegExp(`${D}${N}:${D}`);
const DAY_WORD = /today|yesterday|tomorrow/i;
/** fullTime's weekday before the month ("Fri, Nov 20, 2026, 9:40 PM"): always the date, never a day word. */
const WEEKDAY_FIRST = /\[A-Z\]\[a-z\]\{2\}, \[A-Z\]\[a-z\]\{2\} /;

/** Where each group of a pattern opens and closes, skipping escapes and character classes. */
function groups(src: string): Array<{ open: number; close: number }> {
  const out: Array<{ open: number; close: number }> = [];
  const stack: number[] = [];
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') inClass = true;
    else if (c === '(') stack.push(i);
    else if (c === ')' && stack.length) out.push({ open: stack.pop()!, close: i });
  }
  return out;
}

/** Can the pattern skip the text at `at`: it sits in a group marked ?, * or {0,...}. */
function canSkip(src: string, at: number): boolean {
  return groups(src).some((g) => g.open < at && at < g.close && /^(?:[?*]|\{0,)/.test(src.slice(g.close + 1)));
}

/**
 * What the literal's text asks for when it takes the dated form only, or null. A day word counts
 * only in the pattern's own text, not in a `${...}` it splices in (a variable named todayLabel).
 */
export function datedOnly(text: string): string | null {
  const month = MONTH.exec(text);
  if (!month) return null;
  if (!CLOCK.test(text.slice(month.index))) return null;
  const own = text.replace(/\$\{[^}]*\}/g, '');
  if (DAY_WORD.test(own) || WEEKDAY_FIRST.test(text) || canSkip(text, month.index)) return null;
  return `asks for "${month[0]} ... clock" only`;
}

/** A day after its month, at the end of the pattern or with a comma: no year may stand there. */
const YEARLESS = new RegExp(String.raw`\[A-Z\]\[a-z\]\{2\} ${D}${N}(?:\$|,(?! ?(?:${D}\{4\}|${D}{4})))`);

/** What the literal's text asks for when a day of another year, which carries its year after the comma, fails it, or null. */
export function yearless(text: string): string | null {
  const day = YEARLESS.exec(text);
  return day ? `takes "${day[0]}" and no year after it` : null;
}

export interface SpecTimeHit { file: string; line: number; text: string }

const kindOf = (file: string): ts.ScriptKind => /\.[mc]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;

/** Every regular expression, string and template literal of one file that `tells` finds something in (by default: the dated form only). */
export function scanSpecFile(file: string, src: string, tells: (text: string) => string | null = datedOnly): SpecTimeHit[] {
  if (!src.includes('\\d') && !src.includes('[0-9]')) return [];
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kindOf(file));
  const hits: SpecTimeHit[] = [];
  const visit = (n: ts.Node) => {
    let text: string | null = null;
    if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) text = n.getText(sf);
    // A string or template written for new RegExp(...): its doubled backslashes read as one.
    else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) text = n.getText(sf).replace(/\\\\/g, '\\');
    if (text !== null && tells(text)) hits.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text });
    if (!ts.isTemplateExpression(n)) ts.forEachChild(n, visit);
  };
  visit(sf);
  return hits;
}

/** The browser tests and their helpers. */
export const browserTestFiles = (dir: string): string[] => walk(dir, ['.ts', '.mts', '.js', '.mjs']);
