/**
 * Plain-text URL tokenizing + Slack-style shortening.
 *
 * Contract under test (a URL in a session note must be clickable, and its label must
 * be short so that it does not take too much room):
 *   - A URL inside plain typed text is found as its own token so the renderer can
 *     make it a real anchor instead of dead text.
 *   - Trailing sentence punctuation stays with the PROSE, but a bracket that the
 *     URL itself opened stays in the URL (wiki links like /Foo_(bar)).
 *   - The on-screen label is bounded, and the shortening keeps the parts a human
 *     recognizes: the host and the LAST path segment. The href is never shortened.
 *   - Garbage / non-URL-ish input degrades instead of throwing — this runs inside
 *     a React render.
 */
import { describe, it, expect } from 'vitest';
import { tokenizeUrls, extractUrls, shortenUrl } from '../../web/src/utils/url-display';

// An invented long link: several path segments plus a long opaque query value.
const LONG_URL =
  'https://labels.example.com/inventory/VillageLibraries/shelf_label_list2?entries=Volume%3AVillageLibraries%2Fshelfone%3A0123456789abcdef0123456789abcdef01234567';

describe('tokenizeUrls', () => {
  it('splits a URL out of surrounding prose, in order', () => {
    const tokens = tokenizeUrls('2. Water the seed beds https://x.dev/a then confirm');
    expect(tokens).toEqual([
      { kind: 'text', text: '2. Water the seed beds ' },
      { kind: 'url', text: 'https://x.dev/a', href: 'https://x.dev/a' },
      { kind: 'text', text: ' then confirm' },
    ]);
  });

  it('returns a single text token when there is no URL', () => {
    expect(tokenizeUrls('remember: water before planting')).toEqual([
      { kind: 'text', text: 'remember: water before planting' },
    ]);
  });

  it('handles a URL at the very start and very end', () => {
    expect(tokenizeUrls('https://x.dev/a b')[0]!.kind).toBe('url');
    const end = tokenizeUrls('see https://x.dev/a');
    expect(end[end.length - 1]).toEqual({ kind: 'url', text: 'https://x.dev/a', href: 'https://x.dev/a' });
  });

  it('finds every URL when a note lists several', () => {
    const tokens = tokenizeUrls('a https://x.dev/1 b http://y.dev/2 c');
    expect(tokens.filter(t => t.kind === 'url').map(t => t.text)).toEqual(['https://x.dev/1', 'http://y.dev/2']);
  });

  it('keeps the URL intact across lines — a note\'s link often sits on line 2', () => {
    const tokens = tokenizeUrls('1. confirm\n2. deploy https://x.dev/a\n3. done');
    const url = tokens.find(t => t.kind === 'url')!;
    expect(url.text).toBe('https://x.dev/a');
    // The newline must stay in the text tokens (the preview slices by line).
    expect(tokens.map(t => t.text).join('')).toBe('1. confirm\n2. deploy https://x.dev/a\n3. done');
  });

  it('gives trailing sentence punctuation back to the prose', () => {
    for (const p of ['.', ',', ':', ';', '!', '?']) {
      const url = tokenizeUrls(`see https://x.dev/a${p} next`).find(t => t.kind === 'url')!;
      expect(url.href).toBe('https://x.dev/a');
    }
  });

  it('gives back an unmatched closing bracket but keeps a matched one', () => {
    expect(tokenizeUrls('(see https://x.dev/a)').find(t => t.kind === 'url')!.href).toBe('https://x.dev/a');
    // The URL opened this paren itself — it is part of the path.
    expect(tokenizeUrls('https://w.dev/wiki/Foo_(bar)').find(t => t.kind === 'url')!.href)
      .toBe('https://w.dev/wiki/Foo_(bar)');
  });

  it('does not treat a bare domain or a non-http scheme as a link', () => {
    expect(tokenizeUrls('x.dev/a').every(t => t.kind === 'text')).toBe(true);
    expect(tokenizeUrls('javascript:alert(1)').every(t => t.kind === 'text')).toBe(true);
    expect(tokenizeUrls('file:///etc/passwd').every(t => t.kind === 'text')).toBe(true);
  });

  it('round-trips: concatenating all token text rebuilds the input', () => {
    for (const input of ['a https://x.dev/1 b', LONG_URL, 'no links here', '(https://x.dev/a).', '']) {
      expect(tokenizeUrls(input).map(t => t.text).join('')).toBe(input);
    }
  });

  // CJK prose has no spaces around punctuation, so the URL run must be cut at
  // the first CJK punctuation mark (same contract as the markdown autolink —
  // trimUrlCjkTail is shared).
  it('cuts the URL at fullwidth punctuation inside CJK prose', () => {
    const url = tokenizeUrls('打开 https://x.dev/a,借书清单,labels 继续').find(t => t.kind === 'url')!;
    expect(url.href).toBe('https://x.dev/a');
  });

  it('cuts at a halfwidth comma followed by a CJK char', () => {
    const url = tokenizeUrls('看 https://x.dev/a,然后继续').find(t => t.kind === 'url')!;
    expect(url.href).toBe('https://x.dev/a');
  });

  it('keeps CJK letters in the path (wiki slugs)', () => {
    const url = tokenizeUrls('看 https://zh.wikipedia.org/wiki/机器学习 吧').find(t => t.kind === 'url')!;
    expect(url.href).toBe('https://zh.wikipedia.org/wiki/机器学习');
  });

  it('CJK round-trip: token texts still rebuild the input', () => {
    for (const input of ['打开 https://x.dev/a,借书清单 继续', '见 https://x.dev/b。下一句']) {
      expect(tokenizeUrls(input).map(t => t.text).join('')).toBe(input);
    }
  });
});

