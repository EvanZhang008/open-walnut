/**
 * Guard: a view React Suspense hid is never a second copy the page counts or finds.
 *
 * When a boundary that already shows its content suspends again, React does not take that
 * content out: it keeps it mounted under an inline `display: none !important` and draws the
 * fallback beside it. Whatever the hidden copy renders is still in the document, so anything
 * the fallback renders as well is there twice.
 *
 * 2026-12-19 (terminal-multi.spec.ts, red at trunk tip 3 of 3): the session panel's views share
 * one boundary whose fallback (TaskViewWaiting) draws the view's bar with the dock's Terminal
 * key. A switch from Files to Changed, whose code was not loaded yet, kept Files hidden with its
 * own bar beside the loading bar: two Terminal keys. The boundary is keyed by the view now, so
 * the view it leaves goes at once and the loading bar's key is the only one.
 *
 * The class, found in source: a `<Suspense>` whose fallback is handed a control slot (a prop
 * named `...Slot`, the bar's keys) and whose children switch between views (two or more
 * `{cond && ...}` branches). Each one must carry a `key`, so a switch starts a new boundary
 * instead of hiding the old view beside the fallback. A boundary with one child that never
 * switches (the terminal's) is not in the class: nothing it leaves behind is a different view.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const WEB_SRC = path.resolve(__dirname, '../../web/src');

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tsxFiles(full));
    else if (name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

interface SuspenseBlock { line: number; open: string; body: string }

/** Every `<Suspense ...>...</Suspense>` in a source file: its opening tag and what it wraps. */
function suspenseBlocks(src: string): SuspenseBlock[] {
  const out: SuspenseBlock[] = [];
  const start = /<Suspense\b/g;
  let m: RegExpExecArray | null;
  while ((m = start.exec(src))) {
    // The opening tag ends at the first `>` outside braces (a fallback holds JSX of its own).
    let i = m.index + '<Suspense'.length;
    for (let depth = 0; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    const open = src.slice(m.index, i + 1);
    if (open.endsWith('/>')) continue;
    const tags = /<Suspense\b|<\/Suspense>/g;
    tags.lastIndex = i + 1;
    let depth = 1;
    let t: RegExpExecArray | null;
    while ((t = tags.exec(src))) {
      if (t[0] === '</Suspense>') { if (--depth === 0) break; } else depth++;
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, open, body: src.slice(i + 1, t ? t.index : src.length) });
  }
  return out;
}

/** The fallback draws controls the view's own bar draws too. */
const handsASlot = (open: string) => /\bfallback=\{[\s\S]*\b\w+Slot=\{/.test(open);
/** Its children are views picked by a condition: two or more `{cond && ...}` branches. */
const switchesViews = (body: string) => (body.match(/^\s*\{[^{}\n]*&&\s*(\(|<)/gm) ?? []).length >= 2;
const keyed = (open: string) => /^<Suspense\b[^]*?\skey=\{/.test(open);

function staleCopyMembers(src: string): SuspenseBlock[] {
  return suspenseBlocks(src).filter((b) => handsASlot(b.open) && switchesViews(b.body));
}

describe('a view Suspense hid is never a second copy', () => {
  const members = tsxFiles(WEB_SRC).flatMap((file) =>
    staleCopyMembers(readFileSync(file, 'utf8')).map((b) => ({ ...b, where: `${path.relative(WEB_SRC, file)}:${b.line}` })));

  it('finds the session panel views boundary (the scan itself works)', () => {
    expect(members.some((m) => m.where.startsWith('components/sessions/SessionPanel.tsx'))).toBe(true);
  });

  it('every boundary whose fallback draws a bar slot and whose children switch views is keyed', () => {
    const unkeyed = members.filter((m) => !keyed(m.open)).map((m) => m.where);
    expect(unkeyed, 'key this <Suspense> by what picks its view, so a switch never leaves the old view hidden beside the fallback').toEqual([]);
  });

  it('the scan tells the members apart', () => {
    const fixture = `
      <Suspense fallback={<Waiting barRightSlot={slot} />}>
        {view === 'a' && (<A barRightSlot={slot} />)}
        {view === 'b' && <B barRightSlot={slot} />}
      </Suspense>
      <Suspense key={view} fallback={<Waiting barRightSlot={slot} />}>
        {view === 'a' && (<A />)}
        {view === 'b' && <B />}
      </Suspense>
      <Suspense fallback={<Waiting barRightSlot={slot} />}>
        <Terminal barRightSlot={slot} />
      </Suspense>
      <Suspense fallback={null}>
        {view === 'a' && <A />}
        {view === 'b' && <B />}
      </Suspense>`;
    const found = staleCopyMembers(fixture);
    expect(found.map((b) => b.line)).toEqual([2, 6]);
    expect(found.map((b) => keyed(b.open))).toEqual([false, true]);
  });
});
