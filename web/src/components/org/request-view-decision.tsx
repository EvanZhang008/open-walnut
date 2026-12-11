/**
 * The decision a request asks him, on the new Threads screen (experiment threads_request_view): the
 * one card every ask is drawn in (actions/AskCard.tsx AskCardFrame), in its shared layout: its
 * by-line with the one dot (red while it waits on him, none once he acted), what it asks, the why,
 * then its choices as rows (the recommended one blue) and its own field after them at full width,
 * with the thread's Snooze and Watch on the field's line (ThreadTools). Its × folds it to one line,
 * never answers it. A choice goes as every card's choice does (thread-card-answer.tsx
 * useThreadChoice); his words in its own field go with its box (request-view-parts.tsx sendTo with
 * the card), so the server reads them as his answer to this decision, never to another request's.
 *
 * Greyed after his choice, it keeps everything where it was: the choices (his own marked), the field's
 * room, and the receipt "Chose X" with Change answer beside it. Answered, it says his final choice
 * ("Your answer: X") and the ones he changed ("Earlier: Y"), with Change answer. Change answer opens
 * the choices again, his earlier answer marked; a choice or his words then go to this decision's box,
 * a correction the server files as his new answer (it moves the decision's `acted.at` to it).
 * His Snooze greys it "Snoozed" in place with its Undo; the thread moves to Snoozed when the stay ends.
 */
import { useState } from 'react';
import type { Task } from '@open-walnut/core';
import { watchedNow } from '@open-walnut/thread-view';
import { AgentText } from '@/components/common/AgentText';
import { AskCardFrame } from '@/components/actions/AskCard';
import { AskFoldLine, FOLD_WORDS, useAskFold } from '@/components/actions/AskFold';
import { clock } from './thread-card-text';
import { ChoiceStatus, FollowUp, ThreadTools, useThreadChoice } from './thread-card-answer';
import { AskOptions } from './OrgInlineAnswer';
import { REPLIED_WORD, SNOOZED_WORD, changedWord, choseWord } from './stay-words';
import { cardData, OPEN_DECISION, pressed, sendTo, snoozePress, sourceOf, Stayed, type CardProps } from './request-view-parts';
import { choiceOf, earlierChoicesOf, type ReplyCard } from './request-view-model';
import { useCardPin, type CardPin } from './useCardPin';

const FOLD_LABEL = 'Fold it to one line: it still waits on you';
/** His key on a greyed or answered decision: the choices again, his new answer sent as a correction. */
const CHANGE_WORD = 'Change answer';

