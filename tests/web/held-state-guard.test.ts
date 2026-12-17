/**
 * Guard: state a history read's answer writes, and the next read builds on, is never mirrored into
 * a ref at render. Its setter writes the ref (useHeldState, web/src/hooks/held-state.ts).
 *
 * 2026-12-17 (tests/e2e/browser/codex-stream-retry.spec.ts, its persisted-prefix case in the
 * known failures since 2026-10-31, red 3 runs in 4 on the built page): a delta's answer wrote the
 * cursor at once and the rows through setMessages, mirrored into messagesRef only at the next
 * render. A turn's second bump started its read before that render, so the delta named the new
 * cursor (since=2) with the anchor of the rows before (the prompt, tail 0). The server sent the
 * new row again, the merge saw the overlap and rebuilt the whole history, and the retry notice's
 * revision read (the held row's `revise` id) never went out.
 *
 * The class: a render-time `<x>Ref.current = <state>` in a file that reads session history
 * (calls fetchSessionHistory), where <state> is that file's own useState value. Members are found
 * from the source, so a new history reader or a new mirror joins by itself.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';

const ROOT = join(__dirname, '../..');
const WEB_SRC = join(ROOT, 'web/src');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Render-time writes of a ref from the file's own useState value (`  fooRef.current = foo;`). */
export function stateMirrors(src: string): string[] {
  const states = new Set([...src.matchAll(/const\s*\[\s*(\w+)\s*,\s*set\w+\s*\]\s*=\s*useState\b/g)].map((m) => m[1]));
  const hits: string[] = [];
  src.split('\n').forEach((line, i) => {
    const m = /^\s+(\w+)\.current\s*=\s*(\w+)\s*;?\s*$/.exec(line);
    if (m && states.has(m[2])) hits.push(`${i + 1}: ${line.trim()}`);
  });
  return hits;
}

const historyReaders = () => sourceFiles(WEB_SRC).filter((f) => /\bfetchSessionHistory\s*\(/.test(readFileSync(f, 'utf8')));

describe('history reads build on held state, never on a render-time mirror', () => {
  it('finds the history readers (the scan is live)', () => {
    expect(historyReaders().map((f) => relative(ROOT, f))).toContain('web/src/hooks/useSessionHistory.ts');
  });

  it('no history reader mirrors its own state into a ref at render', () => {
    const offenders = historyReaders().flatMap((f) => stateMirrors(readFileSync(f, 'utf8')).map((h) => `${relative(ROOT, f)}:${h}`));
    expect(offenders, 'write the ref in the setter: useHeldState (web/src/hooks/held-state.ts)').toEqual([]);
  });

  it('the rows, fork boundary and window flag a read answers are held state in useSessionHistory', () => {
    const src = readFileSync(join(WEB_SRC, 'hooks/useSessionHistory.ts'), 'utf8');
    for (const [state, ref] of [['messages', 'messagesRef'], ['forkBoundaryIndex', 'forkBoundaryRef'], ['olderWindowed', 'olderWindowedRef']]) {
      expect(src, state).toMatch(new RegExp(`const \\[${state}, ${ref}, set\\w+\\] = useHeldState\\b`));
    }
    expect(src, 'messagesRef is written only by its setter').not.toMatch(/messagesRef\.current\s*=[^=]/);
  });

  it('the scan sees a mirror', () => {
    expect(stateMirrors('  const [rows, setRows] = useState([]);\n  rowsRef.current = rows;\n')).toEqual(['2: rowsRef.current = rows;']);
    expect(stateMirrors('  const [rows, setRows] = useState([]);\n  sessionIdRef.current = sessionId;\n')).toEqual([]);
  });
});

describe('useHeldState', () => {
  beforeAll(() => {
    const dom = parseHTML('<html><body></body></html>');
    Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
  });
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => { await act(async () => { root?.unmount(); }); });

  it('its ref holds what the setter wrote before the render, and the render shows it', async () => {
    const { useHeldState } = await import('../../web/src/hooks/held-state');
    const seen: { value: number[]; ref: { current: number[] }; set: (n: number[]) => void }[] = [];
    function Probe() {
      const [value, ref, set] = useHeldState<number[]>([], (held, next) => (held.join() === next.join() ? held : next));
      seen.push({ value, ref, set });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(createElement(Probe)); });
    const { ref, set } = seen[seen.length - 1]!;
    const renders = seen.length;
    const next = [1, 2];
    await act(async () => {
      set(next);
      // Before React draws: a read started now builds on the rows just written.
      expect(ref.current).toBe(next);
      expect(seen.length).toBe(renders);
    });
    expect(seen[seen.length - 1]!.value).toBe(next);
    // An equal answer keeps what is held (keep).
    await act(async () => { set([1, 2]); });
    expect(ref.current).toBe(next);
    expect(seen[seen.length - 1]!.value).toBe(next);
  });
});
