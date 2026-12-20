/**
 * A streamed letter is laid out once, when it is whole, never while it streams.
 *
 * A body over the inline threshold reaches the reader as an iframe `src` that streams the
 * document. A visible frame is laid out on each rendering update while its document is still
 * parsing, and a growing block is laid out again from its start each time: a 31MB letter with
 * its prose in one paragraph took the renderer past 7 GB and never finished in 120 s, and twice
 * cost a CI runner its connection (2026-12-19). With the frame out of layout until its `load`
 * event, the same letter parsed in under 4 s at 145 MB and was laid out once.
 *
 * The count this pins is the layouts of a streaming document: zero, because the frame waits
 * out of the viewport, where Chromium does not render a cross-origin frame. Never with no box:
 * a `display: none` (or `hidden`, or content-visibility) frame never loads a letter with a player
 * in WebKit, the Mac app's engine (8 GB, then a crash, 2026-12-20). The ways it comes back are
 * each caught here: the frame in view on its first render, the frame hidden with no box, a second
 * document shown by the load of the first (the component not keyed by its src), a reader
 * iframe that loads a document by `src` without StreamedLetterFrame, and a load that never hands
 * the frame its place (every letter stuck on "Opening the letter…").
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { act, createElement } from '../../web/node_modules/react/index.js';
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js';
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js';
import { StreamedLetterFrame, StreamedLetterFrameView } from '../../web/src/components/inbox/StreamedLetterFrame';
import { LETTER_IFRAME_SANDBOX } from '../../web/src/components/inbox/letter-html-frame';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = '/api/v1/human-inbox/ltr-1/body?frame=1&ref_token=abc';
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const html = (el: ReturnType<typeof createElement>) => parseHTML(`<div>${renderToStaticMarkup(el)}</div>`).document;
const styleOf = (frame: Element | null) => (frame?.getAttribute('style') ?? '').replace(/\s+/g, '');

describe('a streamed letter frame', () => {
  it('waits out of view at full size on its first render, and a loading state holds the place', () => {
    const doc = html(createElement(StreamedLetterFrame, { src: SRC, title: 'Digest' }));
    const frame = doc.querySelector('iframe.hib-html-frame');
    expect(frame?.getAttribute('src')).toBe(SRC);
    expect(frame?.getAttribute('sandbox')).toBe(LETTER_IFRAME_SANDBOX);
    const style = styleOf(frame);
    expect(style, 'fixed out of the viewport, inline so no stylesheet moves it back').toContain('position:fixed');
    expect(style).toContain('left:-100000px');
    // Rendered, never box-less: WebKit never loads a box-less frame whose letter has a player.
    expect(frame?.hasAttribute('hidden')).toBe(false);
    expect(style).not.toMatch(/display:none|visibility:hidden|content-visibility/);
    // Nothing in it takes focus while it is out of view.
    expect(frame?.hasAttribute('inert')).toBe(true);
    expect(doc.querySelector('.hib-html-frame-opening [role="status"]')?.textContent).toBe('Opening the letter…');
    // One frame element at a time: readers and specs find the document by this class.
    expect(doc.querySelectorAll('.hib-html-frame')).toHaveLength(1);
  });

  it('shows once loaded, with the loading state gone', () => {
    const doc = html(createElement(StreamedLetterFrameView, { src: SRC, title: 'Digest', loaded: true }));
    const frame = doc.querySelector('iframe.hib-html-frame');
    expect(styleOf(frame)).toBe('');
    expect(frame?.hasAttribute('inert')).toBe(false);
    expect(doc.querySelector('.hib-html-frame-opening')).toBeNull();
  });

  it('starts out of view for each document: the reader keys it by its src', () => {
    // A load is held per mount; without the key, a letter opened after one that loaded would show at once.
    expect(read('web/src/components/inbox/LetterBody.tsx')).toMatch(/<StreamedLetterFrame\s+key=\{deferredSrc\}\s+src=\{deferredSrc\}/);
  });

  it('is the only way the inbox loads a letter document by src', () => {
    const dir = 'web/src/components/inbox';
    const offenders: string[] = [];
    for (const name of readdirSync(path.join(ROOT, dir)).filter(n => /\.tsx?$/.test(n))) {
      if (name === 'StreamedLetterFrame.tsx') continue;
      // The whole element, up to its end: an attribute's `=>` must not cut the tag short.
      for (const tag of read(`${dir}/${name}`).match(/<iframe\b[\s\S]*?(?:\/>|<\/iframe>)/g) ?? []) {
        if (/\bsrc=/.test(tag)) offenders.push(`${name}: ${tag.replace(/\s+/g, ' ')}`);
      }
    }
    expect(offenders, 'a streamed document goes through StreamedLetterFrame').toEqual([]);
  });
});

describe('the load hands a streamed letter frame its place', () => {
  let root: Root | null = null;
  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = dom.window;
    g.document = dom.document;
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(async () => {
    if (root) { await act(async () => { root!.unmount(); }); root = null; }
    document.body.innerHTML = '';
  });

  it('a load event takes the frame into view and the loading state away, the same element', async () => {
    // Out of view, Playwright still counts the frame visible and reads into it: a reader stuck on
    // "Opening the letter…" passes every browser check but the one this mirrors (expectFrameInPlace).
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(createElement(StreamedLetterFrame, { src: SRC, title: 'Digest' })); });
    const frame = host.querySelector('iframe.hib-html-frame') as HTMLIFrameElement;
    expect(host.querySelector('.hib-html-frame-opening')).not.toBeNull();
    expect(frame.style.position).toBe('fixed');
    expect(frame.hasAttribute('inert')).toBe(true);

    await act(async () => { frame.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('load')); });

    expect(host.querySelector('.hib-html-frame-opening')).toBeNull();
    // The same element: a frame re-made would load its 30MB again.
    expect(host.querySelector('iframe.hib-html-frame')).toBe(frame);
    expect(frame.style.position).toBe('');
    expect(frame.style.left).toBe('');
    expect(styleOf(frame)).not.toMatch(/fixed|-100000px/);
    expect(frame.hasAttribute('inert')).toBe(false);
    expect(frame.hasAttribute('aria-hidden')).toBe(false);
  });
});
