/**
 * HeldRouteLocation (web/src/contexts/HeldRouteLocation.tsx): the hidden home page keeps the router
 * location it last showed, so a memoised reader right under it draws nothing for a move of the URL
 * elsewhere, nor for coming back to the same address; a new address on show reaches it. A reader
 * deeper below a memo is drawn by React 19 anyway (tests/web/stable-navigate.test.ts).
 *
 * Mounted with React under linkedom.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, memo, useContext } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';

const { MemoryRouter, useLocation, useNavigate } = await import('../../web/node_modules/react-router-dom');
const { RouteShownContext } = await import('../../web/src/contexts/RouteShownContext');
const { HeldRouteLocation } = await import('../../web/src/contexts/HeldRouteLocation');
const { RoutePathname, RoutePathnameContext, RoutePathnameNowContext } = await import('../../web/src/contexts/RoutePathname');

let doc: Document;
let root: { render: (n: unknown) => void; unmount: () => void } | null = null;

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = dom.window;
  g.document = dom.document;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  doc = dom.document as unknown as Document;
});

afterEach(async () => {
  if (root) { await act(async () => { root!.unmount(); }); root = null; }
  doc.body.innerHTML = '';
});

interface Seen { draws: number; path: string; navigate: unknown; state: unknown }

/** A reader under Home: counts its draws and what it last read. */
function Probe({ seen }: { seen: Seen }) {
  const location = useLocation();
  const navigate = useNavigate();
  seen.draws += 1;
  seen.path = location.pathname + location.search;
  seen.navigate = navigate;
  seen.state = location.state;
  return null;
}

// Home is memoised under App (StableMainPage): only a context its readers use can draw it.
const MemoProbe = memo(Probe);

/** App's part: decides Home's on-show flag from the live location, as App.tsx does. */
function Shell({ seen, go }: { seen: Seen; go: { to: (p: string, state?: unknown) => void } }) {
  const location = useLocation();
  const navigate = useNavigate();
  go.to = (p, state) => navigate(p, { state });
  return createElement(RouteShownContext.Provider, { value: location.pathname === '/' },
    createElement(HeldRouteLocation, null, createElement(MemoProbe, { seen })));
}

async function mount(at = '/'): Promise<{ seen: Seen; go: (p: string, state?: unknown) => Promise<void> }> {
  const seen: Seen = { draws: 0, path: '', navigate: null, state: null };
  const go = { to: (_p: string, _state?: unknown) => {} };
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(Shell, { seen, go }))); });
  return { seen, go: async (p, state) => { await act(async () => { go.to(p, state); }); } };
}

describe('HeldRouteLocation', () => {
  it('draws nothing under hidden Home for a move elsewhere, nor for coming back to the same address', async () => {
    const { seen, go } = await mount();
    const first = { draws: seen.draws, navigate: seen.navigate };
    expect(seen.path).toBe('/');
    await go('/org');
    await go('/org?node=main');
    await go('/org?node=lead:x');
    // Before: one draw a move, reading /org (BrowserRouter's location reaches every reader).
    expect(seen.draws).toBe(first.draws);
    expect(seen.path).toBe('/');
    await go('/');
    expect(seen.draws).toBe(first.draws);
    expect(seen.navigate).toBe(first.navigate);
  });

  it('hands a new address to Home when it shows', async () => {
    const { seen, go } = await mount();
    await go('/org');
    const before = seen.draws;
    await go('/?task=abc');
    expect(seen.draws).toBe(before + 1);
    expect(seen.path).toBe('/?task=abc');
    // On show every move reaches it, as before.
    await go('/?task=def');
    expect(seen.path).toBe('/?task=def');
  });

  it('while Home shows, a move to the same address with new state reaches it', async () => {
    const { seen, go } = await mount();
    const before = seen.draws;
    await go('/', { from: 'a' });
    expect(seen.draws).toBe(before + 1);
    expect(seen.state).toEqual({ from: 'a' });
    await go('/', { from: 'b' });
    expect(seen.state).toEqual({ from: 'b' });
  });

  it('a page loaded on /org hands Home its own address on the first visit, then holds it', async () => {
    const { seen, go } = await mount('/org');
    expect(seen.path).toBe('/org');
    await go('/org?node=main');
    const before = seen.draws;
    expect(seen.path).toBe('/org');
    await go('/');
    expect(seen.path).toBe('/');
    expect(seen.draws).toBe(before + 1);
    await go('/org');
    await go('/');
    expect(seen.draws).toBe(before + 1);
  });

  it('the pathname alone is held with it: a reader under hidden Home reads Home\'s page, a reader outside it the page on show', async () => {
    // As main.tsx and App.tsx stand: the router gives its pathname, Home holds its own under it.
    interface Read { page: string | null; now: string | null; draws: number }
    const under: Read = { page: null, now: null, draws: 0 };
    const outside: Read = { page: null, now: null, draws: 0 };
    function Reader({ into }: { into: Read }) {
      into.page = useContext(RoutePathnameContext);
      const now = useContext(RoutePathnameNowContext);
      into.now = now ? now.current : null;
      into.draws += 1;
      return null;
    }
    const go = { to: (_p: string) => {} };
    function Shell() {
      const location = useLocation();
      const navigate = useNavigate();
      go.to = (p) => navigate(p);
      return createElement('div', null,
        createElement(Reader, { into: outside }),
        createElement(RouteShownContext.Provider, { value: location.pathname === '/' }, createElement(HeldRouteLocation, null, createElement(Reader, { into: under }))));
    }
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(RoutePathname, null, createElement(Shell)))); });
    expect([under.page, outside.page]).toEqual(['/', '/']);
    await act(async () => { go.to('/org?node=main'); });
    expect(under.page, 'under hidden Home: the page Home holds').toBe('/');
    expect(outside.page, 'outside Home: the page on show').toBe('/org');
    await act(async () => { go.to('/memory'); });
    expect([under.page, outside.page]).toEqual(['/', '/memory']);
    // The pathname "as last committed" is the router's own everywhere, under Home too: Home holds
    // the page it shows, not this (a reader under Home asks first whether Home is on show).
    await act(async () => { go.to('/memory?x=1'); });
    expect([under.now, outside.now]).toEqual(['/memory', '/memory']);
    await act(async () => { go.to('/?task=abc'); });
    expect([under.page, outside.page]).toEqual(['/', '/']);
  });
});
