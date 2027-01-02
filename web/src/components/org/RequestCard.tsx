/**
 * One Request of a thread: a box read from top to bottom in one column (experiment threads_request_response),
 * title first, then content, then responses: its number and title, the line
 * that describes it, the user's words on grey, unchanged, and every message to the user, by their time alone, each with its time and its status under it. Its
 * name stays in sight under the thread's while the box is scrolled. One row at its end: Reply, one Acknowledge (it reads every
 * message of the box he has not read, in one write, so one Undo gives them back) and its menu. What he is done with is one line in its place (request-folds.tsx).
 *
 * Which boxes it holds is request-runs.ts; each is still a box of the card, its words drawn by the boxes' own renderer
 * (`words`). While he looks nothing joins a card or leaves it (drawn-open.ts firstDrawn).
 */
import { Fragment, isValidElement, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { keepAt, placeInList, type Place } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { Task } from '@open-walnut/core';
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';
import { hisOpener } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { EmptyState } from '@/components/common/EmptyState';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { fullTime } from '@/utils/time';
import { DECISION_BOX, boxGreyed, cardGreyed } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { LiveRoom, LiveWhen } from './card-live-words';
import { ENTRY_ROWS } from './leave-motion-names';
import { CardAside, MESSAGE_KEYS } from './message-keys';
import { EachResponse } from './EachResponse';
import { EarlierVersions } from './EarlierVersions';
import { earlierAsksOf } from '../../../../src/core/org/ask-earlier';
import { AskedHere, useAnsweredHere, type OnGave } from './KeptAnswer';
import { useKeptKeys } from './request-piece-keys';
import { OwnRowContext, StandReadyContext, useReplyAtEnd, type OwnRow } from './card-field-slot';
import { FieldRightOver, fieldIn } from './open-reply';
import { askedIn, eachWord, type Each } from './request-each';
import { AckLine, COLLAPSE, doneOpen, innerLine, lostIn, requestLine, useAckLine, useHeld, useLine, useStandsDone, usePinnedTitle, useTitledItem } from './request-folds';
import { withoutPick } from './ConversationStatus';
import { onlyDrawnIn, type RequestHead } from './request-runs';
import { boxComes, comesOn } from './waits-on';
import { AtPressRoot, BoxAloneContext, useBoxStay } from './stay-label';
import { SaidBubble } from './thread-said-bubble';
import { answerDraftKey, boxReplyDraftKey, repliesIn, takeAnswerDraft } from './thread-box-draft';
import { unsentFor, unsentIn } from './unsent-in';
import { useBoxReply, type BoxReplyTo } from './thread-box-reply';
import { asSaid, filedAs, saidInPlace, type SentInPlace } from './sent-in-place';
import { answersIn, besidePick, isAtQuestion, saidWith } from './decision-answer';
import { lineWord } from './decision-ended';
import { answerOf, asksOf, didOf, isIn, isThrough, leftOf, askName, namesAsk, namesOf, pieceNames, piecesOf, servedIn, type Piece } from './request-pieces';
import { answeredIn, askIdOf, keptUnder, storedNames, fieldRightOver, overField, sentStands, standing, standsAlone, standsUntil, foldStood, useStandsEnd, takenBackHere, waitsInLine, writtenOver, type Thing } from './request-stands';
import { Pictures } from '@/components/common/PictureStrip';
import { ackAnswersPatch, readsSeveral } from './thread-card-ack';
import { CardBoxMenu, type BoxSnooze } from './thread-card-box-menu';
import { filed, opening, type CardBox } from './thread-card-boxes-model';
import { clock, hisWords } from './thread-card-text';
import { useChatBeside } from './thread-chat-beside';
import { fromThreads } from './thread-merged-show';
import { bodyWithoutTitle } from './thread-tldr';
import { HandedTo } from './thread-handed-to';
import { CardWriteFailure, failureHere } from './thread-write-failure';
import { begunWith } from './words-begun';
import { markUnread, type CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-requests.css';
import '@/styles/thread-light-card.css';
import '@/styles/thread-light-decision.css';
import '@/styles/thread-light-foot.css';
import { BoxLast } from './box-last';
import { useLightCard } from './light-card';
import { useReadySeat } from './light-ready-seat';
import { LightAnswer } from './thread-light-answer';
import { LightOpening } from './thread-light-opening';
import { KEY_WAITS } from './had-on-screen';
import { messageOf, useLeftOut } from './long-answer';
import { LeftReplies } from './thread-light-left';
import { LightTitle } from './thread-light-request';
import { LightSaid, LightTime } from './thread-light-words';
import { atTheirQuestion, placeInside, type Inside } from './light-request';

type Box = CardBox<OrgThreadMessage>;
export type Heads = ReadonlyMap<string, RequestHead>;
type Show = (m: OrgThreadMessage, b?: Box) => void;

/** A Request's first line: its number and its title. What is no Request has none: a message is known by its words and its time. */
const Name = ({ h }: { h: RequestHead }) => <><span className="org-request-name">Request {h.n}</span>{h.title && <> <span className="org-request-asks" data-testid="org-request-asks">{h.title}</span></>}</>;

/** Beside the time of words of his that he took back: they stand in the record, and ask for nothing. */
const BACK_WORD = 'Taken back';
/** What a Request with no title is called where its words are not in sight: the first of them. */
const nameOf = (h: RequestHead, t: OrgThread, b: Box): string => { const m = t.messages.find((x) => x.id === h.id) ?? b.messages[0]; return h.title ?? opening(m ? hisWords(m, t) : b.text ?? ''); };

/** THE drawing of his messages, wherever a card draws them as Requests: each in its bubble at the right, its time in it, and no word on whether it is answered (what is still to come, its Request says: WIP); over a decision the Request it is of is named (`shown`: the one the card's head names already). */
export function RequestAsked({ bubbles, heads, shown, t, now, onShow, pictures, rest, alone, short, past }: { /** He opened the line it is in (the lighter card). */ past?: (m: OrgThreadMessage) => boolean; /** An answer he has not read stands under it: it is one line till he opens it (the lighter card). */ short?: (m: OrgThreadMessage) => boolean; /** No answer of its own stands under one. */ alone?: (m: OrgThreadMessage) => boolean; /** What opens the rest of words he just sent, beside their time (sent-whole.tsx). */ rest?: ReactNode; bubbles: readonly OrgThreadMessage[]; heads: Heads; shown?: string; t: OrgThread; now: number; onShow: Show | null; /** The pictures of words he just sent, as they were in the field. */ pictures?: SentInPlace['images'] }) {
  let at = shown;
  const light = useLightCard();
  return <>{bubbles.map((m) => {
    const h = heads.get(m.id);
    const starts = !!h && h.id !== at;
    if (h) at = h.id;
    return (
      <div key={m.id} className="org-request-top">
        {starts && h.n > 0 && <h4 className="org-request-head"><Name h={h} /></h4>}
        <div className="org-request-said" data-message={m.id}>
          {light ? <LightSaid m={m} t={t} now={now} onShow={alone?.(m) ? onShow : null} short={!!short?.(m)} past={!!past?.(m)} rest={m.delivery?.withdrawn ? <>{rest} {'\u00b7'} {BACK_WORD}</> : rest}>{pictures && <Pictures images={pictures} />}</LightSaid>
            : <SaidBubble m={m} t={t} now={now} onShow={onShow} rest={rest}>{pictures && <Pictures images={pictures} />}</SaidBubble>}
        </div>
      </div>
    );
  })}</>;
}

interface RequestCardProps {
  /** The Request's id among the card's boxes. */
  id: string;
  /** What he sent from the card's own field, for its pictures (foot-sent.ts). */
  fromFoot: readonly SentInPlace[];
  run: ReadonlyArray<{ b: Box; earlier: boolean }>;
  heads: Heads; /** Its name; `n` 0: messages in no Request, drawn with no name and no frame. */ h: RequestHead; t: OrgThread; now: number; state: OrgThreadsState; leave: CardLeave; tasks: readonly Task[];
  /** Its own status word, beside its name; none while one of its messages says it. */
  status: ReactNode;
  /** That word says it needs him: said only over what he can read or decide in it (`needs`). */
  asksHim: boolean;
  /** Its name is the line it folds to. */
  fold: Turn | null;
  comes: boolean;
  /** He opened it from its line: it stands where the line stood (thread-requests.css). */
  opened?: boolean;
  /** He is done with it, and it stands whole: his Clear all folds it. */
  doneHere?: boolean;
  /** It asks him nothing and waits for nothing: grey. */
  grey: boolean;
  /** The Acknowledge of the box these words were cut from, which reads them too. */
  readWith: { id: string; at: string } | null;
  words: (b: Box) => ReactNode;
  onShow: Show;
  reply: BoxReplyTo | null;
  /** What its menu puts aside or brings back: every Response its Acknowledge reads; none: no such row. */
  snooze: BoxSnooze | null;
  /** The decisions asked in it, drawn in it by their time (light-request.ts). */
  inside?: readonly Inside[] | undefined;
  /** In a line he opened it stands whole: messages in no Request, and on the lighter card each Request of the line at its top. No second line of the same words in it. */
  laid?: boolean; /** The last of its card. */ atEnd?: boolean;
  /** Something went in its line (request-stands.ts): the card is drawn again, without the pictures that are over. A constant of the card. */
  onFreed: (pictures: readonly object[]) => void;
}

/** A decision's last row that is its Request's field (stay-said.tsx); his field in a decision, that row or its own Reply. */
const OWN_ROW = '.light-own-reply', UNDER_DECISION = `.org-request-decision :is(.org-thread-box-reply, ${OWN_ROW})`, NO_TYPED = () => {};
/** Folds or opens a Request by its name, `title`. */
type Turn = (open: boolean, title: HTMLElement) => void;
/** A Request's name as the line that folds it and opens it again, its status at the end. What is no Request is called by `words`. */
const FoldName = ({ open, opened, turn, h, words, says }: { open: boolean; /** He opened it from its line: its key says how it closes. One he handled as it stood whole takes no new word over his words. */ opened?: boolean | undefined; turn: Turn; h: RequestHead; words: string; says: ReactNode }) => (
  <DisclosureButton expanded={open} block className="org-request-line-key" data-testid={open ? 'org-thread-box-less' : 'org-thread-box-line'} {...STAY_LIVE} onClick={(e) => turn(!open, e.currentTarget.parentElement!)} trailing={(says || open) && <><span className="org-request-state">{says}</span>{opened && COLLAPSE}</>}>{h.n ? <Name h={h} /> : words}{h.n > 0 && !h.title && !open && ` ${words}`}</DisclosureButton>
);

interface RequestRowProps extends Omit<RequestCardProps, 'fold' | 'opened' | 'doneHere' | 'comes'> {
  /** Nothing in it is for him, as the card was drawn: its name alone, and a press opens it where it stands. */
  rests: boolean;
  /** Nothing in it is for him now, his press of this visit counted: it stays as it is, and its name folds it whenever he wants. */
  done: boolean;
  /** The result he waits for is still to come: its line says so. */
  comes: boolean;
}

/** One Request: whole, or its name and its status on one line. */
export function RequestRow({ rests, done, comes, ...card }: RequestRowProps) {
  const { id, run, h, t, status, heads, now } = card, held = useHeld(), key = requestLine(t.id, id);
  const [open, setOpen] = useLine(key, done, rests);
  // A sentence from the card's foot that is a message of it stands in it for its minute, as one sent from its own Reply does, or till he folds it.
  // Words he has not sent, in any field of it: folded, it would hide them. Asked again as some come or go, for what they are on stands by them too.
  const boxes = run.map(({ b }) => b), unsent = () => [...new Set([...unsentIn(t, boxes), ...(card.inside ?? []).flatMap((d) => (d.of ? unsentFor(d.of) : []))])].join('\n');
  const wrote = !!useSyncExternalStore(onDraftKeys, unsent) || (held.turns.get(key) !== false && sentStands(held, run, card.fromFoot));
  const titleRef = useRef<HTMLDivElement>(null), whole = !done || open || wrote || !!card.laid;
  // On the lighter card the name becomes a key that folds it only when it is opened from its line: one he handles while it stands whole changes nothing over his words.
  const light = useLightCard(), stood = useRef(!done);
  if (!whole) stood.current = false;
  if (whole && done) held.open = true;
  // Opened from its line he reads all of it: what comes in it then folds nothing of that. His fold of it ends that.
  const opened = done && rests && open, inner = innerLine(t.id, id);
  if (opened) held.turns.set(inner, true);
  useTitledItem(titleRef, !light && !whole && !!h.title);
  // Its name is pinned over the words he read down to: folded, it stays where he pressed it (2026-12-27: the list showed another card, his place gone).
  const pressedAt = useRef<Place | null>(null);
  const turn: Turn = (to, title) => { pressedAt.current = placeInList(title); if (!to) held.turns.delete(inner); setOpen(to); };
  useLayoutEffect(() => {
    const at = pressedAt.current;
    pressedAt.current = null;
    if (at && titleRef.current) keepAt(titleRef.current, at);
  });
  // Messages in no Request have no name to fold by, but the line he opened them from.
  if (whole) return <RequestCard {...card} fold={done && !(light && (stood.current || !open)) && (h.n > 0 || rests) && !card.laid ? turn : null} opened={opened} comes={comes} doneHere={done && !wrote} />;
  const last = run[run.length - 1]!.b;
  // With no title it is called by its first words, or by those that wait: the first ones may be answered long since.
  const asked = run.flatMap(({ b }) => saidWith(b)).filter(comesOn(t, card.tasks));
  // What he waits for is still to come, or until when he put it off: never "Acknowledged" over it.
  const parts = run.map(({ b }) => piecesOf(t, b)), aside = parts.some((ps) => ps.some((x) => x.each.status === 'wait')) || !!card.inside?.some((d) => d.aside);
  const says = !comes ? status : aside ? <>{STATUS5_WORDS.wip}{' \u00b7 '}{status}</> : STATUS5_WORDS.wip;
  const waiting = asked[0], first = waiting ? opening(hisWords(waiting, t)) : nameOf(h, t, run[0]!.b);
  // One he is through with says that and no more, whatever he did in it; in no Request, it is the line every handled message is in.
  const all = parts.flat().filter((x) => !!x.p.text?.trim()), handled = !comes && !aside && all.length > 0 && all.every(isThrough), word = lineWord(all.map((x) => x.each)), end = !handled ? says : lostIn(all.map((x) => didOf(x.each))) || (h.n ? word : null);
  return (
    <li className={`org-thread-box is-request is-line${h.n ? '' : ' is-plain'}`} data-testid="org-thread-entry" data-kind={last.kind} data-request={h.id} data-n={h.n || undefined} data-entry={last.key} data-ack-id={last.ackId} data-merged-from={fromThreads(run.map((x) => x.b))} data-folded="">
      <div ref={titleRef} className="org-request-title" data-titled={h.title ? '' : undefined}>
        <FoldName open={false} turn={turn} h={h} words={handled && !h.n ? word : first} says={!light ? end : (end || handled) && <>{end}<span className="light-line-time">{end ? ' \u00b7 ' : ''}<LightTime at={last.at} now={now} /></span></>} />
      </div>
    </li>
  );
}

export function RequestCard({ id, fromFoot, run, heads, h, t, now, state, leave, tasks, status, asksHim, grey: isGrey, readWith, words, onShow, reply: to, snooze, fold, opened, doneHere, laid, comes, inside, atEnd, onFreed }: RequestCardProps) {
  const beside = useChatBeside();
  const titleRef = useRef<HTMLDivElement>(null);
  const light = useLightCard(), held = useHeld();
  usePinnedTitle(titleRef, !light);
  // A message in it unread again takes the Collapse key from beside its name, which wraps anew: it keeps the height it had, or all under it comes up (2026-12-29: 20 px at 390).
  const keyed = useRef(false), tall = useRef<number | undefined>(undefined), isKey = !!fold && !!opened;
  if (isKey) tall.current = undefined; else if (keyed.current) tall.current = (light ? titleRef.current?.getBoundingClientRect().height : titleRef.current?.offsetHeight) || undefined; // the lighter title is no whole number of pixels: rounded, all under it moved by one
  keyed.current = isKey;
  useTitledItem(titleRef, !light && !!h.title);
  const last = run[run.length - 1]!.b;
  // What its one Acknowledge reads: every Response he has not read, as each is drawn.
  const reads = run.flatMap(({ b, earlier }) => (!earlier && b.ack ? [b] : []));
  // One still being written is no Response to read yet: the newest finished one is what the press reads.
  const lead = [...reads].reverse().find((b) => !b.live) ?? reads[reads.length - 1];
  // In the Time view the server's row takes the name away once it is read: his press is found by the one it had, or its Undo went with it.
  const named = useRef(lead?.ack), alone = useContext(BoxAloneContext);
  if (lead?.ack) named.current = lead.ack;
  const mark = lead?.ack ?? (alone ? named.current : undefined);
  const stay = useBoxStay(t.id, mark?.id, mark?.at);
  // Read in this visit: its own words grey while the card still holds something for him (a time he asked that has no Response yet).
  // Asked as one word, so a press on another card draws nothing here (tests/web/threads-pane-press-draws.test.ts).
  const greys = useAckStaysOf((all) => reads.filter((b) => boxGreyed(all, t.id, b.ack!.id, b.ack!.at)).map((b) => b.key).join('\n')).split('\n');
  const greyed = (b: Box) => greys.includes(b.key);
  // Each Response by itself: those he has not read, less what a press of this visit greyed.
  const answers = useAnsweredHere(), withKeys = useKeptKeys(), parts = run.map(({ b }) => withKeys(piecesOf(t, b)).map(answers.held));
  const readThere = useAckStaysOf((all) => !!readWith && boxGreyed(all, t.id, readWith.id, readWith.at));
  // Words of his on their way take no Reply yet: the last message there is.
  // His words from its foot are about what he asked or the first post, where it has either: a message kept beside those has a key of its own.
  // Never about words that are only drawn here, where the Request has any of its own (request-runs.ts onlyDrawnIn).
  const gives = (id: string) => [...answersIn(t).values()].some((all) => all.some((m) => m.id === id));
  const lasts = [...run].reverse().filter(({ b }) => filed(b)), asked = lasts.filter(({ b }) => b.messages.length > 0 || b.kind === 'opener'), at = (asked.find(({ b }) => !onlyDrawnIn(t, b, gives)) ?? asked[0] ?? lasts[0])?.b;
  // The decisions that wait in it, each with a field of its own, in a box or in the words that ask it (`asksStill`).
  const asksStill = (x: (typeof parts)[number][number]): boolean => x.each.status === 'decide' && !x.gave;
  const asking = !!inside?.some((d) => d.waits) || parts.flat().some(asksStill), fields = new Set([...(inside ?? []).filter((d) => d.waits).map((d) => d.key), ...parts.flat().filter((x) => !!askedIn(t, x.b, x.p)).map((x) => x.key)]);
  // On the lighter card each answer had a Reply of its own once, so words he began there have a field of their own at its end (thread-light-left.tsx).
  // At a question he answered it stays one field while he is in it: what he sent there is a message of the Request by now, and the key of the newest one
  // shut the field under his caret. Words he began there and did not send are in it after a reload too.
  const draftNow = light ? boxReplyDraftKey(t.id, (at ?? last).key) : undefined, draftKept = useRef<string | undefined>(undefined), atAskNow = useRef(false);
  if (!light || draftKept.current === undefined) draftKept.current = draftNow && !draftHolds(draftNow) ? repliesIn(t, run.map(({ b }) => b)).find((k) => begunWith(k)?.over?.some(namesAsk)) ?? draftNow : draftNow;
  else if (!atAskNow.current) draftKept.current = draftNow;
  const ownDraft = draftKept.current;
  // What stands right over its own field, as drawn last: what the words he begins there are written on.
  const overNow = useRef<readonly string[]>([]), writesOn = useLeanCallback(() => overNow.current, []);
  // The question it stands at, as drawn last: what he writes there is on that one, and ends no other that waits.
  const askNow = useRef<string | undefined>(undefined), onAsk = useLeanCallback(() => askNow.current, []);
  const boxes = run.map(({ b }) => b), reply = useBoxReply(t, at ?? last, at ? to : null, boxes, id, ownDraft, writesOn, onAsk);
  // What he sent from here is a message of his here: where the message it is filed as stands once the card draws that one, last till then.
  const sentAs = (m: OrgThreadMessage) => reply.sent.find((s) => filedAs(s, m)) ?? fromFoot.find((s) => s.from === 'foot' && !!s.images && filedAs(s, m));
  const sentHere = (m: OrgThreadMessage) => sentAs(m) ?? fromFoot.find((s) => filedAs(s, m));
  const saidThere = (m: OrgThreadMessage) => !sentAs(m) && saidInPlace(to?.standing, m);
  const waitsAlone = standsAlone(t);
  const said = { heads, t, now, alone: waitsAlone };
  // His answer to a decision here, less the option marked under the question: a message of his at its own time, whatever box it was filed in.
  const place = (m: OrgThreadMessage) => run.some(({ b }) => b.messages.some((x) => x.id === m.id));
  const given = (x: Piece): OrgThreadMessage | null => { const his = answerOf(x), m = his.answered?.[0]; return m && isAtQuestion(heads, m, h.id) && !saidThere(m) && !(sentAs(m) && place(m)) ? answerGiven(m, his.chose?.pick, t) : null; };
  const all = parts.flat(), answered = new Map(all.flatMap((x) => { const m = given(x); return m ? [[m.id, { m, x }] as const] : []; }));
  // One that says the option he pressed and no more: on the lighter card that option, marked under its question here, is it. As a message of its own it was a line of what is handled, new under the press.
  // By the question it names: the card is drawn from the thread as he answered it, whose record has no answer yet.
  const marks = new Set(!light ? [] : run.flatMap(({ b }) => b.messages).flatMap((m) => { const re = (m as { replyTo?: { id?: string } }).replyTo?.id, x = re ? all.find((y) => y.gave && pieceNames(y).includes(askName(re))) : undefined; return x?.gave!.t.options?.some((o) => !answerGiven(m, o.label, t)) ? [m.id] : []; }));
  const notYet = reply.sent.filter((s) => !run.some(({ b }) => b.messages.some((m) => filedAs(s, m))) && ![...answered.values()].some(({ m }) => filedAs(s, m)));
  // One in a decision's own field stands there and takes no room of its own.
  const answersOf = answeredIn(t), storedUnder = keptUnder(t), backHere = takenBackHere(held, t);
  // Its question says it only where that question is drawn here: of another Request, or gone from it, his words are his own message all the same.
  const inQuestion = (b: Box, m: OrgThreadMessage) => !!b.inDecision?.includes(m.id) && (isAtQuestion(heads, m, h.id) && all.some((x) => answerOf(x).answered?.[0]?.id === m.id) || !!inside?.some((d) => answersOf(d.names ?? []).includes(m.id)));
  const mine = (b: Box): OrgThreadMessage[] => [...b.messages.filter((m) => !marks.has(m.id) && !(light && backHere(m))).filter((m) => !!sentAs(m) || answered.has(m.id) || (!saidThere(m) && !inQuestion(b, m))).map((m) => answered.get(m.id)?.m ?? m),
    ...[...answered.values()].flatMap(({ m, x }) => (x.b === b && !place(m) ? [m] : []))];
  // Something he asked here has no answer yet, whatever was said after it, or a task works on it, or one is still being written.
  const waits = comesOn(t, tasks), owed = [...run.flatMap(({ b }) => saidWith(b)), ...notYet.map((x) => asSaid(x))].filter(waits);
  const open = (last !== lead && !!last.live) || owed.length > 0 || (!t.closed && boxes.some(boxComes(t, tasks)));
  const live = !!lead?.live || (stay.on && reads.some((b) => b.live));
  const pressed = useAckStaysOf((m) => all.filter((x) => { const a = x.each.acks[0] ?? x.each.own; return !!a && boxGreyed(m, t.id, a.id, a.at); }).map((x) => x.key).join('\n')).split('\n');
  const unread = leftOf(all, NOT_READ);
  // Each by its own mark: his press on the newest greys its box, and an older answer in that box is still his to read.
  const left = leftOf(all, (x) => pressed.includes(x.key));
  // What a press on several reads: none he has not opened or not had on his screen (had-on-screen.ts).
  const leaves = useLeftOut(left.length > 1 ? left.map((x) => messageOf(x.each)) : []), takes = leaves.size ? left.filter((x) => !isIn(leaves)(x)) : left, some = takes.length < left.length;
  // The card greyed whole by his press here has its label here with nothing of the box greyed: read too, so no key beside it.
  const cardRead = !!stay.whole, done = stay.on || cardRead;
  const readAs = (x: Piece) => cardRead || (greyed(x.b) && !x.each.acks.length);
  // Each answer's own Reply on the lighter card, and whether the field of the question it asks has words of his (unsent-in.ts).
  const draftOf = (x: Piece) => answerDraftKey(t.id, x.p, x.each.reply), ownReplies = new Set(light ? all.map(draftOf) : []), asksWith = (x: Piece) => { const q = askedIn(t, x.b, x.p); return !!q && unsentFor(q).length > 0; };
  useState(() => { if (light) for (const x of all) takeAnswerDraft(t.id, x.p, x.each.reply); return null; });
  // THE rule of what stands open (request-stands.ts), over all of it in the order it was said.
  // Asked by a Request with the decision in it alone: his press on the whole card drew every other one anew, with all its words (tests/web/threads-pane-press-draws.test.ts).
  const decides = !!inside?.some((d) => d.key === DECISION_BOX), choseHere = useAckStaysOf((m) => decides && (boxGreyed(m, t.id, DECISION_BOX) || cardGreyed(m, t.id)));
  // What he said from the field at a question he answered stands at that question, before the next one (the lighter card, whose field stands there).
  const sentOn = new Map<string, string>(), atIts = (rows: ReadonlyArray<Seg | Inside>): Array<Seg | Inside> => (light ? atTheirQuestion<Seg | Inside>(rows, { asks: asksOfRow, on: (r) => ('node' in r ? sentOn.get(r.key) : r.key.startsWith(SAID_ON) ? onAskOf(r) : undefined), cut: cutSaidOn }) : [...rows]);
  const placed = atIts(placeInside<Item, Seg>(inTime(run, parts, mine, t), inside, itemAt));
  const things = placed.flatMap((g): Thing[] => ('node' in g ? [{ id: g.key, names: g.names, answered: answersOf(g.names ?? []), under: storedUnder(g.names ?? []), his: false, asks: true, aside: g.aside, holds: !!g.of && unsentFor(g.of).length > 0, wants: g.waits && !g.aside && !(choseHere && g.key === DECISION_BOX), picture: g.picture }]
    : g.items.map((x) => ('m' in x ? { id: x.m.id, names: [...(sentHere(x.m)?.ids ?? [])], his: true, wants: waitsAlone(x.m) && !waitsInLine(held, [x.m.id, ...(sentHere(x.m)?.ids ?? [])]), sent: !!sentHere(x.m) }
      : { id: x.x.key, names: pieceNames(x.x), answered: answersOf(pieceNames(x.x)), his: x.x.own && x.x.b.kind === 'opener' && hisOpener(t.opener), asks: x.x.each.asks !== undefined, aside: x.x.each.status === 'wait', wants: asksOf(x.x, (a) => cardRead || pressed.includes(x.x.key) || greys.includes(x.x.b.key) && a.id === x.x.b.ack?.id), under: storedUnder(storedNames(x.x)), holds: (light && draftHolds(draftOf(x.x))) || asksWith(x.x), acks: x.x.each.acks }))));
  // In the Request's own field, which is on what stood right over it as he began them.
  const inField = repliesIn(t, boxes).filter((k) => !ownReplies.has(k)), on = inField.length ? overField(held, things, new Set(inField.flatMap((k) => begunWith(k)?.over ?? [])), held.turns.get(innerLine(t.id, id))) : null;
  for (const x of things) if (on?.has(x.id)) x.holds = true;
  const asks = things.some((x) => x.wants), stands = standing(held, things), root = useRef<HTMLLIElement>(null);
  useStandsEnd(t.id, held, things, root, onFreed);
  // Opened from its own line he reads all of it, and so is an item of By conversation, and messages in no Request in a line he opened (`laid`).
  // One he opened so stays whole as a message in it asks him again: the line would come over what he pressed, and take it down (49 px). Till he folds it, or the card is drawn anew.
  const inner = innerLine(t.id, id), openedIn = useRef<object | null>(null);
  if (opened) openedIn.current = held;
  else if (held.turns.get(inner) === false) openedIn.current = null;
  const staysWhole = !opened && openedIn.current === held, lines = !opened && !laid && !held.opened, puts = lines && !staysWhole;
  const { open: ackOpen, setOpen: setAckOpen, first } = useAckLine(inner, things, stands, puts, lines || !!opened);
  const shows = (id: string): boolean => !puts || ackOpen || stands.has(id);
  // A decision in it still waits: what he read beside it greys by itself, never the Request.
  const grey = (isGrey && !asks && !notYet.some((x) => waits(asSaid(x)))) || (readThere && !open && !asking);
  // What his words not sent are written on stays at a Hide all too: nothing there for that key to fold, or to count.
  const doneIn = lines && things.some((x) => !x.his && !x.wants && !x.aside && !x.holds && (staysWhole || stands.has(x.id)));
  useStandsDone(!!doneHere || doneIn);
  // The Request's one status, beside its name: what asks him to read it says so there, whatever the thread's own head says.
  // A message whose status nobody served is asked for by its box alone (an older server).
  const served = servedIn(all);
  const key = lead && !live && (done || !served || unread.length > 0 || all.some((x) => x.each.status === 'wait')) ? lead : null;
  // The decision he answered a moment ago is drawn as he left it, and asks nothing of him now, before his answer is filed and after (`waits` ends there).
  // Nor does anything on a card greyed whole: drawn as it stood at his press, an answer his pick read with it still counts as left.
  const aside = useContext(CardAside), needs = !aside && !cardRead && (left.length > 0 || !!inside?.some((d) => d.waits && !d.aside && !(choseHere && d.key === DECISION_BOX)) || all.some(asksStill) || (!!key && !served && !done));
  // "Needs you" is said of what stands in this box with its key and of nothing else: not of the thread, of a box beside it, or of a status served before his press
  // (2026-12-29: two boxes said so with every message in them read and no key).
  // A question of his has no answer: its result is still to come, said once, here, whatever else the Request says. One he put aside says until when in its own row.
  const wip = open ? STATUS5_WORDS.wip : null, says = wip && !needs ? wip : (choseHere || asksHim) && !needs ? null : status;
  // `lead`, the newest of them, is what the press is named by; one he greyed before is read already. Every Response drawn unread is
  // named too: a box's own mark knows one of its answers, and five drawn were two read (2026-12-24, QA).
  const acks = namesOf(all, takes, some ? [] : reads.filter((b) => b === lead || (!b.live && !greyed(b))));
  // Only one left: the Request's key is that message's, and stands in its row, before his press and after it.
  const lone = useRef<string | null>(null);
  if (left.length) lone.current = key && left.length === 1 ? left[0]!.key : null;
  const { b: his } = run[run.length - 1]!;
  // What his press left: here when it read several of them, in the row of the one it read otherwise; an earlier press's words are in their rows.
  const one = lead ? all.find((x) => x.each.own?.id === lead.ack!.id)?.each.acks.length || 1 : 1;
  // One press may have read messages of several Requests (the card's key beside a decision): its Undo stands once, at the last message it read.
  const sent = useRef<Each['acks']>([]);
  if (left.length) sent.current = acks;
  const ends = !stay.end || sent.current.some((a) => a.id === stay.end) || all.some((x) => x.each.own?.id === stay.end);
  const label = !left.length && ends && stay.last > (cardRead || !served || (lone.current && !left.length) ? 0 : one) ? stay.label : null;
  // Its one message is what its menu is of; with more, each has its own (EachResponse).
  const sole = all.length === 1 && !label ? all[0]!.each : null;
  const onUnread = sole?.unread ? () => markUnread(leave, sole.unread!, sole.own!.id) : null;
  const inRow = (x: { key: string }) => x.key === lone.current && !(left.length && done);
  // Fewer than two to read together: each has its own key in its row, and this one is not there, nor any
  // room for it: the field beside it keeps its width as one comes under his reading.
  const together = `Acknowledge all ${some ? takes.length : left.length}`, waitsForSight = some && !readsSeveral(takes.length);
  const ackRow = (button: boolean) => (key || (cardRead && mark)) && (label || (!done && !waitsForSight)) ? <>
    <CardWriteFailure failure={leave.failure} box={mark!.id} />
    {label}
    {button && !done && !waitsForSight && aside !== 'gone' && <button type="button" className={MESSAGE_KEYS.ack} data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch(acks), some ? acks.at(-1)!.id : mark!.id)}>{left.length > 1 ? together : 'Acknowledge'}</button>}
  </> : null, ackKey = ackRow(true);
  // The key beside its field in the last row. None comes in there while words of his stand in the field: it takes the field's width, and what he writes
  // wrapped anew under his caret and took all below it down a line (2026-12-31, 390 px: 20 px). Each answer has its own key all the while.
  // That button alone: what his own press left there, its Undo or the line that it did not go, is said at once, with words in the field too.
  const footKey = all.some(inRow) ? null : ackKey, stoodBeside = useRef<boolean | null>(null);
  if (!reply.writes || stoodBeside.current === null) stoodBeside.current = !!footKey;
  const besideField = stoodBeside.current || !footKey ? footKey : label || failureHere(leave.failure, mark!.id) ? ackRow(false) : null;
  // What stands right under an answer or a decision in sight has a line over it.
  const seen = things.filter((x) => shows(x.id)), follows = new Set(seen.flatMap((x, i) => (!x.his && i > 0 && !seen[i - 1]!.his ? [x.id] : [])));
  // Its own field stands in the last row, but where a decision's stands right over it: what is in the line of what is handled is drawn as that line.
  const meets = !notYet.length && fieldRightOver(fields, things.filter((x) => x.id === first || shows(x.id)).map((x) => x.id));
  // The lighter card has it under every Request. Where a decision waits, or he put it aside, its last row is that field, and one he answered a moment ago keeps its row: no second one under it, and his press makes the card no taller.
  // Once he picked or acknowledged, that last row is this very field, till he has written under the decision: then it stands under his words.
  const asked1 = light ? seen.filter((x) => x.asks && stands.has(x.id)) : [], took = [...asked1].reverse().find((x) => !x.wants && !x.aside);
  // Words he has in this field as he answers stay where they stand, at the foot or at the question he wrote them on: in this decision's row they moved under his eyes, and hid what he had begun there.
  const waited = useRef<readonly string[]>([]), stoodAt = useRef<string | null | undefined>(undefined), keeps = useRef<{ took: string; at: string | null } | null>(null), holds = !!ownDraft && draftHolds(ownDraft);
  if (keeps.current?.took !== took?.id) keeps.current = took && holds && waited.current.includes(took.id) ? { took: took.id, at: stoodAt.current ?? null } : null;
  waited.current = asked1.flatMap((x) => (x.wants || x.aside ? [x.id] : []));
  const kept = keeps.current, its = kept ? asked1.find((x) => x.id === kept.at && !x.wants && !x.aside) : took;
  // While another question waits this field stays at the one he answered, for what he writes next too: at the foot nothing told which of them his words were on.
  // One he is in at the foot as a question comes stays there.
  const besides = useRef<string | null>(null), inUse = holds || (!!reply.open && !reply.unseen), waitsToo = asked1.some((x) => x.wants);
  if (besides.current !== its?.id) besides.current = null;
  if (its && waitsToo && (!inUse || stoodAt.current === undefined || stoodAt.current === its.id)) besides.current = its.id;
  const stays = its !== undefined && besides.current === its.id;
  // A question drawn anew once he answered it has no last row of its own to hold the field: it stands under that question then.
  const itsPiece = all.find((x) => x.key === its?.id), hasRow = !itsPiece || !!itsPiece.gave || fields.has(itsPiece.key);
  const [typedIt, setTypedIt] = useState(false), inRowOf = its && ownDraft && hasRow && !typedIt && (stays || (!notYet.length && !seen.slice(seen.indexOf(its) + 1).some((x) => x.his))) ? its.id : null;
  const inSight = !light || (!inRowOf && ((!!reply.open && !reply.unseen) || holds || !asked1.length || (!!took && !typedIt && !waitsToo)));
  // After words of his in the decision's own row it stands in the line under them till he writes on (light-ready-seat.ts): a row of its own coming in there moved all he reads below.
  const owns = inSight || (!inRowOf && !!reply.unseen), readyRow = useRef<HTMLDivElement>(null), under = stays && !inRowOf ? its.id : null, atAsk = things.find((x) => x.id === (inRowOf ?? under));
  stoodAt.current = atAsk?.id ?? null; atAskNow.current = !!atAsk && inUse;
  askNow.current = atAsk && askIdOf(t, atAsk.names ?? []);
  overNow.current = writtenOver(atAsk ? [atAsk] : things, shows);
  useReadySeat(readyRow, light && owns && !inSight, under);
  const foldOf = (names: readonly (string | undefined)[], id?: string) => { const all1 = [...names, id].filter((n): n is string => !!n); return light && standsUntil(held, all1) !== null ? () => foldStood(t.id, all1) : null; };
  const ownRow = (id: string): OwnRow | null => (light && ownDraft ? { key: id === inRowOf ? reply.key : null, draft: ownDraft, onTyped: id === (its ?? took)?.id ? setTypedIt : NO_TYPED, fold: foldOf(things.find((x) => x.id === id)?.names ?? [], id), past: !stands.has(id) } : null);
  // His words take it from that row to the foot: the focus goes with it.
  const rowWas = useRef(inRowOf), follows1 = !!rowWas.current && !inRowOf && !!root.current?.querySelector(OWN_ROW)?.contains(document.activeElement);
  // A low card above a chat draws no row but the question's: there this field takes what he types with no room of its own, till the card draws it (top-thread-light.css).
  const wentOn = useRef(false);
  wentOn.current = !inRowOf && (wentOn.current || follows1);
  useLayoutEffect(() => { rowWas.current = inRowOf; if (follows1) fieldIn(root.current?.querySelector('.org-request-foot.is-own'))?.focus({ preventScroll: true }); });
  // He writes on under the decision he answered, and its row goes, or is made anew, as the agent answers him or the thread has his answer (thread-card-boxes.tsx DecisionRow): his caret, and what he had begun, are in the Request's field.
  const typing = light && document.activeElement, within = typing && typing.closest(UNDER_DECISION) && root.current?.contains(typing) ? typing : null, wrote1 = useRef<string | null>(null);
  wrote1.current = within ? (within as HTMLTextAreaElement).value : null;
  useLayoutEffect(() => {
    const words = wrote1.current;
    if (words === null || within?.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
    const his = words ? [...root.current?.querySelectorAll('textarea') ?? []].find((f) => f.value === words) : undefined;
    if (his) his.focus({ preventScroll: true }); else reply.goesOn?.();
  });
  useReplyAtEnd(!light && atEnd && at && reply.key && !meets ? at.key : null);
  // The words an answer he has not read is for are one line over it; with everything of his open, and with none to read, they are whole.
  const wanting = new Map(things.map((x) => [x.id, !x.his && x.wants])), overUnread = (m: OrgThreadMessage): boolean => { const i = seen.findIndex((x) => x.id === m.id); if (!light || ackOpen || i < 0) return false; for (const x of seen.slice(i + 1)) { if (x.his) return false; if (wanting.get(x.id)) return true; } return false; };
  const over = new Map(seen.flatMap((x, i) => (i > 0 ? [[x.id, seen[i - 1]!.id] as const] : [])));
  const lightAnswer: LightAnswerOf | undefined = light ? (x, children) => (
    <LightAnswer key={x.key} t={t} each={x.each} leave={leave} now={now} b={x.b} p={x.p} read={readAs(x)} lone={inRow(x) && mark ? { acks, id: mark.id, stay } : null} asks={!!askedIn(t, x.b, x.p)} gave={!!x.gave} until={x.gave ? standsUntil(held, pieceNames(x)) : null} fold={foldOf(pieceNames(x), x.key)} past={!stands.has(x.key)} live={x.own && !!x.b.live} follows={follows.has(x.key)}
      onShow={beside && x.b.messages.length > 0 ? () => onShow(hisOver(x.b, x.p.at)!, x.b) : null} snooze={all.length === 1 ? snooze : null}>{children}</LightAnswer>
  ) : undefined;
  // Never named here: words an agent files in another Request while they are on screen stay, and its name put over them moved all he read under it.
  const saidHere = (g: Seg, m: OrgThreadMessage): ReactNode => {
    const his = answered.get(m.id), show = beside ? (y: OrgThreadMessage) => onShow(y, g.b) : null;
    if (sentAs(m)) return <SentHere key={m.id} s={sentAs(m)!} m={m} {...said} />;
    return his && over.get(m.id) === his.x.key ? <AnswerGiven key={m.id} his={m} t={t} now={now} heads={heads} onShow={show} />
      : <RequestAsked key={m.id} bubbles={[m]} heads={heads} shown={heads.get(m.id)?.id ?? h.id} alone={waitsAlone} short={overUnread} past={(y) => !stands.has(y.id)} t={t} now={now} onShow={show} />;
  };
  // Who he waits for is named once in a Request, however many answers handed something on.
  const handedOn = new Set<string>();
  const answerHere = (g: Seg, x: Piece): ReactNode => { const to2 = x.own ? x.b.handedTo?.filter((n) => !handedOn.has(n)) : undefined; to2?.forEach((n) => handedOn.add(n)); return <Responses key={x.key} b={g.b} x={x} light={lightAnswer} handedTo={to2?.length || (x.own && x.b.handedTo && !x.b.handedTo.length) ? to2 : undefined} t={t} now={now} tasks={tasks} words={words} title={h.title} leave={leave} read={readAs} menus={all.length > 1} only={(y) => (inRow(y) ? ackKey : null)} apart={left.length > 0} to={to} onGave={answers.onGave} />; };
  const ackLine = first !== undefined && <AckLine key="line" open={ackOpen} onTurn={setAckOpen} holds={things.filter((x) => !stands.has(x.id))} of={all.filter((x) => !stands.has(x.key))} />;
  // What he sent from here, a message of his like the others, over the row with its field. Last till it is filed, then by its time as
  // after a reload: what the agent says next stands under it. What was being written as he sent it stays over it, written out too.
  const sentBefore = useRef<{ seen: Set<string>; over: Set<string> }>({ seen: new Set(), over: new Set() }).current;
  for (const s of notYet) if (!sentBefore.seen.has(s.at)) { sentBefore.seen.add(s.at); for (const { b } of run) if (b.live) sentBefore.over.add(b.key); }
  for (const s of notYet) if (s.reply) sentOn.set(`sent ${s.at}`, askName(s.reply));
  const inOrder = atIts(placeInside<Item, Seg>(placed, notYet.map((s): Inside => ({ key: `sent ${s.at}`, at: s.filedAt ?? '\uffff', waits: false, node: <div className="org-request-asked org-request-sent"><SentHere s={s} {...said} /></div> })), (x) => ('x' in x && sentBefore.over.has(x.x.b.key) ? '' : itemAt(x))));
  // The part drawn last: a question goes on from the words of its box, and they from it, as one part.
  let lastPart: Seg | null = null;
  const parted = inOrder.map((g): ReactNode => {
    const prev = lastPart;
    lastPart = null;
    if ('node' in g && g.key.startsWith('sent ')) return <Fragment key={g.key}>{g.node}</Fragment>;
    if ('node' in g) return <Fragment key={g.key}>{!light && first === g.key && <div className="org-request-asked">{ackLine}</div>}{shows(g.key) && <ol className="org-request-decision" data-follows={follows.has(g.key) ? '' : undefined}><OwnRowContext.Provider value={ownRow(g.key)}>{g.node}</OwnRowContext.Provider></ol>}</Fragment>;
    const drawn = g.items.flatMap((x): ReactNode[] => { const at = 'm' in x ? x.m.id : x.x.key; return [...(!light && at === first ? [ackLine] : []), ...(shows(at) ? ['m' in x ? saidHere(g, x.m) : x.x.each.asks !== undefined || x.x.gave ? <OwnRowContext.Provider key={at} value={ownRow(at)}>{answerHere(g, x.x)}</OwnRowContext.Provider> : answerHere(g, x.x)] : [])]; });
    lastPart = drawn.length > 0 ? g : prev;
    const end = drawn.at(-1);
    return drawn.length > 0 && <Asked key={g.key} b={g.b} goesOn={prev?.b === g.b && !!(prev.asks || g.asks)} read={!light && (open || asking) && greyed(g.b)} his={light && isValidElement(end) && end.type === RequestAsked}>{drawn}</Asked>;
  });
  const ownKey = owns && reply.key && (light ? reply.key : <FieldRightOver.Provider value={meets}>{reply.key}</FieldRightOver.Provider>), lastRow = !light || (!served && (!!key || done));
  // Under the question it is for where another waits, else under all that was said.
  const ownRowHere = light && ownKey && (!lastRow || under) ? <div key="own row" ref={readyRow} className="org-request-foot is-own" data-testid="org-request-own-row" data-ready={inSight ? undefined : ''} data-follows={wentOn.current ? '' : undefined}><span className="org-request-foot-end">{ownKey}</span></div> : null;
  const asksAt = ownRowHere && under ? inOrder.findIndex((g) => ('node' in g ? g.key === under : g.items.some((x) => 'x' in x && x.x.key === under))) : -1, nameHere = asksAt < 0 ? undefined : asksOfRow(inOrder[asksAt]!);
  // After what he said there already.
  const underAt = asksAt < 0 ? -1 : inOrder.reduce((last, g, i) => (nameHere?.includes(('node' in g ? sentOn.get(g.key) : onAskOf(g)) ?? '') ? i : last), asksAt);
  // A message in no Request has no name to say it beside: its last row does, in room that is there already. The lighter card has no such room, so it is
  // not said under a question he answered a moment ago: as his answer was taken, the line came in and moved all he read below it.
  const plainWip = wip && !h.n && !fold && !(light && took) && <span className="org-request-state is-under" data-testid="org-request-wip">{wip}</span>;
  return (
    <li className={`org-thread-box is-request is-${last.kind}${h.n ? '' : ' is-plain'}`} data-testid="org-thread-entry" data-kind={last.kind} data-request={h.id} data-n={h.n || undefined} data-entry={(lead ?? last).key} data-at={last.asked ?? last.at ?? undefined} data-ack-id={lead?.ackId} {...(key && !done && waitsForSight ? { [KEY_WAITS]: '' } : {})} ref={root} data-opened={opened ? '' : undefined} {...doneOpen(!!doneHere)} data-done-in={doneIn ? '' : undefined} data-with-choices={inside?.length ? '' : undefined} data-merged-from={fromThreads(run.map((x) => x.b))} {...(grey && !light ? { 'data-grey': '' } : {})} {...(open || (last !== lead && last.kind === 'holding' && last.waits !== false) ? { 'data-waits': '' } : {})} {...(open || asking || left.length || light ? {} : { ...stay.attrs })}>
      <AtPressRoot scope={ENTRY_ROWS}>
        {(h.n > 0 || fold) && <div ref={titleRef} className="org-request-title" data-titled={h.title ? '' : undefined} data-open={fold ? '' : undefined} style={tall.current ? { minHeight: tall.current } : undefined}>
          {/* What he chose stands marked in the decision below: said here too it took the name's line, and changed as he picked again. */}
          {light ? <LightTitle wip={unread.length || inside?.some((d) => d.waits && !d.aside) ? null : wip} name={h.title ?? <Name h={h} />} fold={fold && <FoldName open opened={opened} turn={fold} h={h} words={lineWord(all.map((x) => x.each))} says={wip} />} />
            : fold
            ? <FoldName open opened={opened} turn={fold} h={h} words={lineWord(all.map((x) => x.each))} says={withoutPick(says)} />
            : <><h4 className="org-request-head"><Name h={h} /></h4><span className="org-request-state" data-needs={needs ? '' : undefined} data-testid="org-request-state">{needs ? eachWord('read') : says}</span>{needs && wip && <span className="org-request-state" data-testid="org-request-wip">{wip}</span>}</>}
        </div>}
        {!light && h.about && <div className="org-thread-tldr org-request-about" data-testid="org-request-about">{h.about}</div>}
        {/* On the lighter card each answer is grey or not by its own status, and its Request's name and his words never are: a box's mark is of one of its answers alone. */}
        {/* There its one line of what is handled stands over all of it, never between his question and the answer to it. */}
        {light && ackLine && <div className="org-request-asked">{ackLine}</div>}
        <StandReadyContext.Provider value={reply.standReady}>{underAt < 0 ? parted : [...parted.slice(0, underAt + 1), ownRowHere, ...parted.slice(underAt + 1)]}</StandReadyContext.Provider>
        {light && <LeftReplies t={t} run={boxes} to={to} mine={(ownKey || inRowOf) && ownDraft ? [ownDraft] : []} over={writesOn} />}
        {!lastRow && plainWip}
        {light && last.shared && <span className="org-request-shared">one reply to this and another thread</span>}
        {lastRow && <><BoxLast />
        <div className="org-thread-entry-meta" data-replies={reply.key ? '' : undefined}>
          {/* Always drawn: narrow, it keeps the status's line as his press takes the status away (thread-keys-below.css). */}
          <span className="org-thread-entry-by">{plainWip}{last.shared ? 'one reply to this and another thread' : ''}</span>
          <span className="org-thread-box-end" data-with-ack={besideField ? '' : undefined}>
            {ownRowHere ? null : ownKey}
            {live && <LiveRoom ack>Acknowledge</LiveRoom>}
            {besideField}
            {((beside && his.messages.length > 0) || snooze || onUnread) && <CardBoxMenu live={!!onUnread} label={h.n ? 'More for this request' : 'More for this message'} onShow={beside && his.messages.length > 0 ? () => onShow(his.messages[his.messages.length - 1]!, his) : null} snooze={snooze} onUnread={onUnread} />}
          </span>
        </div></>}
        {underAt < 0 && ownRowHere}
        {reply.field}
      </AtPressRoot>
    </li>
  );
}

/** The words of his an answer said at `at` stands under, which its menu shows in the chat: the last he said before it, else the last there are. Pure. */
export const hisOver = (b: Box, at: string): OrgThreadMessage | undefined => [...b.messages].reverse().find((m) => m.at <= at) ?? b.messages[b.messages.length - 1];

/** What he sent from this Request (sent-in-place.ts), from his press on, with its pictures as they were in the field; `m`: the message it is filed as. */
function SentHere({ s, m, ...at }: { s: SentInPlace; m?: OrgThreadMessage; alone: (m: OrgThreadMessage) => boolean; heads: Heads; t: OrgThread; now: number }) {
  // Filed and in none of its boxes yet, it is still the message the thread holds, with what stands on that.
  const his = asSaid(s, m ?? at.t.messages.find((x) => filedAs(s, x)));
  return <div className="org-request-sent-words" data-testid="org-thread-box-reply-sent">
    <RequestAsked {...at} rest={null} bubbles={[his]} shown={at.heads.get(his.id)?.id} pictures={s.images} onShow={null} />
  </div>;
}

/** The place of words that stand elsewhere: with whom he waits for them, or where they are. */
const Awaited = ({ children }: { children: ReactNode }) => (
  <div className="org-request-response" data-testid="org-request-response">
    <div className="org-request-words">{children}</div>
  </div>
);

/** A part of the conversation that is one box's: his words and its Responses; `his`: it ends with his words. */
function Asked({ b, read, goesOn, his, children }: { b: Box; read: boolean; /** Of the part right over it. */ goesOn: boolean; his: boolean; children: ReactNode }) {
  return <div className={`org-request-asked${read ? ' is-read' : ''}${goesOn ? ' goes-on' : ''}${his ? ' ends-his' : ''}`} data-testid="org-request-asked" data-part={b.ackId}>{children}</div>;
}


type LightAnswerOf = (x: Piece, children: ReactNode) => ReactNode;
type Item = { m: OrgThreadMessage } | { x: Piece };
/** When it was said, as inTime sorts it: words still being written, and whom he waits for, come last. */
const itemAt = (x: Item): string => ('m' in x ? x.m.at : x.x.p.live || !x.x.p.text?.trim() ? '9999' : x.x.p.at);
/** It put a question to him, as it waits, from his press on and once the thread has his answer. */
const isQuestion = (x: Piece): boolean => !!x.p.asks || !!x.gave || x.each.asks !== undefined;
/**
 * `all` by when each was said; of one moment, in the order the thread keeps them: a turn says its progress and then the answer it owes with one time on
 * both (src/core/org/reply-card-earlier.ts), and by their boxes the answer stood first. One the thread keeps no message of leaves its moment as it was. Pure.
 */
function bySaid<T>(all: readonly T[], item: (x: T) => Item, t: OrgThread): T[] {
  const moments = new Map<string, T[]>();
  for (const x of all) { const at = itemAt(item(x)); moments.set(at, [...(moments.get(at) ?? []), x]); }
  let places: Map<string | undefined, number> | undefined;
  const placeOf = (x: T): number | undefined => {
    places ??= new Map([t.opener, ...t.messages].flatMap((m) => { const h = m as { id?: string; replies?: ThreadReply[] } | undefined; return h ? [h.id, ...(h.replies ?? []).map((r) => r.id)] : []; }).map((id, i) => [id, i]));
    const it = item(x), id = 'm' in it ? it.m.id : messageOf(it.x.each);
    return id === undefined ? undefined : places.get(id);
  };
  const asKept = (xs: T[]): T[] => (xs.length > 1 && xs.every((x) => placeOf(x) !== undefined) ? [...xs].sort((a, b) => placeOf(a)! - placeOf(b)!) : xs);
  return [...moments].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, xs]) => asKept(xs));
}
/** A part of one message he said from the field at a question (cutSaidOn). */
const SAID_ON = 'said on ';
/** The question his message names as the one whose field he wrote it in. */
const namedOn = (x: Item): string | undefined => { const m = 'm' in x ? x.m as OrgThreadMessage & { replyTo?: { id?: string } } : undefined; return m?.pressedReply && m.replyTo?.id ? askName(m.replyTo.id) : undefined; };
const onAskOf = (g: Seg): string | undefined => (g.key.startsWith(SAID_ON) && g.items[0] ? namedOn(g.items[0]) : undefined);
/** What the question a row draws is known by. */
const asksOfRow = (r: Seg | Inside): readonly string[] | undefined => ('node' in r ? (r.key.startsWith('sent ') ? undefined : r.names ?? []) : r.asks && 'x' in r.items[0]! ? pieceNames(r.items[0].x) : undefined);
function cutSaidOn(r: Seg | Inside): Array<Seg | Inside> {
  if ('node' in r || r.key.startsWith(SAID_ON) || !r.items.some(namedOn)) return [r];
  const rest = r.items.filter((x) => !namedOn(x));
  // In their order: one that stays by its time goes on standing where it stood.
  return r.items.reduce<Seg[]>((out, x, i) => {
    const last = out.at(-1);
    if (namedOn(x)) out.push({ ...r, key: `${SAID_ON}${(x as { m: OrgThreadMessage }).m.id}`, last: r.last && i === r.items.length - 1, items: [x] });
    else if (last && !last.key.startsWith(SAID_ON)) last.items = [...last.items, x];
    else out.push({ ...r, key: x === rest[0] ? r.key : `${r.key}/${i}`, last: r.last && i === r.items.length - 1, items: [x] });
    return out;
  }, []);
}
interface Seg { key: string; b: Box; earlier: boolean; last: boolean; /** One question, alone. */ asks?: true; items: Item[] }

