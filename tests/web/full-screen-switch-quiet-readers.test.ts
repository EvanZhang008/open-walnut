/**
 * A full screen switch draws again only the readers whose drawn value changed.
 *
 * 2026-12-18: tests/e2e/browser/click-latency-heavy.spec.ts went red on main (a chat going full
 * screen and back on the heavy Home, three times the budget). The side bar store
 * (web/src/components/layout/full-screen-side-bars.ts) handed every reader one snapshot object
 * and replaced it on each switch, so the rail (Sidebar) and both side bar columns drew again on
 * every enter and exit though nothing they show had changed. That store notice is a sync update
 * made in a microtask of the click's task, and React draws every pending default update in the
 * same pass as a sync one: the review column (4,215 elements on that page), which follows full
 * screen from a MutationObserver and was drawn in a later task, was mounted before the click's
 * first layout instead. Measured on clouddev in Chromium: 8,439 elements added in the click's
 * task against 4 on the commit before.
 *
 * The class: a listener on the full screen area (fullscreenArea.subscribe) runs in the click's
 * task of every switch, and each React reader it wakes draws there. So every module that listens
 * is listed here, and each hook it exports is drawn with real React across enters and exits with
 * no side bar open and none brought out: it must not draw again. A new listener, or a new hook
 * on a listed module, is a new member and is held by the same loop.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { act, createElement, useSyncExternalStore } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { fullscreenArea } from '../../web/src/components/layout/fullscreen-area';

const ROOT = path.resolve(__dirname, '../../web/src');
type Hook = (...args: unknown[]) => unknown;
type Hooks = Record<string, Hook>;

/**
 * Every module that listens to the full screen area, and how to load it. The hooks each exports
 * are found by name (use*), so a new one needs no entry to be held.
 */
const LISTENERS: Record<string, () => Promise<Record<string, unknown>>> = {
  'components/layout/full-screen-side-bars.ts': () => import('../../web/src/components/layout/full-screen-side-bars'),
};

/** How the app calls a hook while no side bar is open. A hook not named here takes no argument. */
const QUIET_ARGS: Record<string, unknown[]> = {
  useSheetCoversSideBars: [false],
};

const hooksOf = (module: Record<string, unknown>): Hooks =>
  Object.fromEntries(Object.entries(module).filter(([name, value]) => /^use[A-Z]/.test(name) && typeof value === 'function')) as Hooks;

interface Drawn { draws: number[]; values: unknown[] }

/**
 * Draws `hook` in a component of its own, then runs `steps` one at a time. Returns how many
 * times the component drew again in each step, and the value the hook returned after each.
 */
async function drawAcross(hook: Hook, args: unknown[], steps: Array<() => void>): Promise<Drawn> {
  let count = 0;
  let value: unknown;
  function Probe(): null { value = hook(...args); count += 1; return null; }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(Probe)); });
  const out: Drawn = { draws: [], values: [] };
  for (const step of steps) {
    const before = count;
    // The store reads the area a microtask after it changed: wait for that inside the act.
    await act(async () => { step(); await Promise.resolve(); await Promise.resolve(); });
    out.draws.push(count - before);
    out.values.push(value);
  }
  await act(async () => { root.unmount(); });
  host.remove();
  return out;
}

const releases: Array<() => void> = [];
const enter = (): void => { releases.push(fullscreenArea.retain()); };
const exit = (): void => { releases.pop()!(); };

