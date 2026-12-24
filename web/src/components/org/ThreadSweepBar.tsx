/**
 * What the bar row of a Threads list says at its left while the sweep is on (experiment threads_sweep;
 * the row itself, its place at the top of the list's own scroller and the keys at its right are
 * ThreadListBar.tsx): first the decisions that are open, as a key of their own to the next card that
 * waits on his decision; then the count of the cards he has not seen as a key that goes to the next
 * of them, or, with none left, the words that say so; under it, while cards from before the switch are still
 * unread, one quiet line that reads them all in one act, with one Undo. Every word of the count comes
 * from the shared rule (src/core/org/thread-sweep.ts sweepWords, olderWords, ackBeforeLabel); the
 * sweep itself is useThreadSweep.ts. Off, nothing is drawn.
 *
 * "Acknowledge all before <day>" first asks which cards: this view's, or every view's (the numbers
 * are the server's, read when the choice opens). Nothing is drawn as done before the server said so;
 * a call that fails says why inside the choice, which stays open (under it the words would be hidden).
 *
 * A press the sweep made on a card that then did not go (an Acknowledge the server refused, a
 * decision's answer that was not sent) is said here too, with a key back to that card: the sweep has
 * moved on, so the card's own line is out of sight (useThreadSweep.ts).
 *
 * A line that leaves with the key he pressed in it (the Undo, a line's Dismiss) hands the focus on,
 * never to the page (useThreadSweepLineLeft.ts).
 *
 * A line he has seen never leaves by itself or by his press, nor changes its height: the row stands
 * above every card, so each px of it moves them all (2026-12-23, the user: the page is static, what he
 * pressed only greys). So the decisions key and the older cards' line stay for the visit, greyed at
 * none ("0 decisions open"), the line of an acknowledged batch is the older line with other words and its
 * Undo in the key's place, and an Undo whose time is over stays, greyed. (A failure, and what an Undo
 * could not bring back as it was, are news: they lie over the top of the list and move nothing in it.)
 * Guard: tests/e2e/browser/thread-sweep-still.spec.ts.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ackSweepOlder, fetchSweepOlder, undoSweepOlder } from '@/api/org-threads-sweep';
import { ICON_ARROW_DOWN, ICON_CHECK } from '@/components/common/Icons';
import { NoticeClose } from '@/components/common/NoticeClose';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { log } from '@/utils/log';
import { ackBeforeLabel, decisionsWords, olderWords } from '../../../../src/core/org/thread-sweep';
import { ACK_WORD } from './stay-words';
import { SWEEP_OLDER_KEY, SWEEP_RUN_KEY } from './thread-sweep-frame';
import { NOTHING_TO_ACK, OLDER_SCOPE_NOTE, OLDER_UNDO_MS, REFUSED_BACK, ackOlderKey, countKeyName, olderCards, olderScopes, refusedWords, undoneWords } from './thread-sweep-page-model';
import { failureWords, undoGone } from './thread-write-failure';
import { useThreadSweepLineLeft } from './useThreadSweepLineLeft';
import type { ThreadSweep } from './useThreadSweep';
import '@/styles/org-rail.css';
import '@/styles/thread-sweep.css';

/** A batch of older cards he acknowledged: what its Undo names, and how many cards it read. */
interface Batch { id: string; cards: number; gone?: true }

/** The sweep draws its count: the switch on, the list read, and a node to count for. Pure. */
export const sweepDrawn = (sweep: ThreadSweep): boolean => sweep.on && !!sweep.node;

export function ThreadSweepBar({ sweep }: { sweep: ThreadSweep }) {
  if (!sweepDrawn(sweep) || !sweep.node) return null;
  // Another node's list starts with no batch and no failure of the last one.
  return <SweepBar key={sweep.node} sweep={sweep} node={sweep.node} />;
}

/** `on` now, or at any draw before in this visit. */
function useOnceDrawn(on: boolean): boolean {
  const [was, setWas] = useState(on);
  if (on && !was) setWas(true);
  return on || was;
}

