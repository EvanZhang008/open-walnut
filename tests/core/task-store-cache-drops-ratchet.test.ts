/**
 * Every place that empties the task store's cache, and every full scan of the task table, by the
 * function it is in. Each empty cache costs a reload: a server reads the rows changed since from the
 * change log, else every row, in place or through a worker (tests/core/task-store-reload-off-loop.test.ts);
 * a CLI process reads every row (about 9,000 on the Mac) on its loop.
 *
 * A new direct caller fails here (a write section that writes with SQL of its own and patches
 * nothing adds no caller: the lock's finally drops the cache for it). Before adding it, patch the cache instead (patchStoreCacheRows with the
 * rows written, `registry: true` for the registry tables, registryWritten after targeted registry
 * SQL), or say in DROPS why only a reload is right. A new full scan of the table on the shared
 * handle fails too: read it through the worker (task-store-load.ts readTaskRowsOffThread).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const SOURCE = path.join(ROOT, 'src/core/task-manager.ts');

/** Call sites by enclosing top-level function, and why each must drop rather than patch. */
const DROPS: Record<string, Record<string, number>> = {
  'invalidateTaskStoreCache(': {
    // A stale cache found before a load through the worker.
    joinBootLoad: 1,
    // A row write when the cache cannot be patched (empty, or another connection committed since).
    invalidateRowShadow: 1,
    // A section that threw (it may have changed a value the cache shares), and one that changed rows
    // without re-seeding: the lock's catch and finally, the fallback for any writer not patched.
    withWriteLockNow: 2,
    // The init's repairs and migrations (before the boot load: the cache is empty there).
    repairOwedRowsLocked: 2,
    migrateInboxProjectLocked: 1,
    seedProjectsFromConfig: 1,
    // A load in place found the cache stale (another connection's commit, a reopen): loadStore's, or a reload's.
    loadInPlace: 1,
    // A whole-store write of a snapshot without its registry key: it cannot be cached.
    writeStore: 1,
    _dropTaskStoreCacheForTesting: 1,
  },
  'invalidateRowShadow(': {
    // No snapshot to patch, or a stale one (another connection's commit).
    patchStoreCacheRows: 2,
    repairOwedRowsLocked: 2,
    migrateInboxProjectLocked: 1,
  },
};

/** Direct writes of the cache's variable: only the drop and the test reset (every other writer seeds it). */
const NULLED: Record<string, number> = { invalidateTaskStoreCache: 1, _resetForTesting: 1 };

/** The whole table read on the shared handle: only the load in place (loadStore's, or a reload's end). */
const FULL_SCANS: Record<string, number> = { loadInPlace: 1 };

function callSitesByFunction(text: string, needle: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  let fn = '(top level)';
  for (const line of text.split('\n')) {
    const decl = /^(?:export )?(?:async )?function (\w+)/.exec(line);
    if (decl) fn = decl[1]!;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    // The declaration's own name is not a call.
    const body = decl ? line.slice(line.indexOf(')') + 1) : line;
    const n = body.split(needle).length - 1;
    if (n > 0) out[fn] = (out[fn] ?? 0) + n;
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('the task store cache: who empties it, and who scans the table', () => {
  const text = fs.readFileSync(SOURCE, 'utf8');

  it.each(Object.keys(DROPS))('%s is called only where DROPS says why', (call) => {
    expect(callSitesByFunction(text, new RegExp(`\\b${escape(call)}`))).toEqual(DROPS[call]);
  });

  it('the cache variable is set to null only by the drop and the test reset', () => {
    expect(callSitesByFunction(text, /\btaskStoreCache = null\b/)).toEqual(NULLED);
  });

  it('the whole task table is read on the shared handle only by the load in place', () => {
    expect(callSitesByFunction(text, /prepare\(\s*['"`]SELECT \* FROM tasks['"`]\s*\)/)).toEqual(FULL_SCANS);
    // Nowhere else in src reads the whole table but the worker's read (task-store-load.ts).
    const others: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (/\.tsx?$/.test(entry.name) && file !== SOURCE && /(?:prepare\(|query\(|sql:)\s*['"`]SELECT \* FROM tasks['"`]/.test(fs.readFileSync(file, 'utf8'))) others.push(path.relative(ROOT, file));
      }
    };
    walk(path.join(ROOT, 'src'));
    expect(others).toEqual(['src/core/task-store-load.ts']);
  });
});
