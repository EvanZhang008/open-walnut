/**
 * `useSlashCommands` (web/src/hooks/useSlashCommands.ts): an answer that changes nothing sets
 * nothing, so it costs its caller no draw, then or later.
 *
 * The hook asks again for a list that is not the session's own CLI's yet (3 s after the composer
 * mounts, then at longer waits) and whenever the palette opens. It used to hand React the same
 * list through a state set. React drops such a set at once, but keeps it in the hook's queue with
 * the lane it was made in; the caller's next draw in another lane (a store's word is drawn at
 * once) passes over it and draws once more for it alone. The caller is the chat panel's body: a
 * panel that took full screen ran it twice, the second time for nothing (2026-12-18).
 *
 * Real React mounts over linkedom, the same setup as tests/web/use-slash-commands-failure.test.ts.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, useSyncExternalStore } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useSlashCommands } from '../../web/src/hooks/useSlashCommands';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A store of one number: a word from it is drawn at once, as React draws every external store. */
function makeStore() {
  let value = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: number) => { value = next; for (const l of [...listeners]) l(); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}

describe('useSlashCommands when an answer changes nothing', () => {
  let doc: Document;
  let unmount: (() => void) | undefined;

  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = dom.window;
    g.document = dom.document;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    doc = dom.document as unknown as Document;
  });

  afterEach(async () => {
    await act(async () => { unmount?.(); });
    unmount = undefined;
    vi.unstubAllGlobals();
  });

  it('the same list again draws its caller neither then nor with the next word from a store', async () => {
    // A list that is Walnut's own scan, not the CLI's: the hook keeps asking for the CLI's.
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ items: [{ name: 'plan', description: 'Plan the beds' }], source: 'discovery' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const store = makeStore();
    let draws = 0;
    let openPalette: () => void = () => {};
    function Caller() {
      draws += 1;
      const { items, loading, onPaletteOpen } = useSlashCommands(undefined, undefined, 'sess-seedlings');
      openPalette = onPaletteOpen;
      const n = useSyncExternalStore(store.subscribe, store.get);
      return createElement('span', null, loading ? 'loading' : `${items.length} commands, ${n}`);
    }

    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const root = createRoot(host as unknown as Element);
    unmount = () => root.unmount();
    await act(async () => { root.render(createElement(Caller)); });
    for (let i = 0; i < 20 && host.textContent === 'loading'; i++) await act(async () => { await tick(); });
    expect(host.textContent).toBe('1 commands, 0');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The palette opens: the hook asks again and is answered the same list.
    const settled = draws;
    await act(async () => { openPalette(); });
    // The answer has landed once the request the hook made is no longer in flight for another open.
    for (let i = 0; i < 20; i++) await act(async () => { await tick(); });
    expect(fetchMock, 'the hook asked again').toHaveBeenCalledTimes(2);
    expect(draws - settled, 'draws of the caller for an answer that changes nothing').toBe(0);

    // One word from a store: one draw. A set left in the hook's queue made it two.
    await act(async () => { store.set(1); });
    expect(host.textContent).toBe('1 commands, 1');
    expect(draws - settled, 'draws of the caller for one word from a store').toBe(1);
  });
});