function SweepBar({ sweep, node }: { sweep: ThreadSweep; node: string }) {
  const { words } = sweep;
  const decisionsLine = useOnceDrawn(!!words.open);
  const olderLine = useOnceDrawn(sweep.older > 0);
  // What an Undo brought back, said until the list has it: the line never reads 0 in between.
  const [brought, setBrought] = useState(0);
  if (brought && sweep.older) setBrought(0);
  /** The older cards of this view when the batch was made: the batch may be every view's. */
  const inView = useRef(0);
  const [batch, setBatch] = useState<Batch | null>(null);
  // Why the Undo of the batch did not go (the choice says its own failure inside itself: OlderLine).
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What an Undo had to open again, and what it could not bring back (undoneWords), said under the line until his next press there.
  const [undone, setUndone] = useState<string | null>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  // A line that leaves with the key he pressed in it: the focus goes on to what the bar draws now.
  const lineLeft = useThreadSweepLineLeft(barRef);
  // Its Undo is his as long as the server keeps the batch; the line itself stays until he leaves the view.
  useEffect(() => {
    if (!batch || batch.gone) return undefined;
    const id = window.setTimeout(() => setBatch({ ...batch, gone: true }), OLDER_UNDO_MS);
    return () => window.clearTimeout(id);
  }, [batch]);
  // The key he pressed is gone (the choice, once the batch is made): the line that says what happened
  // takes the focus, never the page. (An Undo that can no longer be taken stays, greyed, with his focus.)
  const batchId = batch?.id;
  useEffect(() => { if (batchId) doneRef.current?.focus({ preventScroll: true }); }, [batchId]);
  const undo = async () => {
    if (!batch || batch.gone || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const took = await undoSweepOlder(batch.id);
      setBatch(null);
      setBrought(Math.min(took.cards, inView.current));
      setUndone(undoneWords(took.cards, took.gone, took.reopened));
      // The Undo left with its line: the cards it brought back have their line again, which takes the focus once drawn.
      lineLeft(took.cards > 0);
    } catch (err) {
      log.warn('threads', 'the undo of an acknowledged batch of older cards failed', { taskId: node, batch: batch.id, error: err instanceof Error ? err.message : String(err) });
      setFailure(failureWords(err));
      // The server keeps the batch no more: no Undo is left to offer.
      if (undoGone(err)) setBatch({ ...batch, gone: true });
    } finally {
      setBusy(false);
    }
  };
  // Its Undo over and cards older again: the line is theirs, with a key to press (once he read why an Undo did not go).
  const doneLine = batch && !(batch.gone && sweep.older > 0 && !failure) ? batch : null;
  return (
    <div ref={barRef} className={decisionsLine ? 'thread-sweep has-decisions' : 'thread-sweep'} data-testid="thread-sweep">
      <div className="thread-sweep-top">
        {/* The decisions that are open: a key of their own and the first thing the row says, before
            the count key or the words that stand in its place. Always this one place in the row, so
            the key stays the same element (and keeps his focus) when the count key gives way to the
            words or comes back. */}
        {decisionsLine && <span className="thread-sweep-open" data-testid="thread-sweep-open"><DecisionsKey sweep={sweep} /></span>}
        {/* The count and its note are one part of the line: in a row of the middle widths, under a
            decisions key, they are the line under it, the row's whole width (thread-list-bar.css). */}
        <span className="thread-sweep-count">
          {words.key
            ? <button type="button" className="btn btn-sm" data-testid="thread-sweep-key" {...{ [SWEEP_RUN_KEY]: 'count' }} aria-label={countKeyName(words.key)} title={countKeyName(words.key)} onClick={sweep.next}>{words.key}<span className="thread-sweep-go">{ICON_ARROW_DOWN}</span></button>
            : <span className="thread-sweep-said" data-testid="thread-sweep-said">{ICON_CHECK}{words.said}</span>}
          <span className="thread-sweep-note" role="status" data-testid="thread-sweep-note">{sweep.note && <>{sweep.note}{sweep.note !== NOTHING_TO_ACK && <>{' · '}<kbd className="wn-key">Space</kbd> scrolls</>}</>}</span>
        </span>
      </div>
      {doneLine ? (
        <p ref={doneRef} className="thread-sweep-older thread-sweep-older-ask" data-testid="thread-sweep-older-done" tabIndex={-1}>
          <span className="thread-sweep-said thread-sweep-words" data-testid="thread-sweep-older-done-words">{ICON_CHECK}{ACK_WORD} {olderCards(doneLine.cards)}</span>
          <button type="button" className="btn btn-link btn-link-inline" data-testid="thread-sweep-undo" aria-disabled={busy || doneLine.gone || undefined} aria-busy={busy || undefined} title={doneLine.gone ? 'Too late to undo' : undefined} onClick={() => void undo()}>Undo</button>
        </p>
      ) : olderLine && (
        <OlderLine node={node} older={sweep.older || brought} day={sweep.day} onPress={() => setUndone(null)} onDone={(b) => { inView.current = sweep.older; setFailure(null); setBatch(b); }} />
      )}
      {/* What went wrong or came back otherwise is news, not a line of the row: it lies over the top of the list
          till he closes it or presses there again, and no card gives way to it (thread-sweep.css). */}
      {(sweep.refused || (undone && !doneLine) || (failure && doneLine)) && (
        <div className="thread-sweep-news">
          {sweep.refused && (
            <p className="thread-sweep-refused" role="alert" data-testid="thread-sweep-refused">
              <span className="org-thread-error thread-sweep-words thread-sweep-refused-words" data-testid="thread-sweep-refused-words" title={sweep.refused.title}>{refusedWords(sweep.refused.title, sweep.refused.press)}</span>
              <button type="button" className="btn btn-sm" data-testid="thread-sweep-refused-back" onClick={sweep.back}>{REFUSED_BACK}</button>
              <NoticeClose onClose={() => { sweep.dismissRefused(); lineLeft(); }} label="Dismiss: the card keeps its own line" testId="thread-sweep-refused-close" />
            </p>
          )}
          {undone && !doneLine && (
            <p className="thread-sweep-undone" role="status" data-testid="thread-sweep-undone">
              <span className="thread-sweep-words" data-testid="thread-sweep-undone-words">{undone}</span>
              <NoticeClose onClose={() => { setUndone(null); lineLeft(); }} testId="thread-sweep-undone-close" />
            </p>
          )}
          {/* Why the Undo did not happen, until his next press or its close. */}
          {failure && doneLine && <SweepFailure why={failure} testId="thread-sweep-failure" onClose={() => { setFailure(null); lineLeft(); }} />}
        </div>
      )}
    </div>
  );
}

