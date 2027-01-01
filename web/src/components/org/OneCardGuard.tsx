/**
 * A card of the Card view (OneCardView.tsx) that cannot be drawn takes nothing else with it: the view goes on with the next one,
 * and a line over its foot names the card, with the way to it in the List. An error in an effect of the view itself counts too,
 * for it comes as the card on show is drawn. Words he wrote are kept by the drafts (utils/drafts.ts), not by what is drawn here.
 *
 * It stands around the view and not in it: what throws in a view cannot catch itself. Cards that fail one after the other at
 * once are no fault of a card: then the view stops and says so.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { EmptyState } from '@/components/common/EmptyState';
import { errorText } from '@/utils/error-text';
import { log } from '@/utils/log';
import { releaseHolds } from '@/api/kept-writes';

/** The card on show, and the one that comes after it. */
export interface OnShow { id: string; name: string; thread: string; next: string | null }
export interface CardGuard {
  /** Those that could not be drawn. */
  skipped: readonly OnShow[];
  /** Where the view starts; null: where it always does. */
  from: string | null;
  /** The view was begun again after such a card: it takes the focus from no field, and no key pressed for the card before. */
  anew: boolean;
  /** Told at each draw, before anything of the card is. */
  shows: (x: OnShow | null) => void;
  retry: (x: OnShow) => void;
}

/** So many of them within so long is the view's own fault. */
const MANY = 3, AT_ONCE_MS = 2_000;

interface State { failed: boolean; /** One more for each view begun anew. */ n: number; from: string | null; skipped: readonly OnShow[] }

export class OneCardGuard extends Component<{ children: (guard: CardGuard, key: number) => ReactNode; toList: () => void }, State> {
  state: State = { failed: false, n: 0, from: null, skipped: [] };
  private on: OnShow | null = null;
  private fails: number[] = [];
  /** The view whose failure was counted: each effect of it that throws comes here by itself. */
  private counted = -1;

  static getDerivedStateFromError(): Partial<State> { return { failed: true }; }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    const on = this.on, now = Date.now();
    log.error('react', 'a card of the Card view could not be drawn', { card: on?.id, thread: on?.thread, error: errorText(error), componentStack: info.componentStack });
    if (this.counted === this.state.n) return;
    this.counted = this.state.n;
    this.fails = [...this.fails.filter((t) => now - t < AT_ONCE_MS), now];
    if (!on || this.fails.length >= MANY) return;
    // His answer to the card before may wait with its Undo.
    releaseHolds();
    this.setState((s) => ({ failed: false, n: s.n + 1, from: on.next, skipped: [...s.skipped.filter((x) => x.id !== on.id), on] }));
  }

  private shows = (x: OnShow | null): void => { this.on = x; };
  private retry = (x: OnShow): void => this.setState((s) => ({ failed: false, n: s.n + 1, from: x.id, skipped: s.skipped.filter((y) => y.id !== x.id) }));

  render(): ReactNode {
    const { failed, n, from, skipped } = this.state;
    if (failed) return <EmptyState size="section" testId="one-card-broken" title="The cards could not be drawn" action={{ label: 'Back to List', testId: 'one-card-to-list', onClick: this.props.toList }} />;
    return this.props.children({ skipped, from, anew: n > 0, shows: this.shows, retry: this.retry }, n);
  }
}

/** One line for each card left out. */
export function SkippedCards({ guard, onOpen }: { guard: CardGuard; /** To its card in the List. */ onOpen: (thread: string) => void }) {
  return guard.skipped.length === 0 ? null : (
    <ul className="one-card-unheard" data-testid="one-card-skipped">
      {guard.skipped.map((x) => (
        <li key={x.id} data-thread-id={x.thread}>
          <span className="one-card-unheard-name"><b>{x.name}</b> {'\u00b7'} This card could not be drawn.</span>
          <button type="button" className="btn btn-sm btn-link" data-testid="one-card-skipped-open" onClick={() => onOpen(x.thread)}>Open in List</button>
          <button type="button" className="btn btn-sm" data-testid="one-card-skipped-retry" onClick={() => guard.retry(x)}>Try again</button>
        </li>
      ))}
    </ul>
  );
}
