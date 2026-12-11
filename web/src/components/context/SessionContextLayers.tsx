/**
 * "What it reads" for a task session (experiment `session_context_layers`; 2026-12-11, the user, of
 * the context each layer puts into a session: "能不能ui上面也能显示要不我都不知道是啥"): one row per
 * part, its name and size; a click shows its words. The parts are the server's
 * (GET /api/context/layers, src/core/sessions/session-context-layers.ts), named in one place
 * (src/core/sessions/prompt-layers.ts):
 *  - the layers of its start prompt, as the session holds them;
 *  - the parts sent beside it (the tool instructions, ORG rules and memory, team guidance, its own
 *    MEMORY.md), as they read now;
 *  - what a compaction sends again;
 *  - how much of its first request Walnut did not write.
 *
 * Opened from the session menu through a tiny store and drawn by one host in App (the menu closes
 * at once), as the raw view is.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { fetchSessionContextLayers, type SessionContextLayers } from '@/api/context';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useExperimental } from '@/hooks/useExperimental';
import { LoadingState, UnavailableState, EmptyState } from '@/components/common/EmptyState';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import { ContextSection } from './ContextSection';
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

const chars = (n: number): string => `${n.toLocaleString('en-US')} characters`;

function Words({ text }: { text: string }) {
  return <pre className="am-text scl-text" data-testid="scl-text">{text}</pre>;
}

function Body({ data }: { data: SessionContextLayers }) {
  const compactChars = data.compaction.parts.reduce((n, p) => n + p.chars, 0);
  const sentChars = data.sent.reduce((n, p) => n + p.chars, 0);
  return (
    <>
      <div className="scl-group" data-testid="scl-start">
        <div className="scl-group-head">
          <span className="am-label">When it started</span>
          <span className="am-count">{chars(data.promptChars)}</span>
        </div>
        {!data.stored && <EmptyState size="row" title="No start prompt stored" hint="A session started before Walnut stored its prompt has none to show." />}
        {data.unsplit && <p className="am-hint">Walnut could not build today's parts in time, so the prompt shows as one row.</p>}
        {data.layers.map((l) => (
          <ContextSection key={l.id} title={l.name} size={chars(l.chars)} note={l.changed ? 'Older wording' : undefined} testId={`scl-layer-${l.id}`}>
            <p className="am-hint">{l.source}{l.changed ? '. Part of it reads otherwise today; a compaction tells it the new words.' : ''}</p>
            <Words text={l.text} />
          </ContextSection>
        ))}
      </div>

      {data.sent.length > 0 && (
        <div className="scl-group" data-testid="scl-sent">
          <div className="scl-group-head">
            <span className="am-label">Sent beside it</span>
            <span className="am-count">{chars(sentChars)}</span>
          </div>
          {data.sent.map((p) => (
            <ContextSection key={p.id} title={p.name} size={chars(p.chars)} testId={`scl-sent-${p.id}`}>
              <p className="am-hint">{p.when}. {p.source}.{p.toldAt ? ` Last sent ${pointInTime(p.toldAt)}.` : ''} As it reads now:</p>
              <Words text={p.text} />
            </ContextSection>
          ))}
        </div>
      )}

      <div className="scl-group" data-testid="scl-compaction">
        <ContextSection title="Sent again after a compaction" size={chars(compactChars)} testId="scl-compaction-row">
          <p className="am-hint">
            {data.compaction.lastAt ? `Last compaction ${pointInTime(data.compaction.lastAt)}. ` : 'It has not been compacted yet. '}
            A compaction drops what it was told, so Walnut sends these again (sizes as of now), with its open subtasks and requests, its place and your recent words.
          </p>
          {data.compaction.parts.length === 0
            ? <EmptyState size="row" title="Nothing beyond its open items" />
            : (
              <ul className="scl-parts">
                {data.compaction.parts.map((p) => (
                  <li key={p.id}><span>{p.name}</span><span className="am-count">{chars(p.chars)}</span></li>
                ))}
              </ul>
            )}
        </ContextSection>
      </div>

      <p className="am-hint scl-not-walnut" data-testid="scl-not-walnut">
        {data.firstRequest
          ? `Its first request read ${data.firstRequest.tokens.toLocaleString('en-US')} tokens; about ${Math.max(0, data.firstRequest.tokens - data.firstRequest.walnutTokens).toLocaleString('en-US')} of them Walnut did not write: the engine's own prompt and tools, the skill list, the repository's instruction files, and the first message.`
          : `Walnut does not write the engine's own prompt and tools, the skill list or the repository's instruction files; they are not counted here. ${data.firstRequestWhy ?? ''}`}
      </p>
    </>
  );
}

function LayersDialog({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<{ data?: SessionContextLayers; error?: string }>({});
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
  const phone = usePhoneLayout();

  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={closeSessionContextLayers} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="app-modal am-modal wn-dialog" role="dialog" aria-modal="true" aria-label="What this session reads"
        data-testid="session-context-layers" onMouseDown={(e) => e.stopPropagation()}>
        <div className="am-head wn-dialog-head" data-fit-header="">
          <div className="am-head-text">
            <div className="app-modal-title" data-fit-title="">What it reads</div>
            <div className="am-sub">What Walnut gives this session, part by part</div>
          </div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={closeSessionContextLayers} aria-label="Close">{ICON_CLOSE}</button>
        </div>
        {state.error && <UnavailableState size="section" title="Could not read what it reads" detail={state.error} />}
        {!state.error && !state.data && <LoadingState size="section" title="Reading its parts…" />}
        {state.data && <Body data={state.data} />}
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
