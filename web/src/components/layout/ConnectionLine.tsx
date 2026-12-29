/**
 * The desktop's line when the console cannot talk to its Walnut server (the phone has
 * PhoneStatusRow under its top bar). After 5 s with no socket it says so plainly, and it
 * goes away by itself when the server answers again: the page is never reloaded, and every
 * store refetches on `_ws:reconnected`. Its × (NoticeClose) hides it until the state changes: the
 * same outage stays quiet, the next one shows again. D13: the Walnut Demo server was stopped and the page
 * went on as if nothing had happened; after `walnut demo` brought it back, Files still said
 * "Load failed".
 * While something he pressed or wrote waits for the server (api/kept-writes.ts), it says that too: a
 * card shows a pick or a reply as done at his press, and this one line says it is not there yet.
 */
import { useKeptWaiting } from '@/hooks/useKeptWaiting';
import { useResyncState, runPhoneResync } from '@/hooks/usePhoneResync';
import { isDemoOrigin } from '@/utils/demo-generation';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useNoticeDismiss } from '@/utils/notice-dismiss';
import '@/styles/away-line.css';

/** What is down, by name: on 2026-12-28 a page that only said "Walnut" beside a host's row read as that host being gone. */
const SERVER_DOWN = 'The Walnut server this page talks to is not answering; your other machines are not the cause.';
export const OFFLINE_LINE = `${SERVER_DOWN} This page reconnects on its own when it is back.`;
export const OFFLINE_KEPT_LINE = `${SERVER_DOWN} What you did is saved here and goes through when it is back.`;
export const DEMO_OFFLINE_LINE = 'Walnut Demo is not running. To start it again, run walnut demo in a terminal; this page reconnects on its own.';

/** Which sentence the line shows (pure, unit tested). A host server answering alone is AwayLine's to say. */
export function connectionLineText(state: { offline: boolean; macAway: boolean }, demo: boolean, kept = false): string | null {
  if (state.macAway || !state.offline) return null;
  return demo ? DEMO_OFFLINE_LINE : kept ? OFFLINE_KEPT_LINE : OFFLINE_LINE;
}

export function ConnectionLine() {
  const state = useResyncState();
  const text = connectionLineText(state, isDemoOrigin(), useKeptWaiting());
  // Null once the server answers: the close is forgotten, so the next outage shows the line again.
  const { hidden, dismiss } = useNoticeDismiss('connection-line', text);
  if (!text || hidden) return null;
  return (
    <div className="away-line connection-line" role="status" aria-live="polite" data-testid="connection-line">
      <span className="away-line-text">{text}</span>
      <button
        type="button"
        className="btn btn-sm connection-line-btn"
        disabled={state.syncing}
        onClick={() => { void runPhoneResync('retry'); }}
      >
        Try now
      </button>
      <NoticeClose onClose={dismiss} label="Hide this line until the connection changes" testId="connection-line-close" className="away-line-close" />
    </div>
  );
}
