/**
 * LetterView — a letter's "inside", embeddable: head, decision buttons, the
 * document body, the thread and the reply composer.
 *
 * This is the ONE implementation of reading and answering a letter. Two surfaces
 * render it: the notification-center overlay (`LetterReader`, which adds the
 * portal, the scroll lock and the layered Escape) and the session panel's Inbox
 * tab (`SessionInboxPane`, which renders it in the split column next to chat).
 * They are two lenses on the same store, never two copies of the behavior.
 *
 * Four rules this component encodes:
 *  - Opening marks THAT letter read (and only that one). Opening a panel never
 *    marks a letter read, so this is the single place read state is set.
 *  - The human's answer is never lost to a delivery problem: the routes record
 *    the turn first and report a delivery STATUS, shown next to the composer
 *    instead of raised as a failure.
 *  - The body is untrusted agent output: HTML renders in a no-script sandbox
 *    (see LetterBody), markdown through the console's own renderer.
 *  - Overlays belong to the HOST, not here: a file path click is handed up
 *    (`onOpenFile`), so the overlay can pop a FileViewer while the session tab
 *    routes the path into its own Files split (a path click inside a session
 *    must never open a modal).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useAgentFileOpener } from '@/hooks/useAgentFileOpener';
import { useTaskLabel } from '@/hooks/useEntityLabels';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { formatRelative } from '@/contexts/notifications';
import { log } from '@/utils/log';
import {
  answerLetter, deliveryText, getLetter, humanReplyToLetter, isDecisionWithoutOptions,
  letterBadge, takesDecision, type LetterDetail, type LetterEnvelope,
  answeredByName, letterOriginOf,
} from '@/api/human-inbox';
import { LetterBody } from './LetterBody';
import { LetterThread } from './LetterThread';
import { afterGrace, undoAck } from '@/components/org/ack-grace';
import { DecisionAckKey } from '@/components/org/decision-ack-key';
import { ACK_WORD } from '@/components/org/stay-words';
import { awaitsUserDecision } from '../../../../src/core/human-inbox/open-decision';
import { DECISION_ACK_TEXT, isDecisionAck } from '../../../../src/core/org/decision-ack';
import { EmailItems } from './EmailItems';
import { askAILabel } from './item-receipt-model';
import { refreshWatchedItems } from './item-store';
import { LetterOriginBadge } from './LetterOriginBadge';
import { useLetterEvents } from '@/hooks/useHumanInbox';
import { type BoxMicHandle } from '@/components/common/BoxMic';
import { AnswerBox } from '@/components/common/AnswerBox';
import { ReplyComposer } from '@/components/chat/ReplyComposer';
import type { ImageAttachment } from '@/api/chat';
import { useImageAttachments } from '@/components/common/image-attachments';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { useLetterEnvelope } from './letter-store';
import { sessionInboxLetterHref } from './session-inbox-link';
import { useThreadPane } from './useThreadPane';
import { useExperimental } from '@/hooks/useExperimental';
import { useDraft } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import '@/styles/human-inbox.css';
// A letter's actions are the card family's option rows.
import '@/components/actions/ask-card.css';
import { ScrollToBottomButton } from '@/components/common/ScrollToBottomButton';
import { taskPath } from '@/utils/task-path';
import { openAgentRef, type AgentRef } from '@/utils/agent-ref-open';
import { letterTypeBadge } from '@/components/common/badge';
import { FitButton, HeaderFitMore, useHeaderFit } from '@/components/common/HeaderFit';
import { ICON_PIN, ICON_PIN_FILLED, ICON_CLOSE, ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { ThreadArchiveIcon, ThreadReopenIcon } from '@/components/sessions/ThreadIcons';
import { KEPT_WORDS } from '@/api/kept-writes';

/** Where a file reference in a letter body should open. */
export interface LetterFileTarget {
  path: string;
  line?: number;
  endLine?: number;
  /** The sender's host — a letter from a remote session cites remote paths. */
  host?: string;
  sourceOnly?: boolean;
}

