/**
 * Provenance card for Walnut-authored session envelopes.
 *
 * A session→session message arrives in the receiving CLI's stdin wrapped in a
 * machine-readable envelope (see session-envelope.ts). Rendered as prose it was
 * a wall of blue bubble in which the ONE thing a human needs — which session /
 * task is this about — was an 8-char hex fragment buried mid-sentence, and the
 * machine framing (fence markers, the "carries no user authorization" warning,
 * the follow-up command) dominated the actual words.
 *
 * This card inverts that: who + which task in the header, the other session's
 * words as the body, and every machine line folded into one disclosure.
 *
 * It cards both the current `<walnut-message …>` tag and the pre-v2 prose shapes,
 * plus Claude Code's own `<cross-session-message …>`; the parser normalizes all
 * of them, so this file only ever reads a SessionEnvelope.
 *
 * Two things it deliberately does NOT do:
 *  · It never re-parses the body looking for structure. The body is the other
 *    session's untrusted text; the header comes only from attributes/framing
 *    outside it (that is the injection defence — see session-envelope.ts).
 *  · It never invents a link. The 8-char short id becomes a clickable chip only
 *    when it resolves to exactly ONE live session (the same unique-prefix rule
 *    the server's session_send uses); otherwise it stays plain text.
 *
 * Clicks ride the existing `.session-link` / `.task-link` delegation on
 * `.session-msg-content` (useEntityClickHandler), so the chips open the Home
 * session column / focus the task through exactly the same path as chat pills.
 *
 * Every card starts FOLDED to one line of who and one line of what: the sender's
 * own TL;DR (`title`), a notice's outcome sentence, or the first sentence of the
 * words (message-fold.ts). A click opens the rest; a slim reply-request row has
 * nothing to fold.
 */
import { matchIdRef } from '../../../../src/lib/id-ref';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  envelopeDirectionGlyph,
  envelopeDirectionLabel,
  type EnvelopeSegment,
  type NoticeQuoteSection,
  type SessionEnvelope,
  type SessionEnvelopePeer,
  type SessionEnvelopeSource,
} from '@open-walnut/history-session-envelope';
import { candidateTaskId, resolveRefInIndex } from '@/components/chat/session-mention';
import {
  ensureSessionMentionIndex,
  getSessionMentionIndex,
  subscribeSessionMentionIndex,
} from '@/stores/session-mention-index';
import { sessionStatusStore } from '@/stores/session-status-store';
import { useTaskLabel } from '@/hooks/useEntityLabels';
import { AgentText } from '@/components/common/AgentText';
import { TextFold } from '@/components/common/TextFold';
import type { AgentTextSource } from '@/utils/agent-text-source';
import { copyTextRobust } from '@/utils/clipboard';
import { log } from '@/utils/log';
import { useHostDisplayLabels } from '@/hooks/useHostDisplayLabel';
import { fallbackTitle, foldKey, foldSummary, noticeText, noticeTitle, useMessageFold } from './message-fold';
import { CardMain, CardWho } from './MessageCard';
import { openingSegment } from './opening-message';
import { StepIcon, envelopeStepIcon } from './StepIcon';
import { disclosureIds, useDetailsDisclosure } from './row-disclosure';
import '@/styles/provenance-quote.css';
import '@/styles/provenance-fold.css';
import '@/styles/opening-message.css';
import '@/styles/own-words-beside-note.css';

/** '__local__' is the wire value; the envelope prints 'local'. */
function hostLabel(host: string | undefined): string | undefined {
  if (!host) return undefined;
  return host === '__local__' ? 'local' : host;
}

interface ResolvedPeer {
  /** Full session id — present only when resolution was unambiguous. */
  fullId?: string;
  /** Live title when resolved (never truncated), else the envelope's printed one. */
  title?: string;
  host?: string;
  taskId?: string;
  /** The short id matched more than one session: show text, never a link. */
  ambiguous: boolean;
}

