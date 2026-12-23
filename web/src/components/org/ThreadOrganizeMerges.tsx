/**
 * The merges of a node's Threads (experiment threads_organize), a section of the Organize panel
 * (ThreadOrganizeRun.tsx), never rows growing inside the menu:
 *
 *   proposed   each pair with both titles, how sure the read was and why they are one subject, what
 *              he keeps, and its own Apply and Skip; under them "Apply all (n)" once two or more can
 *              be applied (a pair just refused is left out of it, and of its count);
 *   merged     after the proposals, the merges he applied that can still be split back, each with
 *              "Split back". They are the server's list, so they are here after a reload too.
 *
 * Nothing merges without his press. A pair the server refuses at his Apply (its thread now waits on
 * his decision, a card changed since) says the server's sentence on that pair and stays. The lists
 * are read from the server when the panel first needs them (ThreadOrganizeRun.tsx) and after each
 * change (useThreadOrganizeMerges.ts): loading and a failure with Retry are said, never an empty section.
 */
import { EmptyState, LoadingState } from '../common/EmptyState';
import { APPLY_ALL_FROM, MERGES_NOTE, applyAllWords, mergesHeadWords, proposalWords } from './thread-organize-model';
import { CardWriteFailure } from './thread-write-failure';
import { mergeCounts, pairKey, type MergeRow, type OrganizeMergesHandle } from './useThreadOrganizeMerges';

function Pair({ row, all, onApply, onSkip, onSplitBack }: { row: MergeRow; all: boolean; onApply: () => void; onSkip: () => void; onSplitBack: () => void }) {
  const busy = !!row.busy;
  const from = row.status === 'proposed' ? row.p.from.title : row.m.title;
  const into = row.status === 'proposed' ? row.p.into.title : row.m.intoTitle;
  const pair = `"${from}" into "${into}"`;
  return (
    <li className="org-organize-pair" data-testid="thread-organize-pair" data-from={row.pair.from} data-into={row.pair.into} data-status={row.status} data-sure={row.status === 'proposed' ? (row.p.sure ? 'true' : 'false') : undefined}>
      <div className="org-organize-pair-said">
        <p className="org-organize-pair-titles"><strong>{from}</strong> into <strong>{into}</strong></p>
        {row.status === 'proposed' && <p className="org-organize-pair-why" data-testid="thread-organize-pair-why">{proposalWords(row.p)}</p>}
        {row.status === 'proposed' && row.p.keeps.trim() && <p className="org-organize-pair-keeps" data-testid="thread-organize-pair-keeps">You keep: {row.p.keeps.trim()}</p>}
        {/* A call of this pair that did not go, in the server's words: the card family's own failure line. */}
        {row.why && <span className="org-organize-pair-refused" data-testid="thread-organize-pair-refused"><CardWriteFailure failure={{ how: 'other', why: row.why }} /></span>}
      </div>
      <div className="org-organize-pair-keys">
        {row.status === 'merged' ? (<>
          <span className="org-organize-change-done" data-testid="thread-organize-pair-merged">Merged</span>
          <button type="button" className="btn btn-sm" disabled={busy} aria-busy={busy || undefined} aria-label={`Split back ${pair}`} data-testid="thread-organize-split-back" onClick={onSplitBack}>Split back</button>
        </>) : (<>
          <button type="button" className="btn btn-sm" disabled={busy || all} aria-label={`Skip ${pair}`} data-testid="thread-organize-skip" onClick={onSkip}>Skip</button>
          <button type="button" className="btn btn-sm" disabled={busy || all} aria-busy={busy || undefined} aria-label={`Apply ${pair}`} data-testid="thread-organize-apply" onClick={onApply}>Apply</button>
        </>)}
      </div>
    </li>
  );
}

/** `m`: the node's merges, read by the panel that draws this (one read for the result's counts and this list). */
export function ThreadOrganizeMerges({ m }: { m: OrganizeMergesHandle }) {
  const { proposed, applies, merged } = mergeCounts(m.rows);
  const reading = m.loading && !m.rows.length;
  return (
    <section className="org-organize-merges" aria-label="Merges" aria-busy={reading || undefined} data-testid="thread-organize-merges">
      <p className="org-organize-result-head">
        <strong>{mergesHeadWords(proposed, merged)}</strong>
        {proposed > 0 && <span className="org-organize-merges-note">{MERGES_NOTE}</span>}
      </p>
      {reading && <LoadingState size="row" className="org-organize-merges-said" testId="thread-organize-merges-loading" />}
      {m.error && (
        <div className="org-organize-menu-note is-failed" role="alert" data-testid="thread-organize-merges-failed">
          <span>{m.error}</span>
          <button type="button" className="btn btn-sm" onClick={m.load}>Retry</button>
        </div>
      )}
      {!m.loading && !m.error && !m.rows.length && <EmptyState size="row" className="org-organize-merges-said" title="No pair is proposed now, and no merge is left to split back." testId="thread-organize-merges-none" />}
      {m.rows.length > 0 && (
        <ul className="org-organize-pairs">
          {m.rows.map((row) => {
            const key = pairKey(row.pair);
            return <Pair key={`${row.status}:${key}`} row={row} all={m.all} onApply={() => m.apply(key)} onSkip={() => m.skip(key)} onSplitBack={() => m.splitBack(key)} />;
          })}
        </ul>
      )}
      {/* One pair has its own Apply: "Apply all" is offered from two, and counts only what it would apply. */}
      {(applies >= APPLY_ALL_FROM || m.all) && (
        <div className="org-organize-apply-all">
          <button type="button" className="btn btn-sm" disabled={m.all} aria-busy={m.all || undefined} data-testid="thread-organize-apply-all" onClick={m.applyAll}>{applyAllWords(applies)}</button>
        </div>
      )}
    </section>
  );
}
