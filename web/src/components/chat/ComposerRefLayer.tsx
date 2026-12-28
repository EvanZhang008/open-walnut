/**
 * The layer that draws the composer's references as pills (composer-ref-pills.ts).
 *
 * It sits exactly over the textarea, behind it, with the textarea's own font, padding
 * and width, and draws the same text; while it is on, the textarea's text is transparent
 * (`has-ref-pills`) and only its caret and selection show. The textarea keeps every
 * input behaviour; this layer only paints. It is placed against its offset parent
 * (`.chat-input-container`) from the two boxes, so the textarea's flex layout is left
 * alone, and follows the textarea's size and scroll.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { afterCommitFits } from '@/components/common/textarea-fit';
import type { ComposerSegment } from './composer-ref-pills';
import '@/styles/composer-ref-pills.css';

/** The textarea styles the layer must share so every character lands in the same place. */
const COPIED = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontStretch', 'fontFeatureSettings', 'fontKerning',
  'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textTransform', 'tabSize', 'textRendering',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing', 'direction',
] as const;

export function ComposerRefLayer({ textareaRef, segments }: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  segments: readonly ComposerSegment[];
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  // Reads where the layer goes, and returns the write of it.
  const placeRef = useRef<() => (() => void) | void>(() => {});

  useLayoutEffect(() => {
    const ta = textareaRef.current;
    const layer = layerRef.current;
    if (!ta || !layer) return;
    // Every read, then every write: a write between two of them laid the page out again.
    const measure = () => {
      const host = layer.offsetParent as HTMLElement | null;
      if (!host) return;
      const cs = getComputedStyle(ta);
      const copied = COPIED.map((k) => cs[k]);
      const t = ta.getBoundingClientRect();
      const h = host.getBoundingClientRect();
      // The scrollbar a long text gets takes width from the text; the layer has none.
      const borders = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
      const scrollbar = Math.max(0, ta.offsetWidth - ta.clientWidth - borders);
      const left = `${t.left - h.left - host.clientLeft}px`, top = `${t.top - h.top - host.clientTop}px`;
      const width = `${ta.offsetWidth - scrollbar}px`, height = `${ta.offsetHeight}px`, scrolled = ta.scrollTop;
      return () => {
        const s = layer.style;
        COPIED.forEach((k, i) => { s[k] = copied[i]!; });
        Object.assign(s, { borderStyle: 'solid', borderColor: 'transparent', left, top, width, height });
        if (textRef.current) textRef.current.style.transform = `translateY(${-scrolled}px)`;
      };
    };
    const place = () => { measure()?.(); };
    placeRef.current = measure;
    place();
    // Placed on the next frame: writing the layer's size inside the observer's own
    // callback is the "ResizeObserver loop" error WebKit reports.
    let raf = 0;
    const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; place(); }); };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    ro?.observe(ta);
    if (ta.parentElement) ro?.observe(ta.parentElement);
    const onScroll = () => { if (textRef.current) textRef.current.style.transform = `translateY(${-ta.scrollTop}px)`; };
    ta.addEventListener('scroll', onScroll);
    window.addEventListener('resize', later);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro?.disconnect();
      ta.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', later);
    };
  }, [textareaRef]);

  // New text may grow the box or move its scroll: place again after it is drawn, before the frame paints.
  // Read with the box's own fit when the text asked for one (it is asked later in this commit, by the box
  // around this layer), so a key lays the page out once for both; with no fit asked, right after the commit.
  useLayoutEffect(() => {
    let done = false;
    const once = () => { if (done) return; done = true; return placeRef.current(); };
    queueMicrotask(() => {
      afterCommitFits(once);
      queueMicrotask(() => { once()?.(); });
    });
    return () => { done = true; };
  }, [segments]);

  const last = segments[segments.length - 1];
  return (
    <div ref={layerRef} className="chat-input-ref-layer" aria-hidden="true" data-testid="composer-ref-layer">
      <div ref={textRef} className="chat-input-ref-layer-text">
        {segments.map((seg) => {
          const p = seg.pill;
          if (!p) return <span key={seg.start}>{seg.text}</span>;
          return (
            <span
              key={seg.start}
              className="composer-ref-pill"
              data-kind={p.kind}
              data-source={p.sourceId}
              data-testid="composer-ref-pill"
            >
              <span className="composer-ref-pill-open">{p.open}</span>
              {p.lead && <span className="composer-ref-pill-lead">{p.lead}</span>}
              <span className="composer-ref-pill-label">{p.label}</span>
              {p.close && <span className="composer-ref-pill-close">{p.close}</span>}
            </span>
          );
        })}
        {/* A final newline makes an empty last line the textarea draws; keep its height. */}
        {last && last.text.endsWith('\n') ? '\u200b' : null}
      </div>
    </div>
  );
}
