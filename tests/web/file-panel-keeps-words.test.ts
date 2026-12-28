/**
 * What is typed in the file panel is somewhere after every way a save can be refused (2026-12-27):
 * another writer first many times in a row, a Refresh meanwhile, a server away in the middle, an
 * answer lost. The real FileContentView over a made-up file; only the editor widget is a stand-in.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { computeContentHashClient as h } from '../../web/src/utils/content-hash';

const s = vi.hoisted(() => ({
  text: '', saves: 0, reads: 0, before: null as null | (() => void), readFails: null as null | (() => unknown),
  loseAnswer: false, log: [] as string[], ed: null as any, wys: null as any, readMs: 0,
}));
const nul = (...names: string[]) => Object.fromEntries(names.map((n) => [n, () => null]));
vi.mock('@/api/files', async (orig) => {
  const real = await orig<any>();
  const payload = () => ({ content: s.text, size: s.text.length, truncated: false, binary: false, extension: 'txt', contentHash: h(s.text) });
  return {
    ...real,
    fetchFileContent: async () => { if (s.readMs) await new Promise((r) => setTimeout(r, s.readMs)); s.reads++; s.log.push('read'); await s.readFails?.(); return payload(); },
    fetchFileContentConditional: async (_p: string, _h: string, o: any) => { await s.readFails?.(); return o?.ifNoneMatch === h(s.text) ? { notModified: true } : { notModified: false, payload: payload() }; },
    saveFileContent: async (_p: string, text: string, o: any) => {
      s.saves++; s.before?.();
      if (o.expectedHash !== h(s.text)) { s.log.push('409'); throw new real.FileSaveConflictError(h(s.text), 'stale-lock'); }
      s.log.push(`saved ${JSON.stringify(text)}`); s.text = text;
      if (s.loseAnswer) { s.loseAnswer = false; throw new real.FileSaveHttpError('gateway', 504); }
      return { size: text.length, contentHash: h(text) };
    },
  };
});
vi.mock('@/cache/filecontent-idb', async (orig) => ({ ...(await orig<any>()), getCachedFileContent: async () => null, setCachedFileContent: async () => {} }));
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }));
vi.mock('@/utils/log', () => { const w = (_a: string, m: string) => { s.log.push(m); }; return { log: { info: w, warn: w, error: w, debug: w } }; });
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('@/hooks/useRevealFile', () => ({ useRevealFile: () => () => {} }));
vi.mock('@/hooks/useStableNavigate', () => ({ useStableNavigate: () => () => {} }));
vi.mock('@/hooks/useEmbeddedImageFreshness', () => ({ useEmbeddedImageFreshness: () => ({ checkNow: async () => {} }) }));
vi.mock('@/components/common/DocCommentsLayer', () => nul('DocCommentsLayer'));
vi.mock('@/components/common/FileHistoryPanel', () => nul('FileHistoryPanel'));
vi.mock('@/components/common/PdfPreview', () => nul('PdfPreview'));
vi.mock('@/components/notes/NotesEditor', async () => {
  const { useEffect, useState } = await import('../../web/node_modules/react/index.js');
  // As the real one: it says it is ready once mounted, and `content` goes in by an effect, not after an edit of its own.
  return { NotesEditor: (p: any) => {
    const [ed] = useState(() => { const e: any = { md: p.content, own: false, isDestroyed: false, storage: { markdown: { getMarkdown: () => e.md } } }; return e; });
    ed.type = (t: string) => { ed.md = t; ed.own = true; p.onDirty(ed); };
    useEffect(() => { p.onEditorReady?.(ed); }, []);
    useEffect(() => { if (ed.own) ed.own = false; else ed.md = p.content; }, [p.content]);
    s.wys = ed; return null;
  } };
});
vi.mock('@/components/notes/editor-merge', () => ({ replaceDocument: (e: any, body: string) => { e.md = body; } }));
vi.mock('@/components/notes/editor-keep-source', () => ({ markdownKeepingSource: (e: any) => e.md, untouchedMarkdown: () => null }));
vi.mock('@/components/notes/notes-content-preprocess', () => ({ normalizeForEditor: (t: string) => t }));
vi.mock('@/components/common/CollapsibleUrlEditor', () => nul('CollapsibleUrlEditor'));
vi.mock('@/components/common/MicButton', () => nul('MicButton'));
vi.mock('@/components/common/FileThreadLayer', async (orig) => ({ ...(await orig<any>()), FileThreadLayer: () => null }));
vi.mock('@/components/common/use-file-reading-place', () => ({ useFileReadingPlace: () => ({ noteSwitch: () => {} }) }));
vi.mock('@/utils/reading-place', () => ({ keepReadingPlace: () => () => {} }));
// The real editor's contract (FileSourceEditor): seed once a mount, tell of every change in the same tick.
vi.mock('@/components/common/FileSourceEditor', async () => {
  const { forwardRef, useImperativeHandle, useRef } = await import('../../web/node_modules/react/index.js');
  return { FileSourceEditor: (forwardRef as any)((p: any, ref: any) => {
    const d = useRef<any>(null);
    d.current ??= { text: p.initialValue, seed: p.initialValue, base: p.baseValue ?? p.initialValue, dirty: false };
    const pr = useRef(p); pr.current = p;
    const put = (t: string) => {
      const m = d.current; if (m.text === t) return; m.text = t; pr.current.onDocChange?.();
      const dirty = t !== m.seed; if (dirty !== m.dirty) { m.dirty = dirty; pr.current.onDirtyChange(dirty); }
    };
    useImperativeHandle(ref, () => ({
      getValue: () => d.current.text, getBase: () => d.current.base, focus() {}, setBase: (t: string) => { d.current.base = t; },
      markClean: (t: string) => { const m = d.current; m.seed = m.text; m.base = t; if (m.dirty) { m.dirty = false; pr.current.onDirtyChange(false); } },
      setValue: (t: string, b?: string) => { d.current.base = b ?? t; put(t); },
    }), []);
    s.ed = { type: put, text: () => d.current.text };
    return null;
  }) };
});

let FileContentView: any, drafts: any, live: any;
const store = new Map<string, any>();
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeAll(async () => {
  const { document, window } = parseHTML('<!doctype html><html><body></body></html>');
  const ls = { getItem: () => null, setItem: () => {}, removeItem: () => {}, length: 0, key: () => null };
  (window as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  Object.assign(globalThis, { localStorage: ls, sessionStorage: ls, document, window, IS_REACT_ACT_ENVIRONMENT: true, matchMedia: (window as any).matchMedia,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    requestAnimationFrame: (f: any) => setTimeout(f, 16), cancelAnimationFrame: clearTimeout, Node: (window as any).Node, Element: (window as any).Element, HTMLElement: (window as any).HTMLElement });
  ({ FileContentView } = await import('../../web/src/components/common/FileContentView'));
  drafts = await import('../../web/src/utils/file-drafts');
  live = await import('../../web/src/hooks/useLiveEdit');
}, 120_000);
beforeEach(() => {
  vi.useFakeTimers();
  store.clear(); live.clearLiveSuspensions();
  Object.assign(s, { text: 'one\n\ntwo\n\nthree\n', saves: 0, reads: 0, before: null, readFails: null, loseAnswer: false, log: [], ed: null, readMs: 0 });
  drafts.setFileDraftAdapter({
    get: async (k: string) => store.get(k) ?? null, put: async (k: string, r: any) => { store.set(k, r); }, delete: async (k: string) => { store.delete(k); },
    keysWithPrefix: async () => [...store.keys()], agesOldestFirst: async () => [],
  });
});
afterEach(() => { vi.useRealTimers(); });

async function open() {
  const el = document.createElement('div'); document.body.appendChild(el);
  const root = createRoot(el);
  const show = async (reloadToken = 0) => { await act(async () => { root.render(createElement(FileContentView, { path: '/w/a.txt', reloadToken })); }); await wait(0); };
  await show(); await wait(50);
  return { el, show, close: () => act(async () => { root.unmount(); }) };
}
const other = () => { let n = 0; return () => { s.text = s.text.replace(/^one.*$/m, `one ${++n}`); }; };
const type = (t: string) => act(async () => { s.ed.type(t); });
/** Everywhere the words can be: the disk, the editor, the drafts. */
const kept = () => `${s.text}\n${s.ed?.text() ?? ''}\n${[...store.values()].map((d) => d.text).join('\n')}`;