/** The hooks that drew again on an enter or an exit that changed nothing they show. */
async function loudReaders(hooks: Hooks, quietArgs: Record<string, unknown[]>): Promise<string[]> {
  const loud: string[] = [];
  for (const [name, hook] of Object.entries(hooks)) {
    const args = quietArgs[name] ?? [];
    const { draws } = await drawAcross(hook, args, [enter, exit, enter, exit]);
    if (draws.some((n) => n > 0)) {
      loud.push(`${name}(${args.map((a) => JSON.stringify(a)).join(', ')}) drew again on enter, exit, enter, exit: ${draws.join(', ')}`);
    }
  }
  return loud;
}

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') out.push(...sources(full)); }
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`])\/\/[^\n]*/g, '$1');

/** The files that listen to the full screen area: `fullscreenArea.subscribe`, called or passed on. */
function listenersIn(files: Array<{ file: string; text: string }>): string[] {
  return files
    .filter(({ text }) => /\bfullscreenArea\s*\??\.\s*subscribe\b|\{[^}]*\bsubscribe\b[^}]*\}\s*=\s*fullscreenArea\b/.test(code(text)))
    .map(({ file }) => file)
    .sort();
}

/** The calls that ask whether a sheet covers the side bars with a constant: they would follow every switch. */
function constantCoverCalls(files: Array<{ file: string; text: string }>): string[] {
  return files.flatMap(({ file, text }) =>
    [...code(text).matchAll(/\buseSheetCoversSideBars\(\s*(true|!0|1)\s*\)/g)].map((m) => `${file}: ${m[0]}`));
}

const files = sources(ROOT).map((f) => ({ file: path.relative(ROOT, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }));

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = dom.window;
  g.document = dom.document;
  g.Node = dom.window.Node;
  g.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => { while (releases.length) releases.pop()!(); await Promise.resolve(); });

describe('readers of the full screen area', () => {
  it('do not draw again on a full screen switch that changes nothing they show', async () => {
    const loud: string[] = [];
    let held = 0;
    for (const [file, load] of Object.entries(LISTENERS)) {
      const hooks = hooksOf(await load());
      held += Object.keys(hooks).length;
      for (const line of await loudReaders(hooks, QUIET_ARGS)) loud.push(`${file}: ${line}`);
    }
    expect(held).toBeGreaterThan(0);
    // Each line is a hook that draws its component in the click's task of every full screen
    // switch. Give it the value its caller draws (one that stays the same while nothing shows
    // beside the sheet), never the store's whole snapshot.
    expect(loud).toEqual([]);
  });

  it('are all listed: no other file listens to the full screen area', () => {
    // A new listener runs in the click's task of every switch. If it wakes React readers, list
    // its module in LISTENERS so the test above draws its hooks.
    expect(listenersIn(files)).toEqual(Object.keys(LISTENERS).sort());
  });

  it('ask whether a sheet covers the side bars with what they have open, never a constant', () => {
    expect(constantCoverCalls(files)).toEqual([]);
  });
});

describe('the side bar store still tells its readers what they draw', () => {
  it('tells a reader with a side bar open that a sheet covers it, and that it left', async () => {
    const store = hooksOf(await LISTENERS['components/layout/full-screen-side-bars.ts']());
    const open = await drawAcross(store.useSheetCoversSideBars, [true], [enter, exit, enter, exit]);
    expect(open.values).toEqual([true, false, true, false]);
    expect(open.draws).toEqual([1, 1, 1, 1]);
    const shut = await drawAcross(store.useSheetCoversSideBars, [false], [enter, exit]);
    expect(shut.values).toEqual([false, false]);
  });

  it('tells the readers of the panes beside the sheet when one is brought out, put back, or the sheet leaves', async () => {
    const module = await LISTENERS['components/layout/full-screen-side-bars.ts']();
    const { showBeside, hideBeside } = module as { showBeside: (pane: string) => void; hideBeside: (pane: string) => void };
    const { draws, values } = await drawAcross(hooksOf(module).useBesidePanes, [], [
      enter,
      () => showBeside('scratchpad'),
      () => showBeside('agenda'),
      () => hideBeside('scratchpad'),
      exit,
      enter,
    ]);
    expect(values.map((panes) => [...(panes as Set<string>)].sort())).toEqual([[], ['scratchpad'], ['agenda', 'scratchpad'], ['agenda'], [], []]);
    expect(draws).toEqual([0, 1, 1, 1, 1, 0]);
  });
});

describe('the guard catches a new member', () => {
  it('reports a hook that hands its reader a snapshot replaced on every switch', async () => {
    // The shape that turned the gate red: one object for every reader, new on each enter and exit.
    let whole = { inUse: false };
    const wholeListeners = new Set<() => void>();
    const stop = fullscreenArea.subscribe(() => queueMicrotask(() => {
      whole = { inUse: fullscreenArea.onScreen() };
      for (const listener of [...wholeListeners]) listener();
    }));
    const subscribe = (listener: () => void) => { wholeListeners.add(listener); return () => { wholeListeners.delete(listener); }; };
    const useWholeSnapshot = () => useSyncExternalStore(subscribe, () => whole, () => whole);
    // The same store read for one value that stays the same is quiet.
    const useNothingBeside = () => useSyncExternalStore(subscribe, () => 0, () => 0);
    try {
      expect(await loudReaders({ useWholeSnapshot, useNothingBeside }, {})).toEqual([
        'useWholeSnapshot() drew again on enter, exit, enter, exit: 1, 1, 1, 1',
      ]);
    } finally {
      stop();
    }
  });

  it('reports a hook that follows every switch though no side bar is open', async () => {
    const store = hooksOf(await LISTENERS['components/layout/full-screen-side-bars.ts']());
    // What a caller passing a constant would get: the same hook, asked as if a side bar were open.
    expect(await loudReaders({ useSheetCoversSideBars: store.useSheetCoversSideBars }, { useSheetCoversSideBars: [true] })).toEqual([
      'useSheetCoversSideBars(true) drew again on enter, exit, enter, exit: 1, 1, 1, 1',
    ]);
  });

  it('reports a new file that listens to the full screen area, and a constant cover call', () => {
    const planted = [
      ...files,
      { file: 'components/planted/Planted.tsx', text: 'const shown = useSyncExternalStore(fullscreenArea.subscribe, fullscreenArea.onScreen);' },
      { file: 'components/planted/taken.ts', text: 'const { onScreen, subscribe } = fullscreenArea;' },
      { file: 'components/planted/comment.ts', text: '// fullscreenArea.subscribe( is only named here\nexport {};' },
    ];
    expect(listenersIn(planted)).toEqual([...Object.keys(LISTENERS), 'components/planted/Planted.tsx', 'components/planted/taken.ts'].sort());
    expect(constantCoverCalls([{ file: 'components/planted/Rail.tsx', text: 'const covered = useSheetCoversSideBars(true);' }]))
      .toEqual(['components/planted/Rail.tsx: useSheetCoversSideBars(true)']);
  });
});
