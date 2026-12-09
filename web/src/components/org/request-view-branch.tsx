/**
 * Branch out on the new Threads screen (experiment threads_request_view, threads_layers on;
 * core/org/thread-branch-out.ts): the key on a request, which says what it moves before it moves it
 * and is busy while it does; what a Branch out from one reply card came to, in the place of its field;
 * and the hook that opens a fold holding a reply a "started from" link asked to see.
 */
import { useEffect, useState } from 'react';
import type { RequestEntry } from './request-view-model';
import type { RequestTreeActs, Reveal } from './request-view-parts';
import { threadLabel, type BranchResult } from './request-view-tree-model';
import type { TreeNav } from './request-view-tree';

/**
 * A request's Branch out: the first press says what moves (the request with its follow-ups, into a
 * new sub-thread under this one); the second moves it, the key busy meanwhile (a second click does
 * nothing), and the sub-thread's page opens. A refusal by the server is said on the thread
 * (ThreadWriteFailure); one the page made before sending (the server cannot make a sub-thread now)
 * is said here, and nothing moved.
 */
export function BranchOutKey({ e, tree }: { e: RequestEntry; tree: RequestTreeActs }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const no = `#${e.r.no}`;
  const go = () => {
    if (busy) return;
    setBusy(true);
    setWhy(null);
    void tree.branchOut(e).then((ok) => {
      if (ok === true) return;
      setBusy(false);
      if (typeof ok === 'string') setWhy(ok); else setAsking(false);
    });
  };
  return (
    <>
      <button type="button" className="btn org-request-branch-key" data-testid="org-request-branch" aria-expanded={asking} onClick={() => { setWhy(null); setAsking((v) => !v); }}>Branch out</button>
      {asking && (
        <div className="org-request-branch-ask" data-testid="org-request-branch-ask">
          <span className="org-request-note">Moves {no} and its follow-ups into a new sub-thread under this thread.</span>
          {/* Both keys side by side, however narrow the panel: the note wraps above them. */}
          <span className="org-request-branch-acts">
            <button type="button" className="btn btn-primary" data-testid="org-request-branch-go" aria-busy={busy || undefined} onClick={go}>{busy ? 'Branching out\u2026' : `Move ${no}`}</button>
            <button type="button" className="btn btn-ghost" data-testid="org-request-branch-cancel" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
          </span>
          {why && <span className="org-thread-error" data-testid="org-request-branch-refused" role="alert">{why}</span>}
        </div>
      )}
    </>
  );
}

/**
 * What a Branch out from one card came to, in a place of its own beside the card's field: on its way
 * (no tick, no box to type in), the sub-thread (a link), his words kept here as a reply; when no id
 * came back to know it by (`bound` false), where the sub-thread will show; or (`failed`) why it did
 * not go, when his Reply box had taken its field meanwhile.
 */
export function BranchSent({ result, pending, bound, failed = null, nav }: { result: BranchResult; pending: boolean; bound: boolean; failed?: string | null; nav: TreeNav }) {
  if (failed) return <p className="org-thread-error org-request-branch-failed" data-testid="org-request-branch-sent" data-result="failed" role="alert">{failed}</p>;
  if (pending) return <p className="org-request-note" data-testid="org-request-branch-sent" data-result="pending" role="status" aria-busy="true">Creating the sub-thread{'\u2026'}</p>;
  if (!result) return <p className="org-request-note" data-testid="org-request-branch-sent" data-result="sending" role="status">{bound ? <>Creating the sub-thread{'\u2026'}</> : 'Sent. The sub-thread shows under Sub-threads once it is made.'}</p>;
  if ('replyOnly' in result) return <p className="org-request-note" data-testid="org-request-branch-sent" data-result="reply" role="status">Sent as a reply here: no sub-thread was made.</p>;
  return (
    <p className="org-request-note" data-testid="org-request-branch-sent" data-result="made" role="status">
      Branched out into{' '}
      <button type="button" className="btn btn-link btn-link-inline" data-testid="org-request-branch-made" data-thread-id={result.made.id} onClick={() => nav.open(result.made.id)}>{threadLabel(result.made)}</button>
    </p>
  );
}

/** A reveal asking for one of `names` of request `e`: `open` unfolds what holds it (once per ask). */
export function useRevealed(reveal: Reveal | null, e: Pick<RequestEntry, 't' | 'r'>, names: readonly string[], open: () => void): void {
  const hit = !!reveal && reveal.threadId === e.t.id && reveal.no === e.r.no && names.includes(reveal.name);
  const at = hit ? reveal!.at : 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask (`at`), with the fold's own setter
  useEffect(() => { if (at) open(); }, [at]);
}
