/**
 * Answer one ask of the Org rail right in its row. Where there is space, the controls are shown in
 * place, and a click (yes / no, single or multiple choice) is preferred over typing because it is
 * faster. The form is the ask's own, never a guess (org-ask-form.ts): a
 * live prompt shows its own controls (Allow / Deny, a question's options), a decision letter its
 * actions, a Board choice its options, a task's ask form its Yes / No, its choices (multi: check,
 * then Send) or a line; an ask with no shape a line that goes to that task's session. A choice can
 * also be answered in words, in the same box a thread card answers with, shown at once: no click opens
 * it, so the user can type right away. It never takes the focus by itself: a page shows many of them.
 * Every kind takes words, as a thread does: a letter's reply answers it, a tool prompt's declines the step with
 * them, and an approval's goes to its session while the approval still waits for Approve or Deny.
 *
 * The row answers the click, not the server: the row goes the moment the answer is sent, and a
 * failure brings it back with the reason (a busy server can hold even a short op for seconds).
 * Its words and pictures wait in the box's own draft until the server took them: every
 * send resolves true or false to the composer, which keeps them on false.
 * Each box keeps its own draft (never the session's composer, nor the Board's), so words typed here
 * never show up in another box to be sent twice.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useMinuteValue } from '@/utils/minute-clock';
import type { Task } from '@open-walnut/core';
import { apiGet } from '@/api/client';
import { keepWrite } from '@/api/kept-writes';
import { AnswerCard, AnswerThread } from './answer-card';
import { answerLetter, humanReplyToLetter } from '@/api/human-inbox';
import { respondToPermission, retrySession } from '@/api/sessions';
import { Checkbox } from '@/components/controls';
import { KanbanCardPrompt } from '@/components/board/kanban/KanbanCardPrompt';
import { ReplyComposer } from '@/components/chat/ReplyComposer';
import { AnswerFieldsContext, pressOption, useAnswerFields, withOption, type WordsSend } from './answer-fields';
import { AskedNoMore, DecidedPick, DecisionDraft, useKeptKey, useTypedFor } from './card-field-slot';
import { askReplyDraftKey } from './thread-box-draft';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import { eachOption, optionWithin } from '../../../../src/core/org/thread-repick';
import { optionWithWords } from './option-words';
import { HeldField } from './stay-said';
import { getLetterSnapshot, loadLetters, patchLetter, subscribeLetters } from '@/components/inbox/letter-store';
import { useHeldWords } from './held-press';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useExperimental } from '@/hooks/useExperimental';
import { resolveTaskSessionId } from '@/utils/session-status';
import { log } from '@/utils/log';
import { openLetterFor } from './org-answer-shape';
import { useChoiceHeld, useHoldsPresses } from './useAckStay';
import { useDecided } from './useDecided';
import { usePickChange } from './pick-change';
import { answerTakenBack, boxAskOf } from './kept-question';
import { askedAgain } from './thread-decided';
import { decidesHere } from '@open-walnut/thread-view';
import { forgetBegun, hadTo, hadToAnswer, noteBegun } from './words-begun';
import { AskOptions } from './ask-options';
import { LightMark, LightWords, useLightOptions } from './light-options';
import { UNDONE, afterGrace, undoAck } from './ack-grace';
import { useAckUndoToast } from './ack-undo-toast';
import { DecisionAckKey } from './decision-ack-key';
import { questionSaid } from '../../../../src/core/org/box-ref';
import { DECISION_ACK_TEXT, isDecisionAck } from '../../../../src/core/org/decision-ack';
import { answerMessage, formOptions, inlineShape, type AskOption } from './org-ask-form';
import type { OrgAlertView } from './org-channels-model';
import '@/styles/inline-answer.css';
import '@/components/common/option-label.css';
import { shownOptionLabel } from '@/components/common/option-label';
import { LoadingState } from '@/components/common/EmptyState';

/** Where an answer failed: the reason (the words and pictures stay in the box's own draft). */
export interface AnswerFailure { message: string; /** What failed: an answer (default), or the row's snooze, which the row says itself. */ of?: 'answer' | 'snooze'; /** He took his Acknowledge back before it went (ack-grace.ts): the ask is back, and nothing failed. */ undone?: true }
/** Settles an answer sent from a row: no argument once it was taken, a failure to bring the row back. */
export type AnswerSettle = (failure?: AnswerFailure) => void;