/**
 * A Request is one conversation, his words and the answers by their time alone, never an answer under the words it is for. Nothing
 * stands out of its time; what is still being written stands last. In runs of one box, whose part each stays. A question is a part of its own, by
 * its own name: a decision that comes over it or leaves cuts the parts anew, and the field he writes in was made anew with its part. Under words nothing answered
 * there is no row, and no word: what is still to come, the Request says once. Pure.
 */
function inTime(run: ReadonlyArray<{ b: Box; earlier: boolean }>, parts: ReadonlyArray<readonly Piece[]>, mine: (b: Box) => readonly OrgThreadMessage[], t: OrgThread): Seg[] {
  const said = (x: Piece): boolean => !!x.p.text?.trim() || !!x.p.live;
  const all = bySaid(run.flatMap(({ b, earlier }, i) => [...mine(b).map((m): Item => ({ m })), ...parts[i]!.filter((x) => said(x) || !!b.handedTo).map((x): Item => ({ x }))].map((item) => ({ b, earlier, item }))), (x) => x.item, t);
  const segs: Seg[] = [];
  for (const { b, earlier, item } of all) {
    let seg = segs[segs.length - 1];
    if ('x' in item && isQuestion(item.x)) segs.push(seg = { key: `asks/${item.x.key}`, b, earlier, last: false, asks: true, items: [] });
    else if (seg?.b !== b || seg.asks) segs.push(seg = { key: `${b.key}/${segs.filter((g) => g.b === b && !g.asks).length}`, b, earlier, last: false, items: [] });
    seg.items.push(item);
  }
  for (const { b } of run) { const g = segs.filter((x) => x.b === b).pop(); if (g) g.last = true; }
  return segs;
}

