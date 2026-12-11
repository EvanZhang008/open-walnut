/**
 * "What it reads" for a task session (experiment `session_context_layers`; 2026-12-11, the user, of
 * the context each layer puts into a session: "能不能ui上面也能显示要不我都不知道是啥"): one row per
 * part, its name and size; a click shows its words. The parts are the server's
 * (GET /api/context/layers, src/core/sessions/session-context-layers.ts), named in one place
 * (src/core/sessions/prompt-layers.ts), in three groups named by when they reach the session:
 *  - At its start: the layers of its start prompt, as the session holds them (a record);
 *  - With its messages: what its next message would carry now (a preview), and when each was told;
 *  - After a compaction: what Walnut would add if it compacted now (a preview).
 * Its first request's size, measured, is the pinned foot.
 *
 * The rows are Memory & instructions' folds (org/MemoryFold.tsx); a long text scrolls in its own box.
 * Opened from the session menu (desktop and phone) through a tiny store and drawn by one host in App
 * (the menu closes at once), as the raw view is. It takes the focus, keeps Tab inside, and gives the
 * focus back on close (useDialogFocus).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { fetchSessionContextLayers, type SessionContextLayers, type SessionContextPart, type SessionPromptLayer } from '@/api/context';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { useScrollEdges } from '@/hooks/useScrollEdges';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useExperimental } from '@/hooks/useExperimental';
import { LoadingState, UnavailableState, EmptyState } from '@/components/common/EmptyState';
import { Fold, ReadingArea, kChars } from '@/components/org/MemoryFold';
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
const characters = (n: number) => `${n.toLocaleString('en-US')} characters`;

function Row({ part, testId }: { part: SessionPromptLayer | SessionContextPart; testId: string }) {
  return (
    <Fold testId={testId} summary={<>{part.name} <span className="am-count">· {kChars(part.chars)}</span></>}>
      <p className="am-hint">{part.source}.</p>
      <ReadingArea text={part.text} testId="scl-text" label={part.name} />
    </Fold>
  );
}

function Group({ title, size, testId, children }: { title: string; size: number; testId: string; children: ReactNode }) {
  return (
    <section className="scl-group" data-testid={testId} aria-label={title}>
      <div className="scl-group-head">
        <span className="am-label">{title}</span>
        <span className="am-count">{characters(size)}</span>
      </div>
      {children}
    </section>
  );
}

function Body({ data }: { data: SessionContextLayers }) {
  const { start, messages, compaction } = data;
  return (
    <>
      <Group title="At its start" size={start.promptChars} testId="scl-start">
        {!start.stored
          ? <EmptyState size="row" title="No start prompt stored" hint="A session started before Walnut stored its prompt has none to show." />
          : (
            <p className="am-hint">
              {start.split === 'recorded' && 'The prompt it started with, as stored, split where Walnut built each part.'}
              {start.split === 'matched' && 'The prompt it started with, as stored. It started before Walnut recorded where each part begins, so only parts that read word for word as today\'s are named.'}
              {start.split === 'whole' && 'The prompt it started with, as stored. Walnut could not read today\'s parts in time, so it shows as one row.'}
            </p>
          )}
        <div className="scl-list">
          {start.layers.map((l) => <Row key={l.id} part={l} testId={`scl-layer-${l.id}`} />)}
        </div>
      </Group>

      <Group title="With its messages" size={total(messages.parts)} testId="scl-messages">
        <p className="am-hint" data-testid="scl-messages-preview">Sent with messages now: a preview of what its next message would carry, not a record of what it was sent.</p>
        {messages.parts.length > 0
          ? <div className="scl-list">{messages.parts.map((p) => <Row key={p.id} part={p} testId={`scl-msg-${p.id}`} />)}</div>
          : <EmptyState size="row" title="Nothing beside its words now" />}
        {messages.told.length > 0 && (
          <p className="am-hint" data-testid="scl-told">
            Told before, and not due again now: {messages.told.map((t) => `${t.name} (${pointInTime(t.at)})`).join(', ')}.
          </p>
        )}
      </Group>

      <Group title="After a compaction" size={total(compaction.parts)} testId="scl-compaction">
        <p className="am-hint" data-testid="scl-compaction-preview">
          {compaction.lastAt ? `Last compacted ${pointInTime(compaction.lastAt)}. ` : 'It has not compacted yet. '}
          If it compacted now: a preview of what Walnut would add, not a record of a past compaction.
        </p>
        {compaction.parts.length > 0
          ? <div className="scl-list">{compaction.parts.map((p) => <Row key={p.id} part={p} testId={`scl-compact-${p.id}`} />)}</div>
          : <EmptyState size="row" title="Nothing Walnut would add now" />}
      </Group>
    </>
  );
}

function LayersDialog({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<{ data?: SessionContextLayers; error?: string }>({});
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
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
  useDialogFocus(panel, LABEL);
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
  // One stable ref for both: the focus trap's panel and the scroll cue's box.
  const boxRef = useCallback((el: HTMLDivElement | null) => { setPanel(el); scrollBox(el); }, [scrollBox]);
  const phone = usePhoneLayout();
  const data = state.data;

  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={closeSessionContextLayers} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="app-modal am-modal scl-modal wn-dialog" role="dialog" aria-modal="true" aria-label={LABEL} tabIndex={-1}
        data-testid="session-context-layers" onMouseDown={(e) => e.stopPropagation()}
        ref={boxRef}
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
        {data && (
          <p className="am-hint wn-dialog-foot scl-foot" data-testid="scl-not-walnut">
            {data.firstRequest
              ? `Its first request read ${data.firstRequest.tokens.toLocaleString('en-US')} tokens in all, measured: its start prompt, its first message with what Walnut added to it, and what Walnut does not write (the engine's own prompt and tools, the skill list, the repository's instruction files).`
              : `Walnut does not write the engine's own prompt and tools, the skill list or the repository's instruction files; they are not shown here. ${data.firstRequestWhy ?? ''}`}
          </p>
        )}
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