const kept = Promise.resolve(false);
const ALWAYS = () => true;

/**
 * A thread's own choices (OrgThread.options, core/org/thread-options.ts), on its card and on the card
 * of a thread below: AskOptions, and a click is his answer in words, the label. Once one went the
 * buttons stay off while it is that question, with those choices (its answer is in, its card is about to read
 * working), so a second click never answers twice; a failed send turns them on again, and so does
 * his answer taken back (answerTakenBack): the same choices ask him again, and nothing could be pressed.
 * The question is known by its name (boxAskOf), and one put once more by his answer to it before that (askedAgain): by the choices
 * alone another question with a Yes and a No was taken for the one he had answered, and took no press (2027-01-01).
 */
export function ThreadOptions({ thread, onAnswer }: {
  thread: OrgThread;
  /** His pick's label, and the words and pictures that go with it. */
  onAnswer: (label: string, words: string, images?: ImageAttachment[]) => Promise<boolean>;
}) {
  // Buttons only with threads_one_card on (core/org/one-card.ts): off, a card as before it.
  const oneCard = useExperimental('threads_one_card');
  // Only a decision asked in this list (decidesHere): a completed task's card below offers none.
  const options = oneCard && decidesHere(thread) ? thread.options ?? [] : [];
  const sig = JSON.stringify([thread.id, boxAskOf(thread), options.map((o) => [o.id, o.label])]);
  const [went, setWent] = useState<{ sig: string; was: OrgThread } | null>(null), busy = went?.sig === sig && !answerTakenBack(went.was, thread) && !askedAgain(thread, went.was);
  const decided = useDecided(thread.id);
  const change = usePickChange(options, decided?.change, decided?.goesOut);
  if (!options.length) return null;
  const recommended = options.find((o) => o.recommended)?.id;
  return (
    <DecidedPick.Provider value={decided}><AskOptions
      testId="org-thread-options"
      of={thread}
      options={options.map((o) => ({ value: o.id, label: o.label, ...(o.detail ? { title: o.detail } : {}) }))}
      {...(recommended ? { recommended } : {})}
      disabled={busy}
      {...change}
      onPick={async (id, words, images) => {
        const o = options.find((x) => x.id === id);
        if (!o || busy) return false;
        setWent({ sig, was: thread });
        const ok = await onAnswer(o.label, words, images).catch(() => false);
        if (!ok) setWent(null);
        return ok;
      }}
    /></DecidedPick.Provider>
  );
}

/**
 * The words in an empty answer field inside a decision box (thread-decision-box.tsx: "Reply to this
 * decision..."), in place of a general "Reply…"; none: each field's own.
 */
export const AnswerPlaceholder = createContext<string | null>(null);

/**
 * The answer is greyed in place for the stay (a Threads card he answered: useChoiceHeld, useCardGreyed):
 * its words field keeps the height it had at his send, so nothing below it moves (ReplyComposer holdHeight).
 */
export const AnswerHoldHeight = createContext(false);

/** How far that card goes: for words of his, as he began those kept under `draft`. */
const useDrewTo = (): ((draft?: string) => string | undefined) => {
  const card = useContext(AnswerCard);
  return (draft) => (card ? hadToAnswer(card, draft) : undefined);
};

/** A line in the user's own words: the chat's own composer (ReplyComposer), so @, / and pictures
 *  work as in the chat. Kept under `draftKey`, this box's own, until the answer is taken. */
