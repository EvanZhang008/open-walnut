/**
 * Word-level A/B transcription diff — mixed zh-en tokenization, trivial
 * punctuation downgrade, stats.
 */
import { describe, it, expect } from 'vitest';
import { tokenizeSpeech, diffSpeech, diffStats } from '../../web/src/utils/stt-diff.js';

describe('tokenizeSpeech', () => {
  it('keeps latin words whole and splits CJK into words', () => {
    const tokens = tokenizeSpeech('我们用OvenTimer做标签');
    expect(tokens.join('')).toBe('我们用OvenTimer做标签');
    expect(tokens).toContain('OvenTimer'); // not shredded into chars
    expect(tokens.length).toBeGreaterThan(3); // CJK actually segmented
  });
});

describe('diffSpeech', () => {
  it('flags a word one engine dropped', () => {
    // One engine can drop filler words that another keeps
    const a = '嗯，我们先把LED放上来再刷漆';
    const b = '我们先把LED放上来再刷漆';
    const segs = diffSpeech(a, b);
    const aOnly = segs.filter(s => s.kind === 'a' && !s.trivial).map(s => s.text).join('');
    expect(aOnly).toContain('嗯');
    // The shared tail is marked same
    expect(segs.some(s => s.kind === 'same' && s.text.includes('放上来'))).toBe(true);
  });

  it('downgrades punctuation-only changes to trivial', () => {
    const segs = diffSpeech('我们先浇花，再把LED放上来。', '我们先浇花,再把LED放上来.');
    const realChanges = segs.filter(s => s.kind !== 'same' && !s.trivial);
    expect(realChanges).toEqual([]); // ，vs , and 。vs . are noise
    expect(segs.some(s => s.trivial)).toBe(true);
  });

  it('reports substantive difference stats excluding trivial', () => {
    const segs = diffSpeech('我带了一个桶，', '我待了一个桶.');
    const { aOnly, bOnly } = diffStats(segs);
    expect(aOnly).toBe(1); // 带
    expect(bOnly).toBe(1); // 待
  });

  it('identical texts produce a single same segment', () => {
    const segs = diffSpeech('hello 世界', 'hello 世界');
    expect(segs).toEqual([{ text: 'hello 世界', kind: 'same' }]);
  });
});
