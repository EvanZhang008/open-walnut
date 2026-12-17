/**
 * Guard: a browser spec that waits for a persisted history row never takes a reply still
 * streaming for it.
 *
 * A streaming reply is drawn by the persisted row's renderer (StreamingBlockView.tsx
 * useStreamReplyRows), so it wears `data-message-id`, `data-msg-role` and `data-msg-ts` too, with
 * `data-stream-reply` beside them until its twin lands. A wait for `[data-msg-ts]` alone passes on
 * the live reply before any history read answered. 2026-12-17,
 * tests/e2e/browser/codex-stream-retry.spec.ts (persisted-prefix, in the known failures since
 * 2026-10-31): the wait for the saved interrupted reply passed in 39 ms on the streaming row, the
 * spec moved the history to the retry before the read was served, the read answered the retry
 * notice itself, the page never held the unsettled row, and its revision read never went out.
 *
 * The class: every `[data-msg-ts]` in a browser spec is followed by `:not([data-stream-reply])`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SPECS = join(__dirname, '../e2e/browser');

/** The `[data-msg-ts]` selectors of a spec's source that a streaming reply also matches. */
export function streamingTwinMatches(src: string): string[] {
  const hits: string[] = [];
  src.split('\n').forEach((line, i) => {
    if (/\[data-msg-ts\](?!:not\(\[data-stream-reply\]\))/.test(line)) hits.push(`${i + 1}: ${line.trim()}`);
  });
  return hits;
}

describe('a spec waiting for a persisted row excludes the streaming reply', () => {
  it('every [data-msg-ts] in a browser spec excludes [data-stream-reply]', () => {
    const offenders: string[] = [];
    for (const name of readdirSync(SPECS).filter((n) => n.endsWith('.ts'))) {
      for (const hit of streamingTwinMatches(readFileSync(join(SPECS, name), 'utf8'))) offenders.push(`tests/e2e/browser/${name}:${hit}`);
    }
    expect(offenders, 'add :not([data-stream-reply]) so the wait needs the history row').toEqual([]);
  });

  it('the scan sees the bare selector and passes the excluded one', () => {
    expect(streamingTwinMatches('locator(`[data-message-id="x"][data-msg-ts]`)')).toHaveLength(1);
    expect(streamingTwinMatches("locator('[data-msg-ts]:not([data-stream-reply])')")).toEqual([]);
  });
});
