/**
 * Guard: a browser spec that opens a question card over a file view moves the file by the
 * reader's own wheel, never by a script's scroll, unless it says why the card's hold cannot put
 * that scroll back.
 *
 * An open file card holds its passage where it sat for PIN_PASSAGE_MS after each new key of it
 * (web/src/components/common/FileThreadLayer.tsx: a draft's send, and the question read back after
 * it, each start the hold again), and nudges the passage's scroller back while it holds. Only the
 * reader's wheel or press ends the hold early (its `letGo`). A script's `scrollBy` is neither: in
 * session-thread-mark-live.spec.ts the Files tab test scrolled the markdown editor up under its
 * toolbar right after the question's lines came, and inside the hold the editor was put back
 * (main CI 2026-12-19, both shapes: the passage still at y=487 under a 136px toolbar, or under the
 * toolbar for a moment and then back with its two lines drawn). Whether it failed hung on how late
 * the question was read back, so it failed one run in two or three.
 *
 * The class: a file under tests/e2e/browser that names the file card's layer (`.fv-thread-layer`),
 * with a line that scrolls by script (`scrollBy(`, `scrollTo(`, `scrollIntoView(`, a `scrollTop`
 * assignment). A new one fails here until it turns the wheel (wheel-seen.ts `wheelLanded` or
 * `wheelOver`) or is listed in NO_HOLD with why the hold cannot act on it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SPECS = join(__dirname, '../e2e/browser');
const FILE_CARD = /\.fv-thread-layer\b/;
const SCRIPT_SCROLL = /\.(?:scrollBy|scrollTo|scrollIntoView)\(|\.scrollTop\s*(?:[-+]?=)(?!=)/;

/** `file: the line, trimmed` and why the file card's hold cannot put that scroll back. */
const NO_HOLD: Record<string, string> = {
  'files-changed-ask-here.spec.ts: a.node.parentElement?.scrollIntoView({ block: \'nearest\' })':
    'brings a passage on screen to measure it for the drag, before Ask here opens any card',
  'session-file-questions.spec.ts: await frame.locator(\'body\').evaluate(() => window.scrollTo(0, 0))':
    'the HTML preview\'s own page, after Escape closed the card: no card is open, and a passage in the frame has no hold (passage() gives a frame no nudge)',
  'session-file-questions.spec.ts: pane.scrollTop = from':
    'the explorer pane, put back in its own scroll event, read for the rail before any card opens',
  'session-file-questions.spec.ts: pane.scrollTop = from > 0 ? 0 : Math.min(40, room)':
    'the explorer pane, put back in its own scroll event, read for the rail before any card opens',
  'session-thread-mark-live.spec.ts: await history.evaluate((el) => el.scrollBy(0, -90))':
    'the chat history in Conversation Mode: no file view and no file card',
  'session-thread-mark-live.spec.ts: Array.from(el.querySelectorAll(\'td\')).find((t) => t.textContent === phrase)!.scrollIntoView({ block: \'center\' })':
    'the HTML preview\'s own page, before Ask here opens its card; a passage in the frame has no hold',
  'session-thread-mark-live.spec.ts: await frame.locator(\'body\').evaluate((_, by) => window.scrollBy(0, by), dy)':
    'the HTML preview\'s own page: a passage in the frame has no hold (passage() gives a frame no nudge), its rects come from the page',
};

function fileCardScrolls(files: ReadonlyArray<{ name: string; src: string }>): string[] {
  return files.filter((f) => FILE_CARD.test(f.src)).flatMap((f) => f.src.split('\n').flatMap((line) => {
    const t = line.trim();
    if (/^(?:\/\/|\*|\/\*)/.test(t) || !SCRIPT_SCROLL.test(t)) return [];
    return [`${f.name}: ${t}`];
  }));
}

describe('file card specs scroll the file by the reader\'s wheel', () => {
  const files = readdirSync(SPECS).filter((n) => n.endsWith('.ts')).map((name) => ({ name, src: readFileSync(join(SPECS, name), 'utf8') }));
  const found = fileCardScrolls(files);

  it('every script scroll in a file card spec is one the hold cannot put back', () => {
    expect(found.filter((k) => !(k in NO_HOLD))).toEqual([]);
  });

  it('every listed scroll is still there (a stale entry hides nothing)', () => {
    expect(Object.keys(NO_HOLD).filter((k) => !found.includes(k))).toEqual([]);
  });

  it('finds the scrolls it guards against', () => {
    const spec = [
      "const card = view.locator('.fv-thread-layer .thread-card')",
      '      s.scrollBy(0, 60)',
      '      el.scrollTop = 400',
      '      el.scrollTop += 4',
      '      if (el.scrollTop === 0) return',
      '    // a comment: s.scrollBy(0, 60)',
    ].join('\n');
    expect(fileCardScrolls([{ name: 'x.spec.ts', src: spec }])).toEqual([
      'x.spec.ts: s.scrollBy(0, 60)', 'x.spec.ts: el.scrollTop = 400', 'x.spec.ts: el.scrollTop += 4',
    ]);
    expect(fileCardScrolls([{ name: 'y.spec.ts', src: '      s.scrollBy(0, 60)' }])).toEqual([]);
  });
});