function WordsField({ placeholder, draftKey: ownKey, onSend: sendWords, sessionId, taskId, untold = false }: {
  placeholder: string;
  draftKey: string;
  onSend: WordsSend;
  sessionId?: string | null;
  taskId?: string;
  /** What he answered here is not said as his own words (stay-said.tsx HeldField). */
  untold?: boolean;
}) {
  const draftKey = useKeptKey(ownKey), decision = useContext(AnswerPlaceholder);
  const of = useContext(AnswerThread), answered = useChoiceHeld(of?.id ?? '');
  const hold = useContext(AnswerHoldHeight) || answered;
  const mayHold = useHoldsPresses();
  const shown = decision && placeholder === 'Reply\u2026' ? decision : placeholder;
  const card = useContext(AnswerCard), past = !!useContext(DecidedPick)?.past;
  const typedFor = useTypedFor(hold || past ? null : draftKey);
  const onSend = withOption(useContext(AnswerFieldsContext), useHeldWords(past ? null : card, sendWords));
  const field = <><DecisionDraft draft={hold ? null : draftKey} /><ReplyComposer placeholder={shown} draftKey={draftKey} onSend={onSend} answers={ALWAYS} sessionId={sessionId ?? null} {...(taskId ? { taskId } : {})} holdHeight={hold} holdOnSend={mayHold} onValueChange={(v: string, here?: boolean) => { if (card && !past) noteBegun(draftKey, v, null, undefined, hadTo(card)); typedFor(v, here); }} /></>;
  return of ? <HeldField t={of} draft={draftKey} field={field} untold={untold} /> : field;
}

/** Runs an answer that settles its row, and tells the box whether it was taken. */
function settled(run: (settle: AnswerSettle) => void, settle: AnswerSettle): Promise<boolean> {
  return new Promise((resolve) => run((failure) => { settle(failure); resolve(!failure); }));
}

/** How an answer of the ask goes, his Acknowledge (`acks`) once its Undo is over. `told` tells the place he answered, at his press: the card greys (`greys`) with the Undo on it, or it leaves and the Undo is a toast's. `waits` names it till it went. */
function useAskAck({ alert, greys, threadId }: { alert: OrgAlertView; greys?: boolean; threadId?: string }): { waits: string; send: (acks: boolean, go: (settle: AnswerSettle) => void, told: () => AnswerSettle) => Promise<boolean> } {
  const card = useContext(AnswerCard)?.id ?? threadId, names = [card, alert.itemId].filter((x): x is string => !!x), keys = names.length ? names : [alert.taskId];
  // Greyed here by his press, the card's own label has the Undo; the same ask drawn anywhere else says it itself.
  const held = useChoiceHeld(card ?? ''), offer = useAckUndoToast();
  return { waits: held ? '' : keys[0]!, send: (acks, go, told) => {
    // Another answer of his takes the place of an Acknowledge that has not gone yet.
    if (!acks) { for (const k of keys) undoAck(k); return settled(go, told()); }
    const sent = settled((settle) => void afterGrace(keys, async () => go(settle)).then((r) => { if (r === UNDONE) settle({ message: '', undone: true }); }), told());
    if (!greys) offer(keys[0]!);
    return sent;
  } };
}
/** It can be acknowledged while it waits on him: not one he answered, greyed or kept as he left it. */
const useAskWaits = (): boolean => { const held = useContext(AnswerHoldHeight), decided = useContext(DecidedPick); return !held && !decided; };

const Failed = ({ failure }: { failure: AnswerFailure | undefined }) =>
  failure && !failure.undone ? <div className="org-answer-error" role="alert" data-testid="org-answer-error">{failure.message}</div> : null;

interface FormProps {
  alert: OrgAlertView;
  /** The last try at this ask failed: its reason and the words to put back. */
  failure: AnswerFailure | undefined;
  /** The card around it greys at his answer and has the Undo (CardLeave.greys). */
  greys: boolean;
  /** The answer goes now: the row goes with it (the page answers the click before the server
   *  does); settle it with the server's answer. `said` is what the answer says (a pick's label, the
   *  words), for a card that keeps it in sight once answered (actions/ask-pages.ts). */
  onSend: (said?: string, drewTo?: string, /** `said` is his choice: an option he pressed, ticked, or typed the whole label of. */ pressed?: boolean) => AnswerSettle;
}

