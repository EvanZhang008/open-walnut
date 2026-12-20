import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { trackWorker, workersNow, WORKER_RECENT_MS, _resetWorkerCensusForTesting } from '../../src/lib/worker-census.js';

const ROOT = resolve(__dirname, '../..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

describe('worker census', () => {
  beforeEach(() => _resetWorkerCensusForTesting());

  it('counts node workers by label until each exits, then as ended for a minute', () => {
    let t = 1_000_000;
    const a = new EventEmitter(); const b = new EventEmitter();
    trackWorker('search-reader', a, () => t);
    t += 4_000;
    trackWorker('search-reader', b, () => t);
    expect(workersNow(t)).toEqual({ live: { 'search-reader': { n: 2, oldestSec: 4 } }, ended: {} });
    a.emit('exit', 0);
    a.emit('exit', 0);
    t += 10_000;
    expect(workersNow(t)).toEqual({ live: { 'search-reader': { n: 1, oldestSec: 10 } }, ended: { 'search-reader': { n: 1, maxRanSec: 4 } } });
    expect(workersNow(t + WORKER_RECENT_MS).ended).toEqual({});
  });

  it('counts a web worker until it closes', () => {
    const target = new EventTarget();
    trackWorker('spawn-pool', target);
    expect(Object.keys(workersNow().live)).toEqual(['spawn-pool']);
    target.dispatchEvent(new Event('close'));
    expect(workersNow().live).toEqual({});
  });

  it('a node worker whose exit listener was taken off leaves once it has exited (threadId -1)', () => {
    const w = Object.assign(new EventEmitter(), { threadId: 7 });
    trackWorker('sqlite-pin', w);
    w.removeAllListeners('exit');
    expect(workersNow().live).toEqual({ 'sqlite-pin': { n: 1, oldestSec: 0 } });
    w.threadId = -1;
    expect(workersNow().live).toEqual({});
    expect(workersNow().ended).toEqual({ 'sqlite-pin': { n: 1, maxRanSec: 0 } });
  });

  it('keeps counting ended workers past its list limit', () => {
    for (let i = 0; i < 600; i++) { const w = new EventEmitter(); trackWorker('sqlite-read', w); w.emit('exit', 0); }
    expect(workersNow().ended['sqlite-read']?.n).toBe(600);
  });

  // A worker thread is a JS engine of its own, in none of the main thread's memory readings: the
  // burst line can name it only when every construction is counted.
  it('every worker thread src/ starts is counted', () => {
    const missed: string[] = [];
    for (const file of sourceFiles(join(ROOT, 'src'))) {
      const rel = relative(ROOT, file);
      if (rel === join('src', 'lib', 'worker-census.ts')) continue;
      const text = readFileSync(file, 'utf8');
      // The Worker class under any name this file imports it as.
      const names = ['Worker', ...[...text.matchAll(/\bWorker\s+as\s+(\w+)/g)].map((m) => m[1]!)];
      for (const name of names) {
        const made = text.match(new RegExp(`\\bnew ${name}\\s*\\(`, 'g'))?.length ?? 0;
        // sqlite.ts's sqliteWorker passes on the label each caller names (checked below).
        const counted = text.match(new RegExp(`\\btrackWorker\\(\\s*(?:'[^']+'|label),\\s*new ${name}\\s*\\(`, 'g'))?.length ?? 0;
        if (made !== counted) missed.push(`${rel}: ${made - counted} of ${made} new ${name}(`);
      }
      const sqliteCalls = text.match(/\bsqliteWorker\(/g)?.length ?? 0;
      const sqliteLabelled = text.match(/\bsqliteWorker\(\s*'[^']+',/g)?.length ?? 0;
      const sqliteDefined = text.match(/export function sqliteWorker\(/g)?.length ?? 0;
      if (sqliteCalls - sqliteDefined !== sqliteLabelled) missed.push(`${rel}: sqliteWorker without a label`);
    }
    expect(missed).toEqual([]);
  });

  it('the burst line reads the census', () => {
    const ledger = readFileSync(join(ROOT, 'src/core/observability/memory-ledger.ts'), 'utf8');
    expect(ledger).toMatch(/registerBurstContext\('workers', \(\) => workersNow\(\)\)/);
  });
});
