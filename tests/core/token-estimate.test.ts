/**
 * What a move weighs a conversation with (src/core/sessions/token-estimate.ts), held to the input tokens the
 * Claude 5 models reported for the same made-up texts (tests/fixtures/token-counts.json). One rate for every
 * character called code, JSON and logs half their size, so a conversation went along whole into a window it did not fit.
 */
import { describe, expect, it } from 'vitest';
import samples from '../fixtures/token-counts.json';
import { endWithin, estimateTokens } from '../../src/core/sessions/token-estimate.js';

describe('estimateTokens', () => {
  it.each(samples.map((s) => [s.what, s] as const))('%s: near what a model counts', (_what, { text, tokens }) => {
    const ratio = estimateTokens(text) / tokens;
    expect(ratio).toBeGreaterThan(0.8);
    expect(ratio).toBeLessThan(1.35);
  });

  it('an empty text weighs nothing, and an indent or a rule of dashes little', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens(`\n${' '.repeat(40)}`)).toBeLessThanOrEqual(2);
    expect(estimateTokens('-'.repeat(80))).toBeLessThan(12);
  });

  it('the end cut from a text of uneven density weighs no more than asked, and most of it', () => {
    const text = `${'a line of plain words here '.repeat(2_000)}${JSON.stringify(Array.from({ length: 800 }, (_, i) => ({ id: i * 7919, ok: i % 3 === 0 })))}`;
    for (const room of [500, 5_000, 12_000]) {
      const end = endWithin(text, room);
      expect(text.endsWith(end)).toBe(true);
      expect(estimateTokens(end)).toBeLessThanOrEqual(room);
      expect(estimateTokens(end)).toBeGreaterThan(room * 0.6);
    }
    expect(endWithin(text, 0)).toBe('');
    expect(endWithin('short', 100)).toBe('short');
  });
});
