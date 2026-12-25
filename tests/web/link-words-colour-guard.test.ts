/**
 * A link's words read in the accent's text twin, `--accent-text`, never in the fill `--accent`.
 *
 * 2026-12-25, the UI audit, a walk of the pages for words under 4.5:1 against their ground: every
 * bare link ("Open Sessions" on Usage, "Full guide" on the plugin page) read rgb(0, 122, 255) on
 * white, 4.0:1, and 3.8:1 on a dark card, because the base `a` rule took `--accent`; five page
 * rules restated it. The Apps cards' "Get" read the same, and "Needs setup" an amber of its own at
 * 3.5:1. The twins exist for this (globals.css: "text-safe twins for small text"); the family's
 * link key (`.btn-link`), an on chip and a picked row already read in `--accent-text`.
 *
 * Read here: a rule whose subject is a link (`a`, `a.x`, `x a`) and that sets
 * `color: var(--accent)`. The links inside a chat and a rendered document are listed: they stand
 * on the chat's own palette, which sets both colours for a session, and were not changed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk, scanCss } from './css-scan';

const WEB = join(__dirname, '..', '..', 'web', 'src');
const rel = (p: string) => relative(WEB, p).split('\\').join('/');

/** The subject (the last compound) is a link. */
const isLink = (selector: string) => /(^|[\s>+~])a(?![\w-])[^\s>+~]*$/.test(selector.trim());
const fillAccent = (prop: string, value: string) => prop === 'color' && /^var\(--accent\)(\s*!important)?$/.test(value.trim());

/** Links in a chat or a rendered document, on the chat's palette. Only ever delete a line. */
const CHAT_AND_DOCUMENT = new Set([
  '.chat-collapsed-summary a.task-link',
  '.markdown-body a',
  '.markdown-body a.task-link',
  '.markdown-body code a.task-link.task-link-code',
  '.chat-tool-block-result code a.task-link.task-link-code',
  '.chat-tool-block-result a.task-link',
  '.chat-tool-block-pre a.task-link',
  '.todo-detail-note.markdown-body a',
  '.notes-editor .tiptap a.task-link',
  '.triage-session-task-ref a.task-link',
  'a.file-link',
  '.session-diff-rendered .markdown-body a',
  'a.letter-link',
  'a.thread-link',
]);

describe("a link's words read in the accent's text twin", () => {
  const sheets = walk(WEB, ['.css']).map((f) => [rel(f), readFileSync(f, 'utf8')] as const);
  const found = sheets.flatMap(([file, text]) => scanCss(file, text)
    .filter((d) => fillAccent(d.prop, d.value))
    .flatMap((d) => d.selectors.filter(isLink).map((s) => ({ file, line: d.line, selector: s.replace(/\s+/g, ' ').trim() }))));

  it('tells a link from other subjects', () => {
    expect(isLink('a')).toBe(true);
    expect(isLink('.x a')).toBe(true);
    expect(isLink('.x > a.file-link:hover')).toBe(true);
    expect(isLink('.x a .icon')).toBe(false);
    expect(isLink('.area')).toBe(false);
    expect(isLink('.x-a')).toBe(false);
    expect(fillAccent('color', 'var(--accent)')).toBe(true);
    expect(fillAccent('color', 'var(--accent-text)')).toBe(false);
    expect(fillAccent('background-color', 'var(--accent)')).toBe(false);
  });

  it('the base link rule takes the text twin', () => {
    const base = scanCss('styles/globals.css', readFileSync(join(WEB, 'styles', 'globals.css'), 'utf8'))
      .filter((d) => d.prop === 'color' && d.selectors.some((s) => s.trim() === 'a'));
    expect(base.map((d) => d.value.trim())).toEqual(['var(--accent-text)']);
  });

  it('no link outside a chat or a document takes the fill', () => {
    const off = found.filter((f) => !CHAT_AND_DOCUMENT.has(f.selector)).map((f) => `${f.file}:${f.line} ${f.selector}`);
    expect(off, 'drop the colour (the base link rule sets it) or write var(--accent-text)').toEqual([]);
  });

  it('the list follows every fix', () => {
    const still = new Set(found.map((f) => f.selector));
    expect([...CHAT_AND_DOCUMENT].filter((s) => !still.has(s)), 'no longer in the fill: delete its line').toEqual([]);
  });

  it("an Apps card's state words take the text twins", () => {
    const apps = scanCss('styles/apps-page.css', readFileSync(join(WEB, 'styles', 'apps-page.css'), 'utf8'))
      .filter((d) => d.prop === 'color' && d.selectors.some((s) => /\.apps-card-status--(get|update|warn)$/.test(s.trim())));
    expect(apps.map((d) => d.value.trim()).sort()).toEqual(['var(--accent-text)', 'var(--accent-text)', 'var(--priority-important-text)']);
  });
});