function LetterAnswer({ alert, failure, greys, onSend, onWords }: FormProps & { onWords: () => void }) {
  const ack = useAskAck({ alert, greys }), waitsOnHim = useAskWaits();
  const drewTo = useDrewTo();
  const onCard = useContext(AnswerCard)?.id;
  const snap = useSyncExternalStore(subscribeLetters, getLetterSnapshot, getLetterSnapshot);
  // The letter's recommended option is marked only with threads_one_card on (core/org/one-card.ts).
  const oneCard = useExperimental('threads_one_card');
  // The store follows new letters only while an inbox is on screen: read it now, and take the
  // line instead only when this read has no letter either (a held copy shows at once).
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadLetters().finally(() => { if (alive) setFresh(true); });
    return () => { alive = false; };
  }, []);
  // On the minute clock: the letter's grace window ends without a new read of the list.
  const waiting = useMinuteValue((now) => openLetterFor(snap.letters, alert.taskId, now, alert.itemId));
  // Greyed in place by his answer, which ends the letter: its options stay drawn as at his press, so nothing below moves.
  const hold = useContext(AnswerHoldHeight);
  const last = useRef(waiting);
  if (waiting) last.current = waiting;
  const letter = waiting ?? (hold ? last.current : null);
  useEffect(() => { if (fresh && !letter) onWords(); }, [fresh, letter, onWords]);
  // Fresh with no letter: the words box takes over (onWords), so nothing shows meanwhile.
  if (!letter) return fresh ? <div className="org-answer-note" role="status" /> : <LoadingState size="row" title="Loading the letter…" />;
  // Words written back answer the letter as a pick does (the server's one rule, awaitsUserDecision).
  const replyWords: WordsSend = (text, images) => {
    if (!text.trim()) return kept;
    const acks = isDecisionAck(text), draft = `draft:letter-reply:${letter.id}`, had = drewTo(acks ? undefined : draft);
    const go = (settle: AnswerSettle) => void humanReplyToLetter(letter.id, text, images, { drewTo: had, thread: onCard }).then((result) => {
      if (!acks) forgetBegun(draft);
      if (result.letter) patchLetter(letter.id, { answered: result.letter.answered, read: true });
      log.info('org-page', 'org alert answered', { taskId: alert.taskId, shape: 'letter-reply', letterId: letter.id, images: images?.length ?? 0 });
      settle();
    }, (err: unknown) => {
      log.warn('org-page', 'org alert reply failed', { taskId: alert.taskId, letterId: letter.id, error: String(err) });
      // Answered somewhere else before it went: that answer stands, and nothing is left to close.
      if (acks && (err as { status?: number }).status === 409) settle();
      else settle({ message: 'Not sent. Try again.' });
    });
    return ack.send(acks, go, () => onSend(text, had));
  };
  const pick = (actionId: string, words: string, images?: ImageAttachment[]) => ack.send(false, (settle) => { answerLetter(letter.id, actionId, words.trim() || undefined, images, { drewTo: drewTo(), thread: onCard }).then((result) => {
      if (result.letter) patchLetter(letter.id, { answered: result.letter.answered, read: true });
      log.info('org-page', 'org alert answered', { taskId: alert.taskId, shape: 'letter', letterId: letter.id, actionId, delivery: result.delivery });
      settle();
    }, (err: unknown) => {
      const status = (err as { status?: number }).status;
      log.warn('org-page', 'org alert answer failed', { taskId: alert.taskId, shape: 'letter', letterId: letter.id, error: String(err) });
      // Answered somewhere else: nothing is left to answer here, but what he wrote with it went nowhere.
      if (status === 409) settle(words.trim() || images?.length ? { message: 'Already answered elsewhere. Your words are still here.' } : undefined);
      else settle({ message: 'Not sent. Try again.' });
    }); }, () => onSend(letter.actions?.find((a) => a.id === actionId)?.label, drewTo()));
  return (
    <>
      <AskOptions
        testId="org-answer-letter"
        options={letter.actions!.map((a) => ({ value: a.id, label: a.label, ...(a.description ? { title: a.description } : {}) }))}
        {...(oneCard && letter.actions!.find((a) => a.recommended) ? { recommended: letter.actions!.find((a) => a.recommended)!.id } : {})}
        onPick={pick}
      />
      <ReplyField placeholder="Reply…" onSend={replyWords} taskId={alert.taskId} draftKey={`draft:letter-reply:${letter.id}`} />
      <DecisionAckKey waits={ack.waits} onAck={waitsOnHim ? () => void replyWords(DECISION_ACK_TEXT) : null} />
      <Failed failure={failure} />
    </>
  );
}