describe('extractUrls', () => {
  it('dedupes while preserving first-occurrence order', () => {
    expect(extractUrls('a https://x.dev/1 b https://y.dev/2 c https://x.dev/1'))
      .toEqual(['https://x.dev/1', 'https://y.dev/2']);
  });

  it('is empty for link-free text', () => {
    expect(extractUrls('just a note')).toEqual([]);
  });
});

describe('shortenUrl', () => {
  it('bounds the label for a long URL', () => {
    const label = shortenUrl(LONG_URL);
    expect(label.length).toBeLessThanOrEqual(56);
    expect(label.length).toBeLessThan(LONG_URL.length / 2);
  });

  it('keeps the host and the last path segment — the recognizable halves', () => {
    const label = shortenUrl(LONG_URL);
    expect(label).toContain('labels.example.com');
    expect(label).toContain('shelf_label_list2');
  });

  it('keeps the query PARAM NAME but drops its opaque value', () => {
    const label = shortenUrl(LONG_URL);
    expect(label).toContain('entries=');
    expect(label).not.toContain('0123456789abcdef0123456789abcdef01234567');
  });

  it('sacrifices the QUERY before the last path segment — the tail names the link', () => {
    // At a budget too tight for both, "…/shelf_label_list2" must win over
    // "?entries=…": one says WHAT the link is, the other is an opaque key.
    // Regression guard: the wrong order would produce
    // "labels.example.com/…?entries=…".
    const label = shortenUrl(LONG_URL, 42);
    expect(label).toContain('shelf_label_list2');
    expect(label).not.toContain('entries=');
  });

  it('clips a very long last segment rather than dropping it', () => {
    const label = shortenUrl('https://x.dev/a/b/' + 'seg'.repeat(30), 30);
    expect(label.startsWith('x.dev/…/')).toBe(true);
    expect(label).toContain('…');
    expect(label.length).toBeLessThanOrEqual(30);
  });

  it('leaves an already-short URL alone apart from the scheme and www.', () => {
    expect(shortenUrl('https://x.dev/a')).toBe('x.dev/a');
    expect(shortenUrl('https://www.x.dev/a')).toBe('x.dev/a');
    expect(shortenUrl('https://x.dev/a?b=c')).toBe('x.dev/a?b=c');
  });

  it('drops a trailing slash so the bare host reads cleanly', () => {
    expect(shortenUrl('https://x.dev/')).toBe('x.dev');
  });

  it('never exceeds the caller\'s budget, at any budget, for any shape', () => {
    const urls = [
      LONG_URL,
      'https://x.dev',
      'https://x.dev/' + 'a'.repeat(300),
      'https://' + 'sub.'.repeat(20) + 'x.dev/a/b/c',
      'https://x.dev/a/b/c/d/e/f/g?q=1&r=2#frag',
      'https://x.dev/a#' + 'h'.repeat(100),
    ];
    for (const url of urls) {
      for (const max of [8, 16, 24, 34, 40, 56, 120]) {
        expect(shortenUrl(url, max).length, `${url} @${max}`).toBeLessThanOrEqual(max);
      }
    }
  });

  it('degrades instead of throwing on non-parseable input (runs during render)', () => {
    for (const bad of ['', 'http://', 'not a url', 'https://[oops']) {
      expect(() => shortenUrl(bad)).not.toThrow();
      expect(shortenUrl(bad, 20).length).toBeLessThanOrEqual(20);
    }
  });

  it('signals an elided hash even when the path already fits', () => {
    expect(shortenUrl('https://x.dev/a/b#' + 'h'.repeat(80), 30)).toContain('#…');
  });
});
