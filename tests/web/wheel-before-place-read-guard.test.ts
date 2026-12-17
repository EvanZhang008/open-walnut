/**
 * Guard: a browser spec that reads the reader's place after his wheel turns that wheel with a
 * helper that waits until the wheel's scroll reached the page (tests/e2e/browser/wheel-seen.ts).
 *
 * `page.mouse.wheel` resolves when the browser took the input, and WebKit scrolls the box off the
 * page's main thread and tells the page afterwards. On a busy host the box's new scrollTop came
 * 1.5 to 2.3 s after the wheel, after the spec had read "the place he left": the box stood still
 * for the spec's settle checks because the scroll had not come yet, the app kept the place the
 * wheel landed on, and the comparison failed by the rows the late scroll moved
 * (session-reading-place.spec.ts, WebKit at load 120 to 180, 2026-12-16; three tests, off by
 * exactly one row in the wheel's direction).
 *
 * The class: a file under tests/e2e/browser that defines a reader's place read of its own
 * (a top-level `placeOf` or `settledPlace`, a function or a const), and the local helpers it
 * imports, calling `.mouse.wheel(` directly, or a place reader calling `wheelSeenByPage(` (it waits
 * for the wheel event, not for the scroll) without a reason in EVENT_ONLY_OK. A new member fails
 * here until its wheels go through `wheelOver` or `wheelLanded`. A card's place read inside one
 * test is not a member.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SPECS = join(__dirname, '../e2e/browser');
/** A reader's place read of the file's own, at its top level (a card's place read inside one test is not one). */
const PLACE_READ = /^(?:export\s+)?(?:(?:async\s+)?function\s+(?:placeOf|settledPlace)\s*\(|(?:const|let)\s+(?:placeOf|settledPlace)\s*=)/m;
/** The local modules a file imports (`from './x'`): the helpers that move its box before it reads a place. */
const LOCAL_IMPORT = /from\s+'\.\/([\w.-]+)'/g;
const RAW_WHEEL = /\.mouse\.wheel\(/;
/** Waits for the wheel event only, not for its scroll: no wait before a place read. */
const EVENT_ONLY = /\bwheelSeenByPage\(/;
/**
 * Place readers that may turn the wheel with wheelSeenByPage, and why their reads still come after
 * the scroll. Anything new here needs a reason of the same kind.
 */
const EVENT_ONLY_OK: Record<string, string> = {
  'home-hidden-keeps-place.spec.ts': 'every place read after its wheels waits for grown() (1.5 s with no change of the rows or the height) or its own "the wheel landed" poll (three still reads 200 ms apart)',
};
/** The helper that turns the wheel and waits for the page: the one place a raw wheel belongs. */
const SEEN_HELPER = 'wheel-seen.ts';

/**
 * The files that read a reader's place, and the raw wheels in them and in the local helpers they
 * import (a helper that wheels the box to a row before the spec reads its place is the same wheel).
 */
function placeWheelOffenders(files: ReadonlyArray<{ name: string; src: string }>): { readers: string[]; offenders: string[] } {
  const byName = new Map(files.map((f) => [f.name, f]));
  const readers = files.filter((f) => PLACE_READ.test(f.src)).map((f) => f.name);
  const scanned = new Set<string>();
  for (const name of readers) {
    scanned.add(name);
    for (const m of byName.get(name)!.src.matchAll(LOCAL_IMPORT)) if (byName.has(`${m[1]}.ts`) && `${m[1]}.ts` !== SEEN_HELPER) scanned.add(`${m[1]}.ts`);
  }
  const offenders = [...scanned].sort().flatMap((name) => byName.get(name)!.src.split('\n').flatMap((line, i) => {
    if (/^\s*(?:\/\/|\*)/.test(line)) return [];
    const eventOnly = readers.includes(name) && !(name in EVENT_ONLY_OK) && EVENT_ONLY.test(line);
    return RAW_WHEEL.test(line) || eventOnly ? [`${name}:${i + 1}`] : [];
  }));
  return { readers, offenders };
}

describe('a reader\'s place is read only after the page saw his wheel', () => {
  // A `*.local.spec.ts` is a person's own walk-through, never committed and never run in CI (playwright.config.ts).
  const files = readdirSync(SPECS).filter((f) => f.endsWith('.ts') && !f.endsWith('.local.spec.ts')).map((name) => ({ name, src: readFileSync(join(SPECS, name), 'utf8') }));
  const { readers, offenders } = placeWheelOffenders(files);

  it('the scan still finds the specs that read a reader\'s place', () => {
    expect(readers).toContain('session-reading-place.spec.ts');
    expect(readers).toContain('session-reader-split.spec.ts');
    expect(readers).toContain('home-hidden-keeps-place.spec.ts');
    expect(readers).toContain('send-keeps-place.spec.ts');
  });

  it('the rule tells a raw wheel from a seen one', () => {
    const place = 'async function placeOf(scope) { return 1 }\n';
    expect(placeWheelOffenders([{ name: 'a.spec.ts', src: `${place}await page.mouse.wheel(0, 300)\nawait page.waitForTimeout(90)\n` }]).offenders).toEqual(['a.spec.ts:2']);
    expect(placeWheelOffenders([{ name: 'b.spec.ts', src: `${place}await wheelOver(page, box, 300)\n` }]).offenders).toEqual([]);
    expect(placeWheelOffenders([{ name: 'b2.spec.ts', src: `${place}await wheelSeenByPage(page, 0, 300)\n` }]).offenders, 'the event alone is not the scroll').toEqual(['b2.spec.ts:2']);
    expect(placeWheelOffenders([{ name: 'c.spec.ts', src: 'await page.mouse.wheel(0, 300)\n' }]).offenders).toEqual([]);
    expect(placeWheelOffenders([{ name: 'd.spec.ts', src: 'const placeOf = (page) => 1\nawait page.mouse.wheel(0, -900)\n' }]).offenders).toEqual(['d.spec.ts:2']);
    expect(placeWheelOffenders([
      { name: 'f.spec.ts', src: `import { centre } from './h'\n${place}` },
      { name: 'h.ts', src: 'export async function centre(page) { await page.mouse.wheel(0, 300) }\n' },
    ]).offenders).toEqual(['h.ts:1']);
    expect(placeWheelOffenders([
      { name: 'g.spec.ts', src: `import { wheelOver } from './wheel-seen'\n${place}` },
      { name: 'wheel-seen.ts', src: 'export async function wheelSeenByPage(page) { await page.mouse.wheel(0, 1) }\n' },
    ]).offenders).toEqual([]);
    expect(placeWheelOffenders([{ name: 'e.spec.ts', src: "test('x', async () => {\n  const placeOf = () => 1\n  await page.mouse.wheel(0, 40)\n})\n" }]).offenders).toEqual([]);
  });

  it('no spec that reads a reader\'s place turns the wheel with page.mouse.wheel', () => {
    expect(offenders, 'use wheelOver or wheelLanded from ./wheel-seen').toEqual([]);
  });

  it('the wheel helper waits for the whole way, and takes a still box short of it as stopped only as late as a wheel\'s scroll still comes', () => {
    const seen = readFileSync(join(SPECS, SEEN_HELPER), 'utf-8');
    const owed = readFileSync(join(__dirname, '../../web/src/components/sessions/reader-scroll-judge.ts'), 'utf-8');
    const ms = (src: string, name: string) => Number(src.match(new RegExp(`const ${name} = ([\\d_]+)`))?.[1].replace(/_/g, ''));
    // A step's scroll came 1.7 s after its wheel event while the box stood still for 1.2 s (2026-12-17):
    // a short still window read the place before the last step landed.
    expect(ms(seen, 'WHEEL_LATE_MS')).toBeGreaterThanOrEqual(ms(owed, 'WHEEL_OWED_MS'));
    expect(seen).toMatch(/return now >= goes - 1 \|\| Date\.now\(\) - since >= WHEEL_LATE_MS/);
  });
});
