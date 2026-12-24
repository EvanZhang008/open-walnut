/**
 * Guard: state a history read's answer writes, and the next read builds on, is never mirrored into
 * a ref after the fact (in the render body or in an effect). Its setter writes the ref
 * (useHeldState, web/src/hooks/held-state.ts).
 *
 * 2026-12-17, found in a trace of tests/e2e/browser/codex-stream-retry.spec.ts: a delta's answer
 * wrote the cursor at once and the rows through setMessages, mirrored into messagesRef only at the
 * next render. A read started between that answer and its render named the new cursor (since=2)
 * with the anchor of the rows before (the prompt, tail 0); the server sent the new row again, the
 * merge saw the overlap and rebuilt the whole history, and the held unsettled row's revise id was
 * not asked. That spec's own red was its selector (persisted-row-locator-guard.test.ts); this is a
 * separate race, reproduced by tests/web/history-read-before-render.test.ts.
 *
 * The class, in a file that reads session history (calls fetchSessionHistory): a write of
 * `<x>.current = <state>` where <state> is that file's own state (useState, React.useState or
 * useHeldState), in the render body or in a one-line useEffect / useLayoutEffect. Members are
 * found from the source, so a new history reader or a new mirror joins by itself.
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

/** A file's own state names: `const [x, setX] = (React.)useState` or `useSetOnChange`, `const [x, xRef, setX] = useHeldState` (the ref named or not). */
export function stateNames(src: string): Set<string> {
  const names = new Set<string>();
  for (const m of src.matchAll(/const\s*\[\s*(\w+)\s*,\s*set\w+\s*\]\s*=\s*(?:React\.)?(?:useState|useSetOnChange)\b/g)) names.add(m[1]);
  for (const m of src.matchAll(/const\s*\[\s*(\w+)\s*,\s*\w*\s*,\s*set\w+\s*\]\s*=\s*useHeldState\b/g)) names.add(m[1]);
  return names;
}

/** Writes of a ref from the file's own state: in the render body, or in a one-line effect. */
export function stateMirrors(src: string): string[] {
  const states = stateNames(src);
  const hits: string[] = [];
  src.split('\n').forEach((line, i) => {
    const body = /^\s+(\w+)\.current\s*=\s*(\w+)\s*;?\s*$/.exec(line);
    const effect = /\buse(?:Layout)?Effect\(\s*\(\)\s*=>\s*\{?\s*(\w+)\.current\s*=\s*(\w+)\s*;?\s*\}?\s*[,)]/.exec(line);
    const m = body ?? effect;
    if (m && states.has(m[2])) hits.push(`${i + 1}: ${line.trim()}`);
  });
  return hits;
}

const historyReaders = () => sourceFiles(WEB_SRC).filter((f) => /\bfetchSessionHistory\s*\(/.test(readFileSync(f, 'utf8')));

/** The state a read's answer writes in useSessionHistory, with its ref. */
const HELD = [['messages', 'messagesRef'], ['forkBoundaryIndex', 'forkBoundaryRef'], ['earlierInSource', 'earlierInSourceRef'], ['olderWindowed', 'olderWindowedRef'], ['phase2Pending', 'phase2PendingRef']] as const;

/** What the held-state rule finds wrong in useSessionHistory's source (empty when it holds). */
export function heldStateProblems(src: string): string[] {
  const out: string[] = [];
  for (const [state, ref] of HELD) {
    if (!new RegExp(`const \\[${state}, ${ref}, set\\w+\\] = useHeldState\\b`).test(src)) out.push(`${state} is not held state`);
    // The setter in held-state.ts is the only writer of a held ref.
    if (new RegExp(`\\b${ref}\\.current\\s*=[^=]`).test(src)) out.push(`${ref} is written outside its setter`);
  }
  return out;
}

describe('history reads build on held state, never on a mirror written after the fact', () => {
  it('finds the history readers (the scan is live)', () => {
    expect(historyReaders().map((f) => relative(ROOT, f))).toContain('web/src/hooks/useSessionHistory.ts');
  });

  it('no history reader mirrors its own state into a ref', () => {
    const offenders = historyReaders().flatMap((f) => stateMirrors(readFileSync(f, 'utf8')).map((h) => `${relative(ROOT, f)}:${h}`));
    expect(offenders, 'write the ref in the setter: useHeldState (web/src/hooks/held-state.ts)').toEqual([]);
  });

  it('the rows, fork boundary, window flag and pending full read a read answers are held state in useSessionHistory', () => {
    expect(heldStateProblems(readFileSync(join(WEB_SRC, 'hooks/useSessionHistory.ts'), 'utf8'))).toEqual([]);
  });

  it('the scan sees every form of a mirror', () => {
    const declare = '  const [rows, setRows] = useState([]);\n';
    expect(stateMirrors(`${declare}  rowsRef.current = rows;\n`)).toEqual(['2: rowsRef.current = rows;']);
    expect(stateMirrors('  const [rows, setRows] = React.useState([]);\n  rowsRef.current = rows;\n')).toHaveLength(1);
    expect(stateMirrors('  const [rows, setRows] = useSetOnChange([]);\n  rowsRef.current = rows;\n')).toHaveLength(1);
    expect(stateMirrors('  const [rows, , setRows] = useHeldState([]);\n  rowsRef.current = rows;\n')).toHaveLength(1);
    expect(stateMirrors('  const [rows, rowsRef, setRows] = useHeldState([]);\n  rowsRef.current = rows;\n')).toHaveLength(1);
    expect(stateMirrors(`${declare}  useEffect(() => { rowsRef.current = rows; }, [rows]);\n`)).toHaveLength(1);
    expect(stateMirrors(`${declare}  useEffect(() => { rowsRef.current = rows; });\n`)).toHaveLength(1);
    expect(stateMirrors(`${declare}  useLayoutEffect(() => { rowsRef.current = rows }, [rows]);\n`)).toHaveLength(1);
    // A prop or a value that is not the file's state is not a mirror of it.
    expect(stateMirrors(`${declare}  sessionIdRef.current = sessionId;\n`)).toEqual([]);
    expect(stateMirrors(`${declare}  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);\n`)).toEqual([]);
  });

  it('the held-state rule sees a plain state and a write outside the setter', () => {
    const held = HELD.map(([s, r]) => `  const [${s}, ${r}, set${s}] = useHeldState(null);`).join('\n');
    expect(heldStateProblems(held)).toEqual([]);
    expect(heldStateProblems(held.replace('const [phase2Pending, phase2PendingRef, setphase2Pending] = useHeldState(null);', 'const [phase2Pending, setPhase2Pending] = useState(false);')))
      .toEqual(['phase2Pending is not held state']);
    expect(heldStateProblems(`${held}\n        forkBoundaryRef.current = 3;`)).toEqual(['forkBoundaryRef is written outside its setter']);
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