/**
 * Resolve the envelope's peer against the in-browser session index — the same
 * unique-id-prefix rule the server applies, so a chip can never point at a
 * different session than a `session_send` with that same short id would reach.
 */
function useResolvedPeer(peer: SessionEnvelopePeer, source?: SessionEnvelopeSource): ResolvedPeer {
  const candidates = useSyncExternalStore(
    subscribeSessionMentionIndex,
    getSessionMentionIndex,
    getSessionMentionIndex,
  );
  useEffect(() => { void ensureSessionMentionIndex(); }, []);

  const resolved = useMemo<ResolvedPeer>(() => {
    if (peer.anonymous) return { host: peer.host, ambiguous: false };
    // A Walnut envelope prints the target's FULL id — no prefix guessing.
    const exact = peer.sessionId
      ? candidates.find((c) => c.id === peer.sessionId)
      : undefined;
    // Claude Code's `from-session` names a CLI session Walnut may not track at
    // all, so it earns a link only by being IN the live index; a Walnut envelope's
    // own id is authoritative even when the index has not caught up yet.
    if (peer.sessionId && (exact || source !== 'claude-code')) {
      return {
        fullId: peer.sessionId,
        title: exact?.title || peer.title,
        host: hostLabel(exact?.host) ?? peer.host,
        ...(candidateTaskId(exact) ? { taskId: candidateTaskId(exact) } : {}),
        ambiguous: false,
      };
    }
    if (!peer.shortId) return { title: peer.title, host: peer.host, ambiguous: false };
    const hit = resolveRefInIndex(peer.shortId, candidates);
    if (hit) {
      return {
        fullId: hit.id,
        title: hit.title || peer.title,
        host: hostLabel(hit.host) ?? peer.host,
        ...(candidateTaskId(hit) ? { taskId: candidateTaskId(hit) } : {}),
        ambiguous: false,
      };
    }
    const matches = matchIdRef(candidates, peer.shortId).length;
    return { title: peer.title, host: peer.host, ambiguous: matches > 1 };
  }, [candidates, peer, source]);

  // Task id, best source first: the envelope printed one (notification shape) →
  // the session index → the WS-fed status store (fresher after a task move).
  const taskId = peer.taskId
    ?? resolved.taskId
    ?? (resolved.fullId ? sessionStatusStore.getStatus(resolved.fullId)?.taskId ?? undefined : undefined);

  // One line per short id that stays unresolvable, not one per index refresh:
  // a chat can hold dozens of these cards and this is diagnostics, not an event.
  const loggedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!peer.shortId || resolved.fullId || loggedRef.current === peer.shortId) return;
    loggedRef.current = peer.shortId;
    log.info('session-envelope', 'peer short id did not resolve to one session', {
      shortId: peer.shortId, ambiguous: resolved.ambiguous, indexSize: candidates.length,
    });
  }, [peer.shortId, resolved.fullId, resolved.ambiguous, candidates.length]);

  return taskId ? { ...resolved, taskId } : resolved;
}

/** Words with no writer of their own: never the receiving session's machine. */
const NO_WRITER: AgentTextSource = { unknownSource: true };

/** A card's writer: the envelope's saved author host, else its one resolved session, else unknown. */
export function peerTextSource(peer: SessionEnvelopePeer, fullId: string | undefined): AgentTextSource {
  const sid = fullId ? { sessionId: fullId } : {};
  if (peer.host) return { host: peer.host, ...sid };
  if (fullId) return { sessionId: fullId };
  return NO_WRITER;
}

function CopyChip({ value, label, title }: { value: string; label: string; title: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1_200);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className="provenance-chip provenance-chip-copy"
      title={title}
      onClick={(e) => { e.stopPropagation(); void copyTextRobust(value); setCopied(true); }}
    >{copied ? 'copied' : label}</button>
  );
}

