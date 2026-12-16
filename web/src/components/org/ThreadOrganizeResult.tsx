/**
 * What a run of Organize changed, each change with its own way back (experiment threads_organize;
 * drawn inside the run's panel, ThreadOrganizeRun.tsx, once no call is out). Short until he opens it:
 *
 *   Undo all       takes back what can be taken back, one write at a time, and says beside it,
 *                  before he presses, what it cannot: a request to agents this run sent, the merge
 *                  proposals of this run that stay listed, the ones of them he applied (Split back
 *                  each), an Outdated mark a close took off. The merges are read from the node's
 *                  live list and counted only when this run proposed them;
 *   Each change    closed when the run ends ("Each change (5)"); open, the rows:
 *     a compact    "Combined 3 replies: <title>" with Undo (the Compact routes' undo, naming the
 *                  record this run wrote); combined again since, the row says so and has no key;
 *     a close      the closed threads by title, the first few and "Show all 12", each with Reopen
 *                  (through the server's own check) while the close is still Organize's; reopened,
 *                  closed again, merged or moved since, the row says so and has no key, in the
 *                  page's words when its list shows it and in the server's when the server refused;
 *     kept         the threads the model kept open, with why;
 *   the merges     what is left to check and what he merged, with the key that opens them under
 *                  the result.
 *
 * A write that did not go is said on its own row and its key stays. Nothing here marks anything seen.
 */
import { useId } from 'react';
import { DisclosureButton } from '@/components/controls';
import { CardWriteFailure, type WriteHow } from './thread-write-failure';
import { CLOSED_SHOWN, closeSinceWords, countOf, eachChangeWords, showAllWords, undoAllNote } from './thread-organize-model';
import type { OrganizeRun, UndoMark } from './thread-organize-run';
import { closeKey, closeNowOf, compactKey, readsMerges, outdatedDropped, proposalsOf, refusedWords, requestSent, runMerges, undoLeft, undoable } from './thread-organize-undo';
import type { OrganizeRunHandle } from './useThreadOrganize';
import { mergeCounts, type OrganizeMergesHandle } from './useThreadOrganizeMerges';

/**
 * One change and its way back: the key, "Undone" once it went, and in the key's place what says
 * there is nothing left to take back: the server's own sentence when it refused (`refused`), else
 * what the page's list shows (`since`). Under the row, why a write did not go.
 */
function ChangeRow({ words, mark, act, done, busyWords, how, since, onAct, testId, thread }: { words: string; mark: UndoMark | undefined; act: string; done: string; busyWords: string; how: WriteHow; since?: string | null; onAct: () => void; testId: string; thread: string }) {
  const failed = typeof mark === 'object' && 'failed' in mark ? mark.failed : null;
  const refused = refusedWords(mark);
  const state = mark === 'done' ? 'done' : mark === 'busy' ? 'busy' : refused ? 'refused' : since ? 'since' : failed ? 'failed' : undefined;
  return (
    <li className="org-organize-change" data-testid={testId} data-thread-id={thread} data-undo={state}>
      <span className="org-organize-change-words">{words}</span>
      {mark === 'done'
        ? <span className="org-organize-change-done" data-testid={`${testId}-done`}>{done}</span>
        : refused
          ? <span className="org-organize-change-done org-organize-change-refused" data-testid={`${testId}-refused`}>{refused}</span>
        : since && mark !== 'busy'
          ? <span className="org-organize-change-done" data-testid={`${testId}-since`}>{since}</span>
          : <button type="button" className="btn btn-sm" disabled={mark === 'busy'} aria-busy={mark === 'busy' || undefined} aria-label={`${act}: ${words}`} data-testid={`${testId}-key`} onClick={onAct}>{mark === 'busy' ? busyWords : act}</button>}
      {/* A write that did not go, on the row of the change he pressed: the card family's own failure line (thread-write-failure.tsx). */}
      {failed && !since && !refused && <span className="org-organize-change-failed" data-testid={`${testId}-failed`}><CardWriteFailure failure={{ how, why: failed }} /></span>}
    </li>
  );
}