/** The words box beside an ask's own buttons, always shown. One component wherever an ask is answered. */
export function ReplyField({ placeholder, onSend, draftKey, sessionId = null, taskId }: {
  placeholder: string;
  onSend: WordsSend;
  /** The card's own box: its words wait here until sent. */
  draftKey: string;
  sessionId?: string | null;
  taskId?: string;
}) {
  return <WordsField placeholder={placeholder} draftKey={draftKey} onSend={onSend} sessionId={sessionId} {...(taskId ? { taskId } : {})} />;
}

/** An approval answered in words: they go to its session as the user's message; only Approve or
 *  Deny answers the approval itself (a tap or a signature, never words). */
export function ApprovalReply({ sessionId, summary, onSent }: { sessionId: string | null; summary: string; onSent?: () => void }) {
  const { send } = useSessionSend(sessionId);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [failure, setFailure] = useState<AnswerFailure | undefined>(undefined);
  if (!sessionId) return null;
  const reply: WordsSend = (text, images) => {
    if (!text.trim()) return kept;
    setNote(null);
    setFailure(undefined);
    return send(sessionId, `About the approval "${summary}": ${text}`, images).catch(() => false).then((ok) => {
      log.info('action-needed', 'approval reply sent', { sessionId, ok, images: images?.length ?? 0 });
      if (ok) { setNote({ ok: true, text: 'Sent to its session. The approval still waits for Approve or Deny.' }); onSent?.(); }
      else setFailure({ message: 'Not sent. Try again.' });
      return ok;
    });
  };
  return (
    <>
      <ReplyField placeholder="Tell it something (Approve still needed)" onSend={reply} sessionId={sessionId} draftKey={`draft:approval-reply:${sessionId}:${summary}`} />
      {note && <div className="org-answer-note" role="status" data-testid="approval-reply-sent">{note.text}</div>}
      <Failed failure={failure} />
    </>
  );
}

export interface ChoiceFound { owner: string; id: string; title: string; options: Array<{ value: string; label: string }>; recommended?: string }

function ChoiceAnswer({ alert, failure, greys, onSend, onWords, known }: FormProps & { onWords: () => void; known?: ChoiceFound }) {
  const drewTo = useDrewTo(), ack = useAskAck({ alert, greys }), waitsOnHim = useAskWaits();
  const onCard = useContext(AnswerCard)?.id;
  const [found, setFound] = useState<ChoiceFound | null | undefined>(known);
  useEffect(() => {
    // A thread that holds the choice (core/org/choice-thread-model.ts) names it: nothing to look up.
    if (known) return;
    let alive = true;
    // The server finds it by the rule the task's status counts by: on any Board, not only the
    // task's own team Board (a lead's Board asks about its project's tasks).
    apiGet<{ choice: ChoiceFound | null }>(`/api/v1/tasks/${encodeURIComponent(alert.taskId)}/board/open-choice`)
      .then((res) => { if (alive) setFound(res.choice ?? null); })
      .catch((err: unknown) => {
        log.warn('org-page', 'org alert choice read failed', { taskId: alert.taskId, error: String(err) });
        if (alive) setFound(null);
      });
    return () => { alive = false; };
  }, [alert.taskId, known]);
  useEffect(() => { if (found === null) onWords(); }, [found, onWords]);
  if (!found) return found === undefined ? <LoadingState size="row" title="Loading the choice…" /> : <div className="org-answer-note" role="status" />;
  const answer = (body: { option?: string; text?: string }, images?: ImageAttachment[]): Promise<boolean> => {
    // A choice's words are its answer: a picture goes with words, never alone ('' clears the words).
    if (images?.length && !body.option && !body.text) { onSend()({ message: 'Add a few words to go with the picture.' }); return kept; }
    // Words of his own read what stood before him as he began them, a press what stands now (words-begun.ts).
    const acks = isDecisionAck(body.text), draft = `draft:choice-reply:${found.owner}:${found.id}`, had = drewTo(body.option || acks ? undefined : draft);
    // Pictures go up over HTTP first; the answer carries their names (api/kept-writes.ts).
    const go = (settle: AnswerSettle) => void keepWrite({ method: 'PUT', path: `/api/v1/tasks/${encodeURIComponent(found.owner)}/board/choices/${encodeURIComponent(found.id)}`, body: { ...body, ...(had ? { threadDrewTo: had } : {}) }, judged: true, ...(images?.length ? { pictures: images } : {}), ...(acks ? {} : { drafts: [draft] }), ...(onCard ? { thread: onCard } : {}) }).then(() => {
      if (!body.option && !acks) forgetBegun(draft);
      log.info('org-page', 'org alert answered', { taskId: alert.taskId, shape: 'choice', owner: found.owner, choiceId: found.id, option: body.option ?? '' });
      settle();
    }, (err: unknown) => {
      log.warn('org-page', 'org alert answer failed', { taskId: alert.taskId, shape: 'choice', error: String(err) });
      // Answered somewhere else before it went: that answer stands.
      if (acks && (err as { status?: number }).status === 409) { settle(); return; }
      // A replica answers 501 to every Board write.
      const message = (err as { status?: number }).status === 501 ? 'Boards are read only here. Answer it from the main Walnut.' : 'Not saved. Try again.';
      settle({ message });
    });
    return ack.send(acks, go, () => onSend(found.options.find((o) => o.value === body.option)?.label ?? body.text, had));
  };
  const words = (
    <WordsField placeholder="Reply…" draftKey={`draft:choice-reply:${found.owner}:${found.id}`} onSend={(t, images) => answer({ text: t }, images)} taskId={alert.taskId} />
  );
  return (
    <>
      {found.options.length > 0 && (
        <AskOptions testId="org-answer-choice" options={found.options} {...(found.recommended ? { recommended: found.recommended } : {})} onPick={(v, words, images) => answer({ option: v, ...(words.trim() ? { text: words.trim() } : {}) }, images)} />
      )}
      {/* A choice with no options is answered in words, on its Board all the same. */}
      {words}
      <DecisionAckKey waits={ack.waits} onAck={waitsOnHim ? () => void answer({ text: DECISION_ACK_TEXT }) : null} />
      <Failed failure={failure} />
    </>
  );
}

