/**
 * A press of Organize as he reads it (experiment threads_organize): what the confirm says before it is
 * sent, and what it did, in ONE panel at the top of the node's Threads that stays until he closes it
 * (never a toast that leaves). One per view of those Threads: the press is kept per node, so each view
 * shows the same one.
 *
 *   the confirm   that this sends one message to each agent and cannot be taken back, whom it asks and
 *                 whom it leaves out, by name; for "Run all four…" each action with its counts too. A
 *                 count the server could not finish in time is said as that, never as "nothing";
 *   the panel     whom it asked and about how many cards, whom it could not reach and why, the agents
 *                 it was not delivered to with a Retry for them alone, and a failure with its Retry.
 *                 What the agents then do is on the cards, each with its own Undo.
 *
 * With no press the same panel holds the node's merges (the menu's "Merges" row). Its × gives the focus
 * back to the Organize key (the handle's `close`). Every word comes from the pure reducer and model
 * (thread-organize-run.ts, thread-organize-model.ts).
 */
import { useEffect, useId, useRef } from 'react';
import { ICON_CHECK } from '@/components/common/Icons';
import { NoticeClose } from '@/components/common/NoticeClose';
import type { OrganizeActionRow, OrganizeAsk, OrganizePreview } from '@/api/org-organize';
import { CONFIRM_THEN_WORDS, PARTIAL_NOTE, RESEND_NOTE, askToWords, confirmRows, confirmSendWords, notAskedWords, notDeliveredWords, type MenuKnows } from './thread-organize-model';
import { runBusy, runSaid } from './thread-organize-run';
import { bringUnderBar, shownUnderBar } from './thread-focus';
import { ThreadOrganizeMerges } from './ThreadOrganizeMerges';
import type { OrganizeRunHandle } from './useThreadOrganize';
import { useOrganizeMerges } from './useThreadOrganizeMerges';
import '@/styles/thread-organize.css';

/** What the confirm of a press says, under its title. `actions`: listed with their counts for "Run all four…". `knows`: what the page knows beside the preview (Compact switched off). */
export function OrganizeConfirm({ ask, actions, preview, knows }: { ask: OrganizeAsk; actions?: readonly OrganizeActionRow[]; preview: OrganizePreview; knows?: MenuKnows }) {
  const who = preview.who?.[ask];
  const [to, notAsked] = [askToWords(who), notAskedWords(who)];
  return (
    <div className="org-organize-confirm" data-testid="thread-organize-confirm" data-ask={ask}>
      {actions && (
        <ol className="org-organize-confirm-steps">
          {confirmRows(actions, preview, knows).map((s) => (
            <li key={s.id} data-action={s.id}>
              <span className="org-organize-confirm-name">{s.name}</span>
              <span className="org-organize-confirm-words">{s.words}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="org-organize-confirm-send" data-testid="thread-organize-confirm-send">{confirmSendWords(ask, preview)}</p>
      {to && <p data-testid="thread-organize-confirm-to">{to}</p>}
      {notAsked && <p data-testid="thread-organize-confirm-not-asked">{notAsked}</p>}
      {preview.partial && <p data-testid="thread-organize-confirm-partial">{PARTIAL_NOTE}</p>}
      <p>{CONFIRM_THEN_WORDS}</p>
    </div>
  );
}

export function ThreadOrganizeRun({ node, handle }: { node: string; handle: OrganizeRunHandle }) {
  const run = handle.run;
  const panel = useRef<HTMLElement>(null);
  const dom = useId();
  const m = useOrganizeMerges(node);
  const merges = !!run?.merges;
  // What he waits for is in front of him when it comes: the panel's top just under the list's bar row
  // (thread-focus.ts bringUnderBar, the one write for it) when the press starts and at each change of
  // what it says. A top that already shows under the bar is never moved, and a panel that was already
  // here when the list was drawn moves nothing.
  const said = run ? [run.run, run.phase, merges && m.loaded, merges && !!m.error].join(' ') : '';
  const placed = useRef(said);
  useEffect(() => {
    const el = panel.current;
    const root = el?.parentElement;
    const was = placed.current;
    placed.current = said;
    if (!said || !el || !root || said === was) return;
    if (!shownUnderBar(root, el).top) bringUnderBar(root, el);
  }, [said]);
  const { load } = m;
  useEffect(() => { if (merges) load(); }, [merges, node]); // eslint-disable-line react-hooks/exhaustive-deps -- once each time they are opened
  if (!run) return null;
  const busy = runBusy(run);
  const { words, note, details, whole } = runSaid(run);
  const undelivered = busy ? null : notDeliveredWords(run.result);
  const mark = busy ? <span className="wn-spinner" /> : whole ? ICON_CHECK : null;
  return (
    <section ref={panel} className="org-organize-panel" aria-label="Organize" data-testid="thread-organize-panel" data-phase={run.phase} data-ask={run.ask} data-run={run.run}>
      <div className="org-organize-panel-head">
        {mark && <span className="org-organize-step-mark" aria-hidden="true">{mark}</span>}
        <p className="org-organize-panel-said" role="status" data-testid="thread-organize-head">
          <strong>{words}</strong>{note && <span className="org-organize-panel-note">{note}</span>}
        </p>
        {!busy && <NoticeClose onClose={handle.close} label={run.ask ? 'Close the Organize result' : 'Close the merges'} testId="thread-organize-panel-close" className="org-organize-panel-close" />}
      </div>
      {details.map((d) => <span key={d} className="org-organize-step-detail" data-testid="thread-organize-detail">{d}</span>)}
      {run.phase === 'failed' && (
        <div className="org-organize-continue">
          <span className="org-organize-step-undelivered" role="alert" data-testid="thread-organize-failure">{run.why}</span>
          <button type="button" className="btn btn-sm btn-primary" data-primary="" data-testid="thread-organize-again" onClick={handle.retry}>Retry</button>
        </div>
      )}
      {undelivered && run.phase === 'done' && (
        <span className="org-organize-step-detail org-organize-step-undelivered" data-testid="thread-organize-undelivered">
          <span id={`${dom}-who`}>{undelivered}</span>
          <button type="button" className="btn btn-sm" aria-describedby={`${dom}-who ${dom}-how`} data-testid="thread-organize-resend" onClick={handle.retry}>Retry</button>
          <span className="org-organize-panel-note" id={`${dom}-how`}>{RESEND_NOTE}</span>
        </span>
      )}
      {!busy && merges && <ThreadOrganizeMerges m={m} />}
    </section>
  );
}
