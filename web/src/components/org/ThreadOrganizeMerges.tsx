/**
 * The merges of a node's Threads (experiment threads_organize), a section of the Organize panel
 * (ThreadOrganizeRun.tsx): each merge that can still be undone, with both titles and its Undo. The AI
 * merges (a run, or a session); nothing here merges two threads. They are the server's list, so they are
 * here after a reload too, and each merge has the same Undo on its card (ThreadUndoLine.tsx).
 *
 * An Undo the server refuses (the kept thread now waits on his decision) says the server's sentence
 * on that row and stays. The list is read when the panel first needs it (ThreadOrganizeRun.tsx) and
 * after each change (useThreadOrganizeMerges.ts): loading and a failure with Retry are said, never an
 * empty section.
 */
import { EmptyState, LoadingState } from '../common/EmptyState';
import { mergesHeadWords } from './thread-organize-model';
import { CardWriteFailure } from './thread-write-failure';
import { pairKey, type MergeRow, type OrganizeMergesHandle } from './useThreadOrganizeMerges';

function Merge({ row, onUndo }: { row: MergeRow; onUndo: () => void }) {
  const busy = !!row.busy;
  const { title, intoTitle } = row.m;
  return (
    <li className="org-organize-pair" data-testid="thread-organize-pair" data-from={row.pair.from} data-into={row.pair.into}>
      <div className="org-organize-pair-said">
        <p className="org-organize-pair-titles"><strong>{title}</strong> into <strong>{intoTitle}</strong></p>
        {/* An Undo that did not go, in the server's words: the card family's own failure line. */}
        {row.why && <span className="org-organize-pair-refused" data-testid="thread-organize-pair-refused"><CardWriteFailure failure={{ how: 'other', why: row.why }} /></span>}
      </div>
      <div className="org-organize-pair-keys">
        <span className="org-organize-change-done" data-testid="thread-organize-pair-merged">Merged</span>
        <button type="button" className="btn btn-sm" disabled={busy} aria-busy={busy || undefined} aria-label={`Undo the merge of "${title}" into "${intoTitle}"`} data-testid="thread-organize-merge-undo" onClick={onUndo}>Undo</button>
      </div>
    </li>
  );
}

/** `m`: the node's merges, read by the panel that draws this (one read for the result's counts and this list). */
export function ThreadOrganizeMerges({ m }: { m: OrganizeMergesHandle }) {
  // The read after his Undo of the last one never puts "Loading" in place of what the list says.
  const reading = m.loading && !m.rows.length && !m.undone.length;
  return (
    <section className="org-organize-merges" aria-label="Merges" aria-busy={reading || undefined} data-testid="thread-organize-merges">
      <p className="org-organize-result-head"><strong>{mergesHeadWords(m.rows.length)}</strong></p>
      {reading && <LoadingState size="row" className="org-organize-merges-said" testId="thread-organize-merges-loading" />}
      {m.error && (
        <div className="org-organize-menu-note is-failed" role="alert" data-testid="thread-organize-merges-failed">
          <span>{m.error}</span>
          <button type="button" className="btn btn-sm" onClick={m.load}>Retry</button>
        </div>
      )}
      {!reading && !m.error && !m.rows.length && <EmptyState size="row" className="org-organize-merges-said" title="No merge is left to undo." testId="thread-organize-merges-none" />}
      {m.rows.length > 0 && (
        <ul className="org-organize-pairs">
          {m.rows.map((row) => { const key = pairKey(row.pair); return <Merge key={key} row={row} onUndo={() => m.undo(key)} />; })}
        </ul>
      )}
    </section>
  );
}
