/**
 * `useSendAfterDictation` (web/src/hooks/useSendAfterDictation.ts): a mic's word that changes
 * nothing for a composer sets nothing in it, so it costs that composer no draw, then or later.
 *
 * Every mic on the page tells every composer when it mounts or changes
 * (`notifyDictationActivity`), and each composer has three sends that listen. Each used to set
 * "a mic of mine is busy" to the answer it held. React drops such a set at once, but keeps it in
 * the hook's queue: the composer's next draw runs its body once more for it alone, and a composer
 * that drew a moment ago runs its body right away. A chat opened in one column ran the body of
 * the composer just typed in, in another (2026-12-18).
 *
 * Real React mounts over linkedom, the same setup as tests/web/slash-commands-same-answer.test.ts.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, useRef, useSyncExternalStore } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { notifyDictationActivity, useSendAfterDictation, type DictationControl } from '../../web/src/hooks/useSendAfterDictation';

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

describe('useSendAfterDictation when a mic\'s word changes nothing', () => {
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
  });

  it('another mic\'s word draws a composer neither then nor with the next word from a store, and its own mic turning busy draws it once', async () => {
    const store = makeStore();
    let draws = 0;
    let busy = false;
    function Composer() {
      draws += 1;
      const mic = useRef<Partial<DictationControl> | null>({ busy: () => busy, finish: async () => 'delivered' as never });
      const gate = useSendAfterDictation([mic], () => {}, 'draft:seedlings');
      const n = useSyncExternalStore(store.subscribe, store.get);
      return createElement('span', null, `${gate.micBusy ? 'busy' : 'idle'} ${n}`);
    }

    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const root = createRoot(host as unknown as Element);
    unmount = () => root.unmount();
    await act(async () => { root.render(createElement(Composer)); });
    expect(host.textContent).toBe('idle 0');

    // A mic elsewhere on the page mounts, then another: this composer's own mic is as it was.
    const settled = draws;
    await act(async () => { notifyDictationActivity(); });
    await act(async () => { notifyDictationActivity(); });
    expect(draws - settled, 'draws of the composer for a mic\'s word that changes nothing for it').toBe(0);

    // One word from a store: one draw. A set left in the hook's queue made it two.
    await act(async () => { store.set(1); });
    expect(host.textContent).toBe('idle 1');
    expect(draws - settled, 'draws of the composer for one word from a store').toBe(1);

    // Its own mic starts recording, then stops: one draw each, and the send key follows.
    busy = true;
    await act(async () => { notifyDictationActivity(); });
    expect(host.textContent).toBe('busy 1');
    busy = false;
    await act(async () => { notifyDictationActivity(); });
    expect(host.textContent).toBe('idle 1');
    expect(draws - settled, 'draws of the composer for its own mic turning busy and idle').toBe(3);
  });
});
