/**
 * What a search builds must not grow with the store: it reads every task's and every session's title
 * and ids (about 18,000 rows). Until 2026-12-24 each title built the query's patterns anew, about
 * 110 MB of garbage a search, and an eval of 600 searches took the server from 1.5 to 5.8 GB.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionRecord, Task } from '../../src/core/types.js';
import { termInText } from '../../src/core/cjk.js';
import {
  extractSnippet, searchSessionReferences, searchTaskAndSessionReferences, titleHits, titleMatchScore, titleScorer,
} from '../../src/core/search.js';

const RealRegExp = globalThis.RegExp;
afterEach(() => { globalThis.RegExp = RealRegExp; });

/** How many patterns `run` builds with `new RegExp`. */
function patternsBuilt(run: () => void): number {
  let built = 0;
  globalThis.RegExp = new Proxy(RealRegExp, {
    construct(target, args, newTarget) {
      // matchAll copies the kept pattern through its species: a copy of a RegExp, not of a text.
      if (typeof args[0] === 'string') built++;
      return Reflect.construct(target, args, newTarget === globalThis.RegExp ? target : newTarget) as object;
    },
    apply(target, self, args) {
      if (typeof args[0] === 'string') built++;
      return Reflect.apply(target, self, args) as RegExp;
    },
  });
  try { run(); } finally { globalThis.RegExp = RealRegExp; }
  return built;
}

/** How often `run` splits `query` into its terms (cjk.ts splitQueryTerms matches the CJK runs of it first). */
function querySplits(query: string, run: () => void): number {
  const real = String.prototype.match;
  let splits = 0;
  String.prototype.match = function (this: string, ...args: Parameters<typeof real>) {
    if (String(this) === query) splits++;
    return real.apply(this, args);
  } as typeof real;
  try { run(); } finally { String.prototype.match = real; }
  return splits;
}

const rows = (n: number) => ({
  tasks: Array.from({ length: n }, (_, i) => ({ id: `task${i}-abcd`, title: `Marina event operator ${i}`, session_id: `s-${i}` }) as unknown as Task),
  sessions: Array.from({ length: n }, (_, i) => ({ claudeSessionId: `s-${i}`, title: `Lantern reconciler ${i}`, taskId: `task${i}-abcd` }) as unknown as SessionRecord),
});

/** The lanes of one search that read every row, and a snippet of each of a page's hits. */
function scan(query: string, n: number): void {
  const { tasks, sessions } = rows(n);
  titleHits(tasks, query);
  titleHits(sessions, query);
  searchTaskAndSessionReferences(tasks, sessions, query);
  searchSessionReferences(sessions, query);
  for (const task of tasks) extractSnippet(`${task.title}\nnothing else`, query);
}

describe('a search over a large store', () => {
  it('builds the patterns of its terms once, not once a row', () => {
    const few = patternsBuilt(() => scan('marina eventoperator reconciler retry', 5));
    const many = patternsBuilt(() => scan('quarry eventoperators reconcilers retries', 500));
    expect(few).toBeGreaterThan(0);
    expect(many).toBeLessThanOrEqual(few + 2);
  });

  it('splits the query once a scan of titles, not once a title', () => {
    const query = 'marina eventoperator reconciler';
    const { tasks } = rows(300);
    expect(querySplits(query, () => titleHits(tasks, query))).toBe(1);
  });

  it('builds them once for a pasted text too, whose patterns are more than the shared ones may hold', () => {
    const words = Array.from({ length: 6 }, (_, i) => `${i}abcdefghijklmnopqrstuvwxyz0123456789`.repeat(14).slice(0, 480));
    const query = `marina event ${words.join(' ')}`;
    const { tasks } = rows(40);
    expect(patternsBuilt(() => titleHits(tasks, query))).toBeLessThanOrEqual(2 * (words.length + 2));
  });

  it('answers a query asked again from the patterns it kept', () => {
    scan('gondola velvet timetable', 3);
    expect(patternsBuilt(() => scan('gondola velvet timetable', 50))).toBe(0);
  });

  it('keeps matching right after more terms than it keeps patterns for', () => {
    const long = (i: number) => `${'q'.repeat(60)}${i.toString(36).padStart(4, '0').replace(/[^a-z0-9]/g, '0')}`;
    for (let i = 0; i < 600; i++) expect(termInText(`x ${long(i)} y`, long(i))).toBe(true);
    expect(termInText('the dock hub is up', 'dockhub')).toBe(true);
    expect(termInText('the docks are up', 'dockhub')).toBe(false);
    expect(termInText('\u4e91\u7aefdockhub\u8fc1\u79fb', 'dockhub')).toBe(true);
  });

  it('gives a title the same score one at a time and in a scan', () => {
    const titles = ['[Dock] - DockHub', 'Rethink cron job for Dock Hub KB sync', 'Quick START guide', undefined, ''];
    for (const query of ['dock hub sync', 'dockhub sync cron job', 'star guide', 'one']) {
      const scoreOf = titleScorer(query);
      for (const title of titles) expect(scoreOf(title)).toBe(titleMatchScore(title, query));
    }
  });
});
