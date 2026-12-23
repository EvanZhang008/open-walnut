/**
 * A run of Organize as he reads it (experiment threads_organize): what the confirm of "Run all
 * four…" says, the progress of the steps, and the result, in ONE panel at the top of the node's
 * Threads that stays until he closes it (never a toast that leaves). One per view of those Threads
 * (the list under its bar row; the retired request view's thread page and Tree too): the run is kept
 * per node, so each view shows the same one.
 *
 *   the confirm   what each step will do with the preview's counts, and in plain words that the
 *                 request to agents is sent only at the last step, when the run reaches it, and
 *                 cannot be taken back once sent (the product's dialog draws it: useConfirm). A
 *                 count the server could not finish in time is said as that, never as "nothing";
 *   the progress  the steps in the registry's order: done with its numbers, running, next; the one
 *                 that sends reads "next · not sent yet" until its call was made. Stop stops
 *                 BETWEEN calls: while one runs it says "Stopping after this step";
 *   the result    how it ended, each step's row (a refused one in the server's sentence, a failed
 *                 one with Retry; one that gave no answer with Refresh, which only reads what is
 *                 left for it; the agents the request was not delivered to, by name, with a Retry
 *                 for them alone), "Run the other 2" after a stop, the changes with their way back
 *                 (ThreadOrganizeResult.tsx) and the merges (ThreadOrganizeMerges.tsx).
 *
 * With no run the same panel holds the merges alone (the menu's "Merges" row). Its × gives the
 * focus back to the Organize key (the handle's `close`).
 *
 * Every word comes from the pure reducer and models (thread-organize-run.ts, thread-organize-model.ts,
 * thread-organize-undo.ts).
 */
import { useEffect, useId, useRef } from 'react';
import { ICON_CHECK } from '@/components/common/Icons';
import { NoticeClose } from '@/components/common/NoticeClose';
import type { OrganizeActionRow, OrganizePreview } from '@/api/org-organize';
import { CONFIRM_SEEN_WORDS, CONFIRM_UNDO_WORDS, PARTIAL_NOTE, RESEND_NOTE, RESEND_WORDS, confirmSendWords, confirmStaleWords, confirmSteps, requestNotAskedWords, requestOf, requestToWords, type MenuKnows, type RequestCount } from './thread-organize-model';
import { continueOf, endedWhole, runBusy, runHead, stepLine, stepMark, stepName, type OrganizeRun, type RunStep, type StepLine } from './thread-organize-run';
import { bringUnderBar, shownUnderBar } from './thread-focus';
import { doneNow, readsMerges } from './thread-organize-undo';
import { ThreadOrganizeMerges } from './ThreadOrganizeMerges';
import { ThreadOrganizeResult } from './ThreadOrganizeResult';
import type { OrganizeRunHandle } from './useThreadOrganize';
import { useOrganizeMerges } from './useThreadOrganizeMerges';
import '@/styles/thread-organize.css';

/**
 * What the confirm of "Run all four…" says, under its title. `knows`: what the page knows beside the
 * preview (Compact switched off). `replaces`: what the run takes away of the result still shown (the
 * rows that undo the last run), said here so the press asks once.
 */
export function RunAllConfirm({ actions, preview, knows, replaces }: { actions: readonly OrganizeActionRow[]; preview: OrganizePreview; knows?: MenuKnows; replaces?: string | null }) {
  return (
    <div className="org-organize-confirm" data-testid="thread-organize-confirm">
      <ol className="org-organize-confirm-steps">
        {confirmSteps(actions, preview, knows).map((s) => (
          <li key={s.id} data-action={s.id}>
            <span className="org-organize-confirm-name">{s.name}</span>
            <span className="org-organize-confirm-words">{s.words}</span>
          </li>
        ))}
      </ol>
      <p data-testid="thread-organize-confirm-undo">{CONFIRM_UNDO_WORDS}</p>
      {/* A count the server could not finish is said as that, never as "nothing". */}
      {preview.partial && <p data-testid="thread-organize-confirm-partial">{PARTIAL_NOTE}</p>}
      <p className="org-organize-confirm-send" data-testid="thread-organize-confirm-send">{confirmSendWords(requestOf(preview))}</p>
      <RequestWho request={requestOf(preview)} />
      <p>{CONFIRM_SEEN_WORDS}</p>
      {replaces && <p data-testid="thread-organize-confirm-replaces">{replaces}</p>}
    </div>
  );
}

