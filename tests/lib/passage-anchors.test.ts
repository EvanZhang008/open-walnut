/**
 * A change moves only the chunk boundaries near it (src/lib/hybrid-search/split-anchors.ts, chunk.ts).
 *
 * Each case makes the same change to a doc under today's splitter and under the one before
 * (passagesFromStart), and counts the passages whose text the doc did not have: each is one inference.
 * All text is made up.
 */
import { describe, expect, it } from 'vitest';
import {
  estimateTokens, fitsOnePassage, PASSAGE_MAX_CHARS, PASSAGE_TOKEN_BUDGET, passagesForDoc, passagesFromStart,
  type PassageSource, type PassagePolicy,
} from '../../src/lib/hybrid-search/chunk.js';
import { SMALL_CHUNK_CHARS, splitAtAnchors } from '../../src/lib/hybrid-search/split-anchors.js';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}
function words(r: () => number, chars: number): string {
  let out = '';
  while (out.length < chars) {
    let w = '';
    for (let n = 2 + Math.floor(r() * 7); n > 0; n--) w += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(r() * 26)];
    out += (out ? ' ' : '') + w;
  }
  return out;
}
const turnOf = (r: () => number, i: number): string =>
  `## Turn (2026-12-23 ${String(10 + Math.floor(i / 60) % 10)}:${String(i % 60).padStart(2, '0')})\nAssistant: ${words(r, 60 + r() * 700)}`;

type Layout = typeof passagesForDoc;
/** Cover passages of `next` that `was` did not have. */
function newChunks(layout: Layout, was: PassageSource, next: PassageSource, policy: Partial<PassagePolicy> = {}): number {
  const had = new Set(layout(was, policy).passages.slice(1));
  return layout(next, policy).passages.slice(1).filter((p) => !had.has(p)).length;
}
const solid = (s: string): string => s.replace(/\s+/g, '');

describe('a change moves only the boundaries near it', () => {
  it('a turn gone off the front of a session', () => {
    const r = rng(1);
    const turns = Array.from({ length: 160 }, (_, i) => turnOf(r, i));
    const doc = (from: number): PassageSource => ({ title: 'a session', summary: words(rng(2), 500), note: turns.slice(from, from + 90).join('\n\n') });
    let now = 0;
    let before = 0;
    for (let i = 0; i < 60; i++) {
      // The one at the back is the same change under both: only the front is counted.
      const next = { ...doc(i), note: turns.slice(i + 1, i + 90).join('\n\n') };
      now += newChunks(passagesForDoc, doc(i), next, { overflow: 'tail' });
      before += newChunks(passagesFromStart, doc(i), next, { overflow: 'tail' });
    }
    expect(before / 60).toBeGreaterThan(2);
    expect(now / 60).toBeLessThan(before / 60 / 1.5);
  });

  it('a line put on top of a long list, and text put near the top of a note', () => {
    const r = rng(3);
    const lines = Array.from({ length: 260 }, (_, i) => `- 2026-12-${10 + (i % 14)}: ${words(r, 60 + r() * 160)}`);
    const list = (extra: string[]): PassageSource => ({ title: 'a task', note: ['## Log', [...extra, ...lines].join('\n')].join('\n\n') });
    // Cut every 1,400 characters from its start, a list moves all of its 27 chunks with one line.
    expect(newChunks(passagesFromStart, list([]), list(['- 2026-12-24: one more']))).toBeGreaterThan(20);
    expect(newChunks(passagesForDoc, list([]), list(['- 2026-12-24: one more']))).toBeLessThanOrEqual(7);
    const paras = Array.from({ length: 80 }, () => words(r, 60 + r() * 500));
    let now = 0;
    for (let i = 0; i < 30; i++) {
      const next = [...paras.slice(0, 2 + i), words(r, 200), ...paras.slice(2 + i)];
      now += newChunks(passagesForDoc, { title: 't', note: paras.join('\n\n') }, { title: 't', note: next.join('\n\n') });
    }
    expect(now / 30).toBeLessThan(4);
  });

  it('a new summary moves no boundary of the note', () => {
    const r = rng(4);
    const note = Array.from({ length: 60 }, () => words(r, 80 + r() * 400)).join('\n\n');
    const was = { title: 'a task', summary: words(r, 600), note };
    const next = { ...was, summary: words(r, 760) };
    expect(newChunks(passagesForDoc, was, next)).toBe(1);
  });

  it('an anchor stays when its unit is edited further on', () => {
    const r = rng(5);
    const paras = Array.from({ length: 90 }, () => words(r, 120 + r() * 300));
    let worst = 0;
    for (let i = 0; i < 90; i++) {
      const next = [...paras];
      next[i] = `${next[i]!.slice(0, 100)}X${next[i]!.slice(101)}`;
      worst = Math.max(worst, newChunks(passagesForDoc, { title: 't', note: paras.join('\n\n') }, { title: 't', note: next.join('\n\n') }));
    }
    expect(worst).toBe(1);
  });

  it('one more chunk changes one choice of a note past the cap', () => {
    const r = rng(6);
    const paras = Array.from({ length: 200 }, () => words(r, 200 + r() * 700));
    const note = (n: number): PassageSource => ({ title: 't', note: paras.slice(0, n).join('\n\n') });
    let now = 0;
    let before = 0;
    for (let n = 150; n < 200; n++) {
      now += newChunks(passagesForDoc, note(n), note(n + 1));
      before += newChunks(passagesFromStart, note(n), note(n + 1));
    }
    expect(before / 50).toBeGreaterThan(3);
    expect(now / 50).toBeLessThan(1.6);
    // Both ends stay, whatever the middle's choice.
    const { passages, droppedChars } = passagesForDoc(note(200));
    expect(passages).toHaveLength(40);
    expect(droppedChars).toBeGreaterThan(0);
    expect(passages[1]!.startsWith('t\n\n')).toBe(true);
    expect(paras[199]!.endsWith(passages[39]!.slice(-50))).toBe(true);
  });
});

