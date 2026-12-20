/**
 * A browser spec that waits for a busy line writes the mark its screen writes.
 *
 * 2026-12-20: the two lands that gave each area one trailing mark (the ellipsis character outside
 * Settings, three periods in the Settings panes: tests/web/trailing-dots-guard.test.ts) changed
 * about sixty browser pins with them and still left five specs on the old mark. Two went red on
 * main's browser baseline (a pattern that ended in three escaped periods for "Starting <question>…",
 * an option that reads "Loading..." expected with the character). Three kept passing without
 * waiting for anything: `not.toContainText('Loading paired phones…')` of a line that now ends in
 * three periods is true at once.
 *
 * So a phrase of two or more words that a spec ends in one mark, and that the app writes only with
 * the other, fails here. A value in the phrase (`${name}`, `{name}`) and a wildcard of a pattern
 * (`.+`) read as the same word, so `/^Starting .+\.\.\.$/` meets `Starting ${question}…`.
 *
 * What this does not see: a phrase of one word ("Loading", "Saving"), which each area writes with
 * its own mark; a phrase the app writes both ways (a Settings pane and another screen); words the
 * server sends (src/); and a spec's phrase that is not the app's (the text of a made-up reply).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { walk } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { decodeEscapes, stripComments } from './source-text-scan';

const SPECS = path.resolve(WEB_SRC, '../../tests/e2e/browser');

type Mark = 'periods' | 'ellipsis';
interface Phrase { words: string[]; mark: Mark; line: number }

const MARK = /\.\.\.(?!\.)|…/g;

/** The phrases of a text that end in a mark: the last three words before it, inside its string. */
function phrasesIn(text: string): Phrase[] {
  const out: Phrase[] = [];
  for (const m of text.matchAll(MARK)) {
    const raw = text.slice(Math.max(0, m.index! - 160), m.index!);
    if (!/[A-Za-z0-9)\]%}+*]$/.test(raw)) continue;
    // A value reads as one word before the string is cut out: `${on ? 'the CEO' : name}` holds quotes.
    const before = raw.replace(/\$?\{[^{}]*\}/g, ' X ');
    // The string or pattern the mark stands in starts at the last quote, tag end, line start or `/^`.
    const cut = Math.max(...["'", '"', '`', '>', '\n', '/', '^'].map((c) => before.lastIndexOf(c)));
    const said = before.slice(cut + 1).replace(/\.[+*]\??|\\[wSd][+*]\??/g, ' X '); // a wildcard of a pattern
    const words = (said.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).map((w) => w.toLowerCase());
    if (words.length > 0) out.push({ words: words.slice(-3), mark: m[0] === '…' ? 'ellipsis' : 'periods', line: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

/**
 * A spec's text as its strings read: `…` decoded, the escaped periods of a pattern plain, and
 * the lines that name a test left empty (a name says what is tested, in the spec's own words).
 */
const specText = (src: string) => decodeEscapes(stripComments(src))
  .replace(/\\\./g, '.')
  .replace(/^[ \t]*(?:test|it|describe)(?:\.\w+)*\([ \t]*[`'"].*$/gm, '');

/** The phrase a spec line is judged by: its longest ending of three or two words the app writes. */
function judged(p: Phrase, written: ReadonlyMap<string, ReadonlySet<Mark>>): { key: string; marks: ReadonlySet<Mark> } | null {
  for (const n of [3, 2]) {
    if (p.words.length < n) continue;
    const key = p.words.slice(-n).join(' ');
    const marks = written.get(key);
    if (marks) return { key, marks };
  }
  return null;
}

/**
 * Spec phrases that are not a line of the app, by `spec file | phrase`, each with what it is.
 * Only these, and only fewer.
 */
const NOT_THE_APPS_LINE: Record<string, string> = {
  'codex-recovery.spec.ts | still working': 'the text of a made-up reply the mock engine streams ("thinking...still working...done"), not a line the app writes',
  'session-status-store.spec.ts | is working': 'a status the task menu does not write any more ("AI is working..."); its test is listed in tests/setup/known-failures-browser.json',
};

describe('trailing dots: a browser spec writes the mark its screen writes', () => {
  const written = new Map<string, Set<Mark>>();
  for (const f of walk(WEB_SRC, ['.ts', '.tsx'])) {
    if (f.endsWith('.d.ts') || /\.test\.tsx?$/.test(f) || f.includes(`${path.sep}__tests__${path.sep}`)) continue;
    for (const p of phrasesIn(decodeEscapes(stripComments(fs.readFileSync(f, 'utf8'))))) {
      for (const n of [2, 3]) {
        if (p.words.length < n) continue;
        const key = p.words.slice(-n).join(' ');
        written.set(key, (written.get(key) ?? new Set<Mark>()).add(p.mark));
      }
    }
  }
  const specs = walk(SPECS, ['.ts']).sort().map((f) => ({ file: path.basename(f), src: fs.readFileSync(f, 'utf8') }));
  const off = specs.flatMap((s) => phrasesIn(specText(s.src)).flatMap((p) => {
    const j = judged(p, written);
    return j && !j.marks.has(p.mark) ? [{ key: `${s.file} | ${j.key}`, at: `${s.file}:${p.line}`, wants: [...j.marks][0]! }] : [];
  }));

  it('reads the app and the specs', () => {
    expect(written.size).toBeGreaterThan(300);
    expect(specs.length).toBeGreaterThan(400);
    expect(written.get('loading paired phones')).toEqual(new Set(['periods']));
    expect(written.get('starting x')?.has('ellipsis')).toBe(true);
  });

  it('no spec ends an app phrase in the mark the app does not write', () => {
    const bad = off.filter((o) => !(o.key in NOT_THE_APPS_LINE)).map((o) => `${o.at} "${o.key.split(' | ')[1]}": the app writes ${o.wants === 'ellipsis' ? 'the ellipsis character' : 'three periods'}`);
    expect(bad, 'a spec waits for the line as its screen writes it; a made-up text joins NOT_THE_APPS_LINE with what it is').toEqual([]);
  });

  it('the listed phrases only get fewer, and each is still there', () => {
    const live = new Set(off.map((o) => o.key));
    expect(Object.keys(NOT_THE_APPS_LINE).filter((k) => !live.has(k)), 'gone: take it out of NOT_THE_APPS_LINE').toEqual([]);
    for (const why of Object.values(NOT_THE_APPS_LINE)) expect(why.length).toBeGreaterThan(20);
  });

  it('finds a phrase in a string, a template and a pattern, and judges it by what the app writes', () => {
    const app = phrasesIn([
      "const a = busy ? 'Loading paired phones...' : 'Phones';",
      'const b = `Starting ${question}…`;',
      '<p>Still reading settings files on {hostText}…</p>',
      "const c = 'Saving...'; const d = [...list];",
    ].join('\n'));
    expect(app.map((p) => [p.line, p.words.join(' '), p.mark])).toEqual([
      [1, 'loading paired phones', 'periods'],
      [2, 'starting x', 'ellipsis'],
      [3, 'files on x', 'ellipsis'],
      [4, 'saving', 'periods'],
    ]);
    const made = new Map<string, Set<Mark>>([['loading paired phones', new Set<Mark>(['periods'])], ['paired phones', new Set<Mark>(['periods'])], ['starting x', new Set<Mark>(['ellipsis'])], ['on x', new Set<Mark>(['ellipsis', 'periods'])]]);
    const spec = phrasesIn(specText([
      "await expect(s).not.toContainText('Loading paired phones\\u2026')",
      'await expect(l).toHaveText(/^Starting .+\\.\\.\\.$/)',
      'await expect(n).toHaveText(`Still reading on ${HOST}...`)',
      "await expect(o).toHaveText('Loading...')",
      "const reply = 'thinking...still working...done'",
      '// a comment: Loading paired phones…',
      "test('These are important... saves a rule', async ({ page }) => {",
    ].join('\n')));
    expect(spec.map((p) => [p.line, p.words.join(' '), p.mark, judged(p, made)?.key ?? null, judged(p, made)?.marks.has(p.mark) ?? null])).toEqual([
      [1, 'loading paired phones', 'ellipsis', 'loading paired phones', false],
      [2, 'starting x', 'periods', 'starting x', false],
      [3, 'reading on x', 'periods', 'on x', true],
      [4, 'loading', 'periods', null, null],
      [5, 'thinking', 'periods', null, null],
      [5, 'thinking still working', 'periods', null, null],
    ]);
  });
});
