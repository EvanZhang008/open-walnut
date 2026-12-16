/**
 * The one bar row at the top of a Threads list. At its left, what the sweep says (experiment
 * threads_sweep: ThreadSweepBar.tsx, the count key and the lines under it); at its right, the list's
 * keys: "Clear all (n)" (experiment threads_ack_clear), the list's own Clear all, the one a greyed
 * card's foot offers (stay-label.tsx), so he finds it without hunting for a greyed card. More keys
 * of the list go in the same slot as children, after Clear all (the Organize key, experiment
 * threads_organize: ThreadOrganize.tsx): Clear all comes and goes with the greyed cards, so a key
 * that is always there keeps its place at the row's right end. Drawn when anything is in it, else
 * nothing: never an empty bar.
 *
 * `sticky` (the Threads list, OrgThreads.tsx): the row stays at the top of the list's own scroller,
 * marked LIST_BAR, the one mark every reader of "what covers the list's top" looks for
 * (thread-focus.ts listBarOf), with an edge at its bottom while cards are scrolled under it. Not
 * sticky (the new Threads screen, OrgRequestView.tsx, whose root clips its own overflow and so is
 * the box a sticky row would stick to): a plain first row, never marked, since it covers nothing.
 */
import { Children, useRef, type ReactNode } from 'react';
import type { StayClear } from './ack-stay-release';
import { clearAllName } from './stay-words';
import { LIST_BAR } from './thread-focus';
import { BAR_ROW, barDrawn, clearFrom, clearKeyWords } from './thread-list-bar-model';
import { useBarStuck } from './thread-sweep-stuck';
import { ThreadSweepBar, sweepDrawn } from './ThreadSweepBar';
import { useStayClear } from './useAckStay';
import type { ThreadSweep } from './useThreadSweep';
import '@/styles/thread-list-bar.css';

export interface ThreadListBarProps {
  /** The list's sweep, when it has one: its count and lines are the row's left side while it draws them. */
  sweep?: ThreadSweep;
  /** The list's own Clear all (null: nothing greyed, or the switch off): the same one its cards' keys call. */
  clear: StayClear | null;
  sticky?: boolean;
  /** More keys of the list, after Clear all (a key that is not there is passed as null, never as an empty element). */
  children?: ReactNode;
}

export function ThreadListBar({ sweep, clear, sticky = true, children }: ThreadListBarProps) {
  const swept = !!sweep && sweepDrawn(sweep);
  const more = Children.toArray(children);
  if (!barDrawn(swept, more.length + (clear ? 1 : 0))) return null;
  return (
    <BarRow sticky={sticky}>
      {swept && sweep && <ThreadSweepBar sweep={sweep} />}
      {(more.length > 0 || clear) && (
        <div className="thread-list-bar-keys" data-testid="thread-list-bar-keys">
          {clear && <ClearAllKey clear={clear} />}
          {more}
        </div>
      )}
    </BarRow>
  );
}

/** The bar of a list that greys (useAckStay.tsx): its Clear all is the list's own, read where its cards read theirs (AckClearContext). */
export function StayListBar(props: Omit<ThreadListBarProps, 'clear'>) {
  return <ThreadListBar {...props} clear={useStayClear()} />;
}

/** The row itself, mounted only while something is in it: its edge is watched from the moment it is drawn. */
function BarRow({ sticky, children }: { sticky: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Cards scrolled under it: only a row that stays at the top has any (the ref is given to no other).
  useBarStuck(ref);
  return <div ref={sticky ? ref : undefined} className={BAR_ROW} data-testid="thread-list-bar" {...(sticky ? { [LIST_BAR]: '' } : {})}>{children}</div>;
}

/** "Clear all (n)": the list's own release, run now, for every greyed card and box it counts. */
function ClearAllKey({ clear }: { clear: StayClear }) {
  return <button type="button" className="btn btn-sm" data-testid="thread-list-clear" aria-label={clearAllName(clear.n)} onClick={(e) => clear.run(clearFrom(e.currentTarget))}>{clearKeyWords(clear.n)}</button>;
}
