/**
 * The count's line of the bar over a list of lighter cards (threads_light_card): two keys,
 * "2 to decide" and "8 to acknowledge", counted by the message, each going to the next of its kind with an arrow that turns up
 * when that is above what the user sees (useLightBar.ts); at the end "Clear all, handled only", which takes what is handled off
 * the list (stay-clear-all.ts, the act the greyed cards and the Organize menu have) and is then its Undo, in the same seat.
 *
 * After a press the key says which one the user is at, "3 of 8 to acknowledge", for as long as the black mark stands on it.
 *
 * "New" stands after them while something came that he has not had on his screen, on any card of the list (thread-light-news.tsx): no
 * head says it. Its seat is there from the start.
 *
 * A message from the user that did not go has a red key of its own, "1 not sent", for as long as it is so (light-bar-lost.ts).
 *
 * Nothing here moves while the page is shown: a key with none left leaves its seat empty until the next visit, a count that gets shorter
 * keeps its room, and the room of Clear all is there from the start.
 */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ICON_ARROW_DOWN } from '@/components/common/Icons';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { SWEEP_NOTHING, sweepDecideWords, sweepLostWords, sweepReadWords, sweepTurnWords } from '../../../../src/core/org/thread-sweep';
import type { AskKind } from './light-bar-land';
import { useDoneOpen } from './ack-stay-release';
import { useListClear } from './stay-clear-all';
import { CLEAR_ALL_PARTS, UNDO_WORD } from './stay-words';
import { SWEEP_RUN_KEY } from './thread-sweep-frame';
import { LightWhere } from './ThreadLightWhere';
import { useLightBarGives } from './light-bar-gives';
import { useLightBar } from './useLightBar';
import { NEWS_BAR_KEY } from './useNewsLater';
import type { ThreadSweep } from './useThreadSweep';

const KEYS: ReadonlyArray<{ kind: AskKind; words: (n: number) => string; testId: string; next: string }> = [
  { kind: 'decide', words: sweepDecideWords, testId: 'thread-sweep-decide', next: 'go to the next one to decide' },
  { kind: 'read', words: sweepReadWords, testId: 'thread-sweep-ack', next: 'go to the next one to acknowledge' },
];

/** Rises each time the user leaves the page the list is on (Home stays mounted behind the others): what kept its place during the visit gives it up then. */
function useVisit(): number {
  const shown = useContext(RouteShownSignalContext);
  const [n, setN] = useState(0);
  useEffect(() => shown?.watch((on) => { if (!on) setN((x) => x + 1); }), [shown]);
  return n;
}

/** The most `n` was in this visit. */
function useMost(n: number, visit: number): number {
  const most = useRef({ visit, n });
  if (most.current.visit !== visit) most.current = { visit, n };
  most.current.n = Math.max(most.current.n, n);
  return most.current.n;
}

export function LightSweepTop({ sweep, note }: { sweep: ThreadSweep; note: ReactNode }) {
  const { count, up, turn, fresh, nextFresh, lost, nextLost, next, land, look } = useLightBar(sweep.light), visit = useVisit();
  const line = useRef<HTMLDivElement>(null);
  useLightBarGives(line);
  // Escape on a card goes back to the key that led to it (thread-sweep-frame.tsx sweepRunKeyOf).
  const [by, setBy] = useState<AskKind>('decide');
  const run: AskKind = count[by] ? by : by === 'read' ? 'decide' : 'read';
  const most = { decide: useMost(count.decide, visit), read: useMost(count.read, visit) };
  const none = !!sweep.light && !count.decide && !count.read && !lost;
  return (
    <div ref={line} className="thread-sweep-top thread-light-keys-line" data-lost={lost > 0 ? '' : undefined}>
      {KEYS.map(({ kind, words, testId, next: goes }) => {
        const n = count[kind], live = n > 0, at = live && turn?.kind === kind ? Math.min(turn.n, n) : 0;
        const says = at ? sweepTurnWords(at, words(n)) : words(n || most[kind]);
        if (!live && !most[kind]) return null;
        return (
          <button key={kind} type="button" className={`btn btn-sm thread-light-key is-${kind}`} data-testid={testId} {...(run === kind && live ? { [SWEEP_RUN_KEY]: '' } : {})} aria-label={`${says}: ${goes}`} title={`${says}: ${goes}`}
            {...(live ? {} : { 'data-seat': '', disabled: true, 'aria-hidden': true })} data-up={up[kind] ? '' : undefined} onClick={() => { setBy(kind); next(kind); }}>
            {/* As wide as at its most in this visit, its place said too: neither that nor one digit less moves anything beside it. */}
            <span className="btn-reserve" data-r1={sweepTurnWords(most[kind], words(most[kind]))}><span className="thread-light-key-words">{says}</span></span>
            <span className="thread-sweep-go">{ICON_ARROW_DOWN}</span>
          </button>
        );
      })}
      <span className="thread-light-new" aria-live="polite" data-on={fresh ? '' : undefined}>
        <button type="button" className="btn btn-sm btn-outline thread-light-key" data-testid={NEWS_BAR_KEY} {...(fresh ? { 'aria-label': 'New: go to it', title: 'What came since you looked: go to it' } : { 'data-seat': '', disabled: true, 'aria-hidden': true })} data-up={fresh === 'up' ? '' : undefined} onClick={nextFresh}>
          <i className="task-unread-dot" aria-hidden="true" /><span className="thread-light-key-words">New</span>
          <span className="thread-sweep-go">{ICON_ARROW_DOWN}</span>
        </button>
      </span>
      {/* After the two, so it moves neither as it comes. */}
      {lost > 0 && (
        <button type="button" className="btn btn-sm btn-danger thread-light-key is-lost" data-testid="thread-sweep-not-sent" aria-label={`${sweepLostWords(lost)}: go to it`} title={`${sweepLostWords(lost)}: go to it`} data-up={up.lost ? '' : undefined} onClick={nextLost}>
          <span className="thread-light-key-words">{sweepLostWords(lost)}</span>
          <span className="thread-sweep-go">{ICON_ARROW_DOWN}</span>
        </button>
      )}
      {none && <span className={`thread-sweep-said thread-light-none${most.decide || most.read ? ' is-over' : ''}`} data-testid="thread-sweep-said">{SWEEP_NOTHING}</span>}
      <LightWhere look={look} land={land} />
      {note}
      <LightClear />
    </div>
  );
}

const cards = (n: number): string => `${n} card${n === 1 ? '' : 's'}`;

function LightClear() {
  const clear = useListClear(), open = useDoneOpen(), ref = useRef<HTMLButtonElement>(null);
  if (!clear) return null;
  const { back } = clear, undo = !clear.n && !open && back;
  return (
    <button ref={ref} type="button" className="btn btn-sm btn-ghost thread-light-clear" data-testid="thread-light-clear" {...(clear.n || open || back ? {} : { 'data-seat': '', disabled: true, 'aria-hidden': true })} {...(undo ? { 'data-undo': '' } : {})}
      title={undo ? `Put ${cards(undo.n)} back` : 'Takes what you have handled off this list, and folds what is left of it. What is not read stays.'} onClick={() => { if (undo) undo.run(); else clear.run(ref.current ?? undefined); }}>
      <span className="thread-light-clear-words">{undo ? UNDO_WORD : CLEAR_ALL_PARTS[0]}</span>
      <small>{undo ? `${cards(undo.n)} hidden` : CLEAR_ALL_PARTS[1].trim()}</small>
    </button>
  );
}