describe('what a chunk is', () => {
  const texts = (): string[] => {
    const r = rng(7);
    const cjk = (n: number): string => Array.from({ length: n }, () => String.fromCodePoint(r() < 0.02 ? 0x20000 + Math.floor(r() * 99) : 0x4e00 + Math.floor(r() * 3_000))).join('');
    return Array.from({ length: 400 }, () => Array.from({ length: Math.floor(r() * 60) }, () => {
      const kind = r();
      const t = kind < 0.05 ? words(r, 5_000).replaceAll(' ', '') : kind < 0.15 ? words(r, 3_000) : kind < 0.3 ? cjk(1 + Math.floor(r() * 900)) : words(r, r() ** 2 * 900);
      return (r() < 0.1 ? '## ' : '') + t + ['\n', '\n\n', '\n\n\n', ' \n\n', '\n \n'][Math.floor(r() * 5)];
    }).join(''));
  };

  it('holds every character of the text, inside both budgets', () => {
    for (const text of texts()) {
      const chunks = splitAtAnchors(text);
      expect(solid(chunks.join('')) === solid(text)).toBe(true);
      for (const c of chunks) {
        expect(c.length).toBeLessThanOrEqual(PASSAGE_MAX_CHARS);
        expect(estimateTokens(c)).toBeLessThanOrEqual(PASSAGE_TOKEN_BUDGET);
      }
    }
  });

  it('is about as long as before, and seldom small', () => {
    const lengths = (layout: Layout): number[] => {
      const out: string[] = [];
      const s = rng(9);
      for (let d = 0; d < 60; d++) out.push(...layout({ title: 'a session', summary: words(s, 500), note: Array.from({ length: 80 }, (_, i) => turnOf(s, i)).join('\n\n') }).passages.slice(1));
      return out.map((p) => p.length);
    };
    const mean = (l: number[]): number => l.reduce((a, b) => a + b, 0) / l.length;
    const now = lengths(passagesForDoc);
    const before = lengths(passagesFromStart);
    expect(mean(now)).toBeGreaterThan(0.9 * mean(before));
    expect(now.filter((n) => n < SMALL_CHUNK_CHARS).length / now.length).toBeLessThan(0.03);
  });

  it('a small last chunk of a stretch takes text from the one before it, and the last one of the text does not', () => {
    const [a, b, c] = [700, 680, 120].map((n) => words(rng(n), n).slice(0, n)) as [string, string, string];
    const next = `## Next\n${words(rng(11), 600)}`;
    // Packed greedily: a and b, then c alone.
    expect(splitAtAnchors([a, b, c, next].join('\n\n'))).toEqual([a, `${b}\n\n${c}`, next]);
    // At the end of the text c still grows: with the next turn it would be another chunk again.
    expect(splitAtAnchors([a, b, c].join('\n\n'))).toEqual([`${a}\n\n${b}`, c]);
  });

  it('fitsOnePassage says what passagesForDoc makes', () => {
    const r = rng(10);
    for (let i = 0; i < 300; i++) {
      const doc = { title: r() < 0.2 ? ' ' : words(r, 30), summary: r() < 0.3 ? '' : words(r, r() * 500), note: r() < 0.5 ? words(r, r() * 1_600) : '\u4e2d'.repeat(Math.floor(r() * 900)) };
      expect(fitsOnePassage(doc)).toBe(passagesForDoc(doc).passages.length <= 1);
    }
  });
});
