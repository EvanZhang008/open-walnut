/**
 * A row opened at the chat's end stands in view (web/src/components/sessions/opened-row-reveal.ts).
 *
 * - how far the chat scrolls for it: just enough for the row's bottom edge, never so far that
 *   its own line leaves the room;
 * - the listener knows a row by its button's `aria-expanded`, so every fold line of a transcript
 *   carries it: a new one without it would open under the composer again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openedRowRevealBy } from '../../web/src/components/sessions/opened-row-reveal';

const room = { top: 100, bottom: 600 };

describe('openedRowRevealBy', () => {
  it('moves nothing for a row that stands in the room', () => {
    expect(openedRowRevealBy({ top: 300, bottom: 500 }, room)).toBe(0);
    expect(openedRowRevealBy({ top: 300, bottom: 600 }, room)).toBe(0);
  });

  it('brings the bottom edge of a row that fits to the room\'s bottom', () => {
    expect(openedRowRevealBy({ top: 560, bottom: 900 }, room)).toBe(300);
  });

  it('stops at the row\'s own line for a row taller than the room', () => {
    // 1,400px of row in a 500px room: the line goes to the room's top, no further.
    expect(openedRowRevealBy({ top: 560, bottom: 1960 }, room)).toBe(460);
  });

  it('never scrolls up: a row whose line is at or above the room\'s top stays', () => {
    expect(openedRowRevealBy({ top: 40, bottom: 900 }, room)).toBe(0);
    expect(openedRowRevealBy({ top: 100, bottom: 900 }, room)).toBe(0);
  });
});

/** Every `<button ...>` opening tag in a source text, whole (a `>` inside `{...}` does not end it). */
function buttonTags(src: string): string[] {
  const tags: string[] = [];
  for (let at = src.indexOf('<button'); at !== -1; at = src.indexOf('<button', at + 1)) {
    let depth = 0;
    for (let i = at; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) { tags.push(src.slice(at, i + 1)); break; }
    }
  }
  return tags;
}

describe('fold lines of a transcript say whether they are open', () => {
  const root = path.resolve(__dirname, '../../web/src/components');
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.tsx') ? [path.join(dir, e.name)] : []));

  it('every .tool-run-toggle and .chat-tool-block-header button carries aria-expanded', () => {
    const found: string[] = [];
    const missing: string[] = [];
    for (const file of files(root)) {
      for (const tag of buttonTags(fs.readFileSync(file, 'utf8'))) {
        if (!/tool-run-toggle|chat-tool-block-header/.test(tag)) continue;
        found.push(file);
        if (!tag.includes('aria-expanded')) missing.push(`${path.relative(root, file)}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
    // The scan found the rows it is about (a rename of the class would empty it silently).
    expect(found.length).toBeGreaterThanOrEqual(10);
    expect(missing).toEqual([]);
  });
});