/** Who the request would go to and whose cards it leaves out, by name, under a confirm's words about the request. Nothing when the server names nobody. */
function RequestWho({ request }: { request: RequestCount }) {
  const [to, notAsked] = [requestToWords(request), requestNotAskedWords(request)];
  return (
    <>
      {to && <p data-testid="thread-organize-confirm-to">{to}</p>}
      {notAsked && <p data-testid="thread-organize-confirm-not-asked">{notAsked}</p>}
    </>
  );
}

/** What the confirm of the one action that sends says, pressed alone: the request, who it goes to by name, who it leaves out and why. */
export function StaleConfirm({ request, replaces }: { request: RequestCount; replaces?: string | null }) {
  return (
    <div className="org-organize-confirm" data-testid="thread-organize-confirm-stale">
      <p>{confirmStaleWords(request)}</p>
      <RequestWho request={request} />
      {replaces && <p data-testid="thread-organize-confirm-replaces">{replaces}</p>}
    </div>
  );
}

/** `line`: what the row says (stepLine). `marks`: the list keeps a column for the marks (one of its rows draws one). */
function StepRow({ run, step, line, marks, onResend }: { run: OrganizeRun; step: RunStep; line: StepLine; marks: boolean; onResend: () => void }) {
  const mark = stepMark(line);
  const dom = useId();
  return (
    <li className="org-organize-step" data-testid="thread-organize-step" data-action={step.id} data-mark={line.mark}>
      {marks && <span className="org-organize-step-mark" aria-hidden="true">{mark === 'check' ? ICON_CHECK : mark === 'spinner' ? <span className="wn-spinner" /> : null}</span>}
      <span className="org-organize-step-name">{stepName(run, step)}</span>
      {/* A refusal or a failure is said aloud when it comes; it clears with its step (Retry, Refresh). */}
      {line.mark === 'refused' || line.mark === 'failed'
        ? <span className="org-organize-step-words" role="alert" data-testid="thread-organize-step-words">{line.words}</span>
        : <span className="org-organize-step-words" data-testid="thread-organize-step-words">{line.words}</span>}
      {line.details.map((d) => <span key={d} className="org-organize-step-detail" data-testid="thread-organize-step-detail">{d}</span>)}
      {line.undelivered && (
        <span className="org-organize-step-detail org-organize-step-undelivered" data-testid="thread-organize-undelivered">
          <span id={`${dom}-who`}>{line.undelivered}</span>
          <button type="button" className="btn btn-sm" aria-describedby={`${dom}-who ${dom}-how`} data-testid="thread-organize-resend" onClick={onResend}>{RESEND_WORDS}</button>
          <span className="org-organize-panel-note" id={`${dom}-how`}>{RESEND_NOTE}</span>
        </span>
      )}
    </li>
  );
}

