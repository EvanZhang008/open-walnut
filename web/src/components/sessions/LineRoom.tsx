/**
 * The one place of the line at the end of a chat ("Claude is working…", "1 command still running…").
 *
 * The page stays still (walnut-ui-requirements): the line left when its turn ended and everything a
 * reader at the end was looking at fell back by its height, on every turn of every session
 * (2026-12-24: 43 px). The place stays instead, empty, until the next line stands in it, and at one
 * width it never gets lower, so a line that loses a part and unwraps moves nothing either. It is one
 * element for as long as the view is open: nothing adds up. Before the first line there is none, so
 * a chat opened at rest looks as it always did. Give it a `key` where a view shows another session.
 */
import { Children, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { frameLater } from '@/utils/frame-later';
import '@/styles/session-working.css';

export function LineRoom({ children }: { children?: ReactNode }) {
  const line = Children.toArray(children).length > 0;
  const [drawn, setDrawn] = useState(line);
  if (line && !drawn) setDrawn(true);
  const place = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = 0;
    let height = 0;
    // On the next frame: the chat watches the row this place is in, and a lower place inside the delivery changes that row's size.
    const keep = frameLater(() => { if (place.current) place.current.style.minHeight = `${height}px`; });
    const read = new ResizeObserver(([entry]) => {
      const box = entry?.borderBoxSize?.[0];
      // No line now, or a hidden column: the place keeps the height it has.
      if (!box || box.blockSize === 0) return;
      // Another width wraps the line another way: its height there counts from now.
      height = Math.abs(box.inlineSize - width) > 1 ? box.blockSize : Math.max(height, box.blockSize);
      width = box.inlineSize;
      keep();
    });
    read.observe(el);
    return () => { read.disconnect(); keep.cancel(); };
  }, [drawn]);
  if (!drawn && !line) return null;
  return (
    <div className="session-line-room" data-testid="session-line-room" ref={place}>
      <div className="session-line-room-inner" ref={inner}>{children}</div>
    </div>
  );
}