/** The ask's own form (user_status.askForm), or its words: one message into the task's session. */
function SessionAnswer({ alert, failure, greys, onSend, sessionId, summary, shape, thread }: FormProps & {
  sessionId: string | null; summary: string; shape: 'yes_no' | 'single' | 'multi' | 'text';
  /** Answered on the thread that holds the ask: the answer is filed under it, and says how far its card went for him. */
  thread?: OrgThread;
}) {
  const threadId = thread?.id;
  const { send } = useSessionSend(sessionId);
  const ack = useAskAck({ alert, greys, ...(threadId ? { threadId } : {}) }), waitsOnHim = useAskWaits();
  const fields = useContext(AnswerFieldsContext), noMore = useContext(AskedNoMore);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set()), light = useLightOptions();
  const options: AskOption[] = formOptions(alert.form);
  // Once he answered, the ones he ticked are his pick (ask-options.tsx): they stay ticked.
  const decided = useContext(DecidedPick), mine = decided?.pick ? eachOption(decided.pick, options.map((o) => o.label)) : [];
  const ticked = (o: AskOption): boolean => (decided ? mine.includes(o.label) : picked.has(o.id));
  // A failed session: its probe says so, or the task's status names the failure as its ask.
  const failed = alert.kind === 'error' || alert.source === 'error';
  if (!sessionId) return <div className="org-answer-note">It has no session to answer. Open it to start one.</div>;
  /** `words`: his own, with a `pick` or alone. The card says both parts from his send on, as it does drawn anew. */
  const reply = (text: string, images: ImageAttachment[] | undefined, words: string, pick?: string): Promise<boolean> => {
    const drewTo = thread && hadToAnswer(thread), had = drewTo ? { drewTo } : {};
    const go = (settle: AnswerSettle) => void send(sessionId, text, images, threadId ? { threadId, ...(alert.itemId ? { threadPress: { ask: alert.itemId, ...(pick === undefined ? {} : { pick }), ...had, ...(isDecisionAck(text) ? { saw: questionSaid(summary, (alert.form?.options ?? []).map((o) => o.label)) } : {}) } } : drewTo ? { threadPress: had } : {}) } : alert.hold ? { threadPress: { ask: alert.hold, ...(pick === undefined ? {} : { pick }) } } : pick !== undefined && alert.itemId ? { threadPress: { ask: alert.itemId, pick } } : undefined).catch(() => false).then((ok) => {
      log.info('org-page', 'org alert answered', { taskId: alert.taskId, shape, sessionId, ok, images: images?.length ?? 0 });
      settle(ok ? undefined : { message: 'Not sent. Try again.' });
    });
    // A label he typed whole is his choice, as the server reads it. Told by this question's own options: the card's row has none for a yes or no.
    const typed = pick === undefined ? optionWithin(words, options.map((o) => o.label)) : undefined;
    return ack.send(isDecisionAck(text), go, () => onSend(typed ?? (pick === undefined ? words : optionWithWords(pick, words)), drewTo, (pick ?? typed) !== undefined));
  };
  const retry = () => {
    const settle = onSend('Retry');
    retrySession(sessionId).then((result) => {
      log.info('org-page', 'org alert answered', { taskId: alert.taskId, shape: 'retry', sessionId, status: result.status });
      // Its folder is gone: a retry sent nothing. The session's own panel has the way on.
      if (result.status === 'folder_gone') settle({ message: `Its folder ${result.cwdGone.cwd} is gone. Open the session to continue it in a new folder.` });
      else settle();
    }, (err: unknown) => {
      log.warn('org-page', 'org alert retry failed', { taskId: alert.taskId, sessionId, error: String(err) });
      settle({ message: 'Retry failed.' });
    });
  };
  const recommended = options.find((o) => o.recommended)?.id;
  const words = (
    <WordsField
      placeholder={failed ? 'Or tell it what to do' : 'Reply…'}
      draftKey={askReplyDraftKey(sessionId, alert.itemId ?? alert.taskId)}
      sessionId={sessionId}
      taskId={alert.taskId}
      // A Retry is pressed, and no answer to say as typed.
      untold={failed}
      onSend={(t, images) => {
        // The words are the answer: a picture goes with them, never as "(no answer)".
        if (!t.trim() && images?.length) { onSend()({ message: 'Add a few words to go with the picture.' }); return kept; }
        return reply(answerMessage(alert.form, summary, { words: t }), images, t);
      }}
    />
  );
  return (
    <>
      {failed && <AskOptions testId="org-answer-retry" options={[{ value: 'retry', label: 'Retry', title: 'Start the failed session again' }]} alone onPick={async () => { retry(); return true; }} />}
      {(shape === 'yes_no' || shape === 'single') && options.length > 0 && (
        <AskOptions testId="org-answer-form" options={options.map((o) => ({ value: o.id, label: o.label, ...(o.detail ? { title: o.detail } : {}) }))} {...(recommended ? { recommended } : {})} onPick={(id, words, images) => reply(answerMessage(alert.form, summary, { picked: [id], words }), images, words, options.find((o) => o.id === id)?.label)} />
      )}
      {shape === 'multi' && options.length > 0 && (
        <div className="org-answer-multi" data-testid="org-answer-multi">
          {/* The options apart from their Send: above a chat they scroll, and Send stays in reach (top-thread.css). */}
          <div className={`org-answer-options${light ? ' light-options' : ''}`}>{options.map((o) => (
            <label key={o.id} className={light ? `light-option is-tick${decided && ticked(o) ? ' is-picked' : ''}` : `org-answer-check${ticked(o) ? ' is-on' : ''}`} data-testid="org-answer-check" data-value={o.id}>
              {light && decided ? <LightMark chosen={ticked(o)} /> : <Checkbox
                checked={ticked(o)}
                disabled={noMore}
                onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(o.id)) n.delete(o.id); else n.add(o.id); return n; })}
              />}{light ? <LightWords label={shownOptionLabel(o.label).text} detail={o.detail} recommended={!!o.recommended || shownOptionLabel(o.label).recommended} /> : <span className="option-label" {...(o.recommended || shownOptionLabel(o.label).recommended ? { 'data-recommended': 'true' } : {})}>{shownOptionLabel(o.label).text}</span>}
            </label>
          ))}</div>
          <button
            type="button"
            className={light ? 'btn btn-sm btn-message light-send' : 'btn btn-sm btn-primary'}
            data-testid="org-answer-send-picked"
            disabled={!picked.size || noMore}
            onClick={() => { const on = options.filter((o) => picked.has(o.id)), said = on.map((o) => o.label).join(', '); pressOption(fields, (words, images) => reply(answerMessage(alert.form, summary, { picked: on.map((o) => o.id), words }), images, words, said)); }}
          >Send{picked.size ? ` ${picked.size}` : ''}</button>
        </div>
      )}
      {words}
      {!failed && <DecisionAckKey waits={ack.waits} onAck={waitsOnHim ? () => void reply(answerMessage(alert.form, summary, { words: DECISION_ACK_TEXT }), undefined, DECISION_ACK_TEXT) : null} />}
      <Failed failure={failure} />
    </>
  );
}

