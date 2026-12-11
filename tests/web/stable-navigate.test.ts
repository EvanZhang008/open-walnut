/**
 * useStableNavigate and StableLink (web/src/hooks/useStableNavigate.ts): a part of the home page
 * that navigates draws nothing for a move of the URL, as the router's own useNavigate() did there
 * even under Home's held location (HeldRouteLocation.tsx): React 19 schedules every reader of the
 * location below a memo that bailed out, past the held provider (2026-12-11: the chat history and
 * each of its message rows drew on every switch to and from Home). Moves go where the router's did.
 *
 * Mounted with React under linkedom.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, memo } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';

const { MemoryRouter, useLocation, useNavigate, useNavigationType } = await import('../../web/node_modules/react-router-dom');
const { RouteShownContext } = await import('../../web/src/contexts/RouteShownContext');
const { HeldRouteLocation } = await import('../../web/src/contexts/HeldRouteLocation');
const { useStableNavigate } = await import('../../web/src/hooks/useStableNavigate');
const { StableLink } = await import('../../web/src/components/common/StableLink');

let doc: Document;
let win: Window;
let root: { render: (n: unknown) => void; unmount: () => void } | null = null;

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = dom.window;
  g.document = dom.document;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  doc = dom.document as unknown as Document;
  win = dom.window as unknown as Window;
});

afterEach(async () => {
  if (root) { await act(async () => { root!.unmount(); }); root = null; }
  doc.body.innerHTML = '';
});

type Kind = 'router' | 'stable';
interface Seen { draws: number; navigate: ((to: unknown, opts?: unknown) => void) | null }
interface Shown { path: string; state: unknown; type: string }

/** A part of a Home panel that can navigate: counts its draws. */
function Reader({ seen, kind }: { seen: Seen; kind: Kind }) {
  // The kind is fixed for the mount, so the hook order never changes.
  const navigate = kind === 'router' ? useNavigate() : useStableNavigate();
  seen.draws += 1;
  seen.navigate = navigate as Seen['navigate'];
  return createElement(StableLink, { to: '/settings#sessions', className: 'probe-link' }, 'All session settings');
}

// Home and its panels are memoised (StableMainPage, the panels): the reader sits below them.
const Panel = memo(function Panel({ seen, kind }: { seen: Seen; kind: Kind }) {
  return createElement(Reader, { seen, kind });
});

/** App's part: Home's on-show flag from the live location, as App.tsx decides it. */
function Shell({ seen, kind, shown, go }: { seen: Seen; kind: Kind; shown: Shown; go: { to: (p: string) => void } }) {
  const location = useLocation();
  const navigate = useNavigate();
  shown.path = location.pathname + location.search + location.hash;
  shown.state = location.state;
  shown.type = useNavigationType();
  go.to = (p) => navigate(p);
  return createElement(RouteShownContext.Provider, { value: location.pathname === '/' },
    createElement(HeldRouteLocation, null, createElement(Panel, { seen, kind })));
}

async function mount(kind: Kind) {
  const seen: Seen = { draws: 0, navigate: null };
  const shown: Shown = { path: '', state: null, type: '' };
  const go = { to: (_p: string) => {} };
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(Shell, { seen, kind, shown, go }))); });
  return { seen, shown, host, go: async (p: string) => { await act(async () => { go.to(p); }); } };
}

const trip = async (go: (p: string) => Promise<void>) => { await go('/org'); await go('/org?node=main'); await go('/'); };

describe('a part of Home that navigates', () => {
  it('with the router\'s useNavigate, below a memoised panel, draws on every move despite the held location', async () => {
    // The control: what the chat history and its rows did (React 19's context propagation).
    const { seen, go } = await mount('router');
    const before = seen.draws;
    await trip(go);
    expect(seen.draws - before, 'draws of a useNavigate() reader for three moves').toBeGreaterThan(0);
  });

  it('with useStableNavigate, draws nothing for a move to Org and back', async () => {
    const { seen, go } = await mount('stable');
    const before = { draws: seen.draws, navigate: seen.navigate };
    await trip(go);
    expect(seen.draws - before.draws, 'draws of a useStableNavigate() reader for three moves').toBe(0);
    expect(seen.navigate).toBe(before.navigate);
  });

  it('goes where the router\'s navigate goes: a path with its hash and query, a replace with state, a step back', async () => {
    const { seen, shown } = await mount('stable');
    await act(async () => { seen.navigate!('/settings#stt'); });
    expect(shown.path).toBe('/settings#stt');
    expect(shown.type).toBe('PUSH');
    await act(async () => { seen.navigate!('/sessions?id=abc', { replace: true, state: { from: 'chat' } }); });
    expect(shown.path).toBe('/sessions?id=abc');
    expect(shown.state).toEqual({ from: 'chat' });
    expect(shown.type).toBe('REPLACE');
    await act(async () => { seen.navigate!(-1); });
    expect(shown.path).toBe('/');
    expect(shown.type).toBe('POP');
  });

  it('StableLink moves in the app on a plain click and leaves a modified click to the browser', async () => {
    const { shown, host } = await mount('stable');
    const link = host.querySelector('a.probe-link') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/settings#sessions');
    // linkedom has no MouseEvent: a click Event with the fields React's mouse event reads.
    const click = (fields: Record<string, unknown>) => Object.assign(new (win as unknown as { Event: typeof Event }).Event('click', { bubbles: true, cancelable: true }), { button: 0, ...fields });
    const modified = click({ ctrlKey: true });
    await act(async () => { link.dispatchEvent(modified); });
    expect(modified.defaultPrevented, 'a ctrl-click is the browser\'s (a new tab)').toBe(false);
    expect(shown.path).toBe('/');
    const plain = click({});
    await act(async () => { link.dispatchEvent(plain); });
    expect(plain.defaultPrevented).toBe(true);
    expect(shown.path).toBe('/settings#sessions');
  });
});
