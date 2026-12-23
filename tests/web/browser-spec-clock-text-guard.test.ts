/**
 * Guard: a browser test that asserts a countdown or an age to the minute or the second pins the
 * page's clock, so the words cannot tip over because the run is slow.
 *
 * Such words are the page's clock minus a time the test chose: "in 12h 40m" for a job put 12h 40m
 * ahead, "Checked 5m ago" for a check stamped 5 minutes back. When that time is taken from
 * `Date.now()` earlier (when the module loaded, before a slow boot) and the page reads its own
 * running clock later, the words move on by however long the run took. 2026-12-17, clouddev at a
 * load of 110 to 150: session-cron-supervision.spec.ts read "in 12h 38m" and "in 12h 37m" for a
 * job its module had put 12h 40m ahead, and failed on clean main while it passed on a quiet host.
 * The pattern beside it had already been widened to "(39|40)", which only moved the edge.
 *
 * The class (tests/web/clock-text-spec-scan.ts): a `test(...)` whose assertion expects a distance
 * from now with a number and a unit of a minute or less ("2 min ago", "in 3m", "1\dm ago",
 * "in 12h 40m"). Hours and days are out: a slow run is seconds to minutes, and those fixtures sit
 * mid-unit. "just now" is out too: it names no number to tip over. Each member pins the page's
 * Date where its fixture counts from (pinPageDate or page.clock.setFixedTime in
 * tests/e2e/browser/page-clock.ts), or pauses the clock at a chosen time (pausePageClock,
 * pauseAt), before the assertion and with no release between (in the test, a helper of its file
 * or a hook); or the assertion is listed below because its words are no distance from now. A new
 * member fails here until someone decides which it is.
 */
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { scanClockTextSpecs } from './clock-text-spec-scan';

const SPECS = join(__dirname, '../e2e/browser');

/** Assertions whose words are no distance from now, by `file :: title :: words`, and why. */
const NOT_FROM_NOW: Record<string, string> = {
  'cloud-host-flapping.spec.ts :: a link that dropped three times reads unstable on the bell, the picker and the fleet card :: in 30 min':
    'the window the drops are counted in, a fixed span',
  'electron-server.spec.ts :: our server dies: a new one takes its place under the page, with the words typed there :: in 1 second':
    'the wait before the next start, a number the app picks (server/keeper.ts recover), read off no clock',
  'extension-popup-look.spec.ts :: a copy says when it is cleared, and is cleared 30 s after the latest copy, not an earlier one :: in 30 s':
    'the fixed wait the toast names, written once at the copy',
  'remote-hosts-leader-away.spec.ts :: a phone reads what the standby watch read, read only, and Check again says what it found :: 1 min ago':
    'how long before its own reading the watch saw the permission run out (away-model.ts before(w.at, goneForMs)), not before now',
  'workflow-overview.spec.ts :: the real manifest identifies the failure without a 107-cell diagram :: in 32s':
    'how long a finished stage ran, from the manifest',
};

describe('browser tests that read a countdown or an age pin the page clock', () => {
  const members = scanClockTextSpecs(SPECS);
  const key = (m: { file: string; title: string; words: string }) => `${m.file} :: ${m.title} :: ${m.words}`;

  it('finds the known members (the scan still reads the specs)', () => {
    expect(members.map((m) => m.file)).toEqual(expect.arrayContaining([
      'session-cron-supervision.spec.ts', 'update-check-card.spec.ts', 'mail-sync-line.spec.ts',
    ]));
  });

  it('lists only tests that are still members, and none that pins', () => {
    const listed = Object.keys(NOT_FROM_NOW);
    expect(listed.filter((k) => !members.some((m) => key(m) === k))).toEqual([]);
    expect(listed.filter((k) => members.some((m) => key(m) === k && m.pinned))).toEqual([]);
  });

  it('every test that reads a countdown or an age to the minute pins the page clock', () => {
    const unpinned = members.filter((m) => !m.pinned && !NOT_FROM_NOW[key(m)]).map((m) => `${m.file}:${m.line} "${m.words}" in "${m.title}"`);
    expect(unpinned, 'pin the page clock where the fixture counts from: const clock = await pinPageDate(page, at) (tests/e2e/browser/page-clock.ts)').toEqual([]);
  });
});
