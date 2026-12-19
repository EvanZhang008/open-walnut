/**
 * Whether some row of a kind is in the page right now, known without asking the page.
 *
 * A style that depends on "this box holds such a row" was written as
 * `.box:has(.row) .styled`. WebKit files a `:has(` rule under the class its argument names, and
 * when the `:has(` stands on an ancestor of the element it styles, every such row entering or
 * leaving the document, in any box, makes it restyle the whole document
 * (tests/web/css-has-invalidation-ratchet.test.ts, shape 4). The rows are React's, so React can
 * say it: every row of the kind carries `ref`, which React calls as the row enters the page and
 * undoes as it leaves, and whoever draws by the answer hears only when the answer flips. A long
 * chat mounting hundreds of rows tells its reader once.
 *
 * It holds the rows in the page, as `:has(` saw them: a row inside a shut fold is not drawn, so
 * it is not held.
 */
import { Fragment, isValidElement, useLayoutEffect, useState, type ReactElement, type ReactNode } from 'react';

export interface RowPresence {
  /** The ref of every row of the kind. One function for the life of the store: React calls it
   *  with the element as the row enters the page and runs what it returns as the row leaves. */
  readonly ref: (row: Element | null) => (() => void) | undefined;
  /** At least one such row is in the page. */
  readonly any: () => boolean;
  /** Hear each flip of `any`; rows coming and going beside another one tell nobody. */
  readonly subscribe: (onFlip: () => void) => () => void;
}

export function createRowPresence(): RowPresence {
  const rows = new Set<Element>();
  const listeners = new Set<() => void>();
  const tellIfFlipped = (was: boolean) => {
    if (rows.size > 0 !== was) for (const tell of [...listeners]) tell();
  };
  return {
    ref: (row) => {
      if (!row) return undefined;
      const was = rows.size > 0;
      rows.add(row);
      tellIfFlipped(was);
      return () => {
        const had = rows.size > 0;
        rows.delete(row);
        tellIfFlipped(had);
      };
    },
    any: () => rows.size > 0,
    subscribe: (onFlip) => {
      listeners.add(onFlip);
      return () => { listeners.delete(onFlip); };
    },
  };
}

/**
 * Whether `nodes`, as they are handed to React, hold a row of the kind that is sure to be drawn
 * with them. A plain element is drawn with its children, so those are looked through; a component
 * draws what it likes (a fold shows its body only while open), so it is looked into only where
 * `into` says what it draws now.
 *
 * It is what the drawing component knows during its own render, so a reader it draws in the same
 * render has the answer in the commit that puts the rows in the page, before anything can style
 * it: a class that only followed the rows' refs comes after that commit's layout effects, and a
 * transition on what the class styles would run from the first, wrong, style.
 */
export function drawsRow(nodes: ReactNode, rows: RowPresence, into?: (component: ReactElement) => ReactNode): boolean {
  if (Array.isArray(nodes)) return nodes.some((node) => drawsRow(node, rows, into));
  if (!isValidElement(nodes)) return false;
  const props = nodes.props as { ref?: unknown; children?: ReactNode };
  if (typeof nodes.type === 'string') return props.ref === rows.ref || drawsRow(props.children, rows, into);
  if (nodes.type === Fragment) return drawsRow(props.children, rows, into);
  return !!into && drawsRow(into(nodes), rows, into);
}

/**
 * `rows.any()` as state, right before every paint. A layout effect, not useSyncExternalStore: the
 * rows mount in the same commit as their reader, after its render, and a store read catches that
 * up in a passive effect, which a commit off the sync lane runs after the paint (one frame drawn
 * as if there were no row).
 *
 * `comingNow`: the reader mounts in a commit that brings such a row (drawsRow, asked by whoever
 * draws both), so it starts from yes. Only the start: from the first commit on, the rows say.
 */
export function useRowPresence(rows: RowPresence | undefined, comingNow = false): boolean {
  const [any, setAny] = useState(() => comingNow || (rows?.any() ?? false));
  useLayoutEffect(() => {
    if (!rows) {
      setAny(false);
      return undefined;
    }
    const read = () => setAny(rows.any());
    read();
    return rows.subscribe(read);
  }, [rows]);
  return any;
}