/**
 * Who the message is from or about, as the reader knows them: its task as a pill
 * (a click opens it), else its session by title, else words; the host it runs on
 * beside it. An id means nothing to a reader, so none shows here; the ids live in
 * the details.
 */
function InboundWho({ envelope, resolved, sender, senderTitle }: {
  envelope: SessionEnvelope;
  resolved: ResolvedPeer;
  sender: string;
  senderTitle?: string;
}) {
  const hostName = useHostDisplayLabels();
  const fallback = resolved.fullId ? (
    <a
      className="badge badge-accent provenance-chip provenance-chip-session session-link op-card-to-pill"
      data-session-id={resolved.fullId}
      href={`/sessions?id=${resolved.fullId}`}
      title={resolved.title ? `Open ${resolved.title}` : 'Open the session'}
    ><span>{resolved.title || sender}</span></a>
  ) : <span className="op-card-to-text" title={senderTitle ?? sender}>{sender}</span>;
  return (
    <CardWho
      glyph={envelopeDirectionGlyph(envelope.kind)}
      icon={envelopeStepIcon(envelope.kind)}
      direction={foldDirection(envelope)}
      taskIds={resolved.taskId ? [resolved.taskId] : []}
      fallback={fallback}
      label={resolved.host ? hostName(resolved.host) : undefined}
      tooltip={senderTitle}
    />
  );
}

/** "Reply from", "From", … — the word before the sender on the folded line. */
function foldDirection(envelope: SessionEnvelope): string {
  if (envelope.peer.anonymous) return 'From';
  switch (envelope.kind) {
    case 'reply': return 'Reply from';
    // Walnut's own notice: the program, not a person or a task (history-session-envelope.ts systemSender).
    case 'notification': return 'System, about';
    case 'trigger': return 'Trigger';
    case 'app-state': return 'App state from';
    default: return envelope.source === 'claude-code' ? 'Claude Code session' : 'From';
  }
}

/**
 * The folded title, best source first; never empty when the card has words. A
 * notice's outcome runs to several sentences (measured on real notices: median
 * 183 characters), so it folds to its first.
 */
function foldTitle(envelope: SessionEnvelope): string | undefined {
  if (envelope.title) return envelope.title;
  if (envelope.kind === 'notification' && envelope.statusLine) return noticeTitle(envelope.statusLine);
  if (envelope.kind === 'trigger' && envelope.statusLine && envelope.statusLine !== 'scheduled') return envelope.statusLine;
  return fallbackTitle(envelope.body) ?? fallbackTitle(envelope.quote?.[0]?.text);
}

/**
 * The folded summary, two lines at most: what the message says past its title.
 * A notice's is the words it quotes from the task (its last message), else its
 * own lines (a digest's projects), else the rest of its outcome.
 */
function cardSummary(envelope: SessionEnvelope, title: string | undefined): string | undefined {
  switch (envelope.kind) {
    case 'notification':
      return foldSummary(
        title,
        envelope.quote?.find((q) => q.kind === 'message')?.text,
        envelope.detail,
        envelope.quote?.[0]?.text,
        envelope.statusLine ? noticeText(envelope.statusLine) : undefined,
      );
    // A patch of an App's state reads as noise in a line.
    case 'app-state': return undefined;
    default: return foldSummary(title, envelope.body);
  }
}

/**
 * A block a Walnut notification quoted from the session it is about: its last
 * message (rendered like any other session's words) or the tool calls it made
 * after it (plain lines, never markdown: they are command summaries).
 */
function NoticeQuote({ section, source }: { section: NoticeQuoteSection; source: AgentTextSource }) {
  return (
    <div className="provenance-quote" data-quote-kind={section.kind}>
      <div className="provenance-quote-label">
        {section.label}
        {section.clipped && <span className="provenance-quote-note"> (clipped; the rest is in its history)</span>}
      </div>
      {section.kind === 'message'
        ? <EnvelopeBody body={section.text} source={source} />
        : (
          <ul className="provenance-actions">
            {section.text.split('\n').filter((line) => line.trim()).map((line, i) => (
              <li key={i} title={line}><code>{line}</code></li>
            ))}
          </ul>
        )}
    </div>
  );
}