export function ThreadOrganizeRun({ node, handle }: { node: string; handle: OrganizeRunHandle }) {
  const run = handle.run;
  const panel = useRef<HTMLElement>(null);
  const m = useOrganizeMerges(node);
  const busy = runBusy(run);
  // The node's merges, read once the run's merge read ended (or the merges were opened alone): the
  // result counts what is left to check and what he merged from this list, not from the step's answer.
  const reads = !!run && !busy && readsMerges(run);
  // What he waits for is in front of him when it comes: the panel's top just under the list's bar
  // row (thread-focus.ts bringUnderBar, the one write for it) when the run starts, and again at each
  // change of what it says (a step began or ended, the run ended, its merges were read): the panel
  // grows with its result, and a list that kept the card he read in place moved the panel's top up
  // under the bar (2026-12-23: a result that read as nothing happened). A top that already shows
  // under the bar is never moved. A change he undid was his press in the panel: only a panel with
  // no part in view comes back for it. A run that was already here when the list was drawn moves nothing.
  const id = run?.run;
  const said = run ? [id, run.phase, ...run.steps.map((s) => s.status), reads && m.loaded, reads && !!m.error].join(' ') : '';
  const undone = run ? Object.values(run.undo).filter((u) => u === 'done').length : 0;
  const placed = useRef({ said, undone });
  useEffect(() => {
    const el = panel.current;
    const root = el?.parentElement;
    const was = placed.current;
    placed.current = { said, undone };
    if (!said || !el || !root || (said === was.said && undone === was.undone)) return;
    const shown = shownUnderBar(root, el);
    if (said !== was.said ? !shown.top : !shown.any) bringUnderBar(root, el);
  }, [said, undone]);
  const { load } = m;
  useEffect(() => { if (reads) load(); }, [reads, id, node]); // eslint-disable-line react-hooks/exhaustive-deps -- once per run that read the merges
  if (!run) return null;
  // What each step did as it stands now (an Undo or a Reopen since changes it): the head, the rows and both check marks read this one reader.
  const done = doneNow(run, handle.threads, { rows: m.loaded ? m.rows : null, split: m.split });
  const head = runHead(run, done);
  const next = continueOf(run);
  // Every line of the panel starts at its one left edge: a mark takes room only where one is drawn
  // (the head's own; the steps' column while a step has one), so with no mark the head, the steps and
  // the sections under them start together (2026-12-23: after a Split back nothing was marked, and
  // the head and the step stood 22 px right of "Merges").
  const headMark = busy ? <span className="wn-spinner" /> : endedWhole(run, done) ? ICON_CHECK : null;
  const lines = run.steps.map((step) => stepLine(run, step, done));
  const marks = lines.some((line) => stepMark(line) !== null);
  return (
    <section ref={panel} className="org-organize-panel" aria-label="Organize" data-testid="thread-organize-panel" data-phase={run.phase} data-kind={run.kind} data-run={run.run}>
      <div className="org-organize-panel-head">
        {headMark && <span className="org-organize-step-mark" aria-hidden="true">{headMark}</span>}
        <p className="org-organize-panel-said" role="status" data-testid="thread-organize-head">
          <strong>{head.title}</strong>{head.note && <span className="org-organize-panel-note">{head.note}</span>}
        </p>
        {busy ? (
          <span className="org-organize-panel-keys">
            <span className="org-organize-panel-note">Stop keeps what is done</span>
            <button type="button" className="btn btn-sm" disabled={run.phase === 'stopping'} data-testid="thread-organize-stop" onClick={handle.stop}>Stop</button>
          </span>
        ) : <NoticeClose onClose={handle.close} label={run.steps.length ? 'Close the Organize result' : 'Close the merges'} testId="thread-organize-panel-close" className="org-organize-panel-close" />}
      </div>
      {run.steps.length > 0 && (
        <ol className="org-organize-steps" aria-label="Steps" data-marks={marks ? '' : undefined}>
          {run.steps.map((step, i) => <StepRow key={step.id} run={run} step={step} line={lines[i]!} marks={marks} onResend={handle.resend} />)}
        </ol>
      )}
      {next && (
        <div className="org-organize-continue">
          <button type="button" className="btn btn-sm btn-primary" data-primary="" disabled={next.busy} aria-busy={next.busy || undefined} data-testid="thread-organize-continue" data-act={next.act} onClick={next.act === 'refresh' ? handle.refresh : handle.resume}>{next.words}</button>
          {next.note && <span className="org-organize-panel-note" data-testid="thread-organize-continue-note">{next.note}</span>}
        </div>
      )}
      {!busy && run.steps.length > 0 && <ThreadOrganizeResult run={run} handle={handle} m={m} />}
      {!busy && run.merges && <ThreadOrganizeMerges m={m} />}
    </section>
  );
}
