/**
 * Guard for the class "a restart resets a write's spacing" (2026-12-11).
 *
 * The live server restarts dozens of times a day. Every store that keeps its writes apart in time
 * forgot when it last wrote at each start, and wrote again within seconds of its stop's flush:
 * about 27 MB of files and 18 MB of search index a start. Each such store now names where that
 * time survives a restart: a spaced file its own time (`lastWrittenAt`, or `null` with the reason
 * beside it), a search queue with a cooldown the document's time (`lastSyncedAt`).
 *
 * A new store that spaces its writes fails here until it says so too.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../src');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(full, out);
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** The text of each call of `fn(` in `text`, to its closing parenthesis. */
function callsOf(text: string, fn: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b${fn}(?:<[^>(]*>)?\\(`, 'g');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < text.length; i++) {
      // A line comment's parentheses are not the call's (`://` in a string is no comment).
      if (text.startsWith('//', i) && text[i - 1] !== ':') { i = text.indexOf('\n', i); if (i < 0) break; continue; }
      if (text[i] === '(') depth += 1;
      else if (text[i] === ')') { depth -= 1; if (depth === 0) break; }
    }
    out.push(text.slice(m.index, i + 1));
  }
  return out;
}

const files = sourceFiles(SRC).map((file) => ({ rel: path.relative(SRC, file), text: fs.readFileSync(file, 'utf-8') }));

describe('a write\'s spacing survives a restart', () => {
  it('every spaced file store says where its last write time survives', () => {
    const stores = files.flatMap((f) => (f.rel === path.join('utils', 'spaced-writes.ts') ? [] : callsOf(f.text, 'createSpacedWrites').map((call) => ({ rel: f.rel, call }))));
    // The stores of 2026-12-11: session views, projections, the thread record, hidden chat cards.
    expect(stores.length).toBeGreaterThanOrEqual(4);
    const silent = stores.filter((s) => !/\blastWrittenAt\s*:/.test(s.call)).map((s) => s.rel);
    expect(silent, 'a createSpacedWrites call without lastWrittenAt (give the file\'s mtime, or null with the reason)').toEqual([]);
    // `null` is a decision: the reason is written on the line above it.
    const unexplained = stores.filter((s) => /\blastWrittenAt\s*:\s*null\b/.test(s.call) && !/\/\/[^\n]*\n\s*lastWrittenAt\s*:\s*null\b/.test(s.call)).map((s) => s.rel);
    expect(unexplained, 'lastWrittenAt: null needs a comment on the line above saying why').toEqual([]);
  });

  it('every search queue with a cooldown says when an ID was last synced before this start', () => {
    const queues = files.flatMap((f) => (f.rel === path.join('core', 'search', 'incremental-queue.ts') ? [] : callsOf(f.text, 'createIncrementalQueue').map((call) => ({ rel: f.rel, call }))));
    expect(queues.length).toBeGreaterThanOrEqual(2);
    const cooled = queues.filter((q) => /\bminIntervalMs\s*:/.test(q.call));
    expect(cooled.length).toBeGreaterThanOrEqual(1);
    expect(cooled.filter((q) => !/\blastSyncedAt\s*:/.test(q.call)).map((q) => q.rel), 'a queue with minIntervalMs and no lastSyncedAt').toEqual([]);
  });
});
