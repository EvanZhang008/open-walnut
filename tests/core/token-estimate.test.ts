/**
 * What a move weighs a conversation with (src/core/sessions/token-estimate.ts), held to the input tokens the
 * Claude 5 models reported for the same made-up texts (tests/fixtures/token-counts.json). One rate for every
 * character called code, JSON and logs half their size, so a conversation went along whole into a window it did not fit.
 */
import { describe, expect, it } from 'vitest';
import samples from '../fixtures/token-counts.json';
import { estimateTokens } from '../../src/core/sessions/token-estimate.js';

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
});