/** The other session's own words. Quoted, never presented as the user's; AgentText with their writer. */
function EnvelopeBody({ body, source }: { body: string; source: AgentTextSource }) {
  return (
    <blockquote className="provenance-body markdown-body">
      <AgentText className="provenance-body-text" text={body} {...source} />
    </blockquote>
  );
}

/** Everything the model was told that a human does not need on screen, ids included. */
function EnvelopeDetails({ envelope, sessionId }: { envelope: SessionEnvelope; sessionId?: string }) {
  const requestId = envelope.requestId ?? envelope.replyRequest?.requestId;
  const disclosure = useDetailsDisclosure(disclosureIds.content('envelope', `${requestId ?? ''}|${envelope.body ?? ''}`));
  return (
    <details className="provenance-details" {...disclosure}>
      <summary>Envelope details</summary>
      {(requestId || sessionId) && (
        <div className="provenance-ids">
          {requestId && <span>Request <code className="provenance-rq">{requestId}</code></span>}
          {sessionId && (
            <span>
              Session <code>{sessionId}</code>
              <CopyChip value={sessionId} label="copy" title="Copy the session id" />
            </span>
          )}
        </div>
      )}
      {envelope.followUp && (
        <div className="provenance-followup">
          <code>{envelope.followUp}</code>
          <CopyChip value={envelope.followUp} label="copy" title="Copy the follow-up command" />
        </div>
      )}
      {/* Claude Code's transport address. Diagnostic only: it is not a Walnut id,
          so it never becomes a chip or a link — it lives here or nowhere. */}
      {envelope.source === 'claude-code' && envelope.peer.address && (
        <div className="provenance-address">
          <span className="provenance-address-label">Address</span>
          <code>{envelope.peer.address}</code>
        </div>
      )}
      <pre className="provenance-raw">{envelope.raw}</pre>
    </details>
  );
}

/**
 * The words of the message that started the session, under its head: cut to a dozen lines with
 * "Show more", so a long hand-over never fills the screen. A copy of what the open card holds, so
 * find counts them there (as it does the summary) and opens the card to land on them.
 */
function OpeningWords({ children }: { children: ReactNode }) {
  return (
    <div className="opening-message" data-find-skip="">
      <TextFold className="opening-message-words" testId="opening-message-words" toggleClassName="opening-message-toggle">{children}</TextFold>
    </div>
  );
}

/** Walnut's own word to the engine that takes a task over (core/sessions/engine-switch.ts): not what the session is about. */
const SWITCH_NOTE = /^Walnut \((?:engine switch|task move)\)$/;