const MINE = 'one\n\ntwo\n\nthree MINE\n';
const until = async (saves: number) => { for (let i = 0; i < 300 && s.saves < saves; i++) await wait(20); };

describe('words typed in the file panel are kept', () => {
  it('another writer first at nine saves in a row: both texts land', async () => {
    const f = await open(); const o = other(); let n = 0; s.before = () => { if (++n <= 9) o(); };
    await type(MINE);
    await wait(30_000);
    expect(s.text).toBe('one 9\n\ntwo\n\nthree MINE\n');
    expect(s.ed.text()).toBe(s.text);
    expect(live.liveSuspensionReason(undefined, '/w/a.txt')).toBeNull();
    await f.close();
  });

  it.each([['the first merge reads', 1, 300], ['the retries pause', 6, 0]])('Refresh while %s', async (_when, saves, readMs) => {
    const f = await open(); s.before = other(); s.readMs = readMs;
    await type(MINE);
    await until(saves);
    await wait(20); s.before = null;
    await f.show(1);
    await wait(10_000);
    expect(kept()).toContain('MINE');
    await f.close();
  });

  it.each([
    ['the connection fails', () => { throw new TypeError('Failed to fetch'); }],
    ['the host does not answer', async () => { const { FileReadError } = await import('../../web/src/api/files'); throw new FileReadError('away', 503, 'host_reconnecting'); }],
  ])('a merge whose read gets no answer goes on once there is one: %s', async (_how, fail) => {
    const f = await open(); const o = other(); let n = 0; s.before = () => { if (++n === 1) o(); };
    let fails = 2; s.readFails = () => (fails-- > 0 ? fail() : undefined);
    await type(MINE);
    await wait(20_000);
    expect(live.liveSuspensionReason(undefined, '/w/a.txt')).toBeNull();
    expect(s.text).toBe('one 1\n\ntwo\n\nthree MINE\n');
    await f.close();
  });

  it('a save that landed with its answer lost is no other writer', async () => {
    const f = await open(); s.loseAnswer = true;
    await type('one\n\ntwo\n\nthree MI\n'); await wait(700);
    await type(MINE); await wait(10_000);
    expect(live.liveSuspensionReason(undefined, '/w/a.txt')).toBeNull();
    expect(s.text).toBe(MINE);
    await f.close();
  });

  it('the same line changed by another writer still asks, with both texts there', async () => {
    const f = await open(); let n = 0; s.before = () => { if (++n === 1) s.text = 'one\n\ntwo\n\nTHEIRS\n'; };
    await type(MINE); await wait(10_000);
    expect(live.liveSuspensionReason(undefined, '/w/a.txt')).toBe('conflict');
    expect([s.text, s.ed.text()]).toEqual(['one\n\ntwo\n\nTHEIRS\n', MINE]);
    await f.close();
  });

  it('Preview not typed in yet: another writer\'s text is in the editor at once, so a key right after goes on from it', async () => {
    const { FileMarkdownEditor } = await import('../../web/src/components/common/FileMarkdownEditor');
    const ref: any = { current: null }; const sent: any[] = [];
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(createElement(FileMarkdownEditor as any, { ref, path: '/w/a.md', initialValue: 'one\n\ntwo', onDirtyChange() {}, onSave() {},
      onDocChange: () => sent.push({ text: ref.current.getValue(), base: ref.current.getBase() }) })); });
    await act(async () => { ref.current.setValue('ONE\n\ntwo', 'ONE\n\ntwo'); s.wys.type(`${s.wys.md}!`); });
    await act(async () => {});
    expect(sent.at(-1)).toEqual({ text: 'ONE\n\ntwo!', base: 'ONE\n\ntwo' });
    expect(s.wys.md).toBe('ONE\n\ntwo!');
    await act(async () => { root.unmount(); });
  });
});
