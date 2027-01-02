/**
 * The choices and his own answer of a question the thread keeps open while it asks another (kept-question.ts): the newest is the
 * decision's box, and an older one stands in the Request it was put in (request-decided.ts withQuestionAtHome), where it said
 * "Needs you" with nothing to pick and nowhere to write (2026-12-26). It is answered there by its own name, so the other one keeps
 * waiting. From his press on it stands as he left it, as the decision's own box does (stay-said.tsx HeldField): the choices greyed,
 * his words in their field, so nothing under it moves (2026-12-26: the field went and the Request was 50 px shorter, then 15 px
 * taller). What he types on with is a Reply of the Request (thread-box-reply.tsx standReady).
 */
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { ImageAttachment } from '@/api/chat';
import { sentFromIn } from '@/utils/composer-caret-keep';
import { AnswerFieldsContext, useAnswerFields, withOption } from './answer-fields';
import { AskOptions } from './ask-options';
import { DecidedPick, StandReadyContext, type DecidedWith } from './card-field-slot';
import { decisionOf } from './card-field-target';
import { answerTakenBack, gaveHere, keptQuestionOf } from './kept-question';
import { StayInRow } from './message-keys';
import { optionWithWords, pressSaid } from './option-words';
import { askedIn } from './request-each';
import { ownPart } from './request-runs';
import { HeldField } from './stay-said';
import { typedIn, type StaySent } from './stay-sent';
import { FollowUp } from './thread-card-answer';
import { decisionDraftKey } from './thread-box-draft';
import type { BoxReplyTo } from './thread-box-reply';
import { pickPlaceOn, usePickChange } from './pick-change';
import { PickUndo } from './pick-undo';
import { flat, type CardBox } from './thread-card-boxes-model';
import { LIGHT_CHOICES, LightOptionsPlace, useOwnAnswerField } from './light-options';
import { useLightCard } from './light-card';
import { GaveContext, useHeldWords } from './held-press';
import { ACK_WORD, choseWord, REPLIED_WORD } from './stay-words';
import { questionKey } from './one-card-still';
import { forgetBegun, hadTo, noteAsks, noteBegun } from './words-begun';
import { UNDONE, afterGrace, undoAck } from './ack-grace';
import { FollowUpRefused } from './thread-follow-up-send';
import { DecisionAckKey } from './decision-ack-key';
import { DECISION_ACK_TEXT, isDecisionAck } from '../../../../src/core/org/decision-ack';
import { QUESTION_ANSWERED } from '../../../../src/core/org/box-ref';
import { acksAnswered } from '../../../../src/core/org/ack-of-answered';

const ALWAYS = () => true;

type Box = CardBox<OrgThreadMessage>;
/** What he gave on a question, as its box marks it. */
export interface Given extends DecidedWith { typed?: StaySent | undefined; /** He acknowledged it and picked nothing. */ acked?: true; /** On its way: the server has it not yet. */ out?: true }
/**
 * A question he answered in its Request: the thread as it asked it, the words that asked, by the key they were drawn with, and what he
 * gave. The two are kept as one, by the Request: the part that draws the question goes with a line that folds, or as the question moves
 * to another place of the card, and one that came back with the question alone asked him again, every option and Acknowledge to press.
 */
export interface AnsweredHere { t: OrgThread; p: Box; key: string; given: Given }
const said = (p: Pick<Box, 'text'>): string => flat(ownPart(p.text ?? ''));
/** He answered it here with `given`; null: it did not go after all. */
export type OnGave = (a: Omit<AnsweredHere, 'given'> & { given: Given | null }) => void;
/** Those he answered in the Request drawn with `pieces`: each stays as he left it for as long as the card is drawn, whatever the thread says of it since, unless it is asked again. */
export function useAnsweredHere(): { held: <P extends { key: string; p: Box; gave?: AnsweredHere; since?: Box }>(x: P) => P; onGave: OnGave } {
  const [all, setAll] = useState<readonly AnsweredHere[]>([]);
  return {
    // By the question's name: another one with the same explanation is not the one he answered. By the words and the time only where the thread has no question there any more.
    held: (x) => { const a = all.length && x.p.text ? all.find((y) => (y.p.askOf !== undefined && x.p.askOf !== undefined ? y.p.askOf === x.p.askOf : said(y.p) === said(x.p) && x.p.at <= y.p.at)) : undefined; return a ? { ...x, key: a.key, p: a.p, gave: a, since: x.p } : x; },
    onGave: ({ given, ...a }) => setAll((was) => [...was.filter((y) => y.key !== a.key), ...(given ? [{ ...a, given }] : [])]),
  };
}

