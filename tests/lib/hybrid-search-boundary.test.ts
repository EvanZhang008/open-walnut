import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Boundary gate: src/lib/hybrid-search/ is written as a standalone library
 * (publishable later by copying the directory). It must never import walnut
 * code — no logging, no constants, no event bus, no core types. Config comes
 * in through createSearchIndex options instead. SQLite comes through
 * src/lib/sqlite.ts (which imports nothing from Walnut either), never
 * better-sqlite3 directly, which cannot load on bun; indexes built after the
 * open through src/lib/sqlite-late-index.ts, and reads off the loop thread through
 * src/lib/sqlite-read-worker.ts (the same: SQLite and node only). Its worker threads are counted
 * through src/lib/worker-census.ts, which imports nothing.
 */
const LIB_DIR = path.resolve(__dirname, '../../src/lib/hybrid-search');

const ALLOWED = [
  /^node:/,
  /^\.\.\/sqlite\.js$/,
  /^\.\.\/sqlite-late-index\.js$/,
  /^\.\.\/sqlite-read-worker\.js$/,
  /^\.\.\/sqlite-row-pad\.js$/, // a row's size, and the pad column; SQLite only
  /^\.\.\/sqlite-vacuum\.js$/, // whether the file is being written anew; SQLite and node only
  /^\.\.\/usable-cores\.js$/, // the cores this process may use; node: only
  /^\.\.\/sqlite-fts-merge\.js$/, // an index's merge settings; SQLite only
  /^\.\.\/worker-census\.js$/, // counts its worker threads; imports nothing
  /^@huggingface\/transformers$/,
  /^\.\/[^/]+\.js$/, // same-directory siblings only
];

const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)/g;

describe('hybrid-search library boundary', () => {
  const files = fs.readdirSync(LIB_DIR).filter((f) => f.endsWith('.ts'));

  it('has library source files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(`${file} imports nothing outside the allowlist`, () => {
      const source = fs.readFileSync(path.join(LIB_DIR, file), 'utf8');
      const specifiers: string[] = [];
      for (const match of source.matchAll(IMPORT_RE)) {
        const spec = match[1] ?? match[2] ?? match[3];
        if (spec) specifiers.push(spec);
      }
      const violations = specifiers.filter(
        (spec) => !ALLOWED.some((re) => re.test(spec)),
      );
      expect(violations, `disallowed imports in ${file}`).toEqual([]);
    });
  }
});