/** `m`: the node's merges as the panel read them (useThreadOrganizeMerges.ts). */
export function ThreadOrganizeResult({ run, handle, m }: { run: OrganizeRun; handle: OrganizeRunHandle; m: OrganizeMergesHandle }) {
  const { compacts, closes, kept } = undoable(run);
  const left = undoLeft(run, handle.threads);
  // The merges of the node as its live list has them; until it is read, what the step answered.
  const merges = readsMerges(run) ? (m.loaded ? mergeCounts(m.rows) : { proposed: proposalsOf(run), merged: 0 }) : { proposed: 0, merged: 0 };
  // What Undo all leaves of THIS run: its own proposals and the ones of them he applied, never a pair of an earlier run.
  const own = runMerges(run, m.loaded ? m.rows : null);
  const dropped = outdatedDropped(run);
  const note = undoAllNote({ compacts: left.compacts.length, closes: left.closes.length, any: compacts.length + closes.length > 0, sent: requestSent(run), proposals: own.proposed, merged: own.merged, outdated: dropped });
  const undoing = Object.values(run.undo).some((mark) => mark === 'busy');
  const more = closes.length > CLOSED_SHOWN;
  const shown = more && !run.allClosed ? closes.slice(0, CLOSED_SHOWN) : closes;
  const dom = useId();
  const changes = compacts.length + closes.length;
  const mergesRow = merges.proposed > 0 || merges.merged > 0 || run.merges;
  if (!changes && !kept.length && !mergesRow) return null;
  return (
    <div className="org-organize-result" data-testid="thread-organize-result">
      {note && (
        <div className="org-organize-undo-all">
          <span className="org-organize-undo-note" id={`${dom}-undo-note`} data-testid="thread-organize-undo-note">{note}</span>
          <button type="button" className="btn btn-sm" disabled={undoing || (!left.compacts.length && !left.closes.length)} aria-describedby={`${dom}-undo-note`} data-testid="thread-organize-undo-all" onClick={handle.undoAll}>Undo all</button>
        </div>
      )}
      {(changes > 0 || kept.length > 0) && (
        <div className="org-organize-each">
          <DisclosureButton expanded={run.changes} aria-controls={`${dom}-each`} data-testid="thread-organize-each" onClick={() => handle.show('changes', !run.changes)}>{eachChangeWords(changes, kept.length)}</DisclosureButton>
        </div>
      )}
      {run.changes && (
        <div className="org-organize-each-list" id={`${dom}-each`} data-testid="thread-organize-each-list">
          {compacts.length > 0 && (
            <ul className="org-organize-changes" aria-label="Replies combined" data-testid="thread-organize-compacts">
              {compacts.map((c) => (
                <ChangeRow key={c.thread} thread={c.thread} testId="thread-organize-compact" words={`Combined ${countOf(c.parts, 'reply', 'replies')}: ${c.title}`} mark={run.undo[compactKey(c.thread)]} act="Undo" done="Undone" busyWords="Undoing…" how="undo" onAct={() => handle.undoCompact(c.thread)} />
              ))}
            </ul>
          )}
          {closes.length > 0 && (
            <div className="org-organize-closed">
              <p className="org-organize-result-head">
                {`Closed ${countOf(closes.length, 'thread', 'threads')} you had seen`}
                {dropped > 0 && <span data-testid="thread-organize-outdated-dropped">{`${dropped} of them ${dropped === 1 ? 'was' : 'were'} marked Outdated: Reopen does not bring the mark back`}</span>}
              </p>
              <ul className="org-organize-changes" id={`${dom}-closed`} aria-label="Threads closed" data-testid="thread-organize-closes">
                {shown.map((c) => (
                  <ChangeRow key={c.thread} thread={c.thread} testId="thread-organize-close" words={c.title} mark={run.undo[closeKey(c.thread)]} act="Reopen" done="Reopened" busyWords="Reopening…" how="reopen" since={closeSinceWords(closeNowOf(run, c.thread, handle.threads))} onAct={() => handle.reopen(c.thread)} />
                ))}
              </ul>
              {more && (
                <div className="org-organize-more">
                  <span className="org-organize-more-count">{`${shown.length} of ${closes.length} shown`}</span>
                  <DisclosureButton expanded={run.allClosed} aria-controls={`${dom}-closed`} data-testid="thread-organize-show-all" onClick={() => handle.show('closed', !run.allClosed)}>{showAllWords(closes.length, run.allClosed)}</DisclosureButton>
                </div>
              )}
            </div>
          )}
          {kept.length > 0 && (
            <div className="org-organize-kept" data-testid="thread-organize-kept">
              <p className="org-organize-result-head">{`Kept ${countOf(kept.length, 'thread', 'threads')} open`}</p>
              <ul className="org-organize-changes" aria-label="Threads kept open">
                {kept.slice(0, CLOSED_SHOWN).map((k) => <li key={k.thread} className="org-organize-change is-kept"><span className="org-organize-change-words">{k.title}</span><span className="org-organize-change-why">{k.why}</span></li>)}
                {kept.length > CLOSED_SHOWN && <li className="org-organize-change is-kept"><span className="org-organize-change-why">{`and ${kept.length - CLOSED_SHOWN} more`}</span></li>}
              </ul>
            </div>
          )}
        </div>
      )}
      {mergesRow && (
        <div className="org-organize-merges-row">
          {/* Open, the list under it says how many are left and that nothing merges by itself: the row only names it. */}
          <span className="org-organize-change-words" data-testid="thread-organize-merges-words">
            {run.merges ? 'Merges' : merges.proposed > 0 ? `${countOf(merges.proposed, 'merge', 'merges')} to check: nothing merges until you apply` : `${countOf(merges.merged, 'merge', 'merges')} applied: Split back takes one back`}
          </span>
          <DisclosureButton expanded={run.merges} data-testid="thread-organize-review" onClick={() => handle.show('merges', !run.merges)}>{run.merges ? 'Hide the merges' : 'Review'}</DisclosureButton>
        </div>
      )}
    </div>
  );
}
