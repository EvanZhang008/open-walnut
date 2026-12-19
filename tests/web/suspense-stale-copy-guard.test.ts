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
 * `{cond && ...}` branches). Each one must carry a `key` of its own bound to what picks the view
 * (a key inside the fallback is the fallback's; a constant key never changes), so a switch starts
 * a new boundary instead of hiding the old view beside the fallback. A boundary with one child
 * that never switches (the terminal's) is not in the class: nothing it leaves behind is a
 * different view.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { files } from './helpers/source-reading';
import { boundExpression, openingTagEnd, topLevelProps } from './jsx-scan';

const WEB_SRC = path.resolve(__dirname, '../../web/src');

interface SuspenseBlock { line: number; open: string; body: string }

/** Every `<Suspense ...>...</Suspense>` in a source file: its opening tag and what it wraps. */
function suspenseBlocks(src: string): SuspenseBlock[] {
  const out: SuspenseBlock[] = [];
  const start = /<Suspense\b/g;
  let m: RegExpExecArray | null;
  while ((m = start.exec(src))) {
    const i = openingTagEnd(src, m.index + '<Suspense'.length, true);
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
const handsASlot = (open: string) => /\b\w+Slot=\{/.test(topLevelProps(open).get('fallback') ?? '');
/** Its children are views picked by a condition: two or more `{cond && ...}` branches. */
const switchesViews = (body: string) => (body.match(/^\s*\{[^{}\n]*&&\s*(\(|<)/gm) ?? []).length >= 2;
/** The boundary's own key, bound to something that changes. */
const keyed = (open: string) => boundExpression(topLevelProps(open).get('key'));

function staleCopyMembers(src: string): SuspenseBlock[] {
  return suspenseBlocks(src).filter((b) => handsASlot(b.open) && switchesViews(b.body));
}

describe('a view Suspense hid is never a second copy', () => {
  const members = files(WEB_SRC).filter((f) => f.endsWith('.tsx')).flatMap((file) =>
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

  it('only the boundary\'s own key bound to state counts: not one inside the fallback, not a constant', () => {
    const slotted = (props: string) => `<Suspense ${props}>`;
    expect(keyed(slotted('fallback={<Waiting key={view} barRightSlot={slot} />}'))).toBe(false);
    expect(keyed(slotted('fallback={view ? <Waiting key={view} barRightSlot={slot} /> : null}'))).toBe(false);
    for (const constant of ['key="views"', "key={'views'}", 'key={"views"}', 'key={`views`}', 'key={1}', 'key={true}', 'key={null}']) {
      expect(keyed(slotted(`${constant} fallback={<Waiting barRightSlot={slot} />}`)), constant).toBe(false);
    }
    expect(keyed(slotted('fallback={<Waiting barRightSlot={slot} />} key={activeView ?? \'\'}'))).toBe(true);
    expect(keyed(slotted('key={`view-${view}`} fallback={<Waiting barRightSlot={slot} />}'))).toBe(true);
    // A comment between the props, apostrophe and `>` included, neither ends the tag nor hides a prop.
    const commented = staleCopyMembers(`<Suspense
        // The view's own key > a constant one
        fallback={<Waiting barRightSlot={slot} />}
        key={view}>
        {view === 'a' && <A />}
        {view === 'b' && <B />}
      </Suspense>`);
    expect(commented.map((b) => keyed(b.open))).toEqual([true]);
  });
});
