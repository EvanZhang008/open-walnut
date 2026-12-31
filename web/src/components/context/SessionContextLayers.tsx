/**
 * "What it reads" for a task session (experiment `session_context_layers`): it shows the context
 * each layer puts into a session, which is otherwise out of the person's sight. One row per
 * part, its name and size; a click shows its words. The parts are the server's
 * (GET /api/context/layers, src/core/sessions/session-context-layers.ts), named in one place
 * (src/core/sessions/prompt-layers.ts), in three groups named by when they reach the session:
 *  - At its start: the recorded start prompt's layers, with where it is from (its first launch, or a
 *    restart that rebuilt it) and when, and for Main or a VP what its startup hook would read back
 *    now (a preview);
 *  - With its messages: a preview of the next message (with the changed-instructions notice in its
 *    exact words when one is due), what only a message calls for (named), and when each hint was told;
 *  - After a compaction: what Walnut would add if it compacted now (a preview), or that it gets nothing then.
 * Each preview says which of three it is: unavailable (and why), partial (and what is missing), or
 * nothing due (PreviewState). The pinned subtitle names its task. The pinned foot is one line, its
 * first request's measured input tokens or why they are not shown; what they count opens under it.
 * Every size has its unit (size()), in a trailing column.
 *
 * The rows are Memory & instructions' folds (org/MemoryFold.tsx); a long text scrolls in its own box.
 * Head and foot stay outside the scrolling body (ScrollBody), whose fades are its own.
 * Opened from the session menu (desktop and phone) through a tiny store and drawn by one host in App
 * (the menu closes at once), as the raw view is. It takes the focus, keeps Tab inside, and gives the
 * focus back on close (useDialogFocus).
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { fetchSessionContextLayers, type FirstRequestUnread, type SessionContextLayers, type SessionContextPart, type SessionPromptLayer, type SessionReadGap } from '@/api/context';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useExperimental } from '@/hooks/useExperimental';
import { LoadingState, UnavailableState, EmptyState } from '@/components/common/EmptyState';
import { Fold, ReadingArea, ScrollBody } from '@/components/org/MemoryFold';
import { log } from '@/utils/log';
import { MODEL_MARKUP_HOSTS } from '@/utils/model-names';
import { pointInTime } from '@/utils/time';
import { ICON_CLOSE } from '../common/Icons';
import '@/styles/agent-memory.css';
import '@/styles/session-context-layers.css';

let openSid: string | null = null;
/**
 * The button of the menu whose row opened it, taken as it opens (the menu is still drawn then): the
 * focus goes back there wherever that menu sits, a host's header too (the Org page draws the
 * session's kebab in its own header, so a lookup limited to the session's header would lose the focus).
 */
let openFrom: HTMLElement | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };

export function openSessionContextLayers(sessionId: string): void {
  // A button inside a model's reply can carry the same state: only the app's own counts.
  openFrom = [...document.querySelectorAll<HTMLElement>('[aria-haspopup="menu"][aria-expanded="true"]')]
    .find((el) => !el.closest(MODEL_MARKUP_HOSTS)) ?? null;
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
function unreadLine(why: FirstRequestUnread, engine: string): string {
  switch (why) {
    case 'engine': return `First request: not measured for ${engine} sessions`;
    case 'remote': return 'First request: not read, its transcript is on another machine';
    case 'no-path': return 'First request: not read, where its transcript is is not known';
    case 'missing': return 'First request: not read, its transcript file is missing';
    case 'archived': return 'First request: not read, its transcript is archived';
    case 'no-usage': return 'First request: its transcript records no usage';
    case 'bounded': return 'First request: no usage in the part of its transcript read';
    case 'timeout': return 'First request: the read of its transcript timed out';
    case 'failed': return 'First request: the read of its transcript failed';
  }
}

const gapWords = (gaps: readonly SessionReadGap[]) => gaps.map((g) => `${g.what} (${g.why})`).join('; ');

/**
 * A preview's state under its rows, three never shown as one another: unavailable (nothing read,
 * and why), partial (what was read is above, what was not is named), and nothing due.
 */
function PreviewState({ gaps, shown, none, testId }: { gaps: readonly SessionReadGap[]; shown: boolean; none: string; testId: string }) {
  if (gaps.length && !shown) return <UnavailableState size="row" title="Preview unavailable" hint={`Not read: ${gapWords(gaps)}.`} testId={testId} data={{ state: 'unavailable' }} />;
  if (gaps.length) return <UnavailableState size="row" title="Partial preview" hint={`Shown above: what was read. Not read: ${gapWords(gaps)}.`} testId={testId} data={{ state: 'partial' }} />;
  if (!shown) return <EmptyState size="row" title={none} testId={testId} data={{ state: 'none' }} />;
  return null;
}

/** A row's name, and its size in the trailing column (below a long name on a narrow screen). */
function RowSummary({ name, chars }: { name: string; chars: number }) {
  return (
    <span className="scl-row-line">
      <span className="scl-name">{name}</span>
      <span className="am-count scl-size">{size(chars)}</span>
    </span>
  );
}

function Row({ part, testId }: { part: SessionPromptLayer | SessionContextPart; testId: string }) {
  const partial = 'partial' in part ? part.partial : undefined;
  return (
    <Fold testId={testId} summary={<RowSummary name={part.name} chars={part.chars} />}>
      <p className="am-hint" data-testid="scl-detail">{part.source}. {exact(part.chars)}.</p>
      {partial && <p className="am-hint am-error" data-testid="scl-partial">Partial: {partial}. What was read is below.</p>}
      <ReadingArea text={part.text} testId="scl-text" label={part.name} />
    </Fold>
  );
}

function Group({ title, size: chars, testId, children }: { title: string; size?: number; testId: string; children: ReactNode }) {
  return (
    <section className="scl-group" data-testid={testId} aria-label={title}>
      <div className="scl-group-head">
        <span className="am-label">{title}</span>
        {chars !== undefined && <span className="am-count scl-size">{size(chars)}</span>}
      </div>
      {children}
    </section>
  );
}

/** A heading inside a group: what the rows under it are, and their size. */
function SubHead({ title, size: chars, testId }: { title: string; size?: number; testId: string }) {
  return (
    <div className="scl-sub-head" data-testid={testId}>
      <span className="scl-sub-title">{title}</span>
      {chars !== undefined && <span className="am-count scl-size">{size(chars)}</span>}
    </div>
  );
}

/** Where the recorded prompt is from (its first launch, or a restart that rebuilt it), and how it is split. */
function provenance(start: SessionContextLayers['start']): string {
  const at = start.at ? `, ${pointInTime(start.at)}` : '';
  const which = start.by === 'launch'
    ? `First launch${at}.`
    : start.by === 'restart'
      ? `Rebuilt at a restart${at}.`
      : 'Which start stored it, and when, is not recorded.';
  const split = start.split === 'recorded'
    ? ' Split where Walnut built each part.'
    : start.split === 'matched'
      ? ' Its start did not record where each part begins, so only parts that read word for word as today\'s are named.'
      : ' Walnut could not read today\'s parts in time, so it shows as one row.';
  return which + split;
}

function StartGroup({ start }: { start: SessionContextLayers['start'] }) {
  return (
    <Group title="At its start" testId="scl-start">
      {start.stored && (
        <>
          <SubHead title="Recorded start prompt" size={start.promptChars} testId="scl-recorded" />
          <p className="am-hint" data-testid="scl-start-when">{provenance(start)}</p>
          <div className="scl-list">{start.layers.map((l) => <Row key={l.id} part={l} testId={`scl-layer-${l.id}`} />)}</div>
        </>
      )}
      {!start.stored && start.notRecorded && <EmptyState size="row" title="Its start text is not recorded" hint={start.notRecorded} testId="scl-not-recorded" />}
      {!start.stored && !start.notRecorded && <EmptyState size="row" title="No start prompt stored" hint="A session started before Walnut stored its prompt has none to show." />}
      {start.startupHooked && (
        <>
          <SubHead title="If it started now" size={start.startup?.chars} testId="scl-startup-head" />
          <p className="am-hint" data-testid="scl-startup-label">What its startup hook would read back, a preview. Walnut keeps no copy of what its last start got.</p>
          {start.startup && <div className="scl-list"><Row part={start.startup} testId="scl-startup" /></div>}
          <PreviewState gaps={start.gaps} shown={!!start.startup} none="Its startup hook would read back nothing now" testId="scl-startup-state" />
        </>
      )}
    </Group>
  );
}

function MessagesGroup({ messages }: { messages: SessionContextLayers['messages'] }) {
  return (
    <Group title="With its messages" size={total(messages.parts)} testId="scl-messages">
      <p className="am-hint" data-testid="scl-messages-preview">Preview of the next message: what Walnut would add to any message it is sent now, not a record of what it was sent.</p>
      {messages.parts.length > 0 && <div className="scl-list">{messages.parts.map((p) => <Row key={p.id} part={p} testId={`scl-msg-${p.id}`} />)}</div>}
      <PreviewState gaps={messages.gaps} shown={messages.parts.length > 0} none="Nothing Walnut would add to its next message now" testId="scl-messages-state" />
      {messages.notice === 'none' && <p className="am-hint" data-testid="scl-notice-none">Changed default instructions: none due now.</p>}
      {messages.conditional.length > 0 && (
        <p className="am-hint" data-testid="scl-conditional">Added only when a message calls for it: {messages.conditional.join('; ')}.</p>
      )}
      {messages.told.length > 0 && (
        <p className="am-hint" data-testid="scl-told">
          Told before, and not due again now: {messages.told.map((t) => `${t.name} (${pointInTime(t.at)})`).join(', ')}.
        </p>
      )}
    </Group>
  );
}

function CompactionGroup({ compaction }: { compaction: SessionContextLayers['compaction'] }) {
  const why = compaction.hooked
    ? 'If it compacted now: a preview of what Walnut would add, not a record of a past compaction.'
    : compaction.off.length
      ? 'Walnut\'s compaction hooks are switched off on this server, so it would get no note from Walnut.'
      : 'This engine gets no note from Walnut after a compaction.';
  return (
    <Group title="After a compaction" size={compaction.hooked ? total(compaction.parts) : undefined} testId="scl-compaction">
      <p className="am-hint" data-testid="scl-compaction-preview">
        {compaction.lastAt ? `Last compacted ${pointInTime(compaction.lastAt)}. ` : 'It has not compacted yet. '}{why}
      </p>
      {compaction.hooked && compaction.parts.length > 0 && (
        <div className="scl-list">{compaction.parts.map((p) => <Row key={p.id} part={p} testId={`scl-compact-${p.id}`} />)}</div>
      )}
      {compaction.hooked && <PreviewState gaps={compaction.gaps} shown={compaction.parts.length > 0} none="Nothing Walnut would add now" testId="scl-compaction-state" />}
      {compaction.hooked && compaction.off.length > 0 && (
        <p className="am-hint" data-testid="scl-compaction-off">Switched off on this server: {compaction.off.join(', ')}.</p>
      )}
    </Group>
  );
}

/** The pinned foot: one short line (the measured first request, or why it is not shown); the rest opens under it. */
function Foot({ data }: { data: SessionContextLayers }) {
  const line = data.firstRequest
    ? `First request: ${data.firstRequest.tokens.toLocaleString('en-US')} input tokens`
    : unreadLine(data.firstRequestUnread ?? 'no-usage', data.engineName);
  return (
    <div className="wn-dialog-foot scl-foot" data-testid="scl-not-walnut">
      <details className="scl-foot-more">
        <summary data-testid="scl-first-request">{line}</summary>
        <p className="am-hint">
          {data.firstRequest
            ? 'Measured from its transcript: input, cache write and cache read tokens of its first request, which holds its start prompt, its first message with what Walnut added to it, and what Walnut does not write: the engine\'s own prompt and tools, the skill list and the repository\'s instruction files. How much each of those took is not measured.'
            : 'Walnut does not write the engine\'s own prompt and tools, the skill list or the repository\'s instruction files, so they are not shown here. Its first request\'s measured size, where its engine records one, counts them too.'}
        </p>
      </details>
    </div>
  );
}

/**
 * The menu's button that opened it (openFrom); else the session panel's on a desktop, the top bar's on
 * a phone (its row went with its menu).
 */
const openerOf = (sessionId: string) => (): HTMLElement | null =>
  (openFrom?.isConnected ? openFrom : null)
    ?? document.querySelector<HTMLElement>(`.session-panel[data-session-id="${CSS.escape(sessionId)}"] .session-panel-header .task-kebab-btn`)
    ?? document.querySelector<HTMLElement>('.phone-topbar .task-kebab-btn');

function LayersDialog({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<{ data?: SessionContextLayers; error?: string }>({});
  const [dialogNode, setDialogNode] = useState<HTMLDivElement | null>(null);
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
  const [opener] = useState(() => openerOf(sessionId));
  useDialogFocus(dialogNode, LABEL, opener);
  const phone = usePhoneLayout();
  const data = state.data;

  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={closeSessionContextLayers} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="app-modal am-modal am-split scl-modal wn-dialog" role="dialog" aria-modal="true" aria-label={LABEL} tabIndex={-1}
        data-testid="session-context-layers" onMouseDown={(e) => e.stopPropagation()}
        ref={setDialogNode}>
        <div className="am-head wn-dialog-head" data-fit-header="" data-fit-top="">
          <div className="am-head-text">
            <div className="app-modal-title" data-fit-title="">What it reads</div>
            <div className="am-sub scl-task" data-testid="scl-task" title={data?.taskTitle}>{data ? data.taskTitle ?? 'A session with no task' : '\u00a0'}</div>
          </div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={closeSessionContextLayers} aria-label="Close">{ICON_CLOSE}</button>
        </div>
        <ScrollBody testId="scl-body">
          {state.error && <UnavailableState size="section" title="Could not read what it reads" detail={state.error} />}
          {!state.error && !data && <LoadingState size="section" title="Reading its parts…" />}
          {data && (
            <>
              <StartGroup start={data.start} />
              <MessagesGroup messages={data.messages} />
              <CompactionGroup compaction={data.compaction} />
            </>
          )}
        </ScrollBody>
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
