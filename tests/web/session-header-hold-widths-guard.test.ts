/**
 * Class guard (2026-12-17): a browser spec of the session header opens its columns at widths it
 * names, and its claims (Files is on the row to aim at, Watch and Locate stay) hold only while the
 * row at that width fits what they need. Which chips fit depends on every fixed key of the header:
 * when Minimize became a fixed key (a88ca3138e) it took the room Files had at 420 px, and three
 * tests of session-header-chips-hold-place.spec.ts went red, seen only in the browser tier of CI.
 *
 * Here every width claim of that spec (tests/e2e/browser/session-header-hold-widths.ts) is priced
 * with the real fit (fitToolRow) and the keys TOOL_ITEMS has today, with room to spare for a few px
 * of font. A new fixed key, a key that stops yielding, or a wider chip fails here first, naming the
 * claim whose width must move. The spec itself may open a column only at a width that module names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOL_ITEMS } from '../../web/src/components/sessions/useSessionHeaderFit';
import { fitToolRow, type ToolRowItem } from '../../web/src/components/sessions/session-header-fit';
import {
  AIM_PX, CHIP_PX, COLUMN_ROW_INSET_PX, MORE_PX, ROW_CHIPS, ROW_WITHOUT, WIDTH_CLAIMS, type RowKind,
} from '../e2e/browser/session-header-hold-widths';

/** The gaps of the row (useSessionHeaderFit.ts CHIP_GAP, WINDOW_GAP, GROUP_GAP) and its FIT_SLACK. */
const OPTS = { chipGap: 6, windowGap: 3, groupGap: 6, moreWidth: MORE_PX };
const FIT_SLACK = 1;
/** Each claim must still hold this much narrower: the chips' widths move by a few px between fonts. */
const SPARE_PX = 12;
/** Every header key is the button family's 28 px icon key. */
const KEY_PX = 28;

/** The row a column of that kind draws: its chips, then every key TOOL_ITEMS has that is not a chip. */
function rowOf(kind: RowKind): ToolRowItem[] {
  const chips = ROW_CHIPS[kind].map((id) => {
    const spec = TOOL_ITEMS[id];
    if (!spec) throw new Error(`${id} is not in TOOL_ITEMS`);
    const width = CHIP_PX[id];
    if (width == null) throw new Error(`${id} has no width in CHIP_PX (session-header-hold-widths.ts)`);
    return { id, kind: spec.kind, priority: spec.priority, width };
  });
  // Every fixed key and every window button, so a new one is priced without being listed anywhere.
  const keys = Object.entries(TOOL_ITEMS)
    .filter(([id, spec]) => (spec.kind === 'fixed' || spec.kind === 'window') && !ROW_WITHOUT[kind].includes(id))
    .map(([id, spec]) => ({ id, kind: spec.kind, priority: spec.priority, width: KEY_PX, ...(spec.lastResort != null ? { lastResort: spec.lastResort } : {}) }));
  return [...chips, ...keys];
}

const visibleAt = (kind: RowKind, px: number) => fitToolRow(rowOf(kind), px - COLUMN_ROW_INSET_PX - FIT_SLACK, OPTS).visible;

describe('the widths session-header-chips-hold-place.spec.ts opens its columns at hold what its claims need', () => {
  it('prices the keys of the header as drawn today (Watch, Locate, Minimize, Lock, Expand, Close)', () => {
    const keys = rowOf('task').filter((i) => i.kind === 'fixed').map((i) => i.id);
    expect(keys).toEqual(expect.arrayContaining(['watch', 'locate', 'minimize', 'lock', 'expand', 'close']));
  });

  for (const claim of WIDTH_CLAIMS) {
    it(`${claim.px}px, ${claim.test}: ${claim.onRow.join(', ')} on the row, ${SPARE_PX}px to spare`, () => {
      for (const px of [claim.px, claim.px - SPARE_PX]) {
        const visible = visibleAt(claim.row, px);
        const folded = claim.onRow.filter((id) => !visible.includes(id));
        expect(folded, `${px}px (${claim.row} row: ${visible.join(',')}): folded into "..."; move this claim's width in session-header-hold-widths.ts`).toEqual([]);
      }
    });
  }

  it(`the aim column stays a narrow one: Terminal waits in "..." there, ${SPARE_PX}px to spare`, () => {
    for (const px of [AIM_PX, AIM_PX + SPARE_PX]) {
      expect(visibleAt('task', px), `${px}px: the tests that aim at Files are about a narrow row`).not.toContain('terminal');
    }
  });

  it('the spec opens a column only at a width the module names', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../e2e/browser/session-header-chips-hold-place.spec.ts'), 'utf8');
    expect(src, 'the spec reads its widths from session-header-hold-widths.ts').toContain("from './session-header-hold-widths'");
    // A literal width, given to clampColumns or looped over, would escape the claims above.
    expect([...src.matchAll(/clampColumns\(page,\s*\d+/g)].map((m) => m[0]), 'name the width in session-header-hold-widths.ts').toEqual([]);
    expect([...src.matchAll(/\bof \[[^\]]*\b\d{3}\b[^\]]*\]/g)].map((m) => m[0]), 'loop over a ladder the module names').toEqual([]);
    expect([...src.matchAll(/^const (AIM_PX|NARROWEST_PX|TASKLESS_PX)\b/gm)].map((m) => m[0]), 'one definition, in the module').toEqual([]);
  });
});
