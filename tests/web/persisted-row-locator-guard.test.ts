/**
 * Guard: a browser spec that waits for a persisted history row never takes a reply still
 * streaming for it.
 *
 * A streaming reply is drawn by the persisted row's renderer (StreamingBlockView.tsx
 * useStreamReplyRows), so it wears `data-message-id`, `data-msg-role` and `data-msg-ts` too, with
 * `data-stream-reply` beside them until its twin lands; only `data-msg-index` is the saved row's
 * alone. A wait for `[data-msg-ts]` passes on the live reply before any history read answered.
 * 2026-12-17, tests/e2e/browser/codex-stream-retry.spec.ts (persisted-prefix, in the known failures
 * since 2026-10-31): the wait for the saved interrupted reply passed in 39 ms on the streaming row,
 * the spec moved the history to the retry before the read was served, the read answered the retry
 * notice itself, the page never held the unsettled row, and its revision read never went out.
 *
 * The class: a compound selector in a browser spec that names `[data-msg-ts]`, the attribute specs
 * use to mean "saved", without `:not([data-stream-reply])` in the same compound (any order).
 * `[data-message-id]` and `[data-msg-role]` alone are identity: 300 uses in 100 specs match the live
 * and the saved row alike on purpose (a failed answer must be gone from both). Joined with
 * `[data-msg-ts]` they mean "saved" and the rule holds for them too.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SPECS = join(__dirname, '../e2e/browser');
const SAVED_MARK = '[data-msg-ts]';

/** End of the bracket or paren group opening at `i` (its matching close, nesting counted). */
function closeOf(s: string, i: number): number {
  const open = s[i];
  const close = open === '[' ? ']' : ')';
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === open) depth++;
    else if (s[j] === close && --depth === 0) return j;
  }
  return s.length - 1;
}

/** Start of the bracket or paren group closing at `i`. */
function openOf(s: string, i: number): number {
  const close = s[i];
  const open = close === ']' ? '[' : '(';
  let depth = 0;
  for (let j = i; j >= 0; j--) {
    if (s[j] === close) depth++;
    else if (s[j] === open && --depth === 0) return j;
  }
  return 0;
}

const IDENT = /[\w-]/;

/** The compound selector around position `at` of `s`: attribute groups, pseudo-classes, classes, a tag. */
export function compoundAt(s: string, at: number, length: number): string {
  let start = at;
  let end = at + length;
  for (;;) {
    if (s[end] === '[') { end = closeOf(s, end) + 1; continue; }
    if (s[end] === ':' && IDENT.test(s[end + 1] ?? '')) {
      end++;
      while (IDENT.test(s[end] ?? '')) end++;
      if (s[end] === '(') end = closeOf(s, end) + 1;
      continue;
    }
    if ((s[end] === '.' || s[end] === '#') && IDENT.test(s[end + 1] ?? '')) {
      end++;
      while (IDENT.test(s[end] ?? '')) end++;
      continue;
    }
    break;
  }
  for (;;) {
    const c = s[start - 1];
    if (c === ']') { start = openOf(s, start - 1); continue; }
    if (c === ')') {
      let j = openOf(s, start - 1);
      while (j > 0 && IDENT.test(s[j - 1])) j--;
      if (s[j - 1] === ':') { start = j - 1; continue; }
      break;
    }
    if (c !== undefined && IDENT.test(c)) {
      let j = start - 1;
      while (j > 0 && IDENT.test(s[j - 1])) j--;
      start = s[j - 1] === '.' || s[j - 1] === '#' ? j - 1 : j;
      continue;
    }
    break;
  }
  return s.slice(start, end);
}

/** The lines of a spec's source where a compound with `[data-msg-ts]` also matches a streaming reply. */
export function streamingTwinMatches(src: string): string[] {
  const hits: string[] = [];
  src.split('\n').forEach((line, i) => {
    for (let at = line.indexOf(SAVED_MARK); at >= 0; at = line.indexOf(SAVED_MARK, at + 1)) {
      const compound = compoundAt(line, at, SAVED_MARK.length);
      if (!/:not\([^()]*\[data-stream-reply\][^()]*\)/.test(compound)) { hits.push(`${i + 1}: ${line.trim()}`); break; }
    }
  });
  return hits;
}

describe('a spec waiting for a persisted row excludes the streaming reply', () => {
  it('every [data-msg-ts] in a browser spec excludes [data-stream-reply] in its compound', () => {
    const offenders: string[] = [];
    for (const name of readdirSync(SPECS).filter((n) => n.endsWith('.ts'))) {
      for (const hit of streamingTwinMatches(readFileSync(join(SPECS, name), 'utf8'))) offenders.push(`tests/e2e/browser/${name}:${hit}`);
    }
    expect(offenders, 'add :not([data-stream-reply]) so the wait needs the history row').toEqual([]);
  });

  it('the scan sees a bare selector, whatever the order, and passes an excluded one', () => {
    const bad = [
      'locator(`[data-message-id="x"][data-msg-ts]`)',
      "locator('[data-msg-ts][data-msg-role=\"assistant\"]')",
      "locator('[data-msg-role=\"assistant\"][data-msg-ts] .markdown-body')",
      // The exclusion on another compound (a descendant) does not count.
      "locator('[data-msg-ts] :not([data-stream-reply])')",
      "locator('div:not([data-stream-reply]) [data-msg-ts]')",
    ];
    for (const line of bad) expect(streamingTwinMatches(line), line).toHaveLength(1);
    const good = [
      "locator('[data-msg-ts]:not([data-stream-reply])')",
      "locator('[data-msg-ts][data-msg-role=\"assistant\"]:not([data-stream-reply])')",
      "locator(':not([data-stream-reply])[data-msg-ts]')",
      'locator(`[data-message-id="${ID}"]:not([data-stream-reply])[data-msg-ts] iframe`)',
      "locator('.session-msg[data-msg-ts]:not([data-stream-reply])')",
    ];
    for (const line of good) expect(streamingTwinMatches(line), line).toEqual([]);
  });
});
