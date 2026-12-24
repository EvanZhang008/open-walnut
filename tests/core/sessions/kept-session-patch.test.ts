/**
 * A session's note saved on the companion while the Mac was away meets what the Mac has now
 * (src/core/sessions/kept-session-patch.ts): neither writer's words go, and a patch delivered twice
 * (a crash before the ack) adds nothing.
 */
import { describe, expect, it, vi } from 'vitest';

/** The merge worker fails (it could not start, or ended without an answer). */
let mergeFails = false;
vi.mock('../../../src/core/offline-merge/text-merge.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/offline-merge/text-merge.js')>();
  return { ...real, keepBothOffLoop: async (...a: Parameters<typeof real.keepBothOffLoop>) => { if (mergeFails) throw new Error('no worker'); return real.keepBothOffLoop(...a); } };
});

import { noteFromOf, settleKeptNote, type NoteFrom } from '../../../src/core/sessions/kept-session-patch.js';
import { TEXT_MERGE_INLINE_MAX } from '../../../src/core/offline-merge/text-merge.js';
import { computeContentHash } from '../../../src/utils/file-ops.js';

const from = (text: string): NoteFrom => ({ text });
const hashOnly = (text: string): NoteFrom => ({ hash: computeContentHash(text) });

const CASES: Array<[string, { mac: string; value: string; from: NoteFrom }, string]> = [
  ['the Mac did not change it', { mac: 'old', value: 'mine', from: from('old') }, 'mine'],
  ['the Mac did not change it, only the hash is known', { mac: 'old', value: 'mine', from: hashOnly('old') }, 'mine'],
  ['cleared, and the Mac did not change it', { mac: 'old', value: '', from: from('old') }, ''],
  ['another line changed', { mac: 'one, Mac\ntwo\nthree', value: 'one\ntwo\nthree, mine', from: from('one\ntwo\nthree') }, 'one, Mac\ntwo\nthree, mine'],
  ['both added under the same line', { mac: 'plan\nfrom the Mac', value: 'plan\nmine', from: from('plan') }, 'plan\nmine\nfrom the Mac'],
  ['the Mac rewrote the line it was written under', { mac: 'plan, moved\nfrom the Mac', value: 'plan\nmine', from: from('plan') }, 'plan, moved\nfrom the Mac\nmine'],
  ['a line changed, its newline gone, and a line added under it on the companion', { mac: 'call Oak at 4', value: 'call Oak\nbring the bill', from: from('call Oak\n') }, 'call Oak at 4\nbring the bill'],
  ['a line changed on the companion, its newline gone, and a line added under it', { mac: 'call Oak\nbring the bill', value: 'call Oak at 4', from: from('call Oak\n') }, 'call Oak at 4\nbring the bill'],
  ['the same line changed twice', { mac: 'call Oak at 5', value: 'call Oak at 4', from: from('call Oak') }, 'call Oak at 4\ncall Oak at 5'],
  ['the first line changed twice, the rest untouched', { mac: 'plan, Mac\nbring the bill\npay', value: 'plan, mine\nbring the bill\npay', from: from('plan\nbring the bill\npay') }, 'plan, mine\nplan, Mac\nbring the bill\npay'],
  ['the last line changed twice, no final newline', { mac: 'plan\nbill\npay, Mac', value: 'plan\nbill\npay, mine', from: from('plan\nbill\npay') }, 'plan\nbill\npay, mine\npay, Mac'],
  ['the last line changed twice, one side without a final newline', { mac: 'plan\npay, Mac', value: 'plan\npay, mine\n', from: from('plan\npay\n') }, 'plan\npay, mine\npay, Mac'],
  ['its neighbour changed too: only the line both changed is there twice', { mac: 'plan\nbill, Mac\npay, Mac', value: 'plan\nbill\npay, mine', from: from('plan\nbill\npay') }, 'plan\nbill, Mac\npay, mine\npay, Mac'],
  ['the same line changed twice, another only on the Mac', { mac: 'plan, Mac\nbill\npay, Mac', value: 'plan, mine\nbill\npay', from: from('plan\nbill\npay') }, 'plan, mine\nplan, Mac\nbill\npay, Mac'],
  ['deleted on the companion with a line added, and changed on the Mac', { mac: 'plan\nbill, Mac\npay', value: 'plan\nmine\npay', from: from('plan\nbill\npay') }, 'plan\nmine\nbill, Mac\npay'],
  ['deleted on the Mac, and changed on the companion', { mac: 'plan\npay', value: 'plan\nbill, mine\npay', from: from('plan\nbill\npay') }, 'plan\nbill, mine\npay'],
  ['cleared on the companion, one line changed on the Mac: that line stays', { mac: 'plan\nbill, Mac\npay', value: '', from: from('plan\nbill\npay') }, 'bill, Mac'],
  ['both wrote in an empty note', { mac: 'from the Mac', value: 'mine', from: from('') }, 'mine\nfrom the Mac'],
  ['changed, and only the hash is known', { mac: 'from the Mac', value: 'mine', from: hashOnly('old') }, 'mine\n\nfrom the Mac'],
  ['nothing is known of where it was made from', { mac: 'from the Mac', value: 'mine', from: {} }, 'mine\n\nfrom the Mac'],
  ['nothing is known, and one holds the other', { mac: 'plan', value: 'plan\nmine', from: {} }, 'plan\nmine'],
  ['cleared, and the Mac wrote under it', { mac: 'old\nfrom the Mac', value: '', from: from('old') }, 'from the Mac'],
  ['the Mac cleared it, and a line was written under it', { mac: '', value: 'old\nmine', from: from('old') }, 'mine'],
];

