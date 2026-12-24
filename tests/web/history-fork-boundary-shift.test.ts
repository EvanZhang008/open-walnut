/**
 * A fork boundary is counted from the payload's first row; a fold that keeps older held rows above
 * a windowed payload moves it down by them. Every site of web/src/hooks/useSessionHistory.ts and of
 * its twin web/src/cache/session-cache.ts that stores a payload's boundary goes through
 * shiftedForkBoundary or a helper over it, a delta's through boundaryAfterDelta (2026-11-08: Phase 1's kept
 * view now sits under every windowed refresh of a remote session, so an unshifted boundary drew the
 * fork divider rows too early on every open).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { foldFullPayload, shiftedForkBoundary } from '../../web/src/hooks/history-merge';

const row = (id: string) => ({ role: 'user', text: id, msgId: id, timestamp: '' });

describe('fork boundary after a fold', () => {
  it('moves down by the rows the fold kept above a windowed payload', () => {
    const held = ['a', 'b', 'c', 'd'].map(row);
    const payload = { messages: ['c', 'd', 'e'].map(row), cursor: 3, windowed: true, forkBoundaryIndex: 1 };
    // The held list puts the fork's start at the same row (d): its rows above the payload's first stay.
    const folded = foldFullPayload(held, payload, { heldBoundary: 3 });
    expect(folded.kept).toBe(2);
    // One that names no such place is not a list the payload's rows continue: it gives way whole.
    expect(foldFullPayload(held, payload).kept).toBe(0);
    const at = shiftedForkBoundary(payload.forkBoundaryIndex, folded.kept)!;
    expect(folded.messages[at]?.msgId).toBe(payload.messages[payload.forkBoundaryIndex]!.msgId);
    expect(shiftedForkBoundary(undefined, 2)).toBeUndefined();
  });

  it.each(['hooks/useSessionHistory.ts', 'cache/session-cache.ts'])('every boundary stored after a fold, a delta or a backfill in %s is shifted', (file) => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src', file), 'utf8').split('\n');
    const bad: string[] = [];
    src.forEach((line, i) => {
      if (!/foldFullPayload\(|mergeHistoryBackfill\(|planDeltaMerge\(/.test(line)) return;
      for (let j = i + 1; j < Math.min(src.length, i + 30); j++) {
        if (/foldFullPayload\(|mergeHistoryBackfill\(/.test(src[j]!)) break;
        if (/forkBoundaryIndex/.test(src[j]!) && /\.forkBoundaryIndex\b/.test(src[j]!) && !/(?:shiftedForkBoundary|boundaryAfterFold|boundaryAfterDelta)\(/.test(src[j]!)) {
          bad.push(`${j + 1}: ${src[j]!.trim()}`);
        }
      }
    });
    expect(bad).toEqual([]);
  });

  // `earlierInSource` says what the boundary cannot (the fork starts at the first row, its earlier part
  // is in its source), so a write of the one without the other shows or loses the line by accident.
  it.each([
    ['hooks/useSessionHistory.ts', /^\s*(?:if \(.*\) )?setForkBoundaryIndex\(/, /setEarlierInSource\(/, 11],
    ['hooks/useSessionHistory.ts', /^\s*forkBoundaryIndex: /, /^\s*earlierInSource: /, 9],
    ['cache/session-cache.ts', /^\s*forkBoundaryIndex: /, /^\s*earlierInSource: /, 3],
  ] as const)('every write of the boundary in %s that matches %s writes earlierInSource beside it', (file, write, beside, atLeast) => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src', file), 'utf8').split('\n');
    const writes = src.flatMap((line, i) => (write.test(line) ? [i] : []));
    expect(writes.length, 'the scan is live').toBeGreaterThanOrEqual(atLeast);
    const alone = writes.filter((i) => !src.slice(Math.max(0, i - 6), i + 5).some((line) => beside.test(line)));
    expect(alone.map((i) => `${i + 1}: ${src[i]!.trim()}`)).toEqual([]);
  });
});
