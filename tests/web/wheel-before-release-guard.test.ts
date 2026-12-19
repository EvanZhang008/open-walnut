/**
 * Guard: a browser spec that turns the wheel and then lets held data go waits for the page to hear
 * the wheel first.
 *
 * `page.mouse.wheel` returns before the page's passive wheel listeners run: Chromium hands the event
 * to the page with its next frame (a probe on clouddev, 2026-12-19: not yet heard when the call
 * returned in 39 of 40 wheels on an idle page, 40 of 40 with the main thread busy). A spec that
 * holds a response (a route that waits on a gate) and calls `release()` right after the wheel races
 * the two: on main CI's runners first-open-wheel-before-rows' held history landed first, the chat
 * still followed it and put the box at its end (SessionChatHistory's content follow, its write's
 * stack in the failure), and the wheel turned following off only after (runs 50451906740 and
 * 50499762649). It never failed on a dev host.
 *
 * The class: in a file under tests/e2e/browser, a raw `.mouse.wheel(` followed, within the next
 * lines and with nothing between that waits on the page, by a call that lets held work go
 * (`release()`, `unblock()` and the like). A new member fails here until its wheel goes through
 * `wheelSeenByPage`, `wheelLanded` or `wheelOver` (./wheel-seen), or it waits on the page between.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SPECS = join(__dirname, '../e2e/browser');
/** The helper that turns the wheel and waits for the page: the one place a raw wheel belongs. */
const SEEN_HELPER = 'wheel-seen.ts';
/** A call that lets held work go: a gate's release, by the names the specs give it. */
const LETS_GO = /\b\w*(?:release|Release|unblock|Unblock|letGo|unhold|Unhold|openGate)\w*\(\s*\)/;
/** A wait on the page: once it returns, the page has run what came before it, the wheel's listeners included. */
const WAITS_ON_PAGE = /wheelSeenByPage\(|wheelLanded\(|wheelOver\(|expect\.poll\(|\.evaluate\(|waitForFunction\(|await expect\(/;
/** How far after a wheel a release still counts as right after it. */
const NEAR_LINES = 15;
const COMMENT = /^\s*(?:\/\/|\*|\/\*)/;

function releaseAfterWheel(files: ReadonlyArray<{ name: string; src: string }>): string[] {
  return files.filter((f) => f.name !== SEEN_HELPER).flatMap(({ name, src }) => {
    const lines = src.split('\n');
    return lines.flatMap((line, i) => {
      if (COMMENT.test(line) || !line.includes('.mouse.wheel(')) return [];
      const after = [line.slice(line.indexOf('.mouse.wheel(') + '.mouse.wheel('.length), ...lines.slice(i + 1, i + 1 + NEAR_LINES)];
      for (const [j, t] of after.entries()) {
        if (COMMENT.test(t)) continue;
        if (WAITS_ON_PAGE.test(t)) return [];
        if (LETS_GO.test(t)) return [`${name}:${i + 1} (released at ${i + 1 + j})`];
      }
      return [];
    });
  });
}

describe('held data is let go only after the page heard the wheel', () => {
  // A `*.local.spec.ts` is a person's own walk-through, never committed and never run in CI (playwright.config.ts).
  const files = readdirSync(SPECS).filter((f) => f.endsWith('.ts') && !f.endsWith('.local.spec.ts')).map((name) => ({ name, src: readFileSync(join(SPECS, name), 'utf8') }));

  it('the scan still reads the specs that hold data and wheel', () => {
    expect(files.find((f) => f.name === 'first-open-wheel-before-rows.spec.ts')?.src).toMatch(/wheelSeenByPage\(page, 0, -400\)[\s\S]*release\(\)/);
  });

  it('the rule tells a raw wheel before a release from a heard one', () => {
    const one = (src: string) => releaseAfterWheel([{ name: 'a.spec.ts', src }]);
    expect(one('await page.mouse.wheel(0, -400);\n\nrelease();\n')).toEqual(['a.spec.ts:1 (released at 3)']);
    expect(one('await page.mouse.wheel(0, -400); unblockHistory()\n')).toEqual(['a.spec.ts:1 (released at 1)']);
    expect(one('await wheelSeenByPage(page, 0, -400);\nrelease();\n')).toEqual([]);
    expect(one('await page.mouse.wheel(0, -400);\nawait expect.poll(() => place(row)).toBeGreaterThan(60);\nrelease();\n')).toEqual([]);
    expect(one('await page.mouse.wheel(0, -400);\n// release() comes later\nawait page.waitForTimeout(1)\n')).toEqual([]);
    expect(one(`await page.mouse.wheel(0, -400);\n${'x()\n'.repeat(NEAR_LINES + 1)}release();\n`)).toEqual([]);
    expect(releaseAfterWheel([{ name: SEEN_HELPER, src: 'await page.mouse.wheel(0, 1)\nrelease()\n' }])).toEqual([]);
  });

  it('no spec lets held data go right after a raw page.mouse.wheel', () => {
    expect(releaseAfterWheel(files), 'turn the wheel with wheelSeenByPage (./wheel-seen) before the release').toEqual([]);
  });
});
