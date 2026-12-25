/**
 * A component sets no type size of its own in a `style`: words take their size from a class.
 *
 * 2026-12-25, the UI audit, measured in the create forms at 1280 px: every help line (a sentence
 * under a label or a field) was the family's small muted line, `text-xs text-muted`, 11 px, but
 * the agent form's "Select which context to inject…" wrote `fontSize: '0.85rem'` in its style
 * and came out 13.6 px, a size that is not on the scale; the project source picker wrote the
 * same 11 px by hand. A size written inline is out of sight of the style sheets' ratchets
 * (tests/web/ui-standard-ratchet.test.ts reads CSS).
 *
 * Read here: a literal `fontSize` in a component (a number, or a string that is not a `var()`),
 * counted per file. A size computed from a measure (an avatar's letters from its diameter) and one
 * that names a token are not literals. The files below keep theirs, each with why; a count only
 * goes down, and a NEW literal size anywhere else fails.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { walk } from './css-scan';

const WEB = join(__dirname, '..', '..', 'web', 'src');
const rel = (p: string) => relative(WEB, p).split('\\').join('/');
const LITERAL = /\bfontSize\s*:\s*(?:\d|['"`](?!var\())/g;
const literals = (text: string) => (text.match(LITERAL) ?? []).length;

/** Files that keep a literal size, with the count and why. */
const LISTED: Record<string, { count: number; why: string }> = {
  'components/common/AppErrorBoundary.tsx': { count: 5, why: 'the crash and lost-file screens draw their words inline: a style sheet may be what is missing' },
  'components/common/ClaudeStreamView.tsx': { count: 2, why: 'the subagent stream\'s system detail and its thinking block, a look of their own: to join the chat\'s fold line' },
  'components/sessions/SessionPanel.tsx': { count: 3, why: 'the plan bar\'s sub line and its two state words: to move to classes' },
  'components/chat/ClassicDrawingPad.tsx': { count: 1, why: 'the canvas text box writes at the drawing\'s own size times its scale, a measure' },
  'components/sessions/SessionTerminalPane.tsx': { count: 1, why: 'the terminal\'s own option, not a style' },
  'components/common/FileSourceEditor.tsx': { count: 1, why: 'a code editor\'s theme object, where its type is set' },
  'components/notes/RawMarkdownView.tsx': { count: 1, why: 'a code editor\'s theme object, where its type is set' },
};

describe('no type size of its own in a style', () => {
  const files = walk(WEB, ['.tsx']).map((f) => ({ file: rel(f), n: literals(readFileSync(f, 'utf8')) })).filter((f) => f.n > 0);

  it('no component outside the list writes a literal size, and a listed one writes no more', () => {
    const grew = files.filter((f) => f.n > (LISTED[f.file]?.count ?? 0)).map((f) => `${f.file}: ${f.n} (listed ${LISTED[f.file]?.count ?? 0})`);
    expect(grew, 'give the words a class (text-xs, text-sm, or the part\'s own rule): a size in a style is on no scale').toEqual([]);
  });

  it('the list follows every fix', () => {
    const fell = Object.entries(LISTED).filter(([file, { count }]) => (files.find((f) => f.file === file)?.n ?? 0) < count).map(([file, { count }]) => `${file}: listed ${count}`);
    expect(fell, 'fewer than listed: lower the count, or take the file out').toEqual([]);
  });

  it('reads a literal, not a measure or a token', () => {
    expect(literals("style={{ fontSize: 11 }}")).toBe(1);
    expect(literals("style={{ fontSize: '0.85rem' }}")).toBe(1);
    expect(literals("style={{ fontSize: 'var(--font-size-xs)' }}")).toBe(0);
    expect(literals('style={{ fontSize: Math.round(size * 0.37) }}')).toBe(0);
    expect(literals('fontSize: place.fontSize, tone')).toBe(0);
  });
});

/**
 * 2026-12-25: the same size on no scale stood in the style sheets as `rem`: twelve rules (0.8rem,
 * 0.85rem, 0.9rem: 12.8, 13.6 and 14.4 px), eleven of them left from the speech settings before
 * the settings redesign. One still drew: the "whisper-cli is not installed" row read its help
 * 13.6 px in an orange box of its own, where every other warning row reads 13 px amber words.
 * A style sheet writes a size as a token of the scale; `em` stays for a mark sized by its line.
 */
describe('no type size in rem in a style sheet', () => {
  const REM = /font-size\s*:\s*[0-9.]+rem\b/g;
  it('finds a rem size and passes a token, px and em', () => {
    expect('a { font-size: 0.85rem; }'.match(REM)).toHaveLength(1);
    expect('a { font-size: var(--font-size-md); } b { font-size: 13px; } c { font-size: 0.9em; }'.match(REM)).toBeNull();
  });
  /** A third party's part, sized in that library's own unit beside its own rules. */
  const THEIRS = new Set(['components/drawing/drawing-workspace.css: font-size: 0.625rem']);
  it('no style sheet writes one', () => {
    const found = walk(WEB, ['.css']).flatMap((f) => (readFileSync(f, 'utf8').match(REM) ?? []).map((m) => `${rel(f)}: ${m}`)).filter((m) => !THEIRS.has(m));
    expect(found, 'write the size as a token of the scale (--font-size-xs to --font-size-2xl)').toEqual([]);
  });
});