/** A Response with its status and its Acknowledge (EachResponse), and what hangs on it: whom he waits for there, the answer to what it asks. */
function Responses({ light, menus = true, b, x, handedTo, t, now, tasks, words: draw, title, leave, read, only, apart, to, onGave }: { /** Draws one answer of the lighter card. */ light?: LightAnswerOf | undefined; /** Each message has a menu of its own. */ menus?: boolean; /** What takes his answer to a question that stands here. */ to: BoxReplyTo | null; /** He answered it here, or it did not go after all. */ onGave?: OnGave; b: Box; x: Piece; /** Whom he waits for there, less those named before. */ handedTo?: readonly string[] | undefined; t: OrgThread; now: number; tasks: readonly Task[]; words: (b: Box) => ReactNode; title?: string; leave: CardLeave; read: (x: Piece) => boolean; only: (x: Piece) => ReactNode; apart: boolean }) {
  const { key, p, own, each, gave } = x;
  // An answer opens with his question in one line; under a Request that is named by it, it is said once.
  const words = draw(p.text ? { ...p, text: bodyWithoutTitle(p.text, title) || p.text } : p);
  const handed = own && handedTo && <div className="org-thread-box-handed"><HandedTo ids={handedTo} tasks={tasks} /></div>;
  const asked = to && (p.asks || gave) && <AskedHere t={t} b={b} p={p} to={to} gave={gave} onGave={(q, given) => onGave?.({ t: q, p, key, given })} />;
  if (own && !b.text && !b.live) return handed ? <Awaited>{handed}</Awaited> : null;
  const older = p.askOf && <EarlierVersions versions={earlierAsksOf(t, p.askOf)} now={now} />;
  return <>
    {light ? light(x, <>
      <div className="org-request-words"><LightOpening t={t} box={b.key} each={each} p={p} live={own && !!b.live}>{words}</LightOpening>{older}{handed}</div>
      {asked}
    </>) : (
      <EachResponse t={t} each={each} leave={leave} read={read(x)} menu={menus} only={only(x)} apart={apart}
        when={<><span title={p.at ? fullTime(p.at) : undefined}>{own ? <LiveWhen t={t} live={!!b.live}>{p.at ? clock(p.at, now) : ''}</LiveWhen> : clock(p.at, now)}</span></>}>
        <div className="org-request-words">{words}{older}{handed}</div>
        {asked}
      </EachResponse>
    )}
  </>;
}

