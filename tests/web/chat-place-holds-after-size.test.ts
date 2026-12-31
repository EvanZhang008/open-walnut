/**
 * Every hold in the chat history that reads the reader's place before rows open above
 * (SessionChatHistory.tsx `holdPlace`, and the review column's `keepPlace`, which also decides
 * whether the reader still follows the end) is listed here with why it never reads a box whose
 * size changed and that the line anchor has not handled yet.
 *
 * 2026-12-19, the heavy Home, both engines: the review column opens with full screen, in the commit
 * that widens the box, and its reach back read the box in that commit's effect, before the line
 * anchor put the reader's line back: a reader at the end was taken for one who had left it, and
 * after a round of full screen the chat stood 944 px from its end. The reach back now runs through
 * the line anchor's `settled` door (useLineAnchor.ts; tests/web/line-anchor-settled.test.ts).
 * A new caller fails here until it is listed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const FILE = path.resolve(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx');

/** A caller, by the line that opens the code it is in, and why it may read the place where it runs. */
const CALLERS: Array<{ opens: string; calls: number; why: string }> = [
  {
    opens: 'function reachBack(): void {',
    calls: 1,
    why: 'the review column reaching back (keepPlace before its full read; the rows it owes are drawn by the window\'s own steps): run by lineAnchor.settled, after the line anchor is done with the commit that opened the column with full screen',
  },
  {
    opens: 'seenOlderPageSeq.current = olderPageSeq;',
    calls: 1,
    why: 'an older page landing: data that arrives on its own, in a commit of its own',
  },
  {
    opens: 'className="session-show-earlier-btn"',
    calls: 2,
    why: 'the reader\'s press on "Show earlier": no change of the box\'s size comes with it',
  },
];

describe('the holds that read the reader\'s place before rows open above', () => {
  const lines = fs.readFileSync(FILE, 'utf8').split('\n');
  const calls = lines.flatMap((line, i) => {
    if (!/\b(holdPlace|keepPlace)\(/.test(line) || /\bconst (holdPlace|keepPlace) =/.test(line)) return [];
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*')) return [];
    // The nearest listed opener above the call, within the code it is in.
    for (let j = i; j >= Math.max(0, i - 40); j--) {
      const hit = CALLERS.find((c) => lines[j]!.includes(c.opens));
      if (hit) return [{ at: i + 1, opens: hit.opens }];
    }
    return [{ at: i + 1, opens: '(none listed)' }];
  });

  it('every caller is listed, with as many calls as it has', () => {
    const counted = new Map<string, number>();
    for (const c of calls) counted.set(c.opens, (counted.get(c.opens) ?? 0) + 1);
    expect(Object.fromEntries(counted), `callers at lines ${calls.map((c) => c.at).join(', ')}`)
      .toEqual(Object.fromEntries(CALLERS.map((c) => [c.opens, c.calls])));
  });

  it('the review column\'s reach back runs only through the line anchor\'s settled door', () => {
    const text = lines.join('\n');
    expect(text).toContain('reviewReach.current = reviewOpen ? reachBack : () => {};');
    expect(text).toContain('lineAnchor.settled(runReviewReach);');
    expect(text.split('reachBack(').length - 1, 'reachBack is never called straight: its definition is its one mention with a parenthesis').toBe(1);
  });
});