/** The ask's answer, in its row. `onAnswer` hides the row the moment an answer goes and returns how
 *  to settle it; `failure` (the last try failed) shows the reason with the form. */
export function OrgInlineAnswer({ alert, task, summary, onAnswer, failure, sessionId: askingSession, thread, choice, greys = false }: {
  alert: OrgAlertView;
  task: Task | undefined;
  summary: string;
  onAnswer: (taskId: string, said?: string, drewTo?: string, pressed?: boolean) => AnswerSettle;
  failure?: AnswerFailure;
  /** The session that asks (an Action needed item's own), else the task's. */
  sessionId?: string;
  /** The thread that holds this ask (core/org/thread-report-ask.ts), as its card draws it: a words answer is filed under it. */
  thread?: OrgThread;
  /** The Board choice a thread holds (core/org/choice-thread-model.ts): answered by its own ids. */
  choice?: ChoiceFound;
  /** The card around it greys at his answer and has the Undo of his Acknowledge (CardLeave.greys). */
  greys?: boolean;
}) {
  // A letter or a choice this browser cannot find takes the words form instead.
  const [wordsOnly, setWordsOnly] = useState(false);
  const toWords = useMemo(() => () => setWordsOnly(true), []);
  const fields = useAnswerFields();
  const sessionId = askingSession ?? (task ? resolveTaskSessionId(task) : null);
  const shape = wordsOnly ? 'text' : inlineShape(alert);
  const send = (said?: string, drewTo?: string, pressed?: boolean): AnswerSettle => onAnswer(alert.taskId, said, drewTo, pressed);
  // A live prompt answers through its own card, which says when it was taken.
  const promptDone = () => { onAnswer(alert.taskId)(); };
  return (
    <AnswerFieldsContext.Provider value={fields}>
    <div className="org-answer-inline" data-testid="org-answer-inline" data-shape={shape} data-answer-task={alert.taskId}>
      {shape === 'prompt' && sessionId ? (<>
        <KanbanCardPrompt
          request={{ sessionId, toolName: alert.kind === 'question' ? 'AskUserQuestion' : alert.tool ?? '', ...(alert.itemId ? { requestId: alert.itemId } : {}) }}
          onAnswered={promptDone}
        />
        {/* A tool step answered in words declines it with them (a question's card has its own Other). */}
        {alert.kind !== 'question' && alert.itemId && (
          <ReplyField placeholder="Tell it what to do instead (declines this step)" sessionId={sessionId} taskId={alert.taskId} draftKey={`draft:prompt-reply:${alert.itemId}`} onSend={(text) => {
            if (!text.trim()) return kept;
            return settled((settle) => respondToPermission(sessionId, alert.itemId!, false, text).then(() => settle(), (err: unknown) => {
              log.warn('org-page', 'prompt reply failed', { taskId: alert.taskId, sessionId, error: String(err) });
              settle({ message: 'Not sent. Try again.' });
            }), onAnswer(alert.taskId, text));
          }} />
        )}
      </>) : shape === 'letter' ? (
        <LetterAnswer alert={alert} failure={failure} greys={greys} onSend={send} onWords={toWords} />
      ) : shape === 'choice' ? (
        <ChoiceAnswer alert={alert} failure={failure} greys={greys} onSend={send} onWords={toWords} {...(choice ? { known: choice } : {})} />
      ) : (
        <SessionAnswer alert={alert} failure={failure} greys={greys} onSend={send} sessionId={sessionId} summary={summary} shape={shape === 'prompt' ? 'text' : shape} {...(thread ? { thread } : {})} />
      )}
    </div>
    </AnswerFieldsContext.Provider>
  );
}
