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
 * So the hook compares an answer with the last list it asked React to hold, kept in a ref that
 * only the setter writes. Written during a draw as well ("what the hook holds now"), the ref went
 * back to the list before whenever a draw passed over a set that was still waiting, and the next
 * answer was compared with that older list: one equal to it was dropped, and the list that showed
 * was the one before the last answer (2026-12-18, review). React draws a waiting set together with
 * anything urgent, so the one draw that passes over it is a transition already under way (a page
 * move): React finishes that first, with the state as it was. The second test makes that happen
 * with React scheduling for itself, as it does in a browser.
 *
 * Real React mounts over linkedom, the same setup as tests/web/use-slash-commands-failure.test.ts.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, useSyncExternalStore } from '../../web/node_modules/react/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { startTransition, useLayoutEffect, useState } from '../../web/node_modules/react/index.js';

/** The session's list answered by hand (the second test): each ask waits here for its answer. */
const byHand = vi.hoisted(() => ({ on: false, answers: [] as Array<(names: string[]) => void> }));
vi.mock('../../web/src/api/slash-commands', async (original) => {
  const real = await original<typeof import('../../web/src/api/slash-commands')>();
  return {
    ...real,
    fetchSessionSlashCommands: (...args: Parameters<typeof real.fetchSessionSlashCommands>) => (byHand.on
      // Answered in the same turn it is given: nothing of the network stands between the answer and the hook.
      ? new Promise((done) => { byHand.answers.push((names) => done({ items: names.map((name) => ({ name, description: `About ${name}` })), source: 'discovery', degraded: false, stillLoading: false })); })
      : real.fetchSessionSlashCommands(...args)),
  };
});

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
    (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    byHand.on = false;
    byHand.answers.length = 0;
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

  it('the last answer is the list that shows, when a draw under way passed over the answer before it', async () => {
    // React schedules for itself here, as in a browser: a transition is drawn in slices, and an
    // answer can land between two of them.
    (globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
    byHand.on = true;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const until = async (what: string, done: () => boolean) => {
      for (let i = 0; i < 200 && !done(); i++) await wait(5);
      expect(done(), what).toBe(true);
    };
    let openPalette: () => void = () => {};
    let move: () => void = () => {};
    /** What the page's parts do as the transition draws them: nothing, until the test says. */
    const during = { slow: () => {}, after: () => {} };
    // Drawn before the composer: slow enough that React ends its slice here and lets the page's
    // other work run (an answer from the network) before it goes on to the composer.
    function Slow() {
      during.slow();
      return null;
    }
    /** What the composer showed, one entry per time React put it on the page. */
    const shown: string[] = [];
    function Composer() {
      const { items, loading, onPaletteOpen } = useSlashCommands(undefined, undefined, 'sess-saplings');
      openPalette = onPaletteOpen;
      const text = loading ? 'loading' : items.map((i) => i.name).join('+');
      useLayoutEffect(() => { shown.push(text); });
      return createElement('span', null, text);
    }
    // Drawn after the composer, in the same transition.
    function After() {
      during.after();
      return null;
    }
    function Page() {
      const [page, setPage] = useState(0);
      move = () => startTransition(() => setPage((n) => n + 1));
      return createElement('div', { 'data-page': page }, createElement(Slow), createElement(Composer), createElement(After));
    }

    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const root = createRoot(host as unknown as Element);
    unmount = () => root.unmount();
    root.render(createElement(Page));
    await until('the hook asked for its list', () => byHand.answers.length === 1);
    byHand.answers[0]!(['plan']);
    await until('the first list shows', () => host.textContent === 'plan');

    // The palette opens: the hook asks again. The answer is held until the page is moving.
    openPalette();
    await until('the hook asked again', () => byHand.answers.length === 2);
    during.slow = () => {
      during.slow = () => {};
      // A longer list answers while the transition is under way: its set waits for the next draw,
      // and the transition goes on to the composer with the list as it was.
      byHand.answers[1]!(['plan', 'weed']);
      // Longer than any slice React gives a transition (5 ms, or 25 ms where it works in longer turns).
      const end = performance.now() + 40;
      while (performance.now() < end) { /* the slice's time runs out here */ }
    };
    during.after = () => {
      during.after = () => {};
      // The composer has been drawn by the transition. The palette opens once more and is
      // answered the first list again: the last answer, landing before the longer list is drawn.
      openPalette();
      byHand.answers[2]?.(['plan']);
    };
    const before = shown.length;
    move();
    // The move puts the composer on the page with the list as it was. Both answers have set their
    // lists by then (each lands in the turn it is given, before React's next), so the draw after
    // it is the one that shows what the hook holds.
    await until('the page moved, and the composer was drawn once more for what the answers set', () => host.querySelector('[data-page="1"]') !== null && shown.length >= before + 2);
    expect(byHand.answers.length, 'asks made of the server').toBe(3);
    expect(shown.slice(before), 'what the composer showed: with the move, then for the answers').toEqual(['plan', 'plan']);
    expect(host.textContent, 'the list of the last answer').toBe('plan');
  });

  it('the refs an answer is compared with are written where the state is set, and nowhere else', () => {
    const text = fs.readFileSync(path.resolve('web/src/hooks/useSlashCommands.ts'), 'utf-8');
    const writes = (ref: string) => text.split('\n').filter((line) => new RegExp(`\\b${ref}\\.current = `).test(line)).map((line) => line.trim());
    expect(writes('itemsRef')).toEqual(['if (nextItems !== itemsRef.current) { itemsRef.current = nextItems; setItems(nextItems); }']);
    expect(writes('statusRef')).toEqual(['if (nextStatus !== statusRef.current) { statusRef.current = nextStatus; setStatus(nextStatus); }']);
  });
});