/** The choices and the field of the question that the words `p` of box `b` ask. `gave`: he answered it here (useAnsweredHere). Asked again later in the same words it is another one: his old pick stood on it, and nothing could be pressed. So is one whose answer he took back: drawn anew, by how many of his messages the card has back. */
export function AskedHere({ t, b, p, to, gave, onGave }: { t: OrgThread; b: Box; p: Box; to: BoxReplyTo; gave: AnsweredHere | undefined; onGave: (t: OrgThread, given: Given | null) => void }) {
  const now = useMemo(() => askedIn(t, b, p), [t, b, p]), stands = gave && !(now && ((now.needsAt ?? '') > (gave.t.needsAt ?? '') || answerTakenBack(gave.t, now))), asked = stands ? gave.t : now;
  return asked ? <KeptAnswer key={`${asked.ask}\n${asked.needsAt}\n${asked.messages.filter((m) => m.delivery?.withdrawn).length}`} t={asked} live={t} to={to} here={stands ? gave.given : undefined} onGave={(given) => onGave(asked, given)} /> : null;
}

/** `t`: the thread as it asks this one question (askedAs); `live`: as the card draws it now. `here`: what he gave on it here. `onGave`: his answer went from here, or did not go after all. */
function KeptAnswer({ t, live, to, here, onGave }: { t: OrgThread; live: OrgThread; to: BoxReplyTo; here: Given | undefined; onGave: (given: Given | null) => void }) {
  const told = useContext(GaveContext), fields = useAnswerFields(true), light = useLightCard(), ownField = useOwnAnswerField();
  const hereNow = useRef(here), setGave = (given: Given | undefined) => { hereNow.current = given; onGave(given ?? null); }, there = gaveHere(t), picked = there?.acted?.pick?.label;
  // Answered on another card while he looks: greyed the same way, with that pick (answered-there-stay.ts).
  const gave = useMemo(() => here ?? (there ? { past: false, ...(picked ? { pick: picked } : {}) } : undefined), [here, there, picked]);
  const liveNow = useRef(live);
  hereNow.current = here; liveNow.current = live;
  const root = useRef<HTMLDivElement>(null), standReady = useContext(StandReadyContext);
  useLayoutEffect(() => { const from = here && sentFromIn(root.current); if (from) standReady?.(from); }, [here, standReady]);
  const draft = decisionDraftKey(t.id, decisionOf(t)), { box, id, name } = keptQuestionOf(t)!, options = t.options ?? [], recommended = options.find((o) => o.recommended)?.id;
  const [why, setWhy] = useState('');
  const send = async (text: string, images?: ImageAttachment[], pick?: string, words = text): Promise<boolean> => {
    // Another answer takes the place of an Acknowledge that has not gone yet.
    if (!isDecisionAck(text)) undoAck(ackKey);
    // Typed words that are an option are his choice of it from his send on, as the server keeps them.
    const acks = isDecisionAck(text), said = pick || acks ? undefined : pressSaid(t, 'reply', text), chosen = pick ?? (said?.pick ? said.text : undefined);
    const typed = acks ? undefined : typedIn({ text: said?.pick ? said.words ?? '' : words, pictures: images?.length ?? 0 });
    const now = { past: false, typed, ...(chosen ? { pick: chosen } : {}), ...(acks ? { acked: true as const } : {}) };
    setGave({ ...now, out: true });
    told?.(live.id, questionKey(t), { word: acks ? ACK_WORD : chosen ? choseWord(chosen) : REPLIED_WORD, counts: !id || pick === undefined, ...(acks ? { grace: ackKey } : {}) });
    let ok = false;
    // Words of his own read what stood before him as he began them, a press what stands now (words-begun.ts).
    const drewTo = hadTo(t, pick || acks ? undefined : draft);
    // It says which question and what he pressed there: typed, the same words would be a reply once a line of his stands under them.
    const go = () => {
      // It waited for its Undo: answered meanwhile, as in another window, his answer stands and nothing goes.
      if (acks && acksAnswered(liveNow.current, { box })) throw new FollowUpRefused(QUESTION_ANSWERED);
      return to.answer({ ...box, ...(drewTo ? { drewTo } : {}) }, text, images, id ? { ask: id, ...(pick === undefined ? {} : { pick }) } : undefined);
    };
    try { const r = acks ? await afterGrace(ackKey, go) : await go(); ok = r === true; if (acks && !ok && r !== UNDONE) setWhy('Not sent. Try again.'); if (ok && !acks) forgetBegun(draft); return ok; } finally { if (ok) setGave({ ...now, typed: typed && { ...typed, accepted: true } }); else { setGave(undefined); told?.(live.id, questionKey(t), null); standReady?.(null); } }
  };
  const typed = withOption(fields, useHeldWords(t, (text, images) => send(text, images)));
  // Its own Acknowledge stands in the row of the message that asks it (EachResponse.tsx, thread-light-answer.tsx).
  const ackKey = `${t.id}:${box.re}:${box.replies?.join() ?? ''}`;
  // Once his answer is there, another option is his pick while the agent has written nothing since, as in the decision's own box: marked from his press, the one before it again when it did not go.
  const was = gave?.pick, place = was && !here?.out ? pickPlaceOn(live, t) : null;
  const mark = (from: string, label: string) => { const now = hereNow.current ?? gave; if (now?.pick === from) setGave({ ...now, pick: label }); };
  const change = usePickChange(options, was && place ? async (label) => {
    mark(was, label);
    told?.(live.id, questionKey(t), { word: choseWord(label), counts: true });
    const ok = await to.pick(place, label, was).catch(() => false);
    if (!ok) mark(label, was);
    return ok;
  } : undefined, place?.goesOut);
  return (
    <AnswerFieldsContext.Provider value={fields}>
      <div ref={root} className={`ask-card-answer org-thread-box-choices${light ? ` ${LIGHT_CHOICES}` : ''}`} data-testid="org-thread-kept-answer" data-answered={gave ? '' : undefined}>
        {options.length > 0 && <LightOptionsPlace><DecidedPick.Provider value={gave}><AskOptions testId="org-thread-options" of={t} question={name} disabled={!!gave} {...change} {...(recommended ? { recommended } : {})}
          options={options.map((o) => ({ value: o.id, label: o.label, ...(o.detail ? { title: o.detail } : {}) }))}
          onPick={(id, words, images) => { const { label } = options.find((o) => o.id === id)!; return send(optionWithWords(label, words), images, label, words).catch(() => false); }} /></DecidedPick.Provider></LightOptionsPlace>}
        <StayInRow.Provider value><div className="org-thread-box-field"><HeldField t={t} draft={draft} kept={{ held: !!gave, words: gave?.typed }} field={
          <FollowUp threadId={t.id} title={t.title} owner={to.owner} cardOwner={t.owner} placeholder={ownField} draft={draft} held={!!gave} answers={ALWAYS} onWords={(v) => { if (!gave) { noteBegun(draft, v, null, undefined, hadTo(t)); noteAsks(draft, v.trim() ? id : undefined); } }} onSend={typed} />
        } /></div></StayInRow.Provider>
        {gave && <PickUndo askId={place ? id : undefined} draft={draft} />}
        <DecisionAckKey waits={ackKey} acked={!!gave?.acked} onAck={gave ? null : () => { setWhy(''); send(DECISION_ACK_TEXT).catch((e: unknown) => setWhy(e instanceof FollowUpRefused ? e.message : 'Not sent. Try again.')); }} />
        {why && <div className="org-answer-error" role="alert">{why}</div>}
      </div>
    </AnswerFieldsContext.Provider>
  );
}