/** What was said on the way to a decision, over it: each message with its status and its Acknowledge, as in a Request (2026-12-24: news over a decision had no key, and his choice left the card asking for it). */
export function MessagesOver({ b, t, now, tasks, words, leave, his, bubble, heads, onShow }: { heads: Heads; onShow: ((m: OrgThreadMessage) => void) | null; b: Box; t: OrgThread; now: number; tasks: readonly Task[]; words: (b: Box) => ReactNode; leave: CardLeave; /** His short words on them (request-reactions.ts), each in its place by time, drawn by `bubble`. */ his: readonly OrgThreadMessage[]; bubble: (m: OrgThreadMessage) => ReactNode }) {
  const pieces = piecesOf(t, b).filter((x) => !x.own), held = useHeld(), root = useRef<HTMLElement | null>(null);
  const within = useLeanCallback((el: HTMLElement | null) => { root.current = el?.closest('li') ?? null; }, []);
  const pressed = useAckStaysOf((m) => pieces.filter((x) => x.each.own && boxGreyed(m, t.id, x.each.own.id)).map((x) => x.key).join('\n')).split('\n');
  const answered = new Map(pieces.flatMap((x) => { const m = x.p.answered?.[0], own = m && answerGiven(m, x.p.chose?.pick, t); return own ? [[own.id, own] as const] : []; }));
  // Each of them in its place by time, and what he is done with in one line, as in a Request.
  const all = bySaid([...pieces.map((x): Item => ({ x })), ...his.map((m): Item => ({ m })), ...[...answered.values()].map((m): Item => ({ m }))], (x) => x, t);
  const waitsAlone = standsAlone(t), answersOf = answeredIn(t), storedUnder = keptUnder(t), idOf = (x: Item): string => ('m' in x ? x.m.id : x.x.key);
  const things = all.map((x): Thing => ('m' in x ? { id: x.m.id, his: true, wants: waitsAlone(x.m) } : { id: x.x.key, names: pieceNames(x.x), his: false, asks: x.x.each.asks !== undefined, aside: x.x.each.status === 'wait', wants: asksOf(x.x, () => pressed.includes(x.x.key)), under: storedUnder(storedNames(x.x)), answered: answersOf(pieceNames(x.x)), acks: x.x.each.acks }));
  const stands = standing(held, things), { open, setOpen, first } = useAckLine(innerLine(t.id, b.key), things, stands);
  useStandsEnd(t.id, held, things, root);
  const draw = (x: Item): ReactNode => ('m' in x ? (answered.has(x.m.id) ? <AnswerGiven his={x.m} t={t} now={now} heads={heads} onShow={onShow} /> : bubble(x.m))
    : <Responses b={b} x={x.x} t={t} now={now} tasks={tasks} words={words} leave={leave} read={NOT_READ} only={NOWHERE} apart to={null} />);
  return <>{all.map((x) => <Fragment key={idOf(x)}>
    {idOf(x) === first && <AckLine open={open} onTurn={setOpen} holds={things.filter((y) => !stands.has(y.id))} of={pieces.filter((y) => !stands.has(y.key))} />}
    {(open || stands.has(idOf(x))) && draw(x)}
  </Fragment>)}{things.length > 0 && <span hidden ref={within} />}</>;
}
/** His answer to a decision (`his`, answerGiven), a message of his with its time, right under the question and its options. */
function AnswerGiven({ his, ...said }: { his: OrgThreadMessage; t: OrgThread; now: number; heads: Heads; onShow: ((m: OrgThreadMessage) => void) | null }) {
  return <div className="org-request-answered" data-testid="org-request-answered"><RequestAsked bubbles={[his]} shown={said.heads.get(his.id)?.id} {...said} /></div>;
}
/** The words he sent with it, and its pictures; an option he picked is marked under the question, so none for a pick alone. Pure. */
const answerGiven = (m: OrgThreadMessage, pick: string | undefined, t: OrgThread): OrgThreadMessage | null => { const all = hisWords(m, t), text = besidePick(all, pick); return text.trim() || m.images?.length ? (text === all ? m : { ...m, text }) : null; };
const NOWHERE = () => null;
const NOT_READ = () => false;

