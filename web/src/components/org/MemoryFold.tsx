/**
 * The read-only parts of Memory & instructions (AgentMemoryPanel.tsx), shared with a session's
 * "What it reads" (context/SessionContextLayers.tsx), so a row and its words look the same in both:
 *  - Fold: one disclosure row, its name and size on the row, its words under it;
 *  - ReadingArea: a long text in a box of its own height that scrolls by itself, cut at a whole line,
 *    fading on the side that has more (useScrollEdges, as the panel's pinned head and footer do);
 *  - ScrollBody: the part of a dialog that scrolls, between its head and its foot (both outside it,
 *    so nothing scrolls under them), its fades drawn inside it at its own edges, and room kept at
 *    both edges for a focused row to scroll clear of them (2026-12-12 design review: the fade washed
 *    through the pinned heading). A dialog that uses it carries `am-split`.
 */
import type { ReactNode } from 'react';
import { useScrollEdges } from '@/hooks/useScrollEdges';
import '@/styles/agent-memory.css';

/** A size as the panel says it: 980, 4.3k. */
export const kChars = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));

export function Fold({ summary, testId, open, children }: { summary: ReactNode; testId: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="am-fold" data-testid={testId} open={open}>
      <summary>{summary}</summary>
      <div className="am-fold-body">{children}</div>
    </details>
  );
}

/** A text to read, in its own scrolling box (focusable, so the keys scroll it too). */
export function ReadingArea({ text, testId, label }: { text: string; testId?: string; label: string }) {
  const [box, edges] = useScrollEdges();
  return (
    <div className="am-read" data-more-above={edges.above || undefined} data-more-below={edges.below || undefined}>
      <pre ref={box} className="am-text am-read-text" data-testid={testId} tabIndex={0} aria-label={label}>{text}</pre>
    </div>
  );
}

/** The scrolling body of an `am-split` dialog: head and foot stay outside it; its fades are its own. */
export function ScrollBody({ children, testId }: { children: ReactNode; testId?: string }) {
  const [box, edges] = useScrollEdges();
  return (
    <div className="am-body-wrap" data-more-above={edges.above || undefined} data-more-below={edges.below || undefined}>
      <div ref={box} className="am-body" data-testid={testId}>{children}</div>
    </div>
  );
}