describe('a kept session note', () => {
  it.each(CASES)('%s', async (_name, { mac, value, from: f }, want) => {
    const got = await settleKeptNote(mac, value, f);
    expect(got).toBe(want);
    expect(await settleKeptNote(got, value, f), 'delivered again').toBe(got);
  });

  it('a second edit made on the companion after the first goes over the first, not beside it', async () => {
    const first = await settleKeptNote('call Oak at 5', 'call Oak at 4', from('call Oak'));
    expect(await settleKeptNote(first, 'call Oak at 4, bring the plan', from('call Oak at 4'))).toBe('call Oak at 4, bring the plan\ncall Oak at 5');
  });

  it('the same line changed on both sides three times in a row adds only the changed lines', async () => {
    const note = (...water: string[]): string => ['Greenhouse', ...water.map((w) => `Water: ${w}`), 'Seeds: basil', 'Tools: trowel'].join('\n');
    // Each time both sides change the first Water line of the note they both had.
    let had = note('Monday');
    const seen: string[] = [];
    for (const n of [1, 2, 3]) {
      const edit = (who: string): string => had.replace(/Water: .*/, `Water: ${who} ${n}`);
      had = await settleKeptNote(edit('Mac'), edit('phone'), from(had));
      seen.push(had);
    }
    expect(seen).toEqual([note('phone 1', 'Mac 1'), note('phone 2', 'Mac 2', 'Mac 1'), note('phone 3', 'Mac 3', 'Mac 2', 'Mac 1')]);
  });

  it('a long note is merged the same in the worker', async () => {
    const rest = Array.from({ length: 1_000 }, (_, i) => `untouched line ${i}`).join('\n');
    expect(rest.length).toBeGreaterThan(TEXT_MERGE_INLINE_MAX);
    const got = await settleKeptNote(`plan, Mac\n${rest}`, `plan, mine\n${rest}`, from(`plan\n${rest}`));
    expect(got).toBe(`plan, mine\nplan, Mac\n${rest}`);
    expect(await settleKeptNote(got, `plan, mine\n${rest}`, from(`plan\n${rest}`))).toBe(got);
  });

  it('reads only strings off the wire', () => {
    expect(noteFromOf({ text: '', hash: 'abc' })).toEqual({ text: '', hash: 'abc' });
    expect(noteFromOf({ text: 1, hash: '' })).toEqual({});
    // A record that names none is an older companion's, not one whose text is not known.
    for (const v of [undefined, null, 'x']) expect(noteFromOf(v)).toBeUndefined();
  });

  it('a merge that could not run keeps both texts, as a conflict', async () => {
    mergeFails = true;
    try {
      expect(await settleKeptNote('one, Mac\ntwo', 'one\ntwo, mine', from('one\ntwo'))).toBe('one\ntwo, mine\n\none, Mac\ntwo');
    } finally { mergeFails = false; }
  });

  it('any two edits of a note: every line either wrote is there, no untouched one twice, none taken away back, and delivering it twice changes nothing', async () => {
    let seed = 7;
    // mulberry32: the same edits on every run.
    const rnd = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
    };
    for (let round = 0; round < 3_000; round++) {
      const base = Array.from({ length: rnd(5) }, (_, i) => (rnd(4) ? `base ${i}` : ''));
      const added: string[] = [];
      const edit = (who: string): string => {
        const lines = [...base];
        for (let k = 1 + rnd(3); k > 0; k--) {
          const word = `${who} ${k}`;
          const at = rnd(lines.length + 1);
          const act = rnd(3);
          if (act === 0 && lines.length) lines.splice(Math.min(at, lines.length - 1), 1);
          else if (act === 1 && lines.length) lines.splice(Math.min(at, lines.length - 1), 1, word);
          else lines.splice(at, 0, word);
        }
        added.push(...lines.filter((l) => l.startsWith(who)));
        return lines.join('\n') + (rnd(2) && lines.length ? '\n' : '');
      };
      const before = base.join('\n') + (rnd(2) && base.length ? '\n' : '');
      const mac = edit('mac');
      const value = edit('away');
      const what = JSON.stringify({ before, mac, value });
      const once = await settleKeptNote(mac, value, from(before));
      const lines = once.split('\n');
      expect(added.filter((l) => !lines.includes(l)), what).toEqual([]);
      // A line of the text both had: once when both kept it, gone when either took it away.
      const kept = base.filter((l) => l && mac.split('\n').includes(l) && value.split('\n').includes(l));
      expect(lines.filter((l) => l.startsWith('base')), what).toEqual(kept);
      // Blank lines aside: whose a blank line is can not be told once both sides moved some.
      expect((await settleKeptNote(once, value, from(before))).split('\n').filter(Boolean), what).toEqual(lines.filter(Boolean));
    }
  });
});
