/**
 * Fixed-date guard: a test that writes fixed dates into a hybrid-search index pins the clock its
 * searches read.
 *
 * 2026-12-18: tests/lib/hybrid-search-search-worker.test.ts failed on a clean main. Its rows carry
 * calendar dates (`updatedAt: Date.parse('2026-10-26')`) and ranking adds a recency term computed
 * from `now - updated_at` (src/lib/hybrid-search/query.ts), with `now` defaulting to Date.now().
 * As the calendar moved, the recency gap between two rows shrank and the order the test expected
 * (captured a few days before) flipped: the test held only on some days.
 *
 * The class: an order or score asserted over fixed dates while the search reads the real clock.
 * Every test file that imports the hybrid-search library and upserts a fixed date (a `Date.parse(`
 * or a timestamp literal, directly or through a constant bound to one) passes `now` in every
 * `.search(` and `.searchSemantic(` call. A row written with `Date.now()` is not a fixed date.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SELF = path.relative(repoRoot, fileURLToPath(import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

/**
 * A value that is a fixed calendar date: `Date.parse(...)`, `new Date('2026...')` or a timestamp
 * literal (12 digits or more: 2001 on). A tiny literal (`updatedAt: 1`) is a 1970 row whose recency
 * is about e^-114 on any day, so it cannot move an order as the calendar moves.
 */
const FIXED = String.raw`(?:Date\.parse\(|new Date\(\s*['"\x60]?\d|\d[\d_]{11,})`;

/** True when the file upserts a fixed date: inline, or through a `const X = <fixed>` it binds. */
function upsertsFixedDate(src: string): boolean {
  if (new RegExp(String.raw`\bupdatedAt:\s*${FIXED}`).test(src)) return true;
  const bound = [...src.matchAll(new RegExp(String.raw`\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*${FIXED}`, 'g'))].map((m) => m[1]!);
  return bound.some((name) => new RegExp(String.raw`\bupdatedAt:\s*${name.replace(/\$/g, '\\$')}\b`).test(src));
}

/** Index just past the string or template literal opening at `at` (a template's `${...}` is read as code). */
function skipString(src: string, at: number): number {
  const quote = src[at];
  for (let i = at + 1; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === quote) return i + 1;
    else if (quote === '`' && src[i] === '$' && src[i + 1] === '{') i = skipCode(src, i + 2) - 1;
  }
  return src.length;
}

/** Index just past the `}` that closes the code starting at `at` (inside a template's `${`). */
function skipCode(src: string, at: number): number {
  let depth = 1;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === '\'' || c === '"' || c === '`') { i = skipString(src, i) - 1; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return src.length;
}

/** The argument text of every `.search(` / `.searchSemantic(` call outside string literals, with its line. */
function searchCalls(src: string): Array<{ line: number; args: string }> {
  const out: Array<{ line: number; args: string }> = [];
  const call = /\.(?:search|searchSemantic)\($/;
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '\'' || c === '"' || c === '`') { i = skipString(src, i); continue; }
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; continue; }
    if (c === '(' && call.test(src.slice(Math.max(0, i - 16), i + 1))) {
      let depth = 0;
      let j = i;
      for (; j < src.length; j++) {
        const d = src[j]!;
        if (d === '\'' || d === '"' || d === '`') { j = skipString(src, j) - 1; continue; }
        if (d === '(') depth++;
        else if (d === ')' && --depth === 0) break;
      }
      out.push({ line: src.slice(0, i).split('\n').length, args: src.slice(i + 1, j) });
    }
    i++;
  }
  return out;
}

/** `file:line` of every search call over fixed dates that does not pass `now`. */
function offenders(): { scanned: string[]; missing: string[] } {
  const scanned: string[] = [];
  const missing: string[] = [];
  for (const file of walk(path.join(repoRoot, 'tests'))) {
    const rel = path.relative(repoRoot, file);
    if (rel === SELF) continue;
    const src = fs.readFileSync(file, 'utf8');
    if (!/from\s+['"][^'"]*\/hybrid-search\/[^'"]*['"]/.test(src) || !upsertsFixedDate(src)) continue;
    const calls = searchCalls(src);
    if (calls.length === 0) continue;
    scanned.push(rel);
    for (const { line, args } of calls) if (!/\bnow\b/.test(args)) missing.push(`${rel}:${line}`);
  }
  return { scanned, missing };
}

describe('a search over fixed dates pins its clock', () => {
  it('passes `now` in every search of a test file that upserts fixed dates into a hybrid-search index', () => {
    const { scanned, missing } = offenders();
    // Not vacuous: the file that showed the class is in the scan.
    expect(scanned).toContain('tests/lib/hybrid-search-search-worker.test.ts');
    expect(missing, `pass now (e.g. { now: NOW, ... } with a fixed NOW) in these searches:\n${missing.join('\n')}`).toEqual([]);
  });

  it('reads a fixed date inline, through a bound constant, and not from Date.now()', () => {
    expect(upsertsFixedDate("index.upsert({ ref: 'a', updatedAt: Date.parse('2026-01-01') });")).toBe(true);
    expect(upsertsFixedDate("index.upsert({ ref: 'a', updatedAt: 1_765_000_000_000 + i });")).toBe(true);
    expect(upsertsFixedDate("index.upsert({ ref: 'a', updatedAt: 1 });")).toBe(false);
    expect(upsertsFixedDate("const DAY = Date.parse('2026-09-01');\nindex.upsert({ ref: 'a', updatedAt: DAY });")).toBe(true);
    expect(upsertsFixedDate("const at = Date.now();\nindex.upsert({ ref: 'a', updatedAt: at });")).toBe(false);
    expect(upsertsFixedDate("index.upsert({ ref: 'a', updatedAt: Date.now() });")).toBe(false);
  });

  it('finds each search call and its whole argument text, but none inside a string', () => {
    const calls = searchCalls("const a = i.search('x (y)', { limit: 3 });\nconst b = await i.searchSemantic(q, { now, limit: f(2) });\nconst c = 'i.search(q)';");
    expect(calls).toEqual([
      { line: 1, args: "'x (y)', { limit: 3 }" },
      { line: 2, args: 'q, { now, limit: f(2) }' },
    ]);
    // A template whose ${} holds another template ends where it ends, so a later call is still seen.
    const nested = searchCalls("const t = `a ${f(`b ${c}`)} i.search(q)`;\ni.search(q, { limit: 1 });");
    expect(nested).toEqual([{ line: 2, args: 'q, { limit: 1 }' }]);
  });
});
