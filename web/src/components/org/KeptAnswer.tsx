/**
 * The choices and his own answer of a question the thread keeps open while it asks another (kept-question.ts): the newest is the
 * decision's box, and an older one stands in the Request it was put in (request-decided.ts withQuestionAtHome), where it said
 * "Needs you" with nothing to pick and nowhere to write (2026-12-26). It is answered there by its own name, so the other one keeps
 * waiting. From his press on his answer is his message in that Request; the choices stay under the question, greyed, and what
 * he types on with is a Reply of the Request (thread-box-reply.tsx standReady).
 */
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ImageAttachment } from '@/api/chat';
import { sentFromIn } from '@/utils/composer-caret-keep';
import { AnswerFieldsContext, useAnswerFields, withOption } from './answer-fields';
import { AskOptions } from './ask-options';
import { DecidedPick, StandReadyContext, type DecidedWith } from './card-field-slot';
import { decisionOf } from './card-field-target';
import { keptQuestionOf } from './kept-question';
import { optionWithWords } from './option-words';
import { FollowUp } from './thread-card-answer';
import { decisionDraftKey } from './thread-box-draft';
import type { BoxReplyTo } from './thread-box-reply';
import { DECISION_FIELD } from './thread-decision-words';

const ALWAYS = () => true;

/** `t`: the thread as it asks this one question (askedAs). */
export function KeptAnswer({ t, to }: { t: OrgThread; to: BoxReplyTo }) {
  const fields = useAnswerFields(true);
  const [gave, setGave] = useState<DecidedWith>();
  const root = useRef<HTMLDivElement>(null), standReady = useContext(StandReadyContext);
  useLayoutEffect(() => { const from = gave && sentFromIn(root.current); if (from) standReady?.(from); }, [gave, standReady]);
  const { box } = keptQuestionOf(t)!, options = t.options ?? [], recommended = options.find((o) => o.recommended)?.id;
  const send = async (text: string, images?: ImageAttachment[], pick?: string): Promise<boolean> => {
    setGave({ past: false, ...(pick ? { pick } : {}) });
    let ok = false;
    try { ok = await to.answer(box, text, images); return ok; } finally { if (!ok) { setGave(undefined); standReady?.(null); } }
  };
  const typed = withOption(fields, (text, images) => send(text, images));
  return (
    <AnswerFieldsContext.Provider value={fields}>
      <div ref={root} className="ask-card-answer org-thread-box-choices" data-testid="org-thread-kept-answer">
        {options.length > 0 && <DecidedPick.Provider value={gave}><AskOptions testId="org-thread-options" disabled={!!gave} {...(recommended ? { recommended } : {})}
          options={options.map((o) => ({ value: o.id, label: o.label, ...(o.detail ? { title: o.detail } : {}) }))}
          onPick={(id, words, images) => { const { label } = options.find((o) => o.id === id)!; return send(optionWithWords(label, words), images, label).catch(() => false); }} /></DecidedPick.Provider>}
        <div className="org-thread-box-field" hidden={!!gave}><FollowUp threadId={t.id} title={t.title} owner={to.owner} cardOwner={t.owner} placeholder={DECISION_FIELD} draft={decisionDraftKey(t.id, decisionOf(t))} answers={ALWAYS} onSend={typed} /></div>
      </div>
    </AnswerFieldsContext.Provider>
  );
}
