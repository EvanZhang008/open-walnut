/**
 * A browser test that holds a sentence naming "daemon" holds one Walnut still says.
 *
 * 2026-12-09: the screens were reworded from "daemon" to "Walnut server" (one-name-walnut-server.test.ts), and
 * tests/e2e/browser/session-cron-chaos-helpers.ts kept the cron card's old sentence in its model of the
 * screen. Four chaos tests then waited for words the card no longer shows. The land check runs no browser
 * test, so main stayed red until the next browser run.
 *
 * The files are listed from the tree. Every sentence under tests/e2e/browser that says the word is one of:
 *   - found word for word in the product source: Walnut still says it;
 *   - a test's own title or the message of an `expect`: a developer reads it, the screen never shows it;
 *   - counted in browser-tests-old-words.todo.json: a fixture's own data (what an older host sends, a user's
 *     text, a mocked answer the page only echoes).
 * A file's count only falls. Rewording a product sentence that a browser test copies takes the sentence out
 * of the source, the file's count rises, and this fails before the land instead of in a browser run after
 * it: change the test to the words on the screen. `WALNUT_WRITE_BROWSER_OLD_WORDS=1` rewrites the counts
 * after you took some out.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(__dirname, '../..');
const TODO_FILE = path.join(__dirname, 'browser-tests-old-words.todo.json');
const BROWSER_TESTS = 'tests/e2e/browser';
const WORD = /\bdaemons?\b|\bsession helper\b/i;
/** A word glued to a code character is a code name: `daemon.port`, `build:daemon`, `daemon-start.log`, `[data-row="daemon"]`. */
const CODE_NAME = /[\w.:<>*=[\]/"-]*(?:[_<>*=[\]/"-]daemons?|daemons?[_<>*=[\]/"-]|\w[.:]daemons?|daemons?[.:]\w)[\w.:<>*=[\]/"-]*/gi;
const prose = (text: string) => text.replace(/`[^`]*`/g, ' ').replace(CODE_NAME, ' ');
const oneLine = (text: string) => text.replace(/\\'/g, "'").replace(/\s+/g, ' ').trim();

function filesUnder(dir: string, keep: (name: string) => boolean, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') filesUnder(p, keep, out); }
    else if (keep(e.name)) out.push(p);
  }
  return out.sort();
}
const rel = (p: string) => path.relative(ROOT, p);

/** A test's title, a step's name, or an argument of `expect(...)` itself (its failure message). */
function isTestsOwnWords(node: ts.Node): boolean {
  const call = node.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(node as ts.Expression)) return false;
  return /^(test|it|describe|expect)(\.\w+)*$/.test(call.expression.getText().replace(/\s+/g, ''));
}

interface Sentence { file: string; line: number; text: string; parts: string[] }

/** Each string, template or regular expression of a browser test that reads as a sentence and says the word. */
export function sentencesOf(file: string, text: string): Sentence[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Sentence[] = [];
  const check = (node: ts.Node, parts: string[]) => {
    const whole = parts.join(' ');
    if (!whole.includes(' ') || !WORD.test(prose(whole)) || isTestsOwnWords(node)) return;
    out.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: oneLine(whole).slice(0, 160), parts });
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) check(node, [node.text]);
    else if (ts.isTemplateExpression(node)) check(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)]);
    else if (ts.isRegularExpressionLiteral(node)) check(node, [node.text.replace(/^\/|\/[a-z]*$/g, '')]);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** The product's files that say the word at all, as one text: where a sentence Walnut still says is found. */
function productText(): string {
  const isSource = (n: string) => /\.(tsx?|md)$/.test(n) && !n.endsWith('.d.ts') && !/\.test\.tsx?$/.test(n);
  return [...filesUnder(path.join(ROOT, 'src'), isSource), ...filesUnder(path.join(ROOT, 'web/src'), isSource)]
    .map((p) => fs.readFileSync(p, 'utf8')).filter((t) => WORD.test(t)).map(oneLine).join('\n');
}

/** A sentence Walnut still says: each of its pieces (a template's text between `${...}`) is in the source. */
export function stillSaid(s: Sentence, product: string): boolean {
  const pieces = s.parts.map(oneLine).filter((p) => p.length > 12);
  return pieces.length > 0 && pieces.every((p) => product.includes(p));
}

/** Reading the product source and parsing every browser test that says the word takes a while. */
const SLOW = 120_000;

describe('a browser test that names the daemon holds a sentence Walnut still says', () => {
  const files = filesUnder(path.join(ROOT, BROWSER_TESTS), (n) => /\.tsx?$/.test(n));
  let old: Sentence[] | undefined;
  const oldWords = () => {
    if (!old) {
      const product = productText();
      old = files.flatMap((p) => { const text = fs.readFileSync(p, 'utf8'); return WORD.test(text) ? sentencesOf(rel(p), text) : []; })
        .filter((s) => !stillSaid(s, product));
    }
    return old;
  };
  const countsNow = () => {
    const counts: Record<string, number> = {};
    for (const s of oldWords()) counts[s.file] = (counts[s.file] ?? 0) + 1;
    return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  };

  it('finds the browser tests it guards', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.map(rel)).toContain('tests/e2e/browser/session-cron-chaos-helpers.ts');
  });

  it('reads a sentence, a template and a regular expression, and leaves out a title, a message and a code name', () => {
    const text = [
      'test(\'the daemon restarts and the card stays\', async () => {',
      '  await expect(card, \'the daemon answered\').toContainText(\'its daemon predates job details\')',
      '  const label = `Uploading the session daemon to ${host}`',
      '  await expect(row).toHaveText(/the daemon did not answer/)',
      '  const file = \'see daemon-start.log there\'',
      '  await page.locator(\'[data-row="daemon"] dt\').click()',
      '})',
    ].join('\n');
    expect(sentencesOf('x.spec.ts', text).map((s) => s.text)).toEqual([
      'its daemon predates job details',
      'Uploading the session daemon to',
      'the daemon did not answer',
    ]);
  });

  it('a sentence the product still says is not an old one', () => {
    const [s] = sentencesOf('x.spec.ts', 'const a = \'Daemon is shutting down; retry after reconnecting\'');
    expect(stillSaid(s, 'throw new Error(\'Daemon is shutting down; retry after reconnecting\')')).toBe(true);
    expect(stillSaid(s, 'throw new Error(\'The Walnut server here is shutting down\')')).toBe(false);
  });

  it('no browser test gained a sentence Walnut no longer says', () => {
    const now = countsNow();
    if (process.env.WALNUT_WRITE_BROWSER_OLD_WORDS === '1') fs.writeFileSync(TODO_FILE, `${JSON.stringify(now, null, 2)}\n`);
    const todo = JSON.parse(fs.readFileSync(TODO_FILE, 'utf8')) as Record<string, number>;
    const grown = Object.entries(now).filter(([file, n]) => n > (todo[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} (recorded ${todo[file] ?? 0}):\n${oldWords().filter((s) => s.file === file).map((s) => `    line ${s.line}: ${s.text}`).join('\n')}`);
    expect(grown, 'a browser test holds a sentence naming "daemon" that the product source no longer holds: '
      + 'when the screen was reworded, change the test to the words it shows now').toEqual([]);
  }, SLOW);

  it('a file that lost old sentences has its count lowered', () => {
    const now = countsNow();
    const todo = JSON.parse(fs.readFileSync(TODO_FILE, 'utf8')) as Record<string, number>;
    const stale = Object.entries(todo).filter(([file, n]) => (now[file] ?? 0) < n).map(([file, n]) => `${file}: recorded ${n}, now ${now[file] ?? 0}`);
    expect(stale, 'lower the counts: WALNUT_WRITE_BROWSER_OLD_WORDS=1 bun run test:focus tests/docs/browser-tests-say-what-walnut-says.test.ts').toEqual([]);
  }, SLOW);
});