export interface LetterViewProps {
  letterId: string;
  /** Envelope already in a list — renders the header before the GET lands. */
  envelope?: LetterEnvelope;
  /** A fresher record for the caller's list (read / answered / thread length). */
  onLetterUpdated: (letter: LetterEnvelope) => void;
  /** Read state goes through the host so its list + the bell badge follow at once. */
  onMarkRead: (id: string) => void;
  onTogglePin: (letter: LetterEnvelope) => void;
  onToggleArchive: (letter: LetterEnvelope) => void;
  /** SPA navigation (task pills, session refs). */
  onNavigate: (to: string) => void;
  /** A file path in the body — the host decides where it opens. */
  onOpenFile: (target: LetterFileTarget) => void;
  /** Overlay only: renders the × in the head. */
  onClose?: () => void;
  /** Rendered at the head's left (the tab's "back to the list" control). */
  headLeading?: ReactNode;
  /** Fill the host column instead of sizing like the modal box. */
  embedded?: boolean;
  /** Hidden inside the session's own Inbox tab — you are already there. */
  showOpenSession?: boolean;
}

/** Coalesce a burst of letter events into one detail re-read. */
const LIVE_REFRESH_MS = 350;

/** Task chip in the letter footer: current title from the entity-label store,
 *  the raw id only when the task can't be resolved. Own component so the
 *  per-id store subscription isn't a hook-in-a-loop in LetterView. */
function TaskRefChip({ taskId }: { taskId: string }) {
  const label = useTaskLabel(taskId);
  return (
    <a
      className="task-link"
      data-task-id={taskId}
      href={taskPath(taskId)}
      title={label?.project ? `${label.project} / ${label.title}` : taskId}
    >
      {label?.title ?? taskId}
    </a>
  );
}

