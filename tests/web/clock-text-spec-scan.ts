/**
 * Finds the browser tests that assert a countdown or a relative time to the minute or the second
 * ("in 12h 40m", "Checked 5m ago", "Last seen 2 min ago", "tries again in 3m") and do not pin the
 * page's clock (tests/web/browser-spec-clock-text-guard.test.ts says why).
 *
 * Such text is the page's clock minus a time the spec chose (a fixture's `Date.now() - 5 * MIN`, a
 * job's next run). Unless the page's clock is pinned to the spec's, the text moves on while the
 * run is slow, and the assertion fails on a loaded host only.
 */
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { walk } from './css-scan';

/** A number in the text: a literal digit first ("12", "1\d", "3[0-9]", "(39|40)"), never an open "\d+". */
const N = String.raw`(?:\((?:\?:)?)?\d[\d|]*\)?(?:\\d|\[0-9\])?`;
/** A unit of a minute or less: a slow run is seconds to minutes, so only these can tip over. */
const FINE = String.raw`(?:s|secs?|seconds?|m|mins?|minutes?)\b`;
const SPACE = String.raw`(?:\s|\\s)`;
/** "5m ago", "2 min ago", "1\dm ago", "1h 5m ago". */
const AGO = new RegExp(String.raw`(?<![\w\\])(?:${N}${SPACE}?h${SPACE})?${N}${SPACE}?${FINE}${SPACE}+ago\b`);
/** "in 3m", "in 12h 40m", "in 3m 12s". */
const IN = new RegExp(String.raw`\bin${SPACE}(?:${N}${SPACE}?h${SPACE})?${N}${SPACE}?${FINE}`);

/** The words of a distance from now to the minute or the second in a text or a pattern, or null. */
export function fineDistance(text: string): string | null {
  return (AGO.exec(text) ?? IN.exec(text))?.[0] ?? null;
}

/** The matchers whose expected value is the text on the page. */
const MATCHERS = new Set([
  'toHaveText', 'toContainText', 'toHaveAttribute', 'toHaveAccessibleName', 'toHaveAccessibleDescription',
  'toHaveTitle', 'toHaveValue', 'toMatch', 'toBe', 'toEqual', 'toStrictEqual', 'toContain',
]);

/**
 * A pin: the page's Date held where the spec says (setFixedTime, pinPageDate), or its clock paused
 * at a time the spec chose (pauseAt, pausePageClock, reloadAwayFor) and moved by hand from there.
 */
const PIN_METHODS = new Set(['setFixedTime', 'pauseAt']);
const PIN_FUNCTIONS = new Set(['pausePageClock', 'pinPageDate', 'reloadAwayFor']);
/** What lets the page's time run again: pinPageDate's release(), or setSystemTime / resume on the clock. */
const RELEASE_METHODS = new Set(['release', 'setSystemTime', 'resume']);

export interface ClockTextMember { file: string; title: string; line: number; words: string; pinned: boolean }

function literalTexts(node: ts.Node, out: string[]): void {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isRegularExpressionLiteral(node)) out.push(node.text);
  else if (ts.isTemplateExpression(node)) out.push(node.head.text + node.templateSpans.map((s) => `\${}${s.literal.text}`).join(''));
  ts.forEachChild(node, (c) => literalTexts(c, out));
}

const calleeName = (call: ts.CallExpression): string => {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return `${ts.isIdentifier(e.expression) ? e.expression.text : '?'}.${e.name.text}`;
  return '';
};
const isTest = (call: ts.CallExpression) => /^test(?:\.only|\.fixme|\.fail|\.slow)?$/.test(calleeName(call))
  && call.arguments.length >= 2 && !ts.isObjectLiteralExpression(call.arguments[0]!);
const isHook = (call: ts.CallExpression) => /^test\.before(?:Each|All)$/.test(calleeName(call));
const method = (call: ts.CallExpression) => ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : null;
const isPinCall = (call: ts.CallExpression) => {
  const m = method(call);
  if (m !== null && PIN_METHODS.has(m) && ts.isPropertyAccessExpression(call.expression) && /\bclock$/.test(call.expression.expression.getText())) return true;
  return ts.isIdentifier(call.expression) && PIN_FUNCTIONS.has(call.expression.text);
};

function calls(node: ts.Node, out: ts.CallExpression[] = []): ts.CallExpression[] {
  if (ts.isCallExpression(node)) out.push(node);
  ts.forEachChild(node, (c) => { calls(c, out); });
  return out;
}

/**
 * Every test of one spec that asserts a fine distance, and whether the page's clock is pinned at
 * that assertion: a pin call (or a call of a file helper that pins) earlier in the test, with no
 * release between it and the assertion, or a hook of the file that pins.
 */
export function scanClockText(file: string, src: string): ClockTextMember[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  // A file's own helpers that pin, so a test that calls one pins too; and its hooks, which pin every test.
  const pinning = new Set<string>();
  let hooksPin = false;
  const collect = (n: ts.Node) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.body && calls(n.body).some(isPinCall)) pinning.add(n.name.text);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer
      && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) && calls(n.initializer).some(isPinCall)) pinning.add(n.name.text);
    if (ts.isCallExpression(n) && isHook(n) && calls(n).some((c) => c !== n && isPinCall(c))) hooksPin = true;
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const pins = (c: ts.CallExpression) => isPinCall(c) || (ts.isIdentifier(c.expression) && pinning.has(c.expression.text));
  const releases = (c: ts.CallExpression) => { const m = method(c); return m !== null && RELEASE_METHODS.has(m); };

  const out: ClockTextMember[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && isTest(n)) {
      const first = n.arguments[0]!;
      const title = ts.isStringLiteralLike(first) ? first.text : first.getText(sf);
      const inTest = calls(n).filter((c) => c !== n);
      const pinnedAt = (at: number) => {
        if (hooksPin) return true;
        let state = false;
        for (const c of inTest) {
          if (c.getStart(sf) >= at) break;
          if (pins(c)) state = true;
          else if (state && releases(c)) state = false;
        }
        return state;
      };
      for (const m of inTest) {
        if (!ts.isPropertyAccessExpression(m.expression) || !MATCHERS.has(m.expression.name.text)) continue;
        const texts: string[] = [];
        m.arguments.forEach((a) => literalTexts(a, texts));
        for (const text of texts) {
          const words = fineDistance(text);
          if (words) out.push({ file, title, line: sf.getLineAndCharacterOfPosition(m.getStart(sf)).line + 1, words, pinned: pinnedAt(m.getStart(sf)) });
        }
      }
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Every member under `dir` (the browser specs), each file named from `dir`. */
export function scanClockTextSpecs(dir: string): ClockTextMember[] {
  return walk(dir, ['.spec.ts']).sort().flatMap((path) => scanClockText(relative(dir, path), readFileSync(path, 'utf8')));
}