/** `opening`: the message that started the session; closed, it shows its words, not a summary of them. */
function ProvenanceCard({ envelope, opening = false }: { envelope: SessionEnvelope; opening?: boolean }) {
  const resolved = useResolvedPeer(envelope.peer, envelope.source);
  const writer = peerTextSource(envelope.peer, resolved.fullId);
  const taskLabel = useTaskLabel(resolved.taskId);
  const [open, toggle] = useMessageFold(foldKey(envelope.raw));
  const { kind, peer, source } = envelope;

  // A bare reply-requested trailer names no peer and carries no words — it is a
  // one-line instruction, so it gets a one-line row instead of a card.
  if (kind === 'reply-request') {
    return (
      <div className="provenance-card provenance-card-slim" data-envelope-kind={kind}>
        <span className="provenance-glyph" aria-hidden="true"><StepIcon name={envelopeStepIcon(kind)} /></span>
        <span className="provenance-label">{envelopeDirectionLabel(kind, source)}</span>
        <EnvelopeDetails envelope={envelope} />
      </div>
    );
  }

  const title = foldTitle(envelope);
  // Its own words where it is what the session is about: not while open (they are in the detail),
  // nor for a card with no words past its head.
  const wordsShown = opening && !SWITCH_NOTE.test(peer.title ?? '') && !open && !!(envelope.body?.trim() || envelope.detail?.trim() || envelope.quote?.length);

  // A trigger comes from a routine, not a session: no peer to resolve, no chips.
  // The fold line names the routine (and says when it was a plain scheduled run),
  // the title is the daemon's "fired <when>, N new items", and the open card is
  // the delivery the model was given.

  if (kind === 'trigger') {
    const name = (peer.title ?? '').replace(/^Trigger:\s*/, '') || 'Routine';
    const scheduled = envelope.statusLine === 'scheduled';
    // Its title is the note line when there is one, else the body's first sentence (a copy).
    const titleCopy = !envelope.title && !(envelope.statusLine && !scheduled);
    return (
      <div className="provenance-card" data-envelope-kind={kind} data-folded={open ? 'false' : 'true'}>
        <CardWho
          glyph={envelopeDirectionGlyph(kind)}
          icon={envelopeStepIcon(kind)}
          direction={scheduled ? 'Routine ran on schedule' : foldDirection(envelope)}
          taskIds={[]}
          fallback={<span className="op-card-to-text">{name}</span>}
        />
        <CardMain title={wordsShown && titleCopy ? undefined : title} titleCopy={titleCopy} summary={wordsShown ? undefined : cardSummary(envelope, title)} open={open} onToggle={toggle} />
        {wordsShown && envelope.body !== undefined && <OpeningWords><EnvelopeBody body={envelope.body} source={NO_WRITER} /></OpeningWords>}
        {open && (
          <div className="op-card-detail">
            {envelope.body !== undefined && <EnvelopeBody body={envelope.body} source={NO_WRITER} />}
            <EnvelopeDetails envelope={envelope} />
          </div>
        )}
      </div>
    );
  }

  // App state comes from a plugin App, not a session: the fold names the App and
  // says how much changed; open, it is the exact text the model read, verbatim
  // (a line patch read as markdown would turn its -/+ lines into a list).
  if (kind === 'app-state') {
    return (
      <div className="provenance-card" data-envelope-kind={kind} data-folded={open ? 'false' : 'true'}>
        <CardWho
          glyph={envelopeDirectionGlyph(kind)}
          icon={envelopeStepIcon(kind)}
          direction={foldDirection(envelope)}
          // The App is who sent it; its about-task is the task receiving the state, not a sender.
          taskIds={[]}
          fallback={<span className="op-card-to-text">{peer.title || 'an App'}</span>}
        />
        <CardMain title={envelope.title} open={open} onToggle={toggle} />
        {open && (
          <div className="op-card-detail">
            {envelope.body !== undefined && <pre className="provenance-app-state">{envelope.body}</pre>}
            <EnvelopeDetails envelope={envelope} />
          </div>
        )}
      </div>
    );
  }

  // A session is named by its title, never by its id.
  const headline = peer.anonymous
    ? 'Unidentified process (no tracked session)'
    // A Walnut notice that names no other task or session is about this one (a restart,
    // a move to a new folder, a changed place).
    : resolved.title || (envelope.kind === 'notification' && !resolved.taskId && !resolved.fullId ? 'this session' : 'another session');
  // Who sent it, as the reader knows them: the task, then the session's own title.
  const sender = peer.anonymous ? 'an unidentified process' : taskLabel?.title || headline;
  // A notice's outcome IS its folded title; open, it is repeated only when the fold cut it.
  const status = envelope.statusLine && kind === 'notification' ? noticeText(envelope.statusLine) : envelope.statusLine;
  const statusIsTitle = kind === 'notification' && !envelope.title && title === status;

  const words = (
    <>
      {envelope.quote?.map((section, i) => (
        <NoticeQuote key={i} section={section} source={writer} />
      ))}
      {/* A notice's own text (its lines, its body) is Walnut's, not the session it is about; every other body is the peer's. */}
      {envelope.detail !== undefined && <EnvelopeBody body={envelope.detail} source={NO_WRITER} />}
      {envelope.body !== undefined && <EnvelopeBody body={envelope.body} source={kind === 'notification' ? NO_WRITER : writer} />}
    </>
  );

  return (
    <div
      className="provenance-card"
      data-envelope-kind={kind}
      data-folded={open ? 'false' : 'true'}
      aria-label={`${envelopeDirectionLabel(kind, source)}: ${sender}`}
      {...(peer.anonymous ? { 'data-anonymous': 'true' } : {})}
      {...(source ? { 'data-envelope-source': source } : {})}
    >
      <InboundWho envelope={envelope} resolved={resolved} sender={sender} senderTitle={headline} />
      <CardMain
        // A title made from the words below it says them twice; a notice's is its outcome, said nowhere else.
        title={wordsShown && !envelope.title && kind !== 'notification' ? undefined : title}
        // Derived (no sender title) and the open card shows its source: a copy.
        titleCopy={!envelope.title && !statusIsTitle}
        summary={wordsShown ? undefined : cardSummary(envelope, title)} open={open} onToggle={toggle} />
      {wordsShown && <OpeningWords>{words}</OpeningWords>}
      {open && (
        <div className="op-card-detail">
          {envelope.askedPreview && (
            <div className="provenance-asked">
              <span className="provenance-asked-label">You asked</span>
              <span className="provenance-asked-text">{envelope.askedPreview}</span>
            </div>
          )}
          {status && !statusIsTitle && <div className="provenance-status">{status}</div>}
          {words}
          {envelope.replyRequest && (
            <div className="provenance-reply-request">
              <span className="provenance-reply-request-label">Reply requested</span>
              {envelope.replyRequest.command && (
                <CopyChip
                  value={envelope.replyRequest.command}
                  label="copy reply command"
                  title={envelope.replyRequest.command}
                />
              )}
            </div>
          )}
          <EnvelopeDetails envelope={envelope} sessionId={resolved.fullId} />
        </div>
      )}
    </div>
  );
}