/** "1 decision open", greyed at none (its words a span: the key gives way with an ellipsis in a line too narrow, thread-sweep.css): to the next card that waits on his decision, whatever is unseen on it (useThreadSweep.ts nextDecision). */
function DecisionsKey({ sweep }: { sweep: ThreadSweep }) {
  return <button type="button" className="btn btn-link btn-link-inline" data-testid="thread-sweep-decisions" {...{ [SWEEP_RUN_KEY]: 'decisions' }} aria-disabled={!sweep.words.open || undefined} onClick={sweep.nextDecision}><span className="thread-sweep-open-words">{sweep.words.open ?? decisionsWords(0)}</span></button>;
}

/** Why a press on the bar's line did not happen: one line under the Undo (its words a span, cut as every line of the row is: thread-sweep.css), whole inside the choice. */
function SweepFailure({ why, testId, className = '', onClose }: { why: string; testId: string; className?: string; onClose?: () => void }) {
  return <p className={`org-thread-error ${className}`.trim()} role="alert" data-testid={testId}><span className="thread-sweep-words">{why}</span>{onClose && <NoticeClose onClose={onClose} testId={`${testId}-close`} />}</p>;
}

/** Up and Down move the focus between the rows of the choice, as in every menu. */
function rowKeys(e: KeyboardEvent<HTMLDivElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')];
  const at = rows.indexOf(e.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
  if (!rows.length) return;
  e.preventDefault();
  rows[(at + (e.key === 'ArrowDown' ? 1 : rows.length - 1) + rows.length) % rows.length]!.focus({ preventScroll: true });
}

/** "18 older cards not marked" and its key "Acknowledge all before Dec 14" (two wholes, a gap between them: thread-sweep.css), and the choice of which cards its press reads. */
function OlderLine({ node, older, day, onPress, onDone }: { node: string; older: number; day: string; onPress: () => void; onDone: (b: Batch) => void }) {
  const [open, setOpen] = useState(false);
  // On a phone the choice's keys take the finger's size (is-phone-layer, as every portalled layer with family keys).
  const phone = usePhoneLayout();
  const [busy, setBusy] = useState(false);
  // Why the last press of a choice did not happen: said inside the choice, gone when it closes.
  const [failure, setFailure] = useState<string | null>(null);
  // The server's own numbers, read when the choice opens: this view's, and every view's.
  const [counts, setCounts] = useState<{ node: number; all: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // The choice starts at the line's own left edge and stays over this list (never flipped out over the chat beside it).
  const placement = useMenuPlacement(open, btnRef, menuRef, { align: 'start', edgeOverflow: 'clamp', minHeight: 160, onAnchorLost: () => setOpen(false) });
  const shut = () => { setOpen(false); btnRef.current?.focus({ preventScroll: true }); };
  useOverlayLayer({ open, refs: [menuRef, btnRef], onClose: (reason) => { if (reason === 'escape') shut(); else setOpen(false); } });
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setCounts(null);
    setFailure(null);
    fetchSweepOlder(node)
      .then((r) => { if (live) setCounts({ node: r.node, all: r.all }); })
      .catch((err: unknown) => log.warn('threads', 'the count of older cards could not be read', { taskId: node, error: err instanceof Error ? err.message : String(err) }));
    return () => { live = false; };
  }, [open, node]);
  const label = ackBeforeLabel(day);
  // One scope alone is no choice: the popover is a confirm, what the press reads in a line and the
  // act as the primary key beside Cancel (2026-12-23: drawn as a single row it read as a description,
  // and Cancel was the only thing that looked like a key). Two scopes stay the rows of a menu.
  const scopes = olderScopes(counts?.node ?? older, counts?.all ?? null);
  const only = scopes.length === 1 ? scopes[0]! : null;
  const confirm = !!only;
  // The first choice takes the focus (the confirm's primary key): the keyboard is in the choice, Escape
  // hands it back to the line. Again when the server's numbers turn the rows into the confirm or back,
  // which takes the key that had it away.
  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>('button[data-scope]')?.focus({ preventScroll: true });
  }, [open, confirm]);
  const press = async (scope: 'node' | 'all') => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const made = await ackSweepOlder(scope, node);
      setOpen(false);
      onDone({ id: made.batch, cards: made.cards });
    } catch (err) {
      log.warn('threads', 'acknowledging the older cards failed', { taskId: node, scope, error: err instanceof Error ? err.message : String(err) });
      setFailure(failureWords(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <p className="thread-sweep-older thread-sweep-older-ask" data-testid="thread-sweep-older">
      <span className="thread-sweep-words thread-sweep-older-words" data-testid="thread-sweep-older-words">{olderWords(older)}</span>
      <button ref={btnRef} type="button" className="btn btn-link btn-link-inline" data-testid="thread-sweep-older-ack" {...{ [SWEEP_OLDER_KEY]: '' }} aria-haspopup="dialog" aria-expanded={open} aria-disabled={!older || undefined} onClick={() => { if (!older) return; onPress(); setOpen(!open); }}>{label}</button>
      {open && createPortal(
        <div ref={menuRef} className={`org-answer-menu thread-sweep-scope wn-overlay${phone ? ' is-phone-layer' : ''}`} role="dialog" aria-label={label} data-testid="thread-sweep-scope" style={menuPlacementStyle(placement)} onPointerDown={(e) => e.stopPropagation()}>
          <div className="thread-sweep-scope-label">{label}</div>
          {only ? (
            <p className="thread-sweep-scope-one" data-testid="thread-sweep-scope-one">
              <span className="thread-sweep-scope-what">{only.what}</span>
              <span className="thread-sweep-scope-why">{only.note}</span>
            </p>
          ) : (
            // The rows are the family's menu rows (a quiet full-width key with role=menuitem: lit where the keyboard or the pointer is, buttons.css).
            // A row whose press is on its way stays a row (never `disabled`: that would drop the keyboard's focus out of the choice); a second press does nothing.
            <div className="thread-sweep-scope-rows" role="menu" aria-label={label} onKeyDown={rowKeys}>
              {scopes.map((s) => (
                <button key={s.scope} type="button" role="menuitem" className="btn btn-block btn-ghost thread-sweep-scope-row" data-testid="thread-sweep-scope-row" data-scope={s.scope} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => void press(s.scope)}>
                  <span className="thread-sweep-scope-what">{s.what}</span>
                  <span className="thread-sweep-scope-why">{s.note}</span>
                </button>
              ))}
            </div>
          )}
          {failure && <SweepFailure why={failure} testId="thread-sweep-scope-failure" className="thread-sweep-scope-failure" />}
          <p className="thread-sweep-scope-said">{OLDER_SCOPE_NOTE}</p>
          <div className="thread-sweep-scope-acts">
            <button type="button" className={`btn btn-sm${only ? ' btn-ghost' : ''}`} data-testid="thread-sweep-scope-cancel" onClick={shut}>Cancel</button>
            {/* The confirm's key is the family's primary; while its press is on its way it stays a key (never `disabled`, as the rows). */}
            {only && <button type="button" className="btn btn-sm btn-primary" data-testid="thread-sweep-scope-confirm" data-scope={only.scope} aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => void press(only.scope)}>{ackOlderKey(counts?.node ?? older)}</button>}
          </div>
        </div>,
        document.body,
      )}
    </p>
  );
}