export function DecisionCard({ e, c, now, stay, acts, owner, pin }: CardProps & { c: Extract<ReplyCard, { kind: 'decision' }>; owner: Task | undefined; pin?: CardPin }) {
  const pressedWord = stay.word(e.key, [c.name]);
  const r = c.reply;
  const choice = useThreadChoice(e.t, acts.onFollowUp, acts.state);
  const fold = useAskFold('org-request', `${e.key}|${c.name}`, `${c.name}|${r.askId ?? ''}`);
  const [changing, setChanging] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  // While he changes his answer, and while the stay shows the one he gave, it stays in the list it is in (useCardPin.ts).
  useCardPin(changing || (chosen !== null && !!pressedWord), c.name, [c.name], pin);
  // While he changes his answer the card is live again (never greyed under his hand).
  const word = changing ? undefined : pressedWord;
  // The thread's own choices carry which one is recommended; the reply's stored labels otherwise.
  const live = c.open && e.t.options?.length && (!r.askId || !e.t.askId || r.askId === e.t.askId) ? e.t.options : null;
  const options = live ? live.map((o) => ({ label: o.label, recommended: !!o.recommended })) : (r.options ?? []).map((label) => ({ label, recommended: false }));
  const recommended = options.find((o) => o.recommended)?.label;
  const asks = r.ask && r.ask !== r.text ? r.ask : r.text;
  const why = r.ask && r.ask !== r.text ? r.text : null;
  const answerable = acts.canSend && (changing || (c.open && !word));
  // Its field keeps its room while it stays greyed (nothing below moves); Change answer brings it back to life.
  const field = acts.canSend && (c.open || !!pressedWord || changing);
  const final = !c.open ? choiceOf(e, r) : null;
  const earlier = !c.open && !pressedWord ? earlierChoicesOf(e, r) : [];
  // His choice marked: the one he clicked here, else the one the server filed (the thread page's copy).
  const mine = chosen ?? final;
  const marked = pressedWord || changing ? mine : null;
  // His Change answer: offered on a decision he answered (greyed by his choice, or answered before), never on one he snoozed.
  const changeable = acts.canSend && !changing && (pressedWord ? pressedWord !== SNOOZED_WORD : !!final);
  if (fold.folded) {
    return (
      <li className="org-request-slot">
        <AskFoldLine testId="org-request-decision-folded" showTestId="org-request-decision-show" onShow={fold.show} lead="Waits on you"
          words={<span className={FOLD_WORDS}>{c.name}<span aria-hidden="true">{' · '}</span><AgentText compact inline shortLinks text={asks} {...sourceOf(r)} /></span>} />
      </li>
    );
  }
  const undo = acts.undoOf(e, [c.name]);
  const pick = (label: string) => {
    acts.focusOn(e.key, c.name);
    setChosen(label);
    const fix = changing;
    setChanging(false);
    // A first choice goes as every card's choice; a change goes to this decision's box, a correction.
    void pressed(acts.press(e, [c.name], fix ? changedWord(label) : choseWord(label)), fix ? sendTo(acts, choice.leave, e, c, label) : choice.answer(label));
  };
  const change = <button type="button" className="btn" data-stay-live="" data-testid="org-request-change" onClick={() => setChanging(true)}>{CHANGE_WORD}</button>;
  // The one dot: red while it waits on him and he has not acted on it; none once greyed or answered.
  const waits = c.open && !word && !changing;
  return (
    <li className="org-request-slot">
      <AskCardFrame testId="org-request-decision" className="org-request-card org-request-frame" data={cardData(c, word, stay.until)}
        onClose={fold.fold} closeLabel={FOLD_LABEL} closeTestId="org-request-decision-close"
        title={<span className="ask-card-by org-thread-answer-by" data-testid="org-request-reply" data-tone={waits ? 'live' : undefined}>{waits && <span className="wn-dot" aria-hidden="true" />}{c.name} · {c.open ? OPEN_DECISION : 'Decision'} · {clock(r.at, now)}</span>}
        question={<AgentText text={asks} compact inline className="org-request-question" testId="org-request-question" {...sourceOf(r)} />}
        detail={why ? <AgentText text={why} compact inline testId="org-request-why" {...sourceOf(r)} /> : undefined}
        status={changing && mine
          ? <p className="org-request-note" data-testid="org-request-changing">Your earlier answer: <strong>{mine}</strong>. The agent may already have started on it; a new answer is sent as a correction.</p>
          : final && !pressedWord
            ? <p className="org-request-note" data-testid="org-request-choice">Your answer: {final}{earlier.length > 0 && <span data-testid="org-request-choice-earlier"> {'\u00b7'} Earlier: {earlier.join(', ')}</span>}</p>
            // Greyed, its receipt says what he did: "Your reply is sent." under it would only push what is below down.
            : c.open && !word ? <ChoiceStatus c={choice} /> : undefined}
        answer={<>
          {(c.open || pressedWord || changing) && options.length > 0 && (
            <AskOptions testId="org-request-options" options={options.map((o) => ({ value: o.label, label: o.label }))} {...(recommended ? { recommended } : {})} disabled={!answerable} {...(marked ? { chosen: marked } : {})} onPick={pick} />
          )}
          {field ? (
            <div className="org-request-field" {...(changing ? { 'data-stay-live': '' } : {})}>
              <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} failure={choice.leave.failure} placeholder="" box={{ key: `${e.key}|${c.name}`, name: changing ? CHANGE_WORD : c.name }}
                onSend={async (text, images) => {
                  // His words in the decision's own field go with its box: his answer to this decision (a correction while changing).
                  // A correction says the new answer at once, and no earlier option stays marked under it.
                  const fix = changing;
                  const was = chosen;
                  if (fix) setChosen(text);
                  const ok = await pressed(acts.press(e, [c.name], fix ? changedWord(text) : REPLIED_WORD), sendTo(acts, choice.leave, e, c, text, images));
                  if (ok) setChanging(false);
                  else if (fix) setChosen(was);
                  return ok;
                }} />
              {/* The receipt over the field's kept room: what he did, its Undo, and Change answer. */}
              {word && (
                <div className="org-request-stayed-slot">
                  {/* No Clear all beside a live Change answer: at the rail's width it pushed Change answer out (tests/web/ack-clear-guard.test.ts EXEMPT). */}
                  <Stayed word={word} clear={changeable ? null : acts.clear} {...(undo ? { undo } : {})} />
                  {changeable && change}
                </div>
              )}
            </div>
          ) : <Stayed word={word} clear={acts.clear} {...(undo ? { undo } : {})} />}
          {!pressedWord && changeable && change}
        </>}
        tools={<ThreadTools t={e.t} snoozed={false} state={acts.state} watched={watchedNow(e.t)} onSnoozed={(_until, write) => snoozePress(acts, choice.leave, e, [c.name], write)} />} />
    </li>
  );
}