/**
 * Render a parsed message: ordinary text stays ordinary (a batched delivery can
 * put a human message and an envelope in one bubble), each envelope becomes a card.
 */
export function SessionEnvelopeSegments({ segments, plainSource, bubble = false, opening = false }: {
  segments: EnvelopeSegment[];
  /** The plain runs' writer when the row names one; never passed to a card. */
  plainSource?: AgentTextSource;
  /** The plain runs are the person's own words: drawn as their bubble, as they are in a row of their own. */
  bubble?: boolean;
  /** The row that started the session: its message shows its words (opening-message.ts). */
  opening?: boolean;
}) {
  const shown = opening ? openingSegment(segments) : -1;
  return (
    <div className="provenance-segments">
      {segments.map((segment, i) => (segment.kind === 'text'
        ? <PlainSegment key={`t-${i}`} text={segment.text} source={plainSource ?? NO_WRITER} bubble={bubble} />
        : segment.envelope.saidAloud ? <SaidAloud key={`e-${i}`} words={segment.envelope.saidAloud} />
        : <ProvenanceCard key={`e-${i}`} envelope={segment.envelope} opening={i === shown} />))}
    </div>
  );
}

/** What the session said aloud while a step of it ran: its own words, drawn as any of its words are. */
function SaidAloud({ words }: { words: string }) {
  return <div className="said-aloud" data-testid="said-aloud" title="Said aloud while a step was running"><AgentText text={words} {...NO_WRITER} /></div>;
}

/** Text batched beside an envelope, with the writer the row names, else none. */
function PlainSegment({ text, source, bubble }: { text: string; source: AgentTextSource; bubble: boolean }) {
  const words = <AgentText text={text} {...source} />;
  return bubble ? <div className="provenance-own-words" data-testid="own-words-beside-note">{words}</div> : words;
}