export function LetterView({
  letterId, envelope, onLetterUpdated, onMarkRead, onTogglePin, onToggleArchive,
  onNavigate, onOpenFile, onClose, headLeading, embedded, showOpenSession = true,
}: LetterViewProps) {
  const [letter, setLetter] = useState<LetterDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [delivery, setDelivery] = useState<string | null>(null);
  /** The letter he acknowledged in this view, from when it goes. */
  const [ackedId, setAckedId] = useState<string | null>(null), acked = ackedId === letterId;
  // Both boxes keep their words per letter until they are sent (utils/drafts.ts). The reply box is
  // the chat's own composer (ReplyComposer), which keeps its words and pictures under this key.
  const replyKey = draftKey('letter-reply', letterId);
  const noteDraft = useDraft(draftKey('letter-note', letterId));
  const { text: freeText, setText: setFreeText } = noteDraft;
  const noteBox = useRef<HTMLTextAreaElement | null>(null);
  const noteMic = useRef<BoxMicHandle | null>(null);
  // The note's pictures go with the choice, as in the chat (common/image-attachments.ts).
  const notePictures = useImageAttachments();
  const { clear: clearNotePictures } = notePictures;
  // Another letter in the same view: a late transcription must not land in it, nor a picture.
  useEffect(() => () => { noteMic.current?.clear(); clearNotePictures(); }, [letterId, clearNotePictures]);

  // Envelope state (read / pinned / archived / answered) comes from the ONE shared
  // store, layered OVER this reader's own GET: the rail and a session tab can pin
  // or archive the letter while it is open here, and a stale local copy made the
  // Pin button toggle the WRONG way (it computes `!shown.pinned`). The document
  // itself stays local — bodies are up to 100MB and can be deferred, so they are
  // deliberately not list state. `body` is rendered from `letter`, never `shown`.
  const stored = useLetterEnvelope(letterId);
  const shown: LetterEnvelope | LetterDetail | null = useMemo(() => {
    const base = letter ?? envelope ?? null;
    if (!base) return stored ?? null;
    return stored ? { ...base, ...stored } : base;
  }, [letter, envelope, stored]);
  const host = shown?.sender?.host && shown.sender.host !== 'local' ? shown.sender.host : undefined;
  const senderSid = shown?.sender?.sessionId && shown.sender.sessionId !== 'external'
    ? shown.sender.sessionId : undefined;

  const sourceFile = useAgentFileOpener(shown?.sender ?? { unknownSource: true });
  const openBodyFile = useCallback((path: string, line?: number, _term?: undefined, endLine?: number) => {
    if (sourceFile.onFileOpen && shown?.sender?.host === undefined) sourceFile.onFileOpen(path, line, undefined, endLine);
    // The sender's machine first; the user's other machines when it lacks the file (a letter relays
    // a worker's evidence path), never this machine first (agent-text-source.ts openFromSource).
    else onOpenFile({ path, ...(line ? { line } : {}), ...(endLine ? { endLine } : {}), ...(host ? { host } : {}) });
  }, [sourceFile.onFileOpen, shown?.sender?.host, onOpenFile, host]);
  const onRefOpen = useCallback((ref: AgentRef) => {
    if (ref.kind === 'file') openBodyFile(ref.path, ref.line, undefined, ref.endLine);
    else openAgentRef(ref, onNavigate);
  }, [onNavigate, openBodyFile]);
  const onBodyClick = useEntityClickHandler(
    useCallback((sid: string) => onNavigate(`/sessions?id=${sid}`), [onNavigate]),
    openBodyFile,
    host,
    senderSid,
    sourceFile.refusesAll,
  );

  // Load the document (+ thread bodies). A response for a letter the user has
  // already navigated away from must never land on the one on screen — hence
  // BOTH the per-call `live` flag and the id check (a quiet live refresh has no
  // cleanup to flip `live`, so the id ref is what protects it).
  const currentId = useRef(letterId);
  currentId.current = letterId;
  const reload = useCallback((quiet: boolean) => {
    let live = true;
    if (!quiet) { setLetter(null); setLoadError(null); setDelivery(null); }
    getLetter(letterId)
      .then((detail) => {
        if (!live || currentId.current !== letterId) return;
        setLetter(detail);
        setLoadError(null);
        // `read: true` belongs to the OPEN only: the open is what marks the letter
        // read, and the GET can race its own read POST. A QUIET refresh must carry
        // the server's flag through untouched — an agent reply deliberately flips
        // the letter unread, and forcing true here fought the list's own refresh,
        // so the row and the bell badge landed on whichever answer arrived last.
        onLetterUpdated(quiet ? detail : { ...detail, read: true });
      })
      .catch((err) => {
        if (!live || quiet || currentId.current !== letterId) return;
        setLoadError('Could not open this letter');
        log.warn('inbox', 'letter open failed', { letterId, error: String(err) });
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- letterId identifies the load
  }, [letterId]);

  useEffect(() => reload(false), [reload]);

  // Live: an agent reply / another surface's answer must grow the thread of the
  // letter ON SCREEN without a reload. Same lanes the list listens on; a quiet
  // re-read so the body never blanks while the GET is in flight.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLetterEvents(useCallback((changed: string | null) => {
    if (changed && changed !== letterId) return;
    refreshWatchedItems(letterId);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; reload(true); }, LIVE_REFRESH_MS);
  }, [letterId, reload]));
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, [letterId]);

  // Reading THIS letter is what marks it read (never opening a panel).
  useEffect(() => { onMarkRead(letterId); }, [letterId, onMarkRead]);

  const applyResult = useCallback((next: LetterDetail | undefined, status: string) => {
    if (next) {
      // Keep the document already on screen when the write response carries no
      // body (an older primary, or a relay that stripped it): the reader would
      // otherwise blank the letter the instant the human answered it.
      setLetter(prev => (prev && !next.body && !next.bodyDeferred
        ? {
          ...next,
          body: prev.body,
          bodyFormat: prev.bodyFormat,
          ...(prev.bodyDeferred ? { bodyDeferred: true, bodyUrl: prev.bodyUrl } : {}),
        }
        : next));
      onLetterUpdated({ ...next, read: true });
    }
    setDelivery(status);
  }, [onLetterUpdated]);

  const onAnswer = useCallback(async (actionId: string) => {
    // It takes the place of an Acknowledge that has not gone yet.
    undoAck(letterId);
    if (busy) return;
    setBusy(true);
    const sentKey = noteDraft.key;
    try {
      const result = await answerLetter(letterId, actionId, freeText.trim() || undefined, notePictures.images, { onWaiting: () => setDelivery(KEPT_WORDS) });
      applyResult(result.letter, deliveryText(result.delivery, result.reason));
      noteDraft.clear(sentKey);
      noteMic.current?.clear();
      notePictures.clear();
      log.info('inbox', 'letter answered', { letterId, actionId, delivery: result.delivery });
    } catch (err) {
      const status = (err as { status?: number }).status;
      // 409 = answered elsewhere (another tab, the phone). Re-read rather than
      // leaving buttons armed for a decision that is already on record.
      if (status === 409) {
        setDelivery('Already answered somewhere else');
        getLetter(letterId).then(setLetter).catch(() => {});
      } else {
        setDelivery('Could not send that answer — try again');
      }
      log.warn('inbox', 'letter answer failed', { letterId, actionId, error: String(err) });
    } finally {
      setBusy(false);
    }
  }, [busy, letterId, freeText, applyResult, noteDraft, notePictures]);

  // The letter keeps its size as his Acknowledge goes: its line under the letter comes when he opens it again.
  const entries = useMemo(() => (acked ? letter?.thread.filter((e) => !isDecisionAck(e.text)) : letter?.thread) ?? [], [acked, letter]);
  const turns = entries.length;
  const thread = useThreadPane({ letterId, turns, enabled: turns > 0 });
  const followSend = thread.followSend;
  const sendKeepsPlaceOn = useExperimental('chat_send_keeps_place');

  // Resolves true once the reply is recorded; false keeps its words and pictures in the box
  // (the composer waits for a live dictation's words and the uploads before it calls this).
  const onReply = useCallback(async (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    const acks = isDecisionAck(text);
    if (!acks) undoAck(letterId);
    // A decision on its way: the reply waits in the box for it.
    if (busy) return false;
    setBusy(true);
    // The human's own reply comes into view, unless the send keeps the place they read earlier in the thread.
    followSend(sendKeepsPlaceOn);
    // His Acknowledge goes seconds after his press: the open letter says so from here on and keeps its size, its choices off, so nothing moves under his eyes.
    if (acks) setAckedId(letterId);
    try {
      const result = await humanReplyToLetter(letterId, text.trim(), images, { onWaiting: () => setDelivery(KEPT_WORDS) });
      if (acks) { if (result.letter) onLetterUpdated({ ...result.letter, read: true }); }
      else applyResult(result.letter, deliveryText(result.delivery, result.reason));
      log.info('inbox', 'letter human reply sent', { letterId, delivery: result.delivery, images: images?.length ?? 0 });
      return true;
    } catch (err) {
      if (acks) setAckedId(null);
      // An Acknowledge of a letter answered somewhere else meanwhile: that answer stands, and is shown.
      if (acks && (err as { status?: number }).status === 409) {
        setDelivery('Already answered somewhere else');
        getLetter(letterId).then(setLetter).catch(() => {});
      } else setDelivery('Could not send that reply — try again');
      log.warn('inbox', 'letter human reply failed', { letterId, error: String(err) });
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, letterId, applyResult, onLetterUpdated, followSend, sendKeepsPlaceOn]);

  // Closed without choosing (src/core/org/decision-ack.ts), once his Undo is over; what he typed beside it stays in its box.
  const onAck = useLeanCallback(() => { void afterGrace(letterId, () => onReply(DECISION_ACK_TEXT)); }, [letterId, onReply]);

  // A decision's note waits for a live dictation's words, then goes.
  const pendingAction = useRef<string | null>(null);
  const answerGate = useSendAfterDictation([noteMic], () => {
    const actionId = pendingAction.current;
    if (actionId) void onAnswer(actionId);
  });

  const replyEnds = useExperimental('threads_answer_before_ask');
  const answered = shown?.answered;
  const badge = shown && (acked ? { label: ACK_WORD, type: 'info' as const } : letterBadge(shown));
  const actions = shown?.actions ?? [];
  const canDecide = !!shown && (acked || takesDecision(shown, replyEnds));
  const pressActs = shown?.origin?.pressActs === true;
  // Why nobody needs to answer it any more, as the one who settled it said.
  const settledNote = shown?.archived && shown.archivedReason === 'settled' ? shown.settled : undefined;
  // A letter that says it needs a decision but carries no options. The store now
  // rejects that at send time, so this is only ever a letter ALREADY on disk —
  // and for those, hiding everything (which is what canDecide alone did) left an
  // "Action needed" badge over a document with no way to answer it. Say what
  // happened and point at the one control that still works.
  const decisionWithoutOptions = !!shown && isDecisionWithoutOptions(shown);
  // Deep-link back to the sender's own Inbox tab with this letter open, so the
  // cross-session rail and the per-session tab are one navigation apart.
  const openSessionHref = useMemo(
    () => (senderSid ? sessionInboxLetterHref(senderSid, letterId) : null),
    [senderSid, letterId],
  );
  const fitLine = useHeaderFit();

  return (
    <div
      ref={thread.viewRef}
      className={`hib-view${embedded ? ' hib-view-embedded' : ''}${turns > 0 ? ' hib-view-split' : ''}`}
    >
      <div className="hib-reader-head" data-fit-header="">
        {/* A host's back button stays first; then who it is from, on its own full-width line,
            so on a phone Pin and Archive never squeeze the sender's name. */}
        {headLeading}
        {shown && (
          <div className="hib-reader-from">
            <LetterOriginBadge letter={shown} variant="reader" linkTask />
          </div>
        )}
        {/* The subject and its tools: the tools fold to icons, then into More, before the
            subject (which wraps, never cuts) gets narrower than it reads (the header rule). */}
        <div ref={fitLine} className="hib-reader-line" data-fit-header="" data-fit-top="">
          <div className="hib-reader-title" data-fit-title="">
            <span className="hib-reader-subject">{shown?.subject || 'Letter'}</span>
            {badge && (
              <span className={`${letterTypeBadge(badge.type)} hib-type hib-type--${badge.type}`} data-testid="letter-badge">
                <span>{badge.label}</span>
              </span>
            )}
          </div>
          <div className="hib-reader-tools" data-fit-actions="">
            {shown && (
              <>
                <FitButton className="hib-row-btn" icon={shown.pinned ? ICON_PIN_FILLED : ICON_PIN}
                  label={shown.pinned ? 'Unpin' : 'Pin'} step={1} onClick={() => onTogglePin(shown)} />
                <FitButton className="hib-row-btn" icon={shown.archived ? <ThreadReopenIcon /> : <ThreadArchiveIcon />}
                  label={shown.archived ? 'Unarchive' : 'Archive'} step={1} onClick={() => onToggleArchive(shown)} />
                <HeaderFitMore testId="letter-reader-more" />
              </>
            )}
            {onClose && (
              <button type="button" className="btn btn-icon hib-reader-close" onClick={onClose} aria-label="Close letter">{ICON_CLOSE}</button>
            )}
          </div>
        </div>
      </div>

      {shown && (
        <div className="hib-reader-meta">
          {/* The sender leads the head (LetterOriginBadge, above the subject). */}
          {shown.sender?.project && letterOriginOf(shown).kind !== 'triage' && <span className="badge hib-chip"><span>{shown.sender.project}</span></span>}
          {shown.sender?.host && <span className="badge hib-chip"><span>{shown.sender.host}</span></span>}
          <span className="hib-time">{formatRelative(shown.createdAt)}</span>
          {shown.archived && shown.archivedReason === 'task_completed' && (
            <span className="badge hib-chip" data-testid="letter-archived-reason"><span>Archived: its task was completed</span></span>
          )}

          {showOpenSession && openSessionHref && (
            <button className="btn btn-sm hib-row-btn" onClick={() => onNavigate(openSessionHref)}>
              Open session<span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
            </button>
          )}
        </div>
      )}

      <div className="hib-reader-body" ref={thread.docRef}>
        {/* The decision lives ABOVE the document: an action_required letter's
            ask must be the most visible thing in it. */}
        {canDecide && (
          <div className="hib-actions" data-press-acts={pressActs || undefined}>
            <div className="hib-actions-head">{pressActs ? 'Your decision' : 'Ask AI decision'}</div>
            <p className="hib-note">{pressActs
              ? 'Walnut does what the button says as soon as you press it.'
              : "These buttons send a request to the letter's AI. They do not directly change email or tasks."}</p>
            {actions.map((action) => (
              <button
                key={action.id}
                className="btn btn-block hib-action-btn"
                disabled={busy || acked}
                onClick={() => {
                  if (!answerGate.waiting) pendingAction.current = action.id;
                  answerGate.send();
                }}
                {...(pendingAction.current === action.id ? dictationWaitProps(answerGate) : {})}
              >
                <span className="hib-action-label">{pressActs ? action.label || action.id : askAILabel(action.label || action.id)}</span>
                {action.description && (
                  <span className="hib-action-desc">{action.description}</span>
                )}
              </button>
            ))}
            <AnswerBox
              className="hib-freetext-box"
              inputClassName="hib-freetext"
              boxRef={noteBox}
              micRef={noteMic}
              draftKey={noteDraft.key}
              placeholder="Optional note to send with your choice"
              value={freeText}
              onChange={setFreeText}
              sending={busy}
              minRows={2}
              pictures={notePictures}
              testId="letter-note-input"
            />
            {replyEnds && !!shown && (acked || awaitsUserDecision(shown)) && <DecisionAckKey waits={letterId} acked={acked} onAck={busy ? null : onAck} />}
          </div>
        )}
        {decisionWithoutOptions && (
          <div className="hib-note" data-testid="hib-no-options">
            The sender marked this as needing a decision but attached no options to pick from.
            Read the letter and answer in the reply box below.
          </div>
        )}
        {settledNote && (
          <div className="hib-answered" data-testid="letter-settled">
            Settled{settledNote.by ? <> by {answeredByName(settledNote.by)}</> : null}{' · '}{formatRelative(settledNote.at)}
            <div className="hib-answered-note">{settledNote.reason}</div>
          </div>
        )}
        {answered && (
          <div className="hib-answered">
            Answered: <strong>{answered.label || answered.actionId}</strong>
            {answered.by && <> by {answeredByName(answered.by)}</>}
            {' · '}{formatRelative(answered.at)}
            {answered.freeText && <div className="hib-answered-note">{answered.freeText}</div>}
            {answered.by?.userWords && <div className="hib-answered-note" data-testid="letter-answer-user-words">On your words: “{answered.by.userWords}”</div>}
          </div>
        )}

        {loadError && <div className="hib-note hib-note-error">{loadError} <button type="button" className="btn btn-sm hib-row-btn" onClick={() => reload(false)}>Try again</button></div>}
        {!letter && !loadError && <div className="hib-note">Opening…</div>}
        {letter && (
          <>
            {/* The server already inlines its own "body file is missing" note
                into `body`; render the plain notice instead of framing that one
                line as a document. */}
            {letter.bodyMissing ? (
              <div className="hib-note">
                The body of this letter is no longer on disk. The envelope and thread are intact.
              </div>
            ) : (
              <LetterBody
                body={letter.body}
                format={letter.bodyFormat}
                subject={letter.subject}
                onClick={onBodyClick}
                onRefOpen={onRefOpen}
                source={shown?.sender}
                {...(letter.bodyDeferred && letter.bodyUrl ? { bodyUrl: letter.bodyUrl } : {})}
              />
            )}
            <EmailItems letterId={letterId} items={letter.items} onNavigate={onNavigate} sender={shown?.sender} />
            {(letter.taskRefs?.length ?? 0) > 0 && (
              <div className="hib-taskrefs" onClick={onBodyClick}>
                <span className="hib-taskrefs-label">Tasks</span>
                {letter.taskRefs?.map((taskId) => (
                  <TaskRefChip key={taskId} taskId={taskId} />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* The conversation scrolls on its own, opening at the newest turn, so a
          long document above it never stands between the human and the reply. */}
      {letter && turns > 0 && (
        <div className="hib-thread-pane" ref={thread.paneRef}>
          {/* The bar is also the divider: drag it to resize, double-click to reset. */}
          <div className="hib-thread-bar" title="Drag to resize. Double-click to reset." {...thread.barProps}>
            <span className="hib-thread-head">Thread · {turns}</span>
          </div>
          <div
            className="hib-thread-scroll"
            ref={thread.scrollRef}
            onScroll={thread.onScroll}
            tabIndex={-1}
            aria-label="Thread"
          >
            <div ref={thread.innerRef}>
              <LetterThread
                entries={entries}
                letterId={letterId}
                onNavigate={onNavigate}
                subject={letter.subject}
                onBodyClick={onBodyClick}
                onRefOpen={onRefOpen}
                sender={shown?.sender}
              />
            </div>
          </div>
          <div className="hib-new-reply-seat" aria-live="polite">
            {thread.newBelow && (
              <ScrollToBottomButton
                visible
                seated
                label="New reply below"
                testId="hib-new-reply"
                onClick={() => {
                  thread.follow();
                  thread.scrollRef.current?.focus({ preventScroll: true });
                }}
              />
            )}
          </div>
        </div>
      )}

      <div className="hib-composer">
        {delivery && <div className="hib-delivery">{delivery}</div>}
        {/* The chat's own composer (chat/ReplyComposer.tsx): @, the sender session's / commands,
            pictures, files and the mic as in the chat; Enter (or Cmd+Enter) sends. */}
        <ReplyComposer
          placeholder="Reply to this letter…"
          draftKey={replyKey}
          onSend={onReply}
          sessionId={senderSid ?? null}
          {...(shown?.sender?.taskId ? { taskId: shown.sender.taskId } : {})}
          testId="letter-reply-input"
          sendTestId="letter-reply-send"
        />
      </div>
    </div>
  );
}
