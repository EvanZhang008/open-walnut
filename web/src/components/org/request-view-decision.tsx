/**
 * The decision a request asks him, on the new Threads screen (experiment threads_request_view): the
 * one card every ask is drawn in (actions/AskCard.tsx AskCardFrame), its choices as rows (the
 * recommended one blue) and its own field, sent as every card's choice is (thread-card-answer.tsx
 * useThreadChoice), with the thread's Snooze and Watch beside them (ThreadTools), as on the old card.
 * Its × folds it to one line, never answers it.
 *
 * Greyed after his choice, it keeps everything where it was: the choices (his own marked), the field's
 * room, and the receipt "Chose X" with Change answer beside it (his new words go to this request, the
 * way a Reply does). Answered, it says his final choice ("Your answer: X").
 */
import { useState } from 'react';
import type { Task } from '@open-walnut/core';
import { watchedNow } from '@open-walnut/thread-view';
import { AgentText } from '@/components/common/AgentText';
import { AskCardFrame } from '@/components/actions/AskCard';
import { AskFoldLine, FOLD_WORDS, useAskFold } from '@/components/actions/AskFold';
import { Answer } from './thread-card-text';
import { ChoiceStatus, FollowUp, ThreadTools, useThreadChoice } from './thread-card-answer';
import { AskOptions } from './OrgInlineAnswer';
import { REPLIED_WORD, choseWord } from './stay-words';
import { cardData, OPEN_DECISION, pressed, sendTo, sourceOf, Stayed, type CardProps } from './request-view-parts';
import { choiceOf, type ReplyCard } from './request-view-model';

const FOLD_LABEL = 'Fold it to one line: it still waits on you';
/** His key on a greyed decision: his new words for it, sent to the request like a Reply. */
const CHANGE_WORD = 'Change answer';

export function DecisionCard({ e, c, now, stay, acts, owner }: CardProps & { c: Extract<ReplyCard, { kind: 'decision' }>; owner: Task | undefined }) {
  const word = stay.word(e.key, [c.name]);
  const r = c.reply;
  const choice = useThreadChoice(e.t, acts.onFollowUp, acts.state);
  const fold = useAskFold('org-request', `${e.key}|${c.name}`, `${c.name}|${r.askId ?? ''}`);
  const [changing, setChanging] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  // The thread's own choices carry which one is recommended; the reply's stored labels otherwise.
  const live = c.open && e.t.options?.length && (!r.askId || !e.t.askId || r.askId === e.t.askId) ? e.t.options : null;
  const options = live ? live.map((o) => ({ label: o.label, recommended: !!o.recommended })) : (r.options ?? []).map((label) => ({ label, recommended: false }));
  const recommended = options.find((o) => o.recommended)?.label;
  const question = r.ask && r.ask !== r.text ? r.ask : null;
  const answerable = c.open && !word && acts.canSend;
  // Its field keeps its room while it stays greyed (nothing below moves); Change answer brings it back to life.
  const field = acts.canSend && (c.open || !!word);
  const final = !c.open && !word ? choiceOf(e, r) : null;
  // His choice marked on the greyed card: the one he clicked here, else the one the server filed (the thread page's copy).
  const marked = word ? chosen ?? choiceOf(e, r) : null;
  if (fold.folded) {
    return (
      <li className="org-request-slot">
        <AskFoldLine testId="org-request-decision-folded" showTestId="org-request-decision-show" onShow={fold.show} lead="Waits on you"
          words={<span className={FOLD_WORDS}>{c.name}<span aria-hidden="true">{' · '}</span><AgentText compact inline shortLinks text={question ?? r.text} {...sourceOf(r)} /></span>} />
      </li>
    );
  }
  const undo = acts.undoOf(e, [c.name]);
  return (
    <li className="org-request-slot">
      <AskCardFrame testId="org-request-decision" className="org-request-card" data={cardData(c, word, stay.until)}
        onClose={fold.fold} closeLabel={FOLD_LABEL} closeTestId="org-request-decision-close"
        question={<Answer text={r.text} at={r.at} by={`${c.name} · ${c.open ? OPEN_DECISION : 'Decision'}`} known={!c.open || !!word} now={now} testId="org-request-reply" source={sourceOf(r)} />}
        detail={question ? <AgentText text={question} compact inline className="org-request-question" testId="org-request-question" {...sourceOf(r)} /> : undefined}
        // Greyed, its receipt says what he did: "Your reply is sent." under it would only push what is below down.
        status={c.open && !word ? <ChoiceStatus c={choice} /> : undefined}
        answer={<>
          {(c.open || word) && options.length > 0 && (
            <AskOptions testId="org-request-options" options={options.map((o) => ({ value: o.label, label: o.label }))} {...(recommended ? { recommended } : {})} disabled={!answerable} {...(marked ? { chosen: marked } : {})}
              onPick={(label) => { acts.focusOn(e.key, c.name); setChosen(label); void pressed(acts.press(e, [c.name], choseWord(label)), choice.answer(label)); }} />
          )}
          {final && <p className="org-request-note" data-testid="org-request-choice">Your answer: {final}</p>}
          {field ? (
            <div className="org-request-field" {...(changing ? { 'data-stay-live': '' } : {})}>
              <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} failure={choice.leave.failure} box={{ key: `${e.key}|${c.name}`, name: changing ? CHANGE_WORD : c.name }}
                onSend={async (text, images) => {
                  const ok = await pressed(acts.press(e, [c.name], REPLIED_WORD), sendTo(acts, choice.leave, e, changing ? c : null, text, images));
                  if (ok) setChanging(false);
                  return ok;
                }} />
              {/* The receipt over the field's kept room: what he did, its Undo, and Change answer. */}
              {word && !changing && (
                <div className="org-request-stayed-slot">
                  <Stayed word={word} {...(undo ? { undo } : {})} />
                  <button type="button" className="btn btn-sm" data-stay-live="" data-testid="org-request-change" onClick={() => setChanging(true)}>{CHANGE_WORD}</button>
                </div>
              )}
            </div>
          ) : <Stayed word={word} {...(undo ? { undo } : {})} />}
        </>}
        tools={<ThreadTools t={e.t} snoozed={false} state={acts.state} watched={watchedNow(e.t)} />} />
    </li>
  );
}
