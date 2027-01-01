/**
 * The fold the session timeline draws around finished work: ProcessFoldRow, one
 * "Received 3 messages · Ran 2 tools ›" row for every stretch of quiet
 * steps between two things the person reads (finished steps, messages sent and
 * received, a turn's work before its answer, whole turns that needed nothing;
 * turn-shape.ts), its line counting what came in, went out and ran (fold-steps.ts).
 * It starts folded and remembers an open state for the page, so a fold the
 * reader opened stays open when its rows remount: when the turn ends, when
 * history is fetched again, after a reconnect.
 */
import { createContext, memo, useCallback, useContext, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { InFoldBody, InStepList } from './fold-body-context';
import { DisclosureChevron } from '@/components/controls';
import '@/styles/turn-folds.css';
import { foldFailureWords, type FoldFailures } from './fold-rows';
import { EMPTY_FOLD_PHRASE } from './fold-steps';
import '@/styles/step-rows.css';

// Open folds, for the page (a remount keeps a fold the reader opened open), and
// openable from outside: a jump to a pinned row inside a closed fold opens it
// first, since a folded row is not rendered and could not be landed on.
const opened = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const notify = () => { for (const fn of listeners) fn(); };

/** Open one fold, and tell every row of it. */
export function openTurnFold(key: string): void {
  opened.add(key);
  notify();
}

/**
 * Folds one panel's timeline opened for its reader (fold-reader-hold.ts): open in
 * that panel only, so another panel on the same session, scrolled elsewhere,
 * never grows under its own reader. The timeline adds to it during its render,
 * before the fold's row renders, so nobody needs telling.
 */
export const ReaderOpenedFolds = createContext<Set<string> | null>(null);

/**
 * The running turn's row took another key (its first saved row came in after the stream,
 * say): it keeps the open state the reader gave it. Called during the timeline's render,
 * before the row renders, so nobody needs telling.
 */
export function carryTurnFold(from: string, to: string): void {
  if (from !== to && opened.has(from)) opened.add(to);
}

/** The fold takes in a live row the reader had open (opened-live-rows.ts): called during the timeline's render, as carryTurnFold is. */
export function openTurnFoldAsDrawn(key: string): void {
  opened.add(key);
}

/** Test seam. */
export function _clearTurnFolds(): void {
  opened.clear();
  notify();
}

/** The fold keys the timeline uses, so it can name the fold a row sits in. */
export const processFoldKey = (foldId: string) => `process:${foldId}`;
export const turnFoldKey = (foldId: string) => `turn:${foldId}`;
/** A row of the session's words inside a fold (StepRows.tsx FoldedWordsRow), by its row id. */
export const wordsFoldKey = (rowId: string) => `words:${rowId}`;

/** Whether the fold of this key is open now: for the page, or for this panel's reader. */
export const foldIsOpen = (key: string, forReader: Set<string> | null): boolean => opened.has(key) || !!forReader?.has(key);

export function useTurnFold(key: string): [boolean, () => void] {
  const forReader = useContext(ReaderOpenedFolds);
  const snapshot = () => foldIsOpen(key, forReader);
  const open = useSyncExternalStore(subscribe, snapshot, snapshot);
  const toggle = useCallback(() => {
    if (opened.has(key) || forReader?.has(key)) { opened.delete(key); forReader?.delete(key); } else opened.add(key);
    notify();
  }, [key, forReader]);
  return [open, toggle];
}

/**
 * `foldKey` defaults to the process fold's; a whole turn's steps before its
 * answer use the same row under turnFoldKey. `failed` puts the count of failed calls (and,
 * apart, of the runtime's error lines) in the header, so a folded failure is never silent.
 */
export function ProcessFoldRow({ foldId, phrase, lead, children, foldKey, failed = 0, testId = 'process-fold', running = false, findMembers }: {
  foldId: string; phrase: string;
  /** Before the steps: how long the turn worked ("Worked for 2m 16s"), or "Working" while it runs. */
  lead?: string; children: ReactNode; foldKey?: string; failed?: number | FoldFailures; testId?: string;
  /** A step inside is still running (the live turn): the row breathes like a running tool run.
   *  Shut, the line is all it shows: no current step under it; a click opens the steps, which
   *  keep updating. The running command stays hidden too, so a shut fold is always one line. */
  running?: boolean;
  /** The saved rows it holds (space-separated ids), REQUIRED of every fold: the find bar
   *  counts them as drawn while the fold is shut, and opens it to land on them
   *  (PageFind openRunsOf). `undefined` only for a fold of no saved row. */
  findMembers: string | undefined;
}) {
  const [open, toggle] = useTurnFold(foldKey ?? processFoldKey(foldId));
  const failedWords = foldFailureWords(failed);
  // A turn's fold that holds only reasoning says how long it worked and nothing more:
  // "Thinking" is the thinking row's own word, never a second line's (thinking-once.spec).
  const label = lead && phrase === EMPTY_FOLD_PHRASE ? '' : phrase;
  return (
    <ProcessFoldLine foldId={foldId} open={open} onToggle={toggle} testId={testId} lead={lead} label={label} failedWords={failedWords} running={running} findMembers={findMembers}>
      {open && <div className="process-fold-body"><InFoldBody.Provider value><InStepList.Provider value>{children}</InStepList.Provider></InFoldBody.Provider></div>}
    </ProcessFoldLine>
  );
}

/**
 * The fold's line, drawn for what it says: every prop is a plain value, and a shut fold hands it no
 * steps. The chat draws on each streamed word and hands every fold its steps and its failures as new
 * objects, so each shut line above was drawn again for each word.
 */
const ProcessFoldLine = memo(function ProcessFoldLine({ foldId, open, onToggle, testId, lead, label, failedWords, running, findMembers, children }: {
  foldId: string; open: boolean; onToggle: () => void; testId: string; lead: string | undefined; label: string; failedWords: string; running: boolean; findMembers: string | undefined; children: ReactNode;
}) {
  return (
    <FoldRow open={open} onToggle={onToggle} testId={testId} attrs={{ 'data-fold-id': foldId, ...(running ? { 'data-running': 'true' } : {}), ...(findMembers ? { 'data-find-members': findMembers } : {}) }}
      head={<>
        {lead && <span className="tool-run-lead" data-testid="turn-fold-lead">{lead}{label && <span className="tool-run-sep" aria-hidden="true"> · </span>}</span>}
        {label && <span className="tool-run-label" title={lead ? `${lead} · ${label}` : label}>{label}</span>}
        {failedWords && <span className="tool-run-fail">{failedWords}</span>}
        {running && <span className="tool-run-live-dot" />}
      </>}>
      {children}
    </FoldRow>
  );
});

/**
 * What a fold row draws of its children if it mounts now: all of them when it is open (for the
 * page, or for this panel's reader), nothing when shut or when `element` is no fold row. For the
 * timeline, which must know in its own render what the commit brings (hooks/useRowPresence.ts
 * drawsRow); true of the moment only, a fold opens and shuts without telling the timeline.
 * The words row inside a fold answers the same for itself (StepRows.tsx drawnWordsBody).
 */
export function drawnFoldBody(element: ReactElement, forReader: Set<string> | null): ReactNode {
  if (element.type !== ProcessFoldRow) return null;
  const { foldId, foldKey, children } = element.props as { foldId: string; foldKey?: string; children?: ReactNode };
  return foldIsOpen(foldKey ?? processFoldKey(foldId), forReader) ? children : null;
}

/**
 * The one folded line of the transcript: the small chevron and grey words, the whole row the
 * button, what it holds under it when open. A turn's steps (ProcessFoldRow) and the tasks a
 * reply is about (message-about.tsx) both draw it, so they look and click alike.
 */
export function FoldRow({ open, onToggle, testId, className, attrs, head, children }: {
  open: boolean; onToggle: () => void; testId: string; className?: string;
  attrs?: Record<string, string>; head: ReactNode; children?: ReactNode;
}) {
  return (
    <div className={`tool-run-row process-fold${className ? ` ${className}` : ''}`} data-testid={testId} data-open={open ? 'true' : 'false'} {...attrs}>
      <button type="button" data-choice-exempt="transcript fold row: the whole row is the button, drawn by the one step-row rule (step-rows.css)" className="tool-run-toggle" aria-expanded={open} onClick={onToggle}>
        <DisclosureChevron open={open} className="tool-run-chevron process-fold-chevron" />
        {head}
      </button>
      {children}
    </div>
  );
}

/**
 * Inside an opened fold: where a turn ended with the acknowledgement line
 * alone (turn-end-marker.ts), the line itself, small. Nothing is behind it.
 */
export function NoActionMark() {
  return (
    <div className="tool-run-row no-action-mark" data-testid="no-action-mark">
      <span className="tool-run-label">Acknowledged</span>
    </div>
  );
}
