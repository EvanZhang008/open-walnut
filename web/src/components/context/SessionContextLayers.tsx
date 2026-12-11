/**
 * "What it reads" for a task session (experiment `session_context_layers`; 2026-12-11, the user, of
 * the context each layer puts into a session: "能不能ui上面也能显示要不我都不知道是啥"): one row per
 * part, its name and size; a click shows its words. The parts are the server's
 * (GET /api/context/layers, src/core/sessions/session-context-layers.ts), named in one place
 * (src/core/sessions/prompt-layers.ts), in three groups named by when they reach the session:
 *  - At its start: the layers of the prompt of its latest start (a record, with which start and
 *    when), and for Main or a VP what its startup hook would read back now (a preview);
 *  - With its messages: a preview of the next message, what only a message calls for (named), and
 *    when each hint was told;
 *  - After a compaction: what Walnut would add if it compacted now (a preview), or that its engine
 *    gets nothing then.
 * The pinned foot is one line, its first request's measured size or why it is not shown; what it
 * counts opens under it. Every size has its unit (size()).
 *
 * The rows are Memory & instructions' folds (org/MemoryFold.tsx); a long text scrolls in its own box.
 * Opened from the session menu (desktop and phone) through a tiny store and drawn by one host in App
 * (the menu closes at once), as the raw view is. It takes the focus, keeps Tab inside, and gives the
 * focus back on close (useDialogFocus).
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { fetchSessionContextLayers, type FirstRequestUnread, type SessionContextLayers, type SessionContextPart, type SessionPromptLayer } from '@/api/context';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { useScrollEdges } from '@/hooks/useScrollEdges';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useExperimental } from '@/hooks/useExperimental';
import { LoadingState, UnavailableState, EmptyState } from '@/components/common/EmptyState';
import { Fold, ReadingArea } from '@/components/org/MemoryFold';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import { ICON_CLOSE } from '../common/Icons';
import '@/styles/agent-memory.css';
import '@/styles/session-context-layers.css';

let openSid: string | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };

export function openSessionContextLayers(sessionId: string): void {
  openSid = sessionId;
  notify();
}

function closeSessionContextLayers(): void {
  openSid = null;
  notify();
}

const LABEL = 'What this session reads';
const total = (parts: ReadonlyArray<{ chars: number }>) => parts.reduce((n, p) => n + p.chars, 0);
/**
 * Every size in this view, rows and group totals alike, in one format with its unit: under a
 * thousand as it is, else thousands with one decimal ("418 characters", "6.0k characters"), so the
 * numbers line up as the eye reads down a list; the open row's detail line says the exact count.
 */
const size = (n: number): string => (n < 1000 ? `${n} character${n === 1 ? '' : 's'}` : `${(n / 1000).toFixed(1)}k characters`);
const exact = (n: number): string => `${n.toLocaleString('en-US')} character${n === 1 ? '' : 's'}`;

/** The footer's one line when the first request's size is not shown: its reason, from the server. */
const UNREAD: Record<FirstRequestUnread, string> = {
  remote: 'First request: not read, its transcript is on another machine.',
  'no-path': 'First request: not read, where its transcript is is not known.',
  missing: 'First request: not read, its transcript file is missing.',
  archived: 'First request: not read, its transcript is archived.',
  'not-yet': 'First request: not in its transcript yet.',
  bounded: 'First request: no usage found in the part of its transcript read.',
  timeout: 'First request: the read of its transcript timed out.',
};

function Row({ part, testId }: { part: SessionPromptLayer | SessionContextPart; testId: string }) {
  return (
    <Fold testId={testId} summary={<>{part.name}<span className="am-count">· {size(part.chars)}</span></>}>
      <p className="am-hint" data-testid="scl-detail">{part.source}. {exact(part.chars)}.</p>
      <ReadingArea text={part.text} testId="scl-text" label={part.name} />
    </Fold>
  );
}

