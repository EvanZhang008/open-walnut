/**
 * Guard: a browser spec's page route that rewrites a node's Threads list fetches the server's whole
 * answer (tests/e2e/browser/threads-whole-answer.ts fetchWholeThreads), never a bare `route.fetch()`.
 *
 * The page sends `?known=<digest>` of the list it holds, and the server answers `{ unchanged: true }`
 * when its own list has the same bytes (src/web/routes/threads-known-digest.ts); the page then draws
 * the list it holds (web/src/api/org-threads.ts fetchOrgThreads). A route that passed `known` on and
 * rewrote the answer changed what the page held, never what the server held: once its rewrite changed
 * (his press filed, a thread closed), the server still said unchanged and the page drew the old
 * rewrite. 2026-12-16: an old card's Choose stayed in its section after its stay ended
 * (thread-request-view-old-cards-suite.ts, "option on an old card ... then it leaves").
 *
 * The class: a `route.fetch(` within a few lines after a route on `/tasks/<id>/threads` (the list:
 * a glob or pattern ending at `threads`, never `/threads/<id>` of one thread). A new member fails here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(__dirname, '../e2e/browser');
/** How many lines before a `route.fetch(` its route's pattern may stand. */
const REACH = 8;
/** A Threads list route: `/threads` followed by a glob, the pattern's end, a query or a path test. */
const LIST_ROUTE = /\/threads(\*|`|'|\(|\\\\\?|\?|\$)/;

export function bareThreadsFetches(text: string): number[] {
  const lines = text.split('\n');
  const found: number[] = [];
  lines.forEach((line, i) => {
    if (!/\broute\.fetch\(/.test(line)) return;
    const before = lines.slice(Math.max(0, i - REACH), i);
    if (before.some((l) => LIST_ROUTE.test(l))) found.push(i + 1);
  });
  return found;
}

describe('a route that rewrites a Threads list fetches the whole answer', () => {
  it('finds the shape it guards (a bare fetch after a list route)', () => {
    const list = ["await page.route(`**/api/v1/tasks/${id}/threads**`, async (route) => {", '  const res = await route.fetch()', '})'].join('\n');
    const one = ["await page.route(`**/api/v1/tasks/*/threads/${ONE}`, async (route) => {", '  const res = await route.fetch()', '})'].join('\n');
    expect(bareThreadsFetches(list)).toEqual([2]);
    expect(bareThreadsFetches(list.replace('route.fetch()', 'fetchWholeThreads(route)'))).toEqual([]);
    expect(bareThreadsFetches(one), 'one thread\'s route is not the list').toEqual([]);
  });

  it('no browser spec passes `known` on to the server under a rewrite', () => {
    const offenders: string[] = [];
    for (const name of readdirSync(DIR)) {
      if (!name.endsWith('.ts') || name === 'threads-whole-answer.ts') continue;
      for (const line of bareThreadsFetches(readFileSync(join(DIR, name), 'utf8'))) offenders.push(`tests/e2e/browser/${name}:${line}`);
    }
    expect(offenders, 'use fetchWholeThreads(route) from tests/e2e/browser/threads-whole-answer.ts').toEqual([]);
  });
});
