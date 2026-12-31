/**
 * Guard: what ends on the reader's wheel ends on his keys too.
 *
 * A hold keeps a box or a passage in place while the layout settles, and gives way to the reader's
 * own input (web/src/utils/reader-hold-input.ts: his wheel, finger, press and keys). An open file
 * card's passage hold (FileThreadLayer.tsx `letGo`) listened for the wheel and the press only: a
 * PageDown, an arrow, Space, Home or End that scrolled the file inside the hold's 1.5 s was put
 * back (2026-12-20). The other holds (a landing, a kept reading place, a line anchor, opening at the
 * newest, the review card's follow) each listed the same four inputs by hand; they now share one.
 *
 * The class, in web/src: a list of event names with 'wheel' in it and no key event, or a handler
 * added for 'wheel' and for a press or a touch with no key event added for it. A new one fails here
 * until it ends on the keys (READER_HOLD_INPUTS or onReaderInput) or is listed in KEYS_ELSEWHERE
 * with where its keys are heard.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const DIR = path.join(ROOT, 'web/src');
const KEY = /^key(?:down|up)$/;
const PRESS = /^(?:pointerdown|mousedown|touchstart|touchmove)$/;

/** `file: the list's first name or the handler` and where its keys are heard instead. */
const KEYS_ELSEWHERE: Record<string, string> = {
  'web/src/components/sessions/useReadingPlace.ts: list wheel,touchstart,touchmove':
    'BOX_INPUTS: the box\'s own wheel and finger; his keys and presses anywhere end it through PAGE_INPUTS on the document',
  'web/src/hooks/scroll-anchor-changes.ts: list wheel,touchmove':
    'SCROLL_EVENTS: the inputs that move the offset; a key counts only when it scrolls (SCROLL_KEYS, its own keydown listener)',
  'web/src/components/sessions/reader-anchor.ts: handler scrollsOn':
    'his keys that scroll the box are heard by onPageKey on the document (SCROLL_KEYS, typing in a field excluded)',
  'web/src/components/actions/top-held-height.ts: handler turned':
    'his keys that scroll the chat are heard by `keyed`, its own keydown listener there (SCROLL_KEYS, typing in a field excluded), which calls it',
  'web/src/components/sessions/box-keys.ts: handler touch':
    'not a hold: it marks the box the reader last touched, for the keys that go to its start or end, heard on the document',
  'web/src/components/sessions/box-keys.ts: handler away':
    'not a hold: another box was touched last',
};

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? files(p) : /\.tsx?$/.test(d.name) ? [p] : [];
  });
}

/** The wheel lists and wheel handlers of one file that leave the keys out. */
function keylessWheels(name: string, src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\[((?:\s*'[a-z]+'\s*,)*\s*'[a-z]+'\s*,?\s*)\]/g)) {
    const evs = [...m[1]!.matchAll(/'([a-z]+)'/g)].map((x) => x[1]!);
    if (evs.includes('wheel') && !evs.some((e) => KEY.test(e))) out.push(`${name}: list ${evs.join(',')}`);
  }
  const by = new Map<string, Set<string>>();
  for (const m of src.matchAll(/addEventListener\(\s*'([a-z]+)'\s*,\s*([\w.]+)/g)) {
    if (!by.has(m[2]!)) by.set(m[2]!, new Set());
    by.get(m[2]!)!.add(m[1]!);
  }
  for (const [handler, evs] of by) {
    if (evs.has('wheel') && [...evs].some((e) => PRESS.test(e)) && ![...evs].some((e) => KEY.test(e))) out.push(`${name}: handler ${handler}`);
  }
  return out;
}

describe('what ends on the reader\'s wheel ends on his keys too', () => {
  const found = files(DIR).flatMap((f) => keylessWheels(path.relative(ROOT, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));

  it('no wheel list or wheel handler in web/src leaves the keys out unless it says where they are heard', () => {
    expect(found.filter((k) => !(k in KEYS_ELSEWHERE))).toEqual([]);
  });

  it('every listed exception is still there (a stale entry hides nothing)', () => {
    expect(Object.keys(KEYS_ELSEWHERE).filter((k) => !found.includes(k))).toEqual([]);
  });

  it('finds the shape the file card\'s hold had, and lets a list with the keys through', () => {
    const before = [
      "    root.addEventListener('wheel', letGo, { passive: true, capture: true });",
      "    root.addEventListener('pointerdown', letGo, true);",
      "const STOPS = ['wheel', 'pointerdown'] as const;",
      "const OK = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;",
      "    el.addEventListener('wheel', fine, { passive: true });",
      "    el.addEventListener('keydown', fine, { passive: true });",
      "    el.addEventListener('pointerdown', fine, { passive: true });",
    ].join('\n');
    expect(keylessWheels('x.ts', before)).toEqual(['x.ts: list wheel,pointerdown', 'x.ts: handler letGo']);
  });
});