function Group({ title, size: chars, testId, children }: { title: string; size?: number; testId: string; children: ReactNode }) {
  return (
    <section className="scl-group" data-testid={testId} aria-label={title}>
      <div className="scl-group-head">
        <span className="am-label">{title}</span>
        {chars !== undefined && <span className="am-count">{size(chars)}</span>}
      </div>
      {children}
    </section>
  );
}

/** Which start the prompt is from, and when, as its record says. */
function startLine(start: SessionContextLayers['start']): string {
  const when = start.at ? `, ${pointInTime(start.at)}` : '';
  const which = start.by === 'launch'
    ? `The prompt of its latest start: its first launch${when}. A restart that replays this prompt keeps it.`
    : start.by === 'restart'
      ? `The prompt of its latest start: a restart that rebuilt it${when}.`
      : 'The prompt it runs on, as stored. Which start stored it, and when, is not recorded.';
  const split = start.split === 'recorded'
    ? ' Split where Walnut built each part.'
    : start.split === 'matched'
      ? ' Its start did not record where each part begins, so only parts that read word for word as today\'s are named.'
      : ' Walnut could not read today\'s parts in time, so it shows as one row.';
  return which + split;
}

function Body({ data }: { data: SessionContextLayers }) {
  const { start, messages, compaction } = data;
  return (
    <>
      <Group title="At its start" size={start.stored ? start.promptChars : undefined} testId="scl-start">
        {start.stored && <p className="am-hint" data-testid="scl-start-when">{startLine(start)}</p>}
        {!start.stored && start.notRecorded && <EmptyState size="row" title="Its start text is not recorded" hint={start.notRecorded} testId="scl-not-recorded" />}
        {!start.stored && !start.notRecorded && <EmptyState size="row" title="No start prompt stored" hint="A session started before Walnut stored its prompt has none to show." />}
        {start.layers.length > 0 && (
          <div className="scl-list">
            {start.layers.map((l) => <Row key={l.id} part={l} testId={`scl-layer-${l.id}`} />)}
          </div>
        )}
        {start.startup && (
          <>
            <p className="am-hint scl-sub" data-testid="scl-startup-label">If it started now: what its startup hook would read back. Walnut keeps no copy of what its last start got.</p>
            <div className="scl-list"><Row part={start.startup} testId="scl-startup" /></div>
          </>
        )}
      </Group>

      <Group title="With its messages" size={total(messages.parts)} testId="scl-messages">
        <p className="am-hint" data-testid="scl-messages-preview">Preview of the next message: what Walnut would add to any message it is sent now, not a record of what it was sent.</p>
        {messages.parts.length > 0
          ? <div className="scl-list">{messages.parts.map((p) => <Row key={p.id} part={p} testId={`scl-msg-${p.id}`} />)}</div>
          : <EmptyState size="row" title="Nothing Walnut would add to its next message now" />}
        {messages.conditional.length > 0 && (
          <p className="am-hint" data-testid="scl-conditional">Added only when a message calls for it: {messages.conditional.join('; ')}.</p>
        )}
        {messages.told.length > 0 && (
          <p className="am-hint" data-testid="scl-told">
            Told before, and not due again now: {messages.told.map((t) => `${t.name} (${pointInTime(t.at)})`).join(', ')}.
          </p>
        )}
      </Group>

      <Group title="After a compaction" size={compaction.hooked ? total(compaction.parts) : undefined} testId="scl-compaction">
        <p className="am-hint" data-testid="scl-compaction-preview">
          {compaction.lastAt ? `Last compacted ${pointInTime(compaction.lastAt)}. ` : 'It has not compacted yet. '}
          {compaction.hooked
            ? 'If it compacted now: a preview of what Walnut would add, not a record of a past compaction.'
            : 'This engine gets no note from Walnut after a compaction.'}
        </p>
        {compaction.hooked && (compaction.parts.length > 0
          ? <div className="scl-list">{compaction.parts.map((p) => <Row key={p.id} part={p} testId={`scl-compact-${p.id}`} />)}</div>
          : <EmptyState size="row" title="Nothing Walnut would add now" />)}
      </Group>
    </>
  );
}

