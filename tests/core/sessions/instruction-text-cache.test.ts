/**
 * The instruction diff's text caches hold the working set (core/sessions/instruction-text-cache.ts).
 *
 * 2026-11-30 on the Mac: 190 sessions active within a day, each with its own spawn prompt of about
 * 27 KB, against caches capped at 128 hashes and 200 parses that dropped the least recently used.
 * The host slice reads every prompt in the same order at every push, so a working set past the cap
 * missed on every read: every push hashed and parsed every prompt again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hash, parseInstructions } from '../../../src/core/sessions/instruction-diff.js';
import { _instructionTextStatsForTesting, _resetInstructionTextCachesForTesting } from '../../../src/core/sessions/instruction-text-cache.js';

/** A prompt-like text of about 3 KB (past the short-text cut), distinct per `i`. */
const prompt = (i: number) => `# Rules for session ${i}\n${Array.from({ length: 40 }, (_, n) => `- Rule ${n} of prompt ${i}: keep the change small and say what you chose.`).join('\n')}\n`;
const stats = () => _instructionTextStatsForTesting();

beforeEach(() => _resetInstructionTextCachesForTesting());
afterEach(() => { _resetInstructionTextCachesForTesting(); vi.useRealTimers(); });

describe('instruction text caches', () => {
  it('a working set past the old caps is hashed and parsed once, and the same parse comes back', () => {
    const texts = Array.from({ length: 300 }, (_, i) => prompt(i));
    const first = texts.map((t) => parseInstructions(t));
    expect(stats()).toMatchObject({ parses: 300, shas: 300, notKept: 0 });
    // A second push over the same sessions, in the same order: nothing computed again.
    const second = texts.map((t) => parseInstructions(t));
    texts.forEach((t) => hash(t));
    expect(stats()).toMatchObject({ parses: 300, shas: 300 });
    expect(second.every((p, i) => p === first[i])).toBe(true);
  });

  it('a working set past the budget keeps what fits instead of dropping each text before its next read', () => {
    const size = prompt(0).length;
    // Room for about 100 texts (each held as its hash key and its parse).
    _resetInstructionTextCachesForTesting(100 * size * 3);
    const texts = Array.from({ length: 150 }, (_, i) => prompt(i));
    texts.forEach((t) => parseInstructions(t));
    const after1 = stats().parses;
    texts.forEach((t) => parseInstructions(t));
    // Only the ones that did not fit are parsed again (a least-recently-used drop parsed all 150).
    expect(stats().parses - after1).toBeLessThanOrEqual(60);
    expect(stats().notKept).toBeGreaterThan(0);
  });

  it('the default instructions get a place in a full cache, so the memos keyed by their parse keep hitting', () => {
    const size = prompt(0).length;
    _resetInstructionTextCachesForTesting(10 * size * 3);
    Array.from({ length: 12 }, (_, i) => prompt(i)).forEach((t) => parseInstructions(t));
    const defaults = prompt(5000);
    const first = parseInstructions(defaults, true);
    const n = stats().parses;
    // Read at every build: the same object, never parsed again, though the cache was full.
    expect(parseInstructions(defaults, true)).toBe(first);
    expect(parseInstructions(defaults)).toBe(first);
    expect(stats().parses).toBe(n);
  });

  it('an entry nobody read for the idle age makes room for a new text', () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-30T00:00:00Z') });
    const size = prompt(0).length;
    _resetInstructionTextCachesForTesting(10 * size * 3);
    const old = Array.from({ length: 10 }, (_, i) => prompt(i));
    old.forEach((t) => parseInstructions(t));
    vi.setSystemTime(Date.parse('2026-11-30T01:00:00Z'));
    const fresh = prompt(1000);
    parseInstructions(fresh);
    const n = stats().parses;
    expect(parseInstructions(fresh)).toBe(parseInstructions(fresh));
    expect(stats().parses).toBe(n);
  });
});