/** The pinned foot: one short line (the measured first request, or why it is not shown); the rest opens under it. */
function Foot({ data }: { data: SessionContextLayers }) {
  const line = data.firstRequest
    ? `First request: ${data.firstRequest.tokens.toLocaleString('en-US')} tokens, measured.`
    : UNREAD[data.firstRequestUnread ?? 'not-yet'];
  return (
    <div className="wn-dialog-foot scl-foot" data-testid="scl-not-walnut">
      <details className="scl-foot-more">
        <summary data-testid="scl-first-request">{line}</summary>
        <p className="am-hint">
          {data.firstRequest
            ? 'Measured from its transcript: its start prompt, its first message with what Walnut added to it, and the parts Walnut does not write: the engine\'s own prompt and tools, the skill list and the repository\'s instruction files. Those are not shown here.'
            : 'Walnut does not write the engine\'s own prompt and tools, the skill list or the repository\'s instruction files, so they are not shown here. Its first request\'s size, when its transcript has it, counts them too.'}
        </p>
      </details>
    </div>
  );
}

function LayersDialog({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<{ data?: SessionContextLayers; error?: string }>({});
  const [dialogNode, setDialogNode] = useState<HTMLDivElement | null>(null);
  const [scrollBox, edges] = useScrollEdges();
  useEffect(() => {
    let live = true;
    setState({});
    fetchSessionContextLayers(sessionId)
      .then((data) => { if (live) setState({ data }); })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err.message : String(err);
        log.warn('context-layers', 'read failed', { sessionId, error });
        if (live) setState({ error });
      });
    return () => { live = false; };
  }, [sessionId]);
  useModalOverlay(closeSessionContextLayers);
  useDialogFocus(dialogNode, LABEL);
  // The menu row that opened it is gone with its menu: the focus goes back to the menu's button, the
  // session panel's on a desktop, the top bar's on a phone.
  const opener = useRef<HTMLElement | null>(null);
  if (!opener.current) {
    opener.current = document.querySelector<HTMLElement>(`.session-panel[data-session-id="${CSS.escape(sessionId)}"] .session-panel-header .task-kebab-btn`)
      ?? document.querySelector<HTMLElement>('.phone-topbar .task-kebab-btn');
  }
  useEffect(() => () => {
    const back = opener.current;
    const at = document.activeElement;
    if (back?.isConnected && (!at || at === document.body || !at.isConnected)) back.focus({ preventScroll: true });
  }, []);
  // The same box is the focus trap's and the scroll cue's.
  useEffect(() => { scrollBox(dialogNode); }, [dialogNode, scrollBox]);
  const phone = usePhoneLayout();
  const data = state.data;

  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={closeSessionContextLayers} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="app-modal am-modal scl-modal wn-dialog" role="dialog" aria-modal="true" aria-label={LABEL} tabIndex={-1}
        data-testid="session-context-layers" onMouseDown={(e) => e.stopPropagation()}
        ref={setDialogNode}
        data-more-above={edges.above || undefined} data-more-below={edges.below || undefined}>
        <div className="am-head wn-dialog-head" data-fit-header="">
          <div className="am-head-text">
            <div className="app-modal-title" data-fit-title="">What it reads</div>
            <div className="am-sub">What Walnut gives this session, part by part</div>
          </div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={closeSessionContextLayers} aria-label="Close">{ICON_CLOSE}</button>
        </div>
        {state.error && <UnavailableState size="section" title="Could not read what it reads" detail={state.error} />}
        {!state.error && !data && <LoadingState size="section" title="Reading its parts…" />}
        {data && <Body data={data} />}
        {data && <Foot data={data} />}
      </div>
    </div>,
    document.body,
  );
}

export function SessionContextLayersHost() {
  const on = useExperimental('session_context_layers');
  const sid = useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => openSid,
  );
  if (!sid || !on) return null;
  return <LayersDialog sessionId={sid} />;
}
