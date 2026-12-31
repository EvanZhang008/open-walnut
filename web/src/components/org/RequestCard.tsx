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
import { Fragment, useContext, useLayoutEffect, useReducer, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { keepAt, placeInList, type Place } from '@/hooks/scroll-jump';
import type { Task } from '@open-walnut/core';
import { hisOpener } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { fullTime } from '@/utils/time';
import { DECISION_BOX, boxGreyed, cardGreyed } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { LiveRoom, LiveWhen, REPLY_ROOM } from './card-live-words';
import { ENTRY_ROWS } from './leave-motion-names';
import { CardAside, MESSAGE_KEYS } from './message-keys';
import { EachResponse } from './EachResponse';
import { EarlierVersions } from './EarlierVersions';
import { earlierAsksOf } from '../../../../src/core/org/ask-earlier';
import { AskedHere, useAnsweredHere, type AnsweredHere } from './KeptAnswer';
import { useKeptKeys } from './request-piece-keys';
import { StandReadyContext, useReplyAtEnd } from './card-field-slot';
import { answeredLine, answeredShort, askedLine, isAnswered } from './answered-line';
import { besidePick, isLastSaid, saidWith, standingIn } from './decision-answer';
import { askedIn, eachOf, eachWord, type Each } from './request-each';
import { COLLAPSE, doneOpen, RunFold, requestLine, useHeld, useInLine, useLine, useLineOpen, useStandsDone, usePinnedTitle, useTitledItem, type Did } from './request-folds';
import { withoutPick } from './ConversationStatus';
import { ownPart, type RequestHead } from './request-runs';
import { answeredAtWords } from './request-answered-words';
import { answeredInFront, useDrawingOf, waitedAsDrawn } from './drawn-open';
import { besideOwn, ownWords } from './request-more-answers';
import { lastWaits, waitsOn } from './waits-on';
import { acksOf } from './request-one-answer';
import { AtPressRoot, BoxAloneContext, useBoxStay } from './stay-label';
import { Bubble } from './thread-bubble';
import { answerDraftKey, repliesIn, takeAnswerDraft } from './thread-box-draft';
import { useBoxReply, type BoxReplyTo } from './thread-box-reply';
import { asSaid, filedAs, footIn, saidInPlace, type SentInPlace } from './sent-in-place';
import { Pictures } from '@/components/common/PictureStrip';
import { useBoxSeen } from './thread-box-seen';
import { ackAnswersPatch, readsSeveral } from './thread-card-ack';
import { CardBoxMenu, type BoxSnooze } from './thread-card-box-menu';
import { filed, flat, opening, type CardBox } from './thread-card-boxes-model';
import { clock, hisWords } from './thread-card-text';
import { useChatBeside } from './thread-chat-beside';
import { fromThreads } from './thread-merged-show';
import { bodyWithoutTitle } from './thread-tldr';
import { HandedTo } from './thread-handed-to';
import { CardWriteFailure } from './thread-write-failure';
import { markUnread, type CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-requests.css';
import '@/styles/thread-light-card.css';
import '@/styles/thread-light-decision.css';
import '@/styles/thread-light-foot.css';
import { BoxLast } from './box-last';
import { useLightCard } from './light-card';
import { LightAnswer } from './thread-light-answer';
import { LightOpening } from './thread-light-opening';
import { KEY_WAITS } from './had-on-screen';
import { messageOf, useLeftOut, useUnopened } from './long-answer';
import { LeftReplies } from './thread-light-left';
import { besideOpen, LightTitle, useBegunHere, useEarlier, useSaidAway, type SaidAt } from './thread-light-request';
import { LightSaid, LightTime } from './thread-light-words';
import { reactionsOf } from '@/components/sessions/message-reactions';
import { placeInside, type Inside } from './light-request';

type Box = CardBox<OrgThreadMessage>;
export type Heads = ReadonlyMap<string, RequestHead>;
type Show = (m: OrgThreadMessage, b?: Box) => void;

/** A Request's first line: its number and its title. One that is no Request says what it is (`his`: words of his). */
const Name = ({ h, his }: { h: RequestHead; his?: boolean }) => <><span className="org-request-name">{h.n ? `Request ${h.n}` : his ? 'Message' : 'Update'}</span>{h.title && <> <span className="org-request-asks" data-testid="org-request-asks">{h.title}</span></>}</>;

/** What a Request with no title is called where its words are not in sight: the first of them. */
const nameOf = (h: RequestHead, t: OrgThread, b: Box): string => { const m = t.messages.find((x) => x.id === h.id) ?? b.messages[0]; return h.title ?? opening(m ? hisWords(m, t) : b.text ?? ''); };

/** What stands beside the time of a sentence of his that waits (waitsOn), and on the line its Request folds to. */
const NO_REPLY = 'No reply yet';

/** THE drawing of his messages, wherever a card draws them as Requests: each with its time under it, and beside that whether it waits; over a decision the Request it is of is named (`shown`: the one the card's head names already). */
export function RequestAsked({ bubbles, heads, shown, t, now, onShow, pictures, rest }: { /** What opens the rest of words he just sent, beside their time (sent-whole.tsx). */ rest?: ReactNode; bubbles: readonly OrgThreadMessage[]; heads: Heads; shown?: string; t: OrgThread; now: number; onShow: Show | null; /** The pictures of words he just sent, as they were in the field. */ pictures?: SentInPlace['images'] }) {
  const waits = waitsOn(t);
  let at = shown;
  const light = useLightCard();
  return <>{bubbles.map((m) => {
    const h = heads.get(m.id);
    const starts = !!h && h.id !== at;
    if (h) at = h.id;
    return (
      <div key={m.id} className="org-request-top">
        {starts && <h4 className="org-request-head"><Name h={h} his /></h4>}
        {light ? <div className="org-request-said" data-message={m.id}><LightSaid m={m} t={t} onShow={onShow} waits={waits(m)} sent={rest !== undefined} lead={<><LightTime at={m.at} now={now} you waits={waits(m)} rest={rest} />{reactionsOf(m)}</>}>{pictures && <Pictures images={pictures} />}</LightSaid></div> : <div className="org-request-said" data-message={m.id}>
          <Bubble m={m} t={t} onShow={onShow}>{pictures && <Pictures images={pictures} />}</Bubble>
          <span className="org-request-when" title={fullTime(m.at)}>{clock(m.at, now)}{waits(m) && <> {'\u00b7'} <span className="org-request-says">{NO_REPLY}</span></>}{rest}{reactionsOf(m)}</span>
        </div>}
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
  heads: Heads; /** Its name; of a box in no Request: request-runs.ts looseHead. */ h: RequestHead; t: OrgThread; now: number; state: OrgThreadsState; leave: CardLeave; tasks: readonly Task[];
  /** Its own status word, beside its name; none while one of its messages says it. */
  status: ReactNode;
  /** That word says it needs him: said only over what he can read or decide in it (`needs`). */
  asksHim: boolean;
  /** Its name is the line it folds to. */
  fold: Turn | null;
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
  /** Its boxes, done with by no press of his while it stood open (request-folds.tsx FoldLate). */
  late?: string; /** The last of its card. */ atEnd?: boolean;
}

/** Folds or opens a Request by its name, `title`. */
type Turn = (open: boolean, title: HTMLElement) => void;
/** A Request's name as the line that folds it and opens it again, its status at the end (`more`: his words, where it has no title). */
const FoldName = ({ open, opened, turn, h, his, says, more }: { open: boolean; /** He opened it from its line: its key says how it closes. One he handled as it stood whole takes no new word over his words. */ opened?: boolean | undefined; turn: Turn; h: RequestHead; his: boolean; says: ReactNode; more?: ReactNode }) => (
  <DisclosureButton expanded={open} block className="org-request-line-key" data-testid={open ? 'org-thread-box-less' : 'org-thread-box-line'} {...STAY_LIVE} onClick={(e) => turn(!open, e.currentTarget.parentElement!)} trailing={(says || open) && <><span className="org-request-state">{says}</span>{opened && COLLAPSE}</>}><Name h={h} his={his} />{more}</DisclosureButton>
);

interface RequestRowProps extends Omit<RequestCardProps, 'fold' | 'opened' | 'doneHere'> {
  /** Nothing in it is for him, as the card was drawn: its name alone, and a press opens it where it stands. */
  rests: boolean;
  /** Nothing in it is for him now, his press of this visit counted: it stays as it is, and its name folds it whenever he wants. */
  done: boolean;
}

/** One Request: whole, or its name and its status on one line. */
export function RequestRow({ rests, done, ...card }: RequestRowProps) {
  const { id, run, h, t, status, heads, now } = card;
  const [open, setOpen] = useLine(requestLine(t.id, id), done, rests);
  // A sentence from the card's foot that is a message of it opens it, once: from then on it folds as he likes (2026-12-26: it never did again).
  const took = footIn(run, card.fromFoot), opens = !!took && !took.opened;
  useLayoutEffect(() => { if (took && !took.opened) { took.opened = true; setOpen(true); } });
  // Words he began in it: folded, it would hide them.
  const wrote = repliesIn(t, run.map(({ b }) => b)).length > 0 || opens;
  const titleRef = useRef<HTMLDivElement>(null), whole = !done || open || wrote;
  // On the lighter card the name becomes a key that folds it only when it is opened from its line: one he handles while it stands whole changes nothing over his words.
  const light = useLightCard(), stood = useRef(!done);
  if (!whole) stood.current = false;
  const held = useHeld();
  if (whole && done) held.open = true;
  useTitledItem(titleRef, !whole && !!h.title);
  // Its name is pinned over the words he read down to: folded, it stays where he pressed it (2026-12-27: the list showed another card, his place gone).
  const pressedAt = useRef<Place | null>(null);
  const turn: Turn = (to, title) => { pressedAt.current = placeInList(title); setOpen(to); };
  useLayoutEffect(() => {
    const at = pressedAt.current;
    pressedAt.current = null;
    if (at && titleRef.current) keepAt(titleRef.current, at);
  });
  if (whole) return <RequestCard {...card} fold={done && !(light && stood.current) ? turn : null} opened={done && rests} doneHere={done && !wrote} />;
  const last = run[run.length - 1]!.b;
  // With no title it is called by its first words, but one that says "No reply yet" by the words that wait: the first ones may be answered long since.
  const asked = run.flatMap(({ b }) => saidWith(b)).filter(waitsOn(t));
  // Folded, it says what it says whole: a question nobody answered, never "Acknowledged" over it. One he put aside says until when.
  const parts = run.map(({ b }) => piecesOf(t, b)), at = answeredAtWords(last, t, heads, h.id, now);
  const says = asked.length && !parts.some((ps) => ps.some((x) => x.each.status === 'wait')) ? NO_REPLY : parts.every((ps) => ps.every((x) => !x.p.text?.trim())) && at?.n ? at.words : status;
  const waiting = says === NO_REPLY ? asked[0] : undefined;
  return (
    <li className="org-thread-box is-request is-line" data-testid="org-thread-entry" data-kind={last.kind} data-request={h.id} data-n={h.n || undefined} data-entry={last.key} data-ack-id={last.ackId} data-merged-from={fromThreads(run.map((x) => x.b))} data-folded="">
      <div ref={titleRef} className="org-request-title" data-titled={h.title ? '' : undefined}>
        <FoldName open={false} turn={turn} h={h} his={standingIn(run[0]!.b).length > 0} says={!light ? says : says === NO_REPLY ? 'WIP \u00b7 no reply yet' : says && <>{says}<span className="light-line-time"> {'\u00b7'} <LightTime at={last.at} now={now} /></span></>} more={h.title ? null : ` ${waiting ? opening(hisWords(waiting, t)) : nameOf(h, t, run[0]!.b)}`} />
      </div>
    </li>
  );
}

export function RequestCard({ id, fromFoot, run, heads, h, t, now, state, leave, tasks, status, asksHim, grey: isGrey, readWith, words, onShow, reply: to, snooze, fold, opened, doneHere, late, inside, atEnd }: RequestCardProps) {
  const beside = useChatBeside();
  const titleRef = useRef<HTMLDivElement>(null);
  const light = useLightCard(), held = useHeld();
  usePinnedTitle(titleRef, !light);
  // A message in it unread again takes the Collapse key from beside its name, which wraps anew: it keeps the height it had, or all under it comes up (2026-12-29: 20 px at 390).
  const keyed = useRef(false), tall = useRef<number | undefined>(undefined), isKey = !!fold && !!opened;
  if (isKey) tall.current = undefined; else if (keyed.current) tall.current = titleRef.current?.offsetHeight || undefined;
  keyed.current = isKey;
  useTitledItem(titleRef, !!h.title);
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
  const segs = inTime(run, parts, (b) => answeredAtWords(b, t, heads, h.id, now)?.words, inside?.map((d) => d.at));
  const readThere = useAckStaysOf((all) => !!readWith && boxGreyed(all, t.id, readWith.id, readWith.at));
  // Words of his on their way take no Reply yet: the last message there is.
  const at = [...run].reverse().find(({ b }) => filed(b))?.b;
  // A question that waits in it has a field of its own, in its words (asksWords) or in a decision's box (asking): its Reply is no second one.
  const asksWords = parts.some((ps) => ps.some((x) => !!askedIn(t, x.b, x.p))), asking = !!inside?.some((d) => d.waits);
  const boxes = run.map(({ b }) => b), reply = useBoxReply(t, at ?? last, at && !light ? to : null, boxes, id, undefined, asking);
  useReplyAtEnd(atEnd && at && reply.key && !asksWords && !asking ? at.key : null);
  // What he sent from here is a message of his here: where the message it is filed as stands once the card draws that one, last till then.
  const sentAs = (m: OrgThreadMessage) => reply.sent.find((s) => filedAs(s, m)) ?? fromFoot.find((s) => s.from === 'foot' && !!s.images && filedAs(s, m));
  const saidThere = (m: OrgThreadMessage) => !sentAs(m) && saidInPlace(to?.standing, m);
  const said = { heads, t, now };
  // It may have ended a decision here: then it is that one's answer too, and stands in one of the two places (2026-12-29: it stood in both till a reload).
  const hasPlace = (m: OrgThreadMessage) => run.some(({ b }) => b.messages.some((x) => x.id === m.id));
  const given = (x: Piece): OrgThreadMessage | null => { const m = x.p.answered?.[0]; return m && !saidThere(m) && !(sentAs(m) && hasPlace(m)) ? answerGiven(m, x.p.chose?.pick, t) : null; };
  const notYet = reply.sent.filter((s) => !run.some(({ b }) => b.messages.some((m) => filedAs(s, m))) && !parts.some((ps) => ps.some((x) => { const m = given(x); return !!m && filedAs(s, m); })));
  // Something he asked here has no answer yet, whatever was said after it, or one is still being written.
  const waits = waitsOn(t), owed = [...run.flatMap(({ b }) => saidWith(b)), ...notYet.map((x) => asSaid(x))].filter(waits);
  const open = (last !== lead && !!last.live) || owed.length > 0;
  // His words always, the title's own too: they are what the Request is, and its head line stands over them.
  const hisOwn = standingIn(run[0]!.b).length > 0;
  // A decision in it still waits: what he read beside it greys by itself, never the Request.
  // Nor is it one he is through with while the last he said in it waits, sent this moment or before (2026-12-29: whole, and all of it grey).
  const grey = (isGrey && !lastWaits(t, boxes) && !notYet.some((x) => waits(asSaid(x)))) || (readThere && !open && !asking);
  const live = !!lead?.live || (stay.on && reads.some((b) => b.live));
  const all = parts.flat();
  const pressed = useAckStaysOf((m) => all.filter((x) => { const a = x.each.acks[0] ?? x.each.own; return !!a && boxGreyed(m, t.id, a.id, a.at); }).map((x) => x.key).join('\n')).split('\n');
  const unread = leftOf(all, NOT_READ);
  // Each by its own mark: his press on the newest greys its box, and an older answer in that box is still his to read.
  const left = leftOf(all, (x) => pressed.includes(x.key));
  // What a press on several reads: none he has not opened or not had on his screen (had-on-screen.ts).
  const leaves = useLeftOut(left.length > 1 ? left.map((x) => messageOf(x.each)) : []), takes = leaves.size ? left.filter((x) => !isIn(leaves)(x)) : left, some = takes.length < left.length;
  // In a card it stands whole for something he has to see (words to read, a decision in a box of its own, a question nobody answered), so what he is
  // through with is in a line: not one he opened from its own line, to read it, which is what an item of the Time view with nothing for him is.
  // A decision he answered asks him nothing more, so it is in a line too, though his answer waits or the reply to it is being written: that sentence
  // alone stands out of the line then, in its place by time, for as long as the card is drawn so (2026-12-29: the whole question stood there, its options grey, till somebody replied). With no such place here, the two stand whole.
  const wrote = [...run.flatMap(({ b }) => b.messages), ...all.flatMap((x) => x.p.answered ?? [])];
  const owes = (x: Piece): boolean => { const said = x.p.answered ?? []; return said.some(waits) || (!!last.live && isLastSaid(said, wrote)); };
  const hasOwn = (x: Piece): boolean => { const m = given(x); return !m || hasPlace(m); }, stands = (x: Piece): boolean => owes(x) && !hasOwn(x);
  // An item with nothing left for him is whole; with a decision in it that waits it is not such a one.
  const puts = !fold && (!alone || unread.length > 0 || open || asking);
  const { folded, apart } = useReadAsDrawn(t.id, all, puts, (x) => pressed.includes(x.key), owes, hasOwn);
  const waiting = new Map(all.flatMap((x) => { const m = apart(x) && isThrough(x) ? given(x) : null; return m && hasPlace(m) ? [[m.id, m] as const] : []; }));
  // So does his answer to one after which something else was said before it: under the decision it would stand over that (2026-12-29).
  const times = [...run.flatMap(({ b }) => b.messages.map((m) => m.at)), ...all.map((x) => x.p.at), ...(inside ?? []).map((d) => d.at)];
  const between = new Map(all.flatMap((x) => { const m = given(x); return m && hasPlace(m) && !waiting.has(m.id) && times.some((at) => at > x.p.at && at < m.at) ? [[m.id, m] as const] : []; }));
  // His answers that stand by themselves. One whose decision is in a line does as long as what is right beside it is not handled, as his other words do
  // (useSaidAway): the reply he had not read stood alone, and said nothing of what it answers (2026-12-29).
  const alones = new Map([...waiting, ...between]), behind = new Map(all.flatMap((x) => { const m = folded(x) && isThrough(x) ? given(x) : null; return m && hasPlace(m) && !alones.has(m.id) ? [[m.id, m] as const] : []; }));
  // His sentence, drawn where he sent it from, in its place by time, or as his answer under a decision here; else in the decision's own field, and a part with nothing else takes no room here.
  const inTimeHere = (b: Box, m: OrgThreadMessage): boolean => !!sentAs(m) || alones.has(m.id) || (!saidThere(m) && !b.inDecision?.includes(m.id));
  // The lighter card: what he is through with behind one key by the name, each answer with its own keys, no row at the end (thread-light-request.tsx).
  // A decision asked in it stands among them by its time, never put away: his words over it stay with it.
  const placed = placeInside<Item, Seg>(segs, inside, itemAt);
  const inOrder = placed.flatMap((g): SaidAt[] => ('node' in g ? [{ id: g.key, his: false }] : g.items.flatMap((x): SaidAt[] => ('m' in x ? (inTimeHere(g.b, x.m) || behind.has(x.m.id) ? [{ id: x.m.id, his: true, waits: waits(x.m) || !!sentAs(x.m) || waiting.has(x.m.id) }] : []) : x.pieces.map((y) => ({ id: y.key, his: false, away: folded(y) && isThrough(y) }))))));
  // What he chose stays in sight, his words under it, till something is said after it: put away, the card said nothing of his choice (2026-12-28).
  const end = inOrder.filter((x) => !behind.has(x.id)).pop(), chosen = light && end?.away ? all.find((x) => x.key === end.id && !!x.p.answered?.length) : undefined;
  if (chosen) end!.away = false;
  const saidAway = useSaidAway(inOrder, puts);
  for (const m of behind.values()) if (!saidAway(m.id) && chosen?.p.answered![0]!.id !== m.id) alones.set(m.id, m);
  const line = inOrder.filter((x) => !behind.has(x.id) || alones.has(x.id));
  const under = (x: Piece): OrgThreadMessage | null => { const m = given(x); return m && !alones.has(m.id) ? m : null; };
  // One that waited as the card was drawn and is over since: the next drawing folds it, once nothing beside it is for him.
  const waitedOut = (x: Piece): boolean => { const m = apart(x) && !owes(x) ? given(x) : null; return !!m && !besideOpen(inOrder, inOrder.findIndex((y) => y.id === m.id)); };
  if (puts && all.some((x) => isThrough(x) && waitedOut(x))) held.open = true;
  const doneIn = puts && all.some((x) => isThrough(x) && !stands(x) && (!folded(x) || waitedOut(x)) && !!x.p.text?.trim());
  useStandsDone(!!doneHere || doneIn);
  const answer = (x: Piece): ReactNode => { const m = under(x); return m ? <AnswerGiven m={m} pick={x.p.chose?.pick} t={t} now={now} heads={heads} onShow={beside ? (y) => onShow(y, x.b) : null} /> : null; };
  const drawnHere = (m: OrgThreadMessage): boolean => !run.some(({ b }) => saidWith(b).includes(m)) || run.some(({ b }) => b.messages.includes(m) && inTimeHere(b, m)) || all.some((x) => under(x)?.id === m.id);
  const empty = ({ b, items }: Seg): boolean => items.every((x) => 'm' in x && !inTimeHere(b, x.m));
  // The Request's one status, beside its name: what asks him to read it says so there, whatever the thread's own head says.
  // A message whose status nobody served is asked for by its box alone (an older server).
  const served = servedIn(all);
  // The card greyed whole by his press here has its label here with nothing of the box greyed: read too, so no key beside it.
  const cardRead = !!stay.whole, done = stay.on || cardRead;
  const key = lead && !live && (done || !served || unread.length > 0 || all.some((x) => x.each.status === 'wait')) ? lead : null;
  // The decision he answered a moment ago is drawn as he left it, and asks nothing of him now, before his answer is filed and after (`waits` ends there).
  // A Request with none in it hears no press by this.
  const asks = !!inside?.some((d) => d.key === DECISION_BOX), chose = useAckStaysOf((m) => asks && (boxGreyed(m, t.id, DECISION_BOX) || cardGreyed(m, t.id)));
  const needs = !useContext(CardAside) && (left.length > 0 || !!inside?.some((d) => d.waits && !d.aside && !(chose && d.key === DECISION_BOX)) || all.some((x) => x.each.status === 'decide' && !x.gave) || (!!key && !served && !done));
  // "Needs you" is said of what stands in this box with its key and of nothing else: not of the thread, of a box beside it, or of a status served before his press
  // (2026-12-29: two boxes said so with every message in them read and no key).
  // All he can read is read and a question of his has no answer: that says so beside its time, so nothing is said here, never "Acknowledged". One he put aside
  // says until when. Only a sentence drawn in none of its own places here (it stands in the decision's field, which has no time) is said to wait here.
  const says = open && !needs && !all.some((x) => x.each.status === 'wait') ? (owed.every(drawnHere) ? null : NO_REPLY) : (chose || asksHim) && !needs ? null : status;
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
  const readAs = (x: Piece) => cardRead || (greyed(x.b) && !x.each.acks.length);
  // Its one message is what its menu is of; with more, each has its own (EachResponse).
  const sole = all.length === 1 && !label ? all[0]!.each : null;
  const onUnread = sole?.unread ? () => markUnread(leave, sole.unread!, sole.own!.id) : null;
  const inRow = (x: { key: string }) => x.key === lone.current && !(left.length && done);
  // Fewer than two to read together: each has its own key in its row, and this one is not there, nor any
  // room for it: the field beside it keeps its width as one comes under his reading.
  const together = `Acknowledge all ${some ? takes.length : left.length}`, waitsForSight = some && !readsSeveral(takes.length);
  const ackKey = (key || (cardRead && mark)) && (label || (!done && !waitsForSight)) ? <>
    <CardWriteFailure failure={leave.failure} box={mark!.id} />
    {label}
    {!done && !waitsForSight && <button type="button" className={MESSAGE_KEYS.ack} data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch(acks), some ? acks.at(-1)!.id : mark!.id)}>{left.length > 1 ? together : 'Acknowledge'}</button>}
  </> : null;
  // One he began a reply under stays in sight, whatever he does with the key.
  const draftOf = (x: Piece) => answerDraftKey(t.id, x.p, x.each.reply), begun = useBegunHere(new Map(light ? all.map((x) => [x.key, draftOf(x)]) : []));
  useState(() => { if (light) for (const x of all) takeAnswerDraft(t.id, x.p, x.each.reply); return null; });
  const away = (x: SaidAt, opened = false) => (x.his ? light && saidAway(x.id) : !!x.away && (opened || !begun(x.id))), earlier = useEarlier(t.id, id, (opened) => (light ? line.filter((x) => away(x, opened)).length : 0), () => all.flatMap((x) => (line.some((y) => y.id === x.key && away(y)) ? [x.each.own?.id] : [])));
  const seen = line.filter((x) => earlier.open || !away(x)), shows = new Set(seen.map((x) => x.id));
  // What stands right under an answer or a decision in sight has a line over it.
  const follows = new Set(seen.flatMap((x, i) => (!x.his && i > 0 && !seen[i - 1]!.his ? [x.id] : [])));
  const inSight = (x: Item): boolean => ('m' in x ? shows.has(x.m.id) : x.pieces.some((y) => shows.has(y.key)));
  const lightAnswer: LightAnswerOf | undefined = light ? (x, children) => (
    <LightAnswer key={x.key} t={t} each={x.each} leave={leave} now={now} b={x.b} p={x.p} request={id} to={filed(x.b) ? to : null} read={readAs(x)} lone={inRow(x) && mark ? { acks, id: mark.id, stay } : null} asks={!!askedIn(t, x.b, x.p)} live={x.own && !!x.b.live} follows={follows.has(x.key)}
      onShow={beside && x.b.messages.length > 0 ? () => onShow(hisOver(x.b, x.p.at)!, x.b) : null} snooze={all.length === 1 ? snooze : null}>{children}</LightAnswer>
  ) : undefined;
  // The other look: handled items side by side are one line, whichever boxes they came in, so such lines do not pile up in a row.
  const [, turned] = useReducer((n: number) => n + 1, 0), isOpen = useLineOpen();
  const runs = light ? [] : handledRuns(placed.flatMap((g): Entry[] => ('node' in g ? [{ key: g.key, node: g.node }] : g.items.flatMap((x): Entry[] => ('m' in x ? (inTimeHere(g.b, x.m) ? [{ key: x.m.id, g, m: x.m }] : []) : x.pieces.map((y) => ({ key: y.key, g, x: y })))))), t.id, (e, line) => (e.m ? saidAway(e.m.id) : !!e.x && folded(e.x) && (isThrough(e.x) || isOpen(line))));
  const saidHere = (g: Seg, m: OrgThreadMessage): ReactNode => (sentAs(m) ? <SentHere key={m.id} s={sentAs(m)!} m={m} {...said} /> : <RequestAsked key={m.id} bubbles={[alones.get(m.id) ?? m]} heads={heads} shown={alones.has(m.id) ? heads.get(m.id)?.id : h.id} t={t} now={now} onShow={beside ? (y) => onShow(y, g.b) : null} />);
  const answersHere = (g: Seg, pieces: readonly Piece[], key = pieces[0]!.key): ReactNode => <Responses key={key} b={g.b} at={answeredAtWords(g.b, t, heads, h.id, now)?.words} pieces={pieces} light={lightAnswer} answer={answer} t={t} now={now} tasks={tasks} words={words} title={h.title} leave={leave} read={readAs} menus={all.length > 1} only={(y) => (inRow(y) ? ackKey : null)} apart={left.length > 0} to={to} onGave={answers.onGave} />;
  const part = (g: Seg, key: string, children: ReactNode, last = g.last): ReactElement => <Asked key={key} b={g.b} earlier={g.earlier} last={last} t={t} state={state} read={!light && (open || asking) && greyed(g.b)}>{children}</Asked>;
  // A box's newest words are in its last part alone, whichever line that is in.
  const newest = new Set(new Map(runs.flatMap(({ of }) => of).map((e) => [e.g, e.key])).values());
  const flat = (of: readonly Entry[]): ReactElement[] => partsOf(of).map((p) => (p.node ? <ol key={p.key} className="org-request-decision">{p.node}</ol> : part(p.g!, p.key, p.items.map((x) => ('m' in x ? saidHere(p.g!, x.m) : answersHere(p.g!, x.pieces))), p.g!.last && newest.has(p.end))));
  const lastRow = !light || (!served && (!!key || done));
  return (
    <li className={`org-thread-box is-request is-${last.kind}`} data-testid="org-thread-entry" data-kind={last.kind} data-request={h.id} data-n={h.n || undefined} data-entry={(lead ?? last).key} data-at={last.asked ?? last.at ?? undefined} data-ack-id={lead?.ackId} data-late={late} {...(key && !done && waitsForSight ? { [KEY_WAITS]: '' } : {})} data-opened={opened ? '' : undefined} {...doneOpen(!!doneHere)} data-done-in={doneIn ? '' : undefined} data-with-choices={inside?.length ? '' : undefined} data-merged-from={fromThreads(run.map((x) => x.b))} {...(grey && !light ? { 'data-grey': '' } : {})} {...(open || (last !== lead && last.kind === 'holding' && last.waits !== false) ? { 'data-waits': '' } : {})} {...(open || asking || left.length || light ? {} : { ...stay.attrs })}>
      <AtPressRoot scope={ENTRY_ROWS}>
        <div ref={titleRef} className="org-request-title" data-titled={h.title ? '' : undefined} data-open={fold ? '' : undefined} style={tall.current ? { minHeight: tall.current } : undefined}>
          {/* The chosen option stands marked in the decision below. Said here too, it would take the name's line (at a width of 390, one word a row) and change with every new pick. */}
          {light ? <LightTitle h={h} name={<Name h={h} his={hisOwn} />} earlier={earlier.key} fold={fold && <FoldName open opened={opened} turn={fold} h={h} his={hisOwn} says={null} />} />
            : fold
            ? <FoldName open opened={opened} turn={fold} h={h} his={hisOwn} says={withoutPick(says)} />
            : <><h4 className="org-request-head"><Name h={h} his={hisOwn} /></h4><span className="org-request-state" data-needs={needs ? '' : undefined} data-testid="org-request-state">{needs ? eachWord('read') : says}</span></>}
        </div>
        {!light && h.about && <div className="org-thread-tldr org-request-about" data-testid="org-request-about">{h.about}</div>}
        {/* On the lighter card each answer is grey or not by its own status, and its Request's name and the user's words never are: a box's mark is of one of its answers alone, so a reply to one answer must not grey another that is still unread. */}
        <StandReadyContext.Provider value={reply.standReady}>{light ? placed.map((g) => ('node' in g ? <ol key={g.key} className="org-request-decision" data-follows={follows.has(g.key) ? '' : undefined}>{g.node}</ol> : empty(g) || !g.items.some(inSight) ? null
          : part(g, g.key, g.items.map((x) => ('m' in x ? (shows.has(x.m.id) && inTimeHere(g.b, x.m) ? saidHere(g, x.m) : null) : inSight(x) ? answersHere(g, x.pieces.filter((y) => shows.has(y.key)), x.pieces[0]!.key) : null)))))
          : runs.flatMap(({ line: at, of }) => (at ? [<div key={at} className="org-request-asked"><HandledRun id={at} t={t} of={of} onTurn={turned} holds={(x) => !!under(x)}>{flat}</HandledRun></div>] : flat(of)))}</StandReadyContext.Provider>
        {/* What he sent from here, a message of his like the others, over the row with its field. */}
        {notYet.map((s) => <div key={s.at} className="org-request-asked org-request-sent"><SentHere s={s} {...said} /></div>)}
        {light && <LeftReplies t={t} run={boxes} to={to} mine={all.filter((x) => shows.has(x.key) && !askedIn(t, x.b, x.p)).map(draftOf)} />}
        {light && last.shared && <span className="org-request-shared">one reply to this and another thread</span>}
        {lastRow && <><BoxLast />
        <div className="org-thread-entry-meta" data-replies={reply.key ? '' : undefined}>
          {/* Always drawn: narrow, it keeps the status's line as his press takes the status away (thread-keys-below.css). */}
          <span className="org-thread-entry-by">{last.shared ? 'one reply to this and another thread' : ''}</span>
          <span className="org-thread-box-end" data-with-ack={ackKey && !all.some(inRow) ? '' : undefined}>
            {/* A question that waits here has his own answer under its choices, so no Reply beside it: only its room. */}
            {asksWords && !reply.open ? reply.key && REPLY_ROOM : reply.key}
            {live && <LiveRoom ack>Acknowledge</LiveRoom>}
            {all.some(inRow) ? null : ackKey}
            {((beside && his.messages.length > 0) || snooze || onUnread) && <CardBoxMenu live={!!onUnread} label={h.n ? 'More for this request' : hisOwn ? 'More for this message' : 'More for this update'} onShow={beside && his.messages.length > 0 ? () => onShow(his.messages[his.messages.length - 1]!, his) : null} snooze={snooze} onUnread={onUnread} />}
          </span>
        </div></>}
        {reply.field}
      </AtPressRoot>
    </li>
  );
}

/** The words of his an answer said at `at` stands under, which its menu shows in the chat: the last he said before it, else the last there are. Pure. */
export const hisOver = (b: Box, at: string): OrgThreadMessage | undefined => [...b.messages].reverse().find((m) => m.at <= at) ?? b.messages[b.messages.length - 1];

/** What he sent from this Request (sent-in-place.ts), from his press on, with its pictures as they were in the field; `m`: the message it is filed as. */
function SentHere({ s, m, ...at }: { s: SentInPlace; m?: OrgThreadMessage; heads: Heads; t: OrgThread; now: number }) {
  // Filed and in none of its boxes yet, it is still the message the thread holds, with what stands on that.
  const his = asSaid(s, m ?? at.t.messages.find((x) => filedAs(s, x)));
  return <div className="org-request-sent-words" data-testid="org-thread-box-reply-sent">
    <RequestAsked {...at} rest={null} bubbles={[his]} shown={at.heads.get(his.id)?.id} pictures={s.images} onShow={null} />
  </div>;
}

/** The place of words that stand elsewhere: with whom he waits for them, or where they are. */
const Awaited = ({ title, children }: { title: string | null; children?: ReactNode }) => (
  <div className="org-request-response" data-testid="org-request-response">
    <div className="org-request-words">
      {title && <EmptyState size="row" className="org-request-yet" role="presentation" title={title} />}
      {children}
    </div>
  </div>
);

/** A part of the conversation that is one box's: his words and its Responses. */
function Asked({ b, earlier, last, t, state, read, children }: { b: Box; earlier: boolean; last: boolean; t: OrgThread; state: OrgThreadsState; read: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const none = useRef<HTMLDivElement>(null);
  // Its newest words in view are what "seen" means: its last part. Never those of an answer he has not opened.
  const unopened = useUnopened(), shut = unopened.size > 0 && piecesOf(t, b).some(isIn(unopened));
  useBoxSeen(last ? ref : none, b, t, state, earlier || shut);
  return <div ref={ref} className={`org-request-asked${read ? ' is-read' : ''}`} data-testid="org-request-asked" data-part={b.ackId}>{children}</div>;
}

/** One Response as the card draws it: a box's own words (`own`), or an answer beside them. */
interface Piece { key: string; b: Box; p: Box; own: boolean; each: Each; /** A question he answered here, as the thread asked it. */ gave?: OrgThread }

type LightAnswerOf = (x: Piece, children: ReactNode) => ReactNode;
type Item = { m: OrgThreadMessage } | { pieces: Piece[] };
/** When it was said, as inTime sorts it: words still being written, and where an answer stands elsewhere, come last. */
const itemAt = (x: Item): string => { const p = 'm' in x ? null : x.pieces[0]!.p; return 'm' in x ? x.m.at : p!.live || !p!.text?.trim() ? '9999' : p!.at; };
interface Seg { key: string; b: Box; earlier: boolean; last: boolean; items: Item[] }

/**
 * A Request is one conversation, the user's words and the answers by their time alone (an answer to an earlier question
 * can stand after a later question), never an answer under the words it is for. Nothing
 * stands out of its time, a decision asked before the user's words included; what is still being written stands last. In runs of one box, whose part each stays. Under words nothing answered
 * there is no row (whether one waits is said beside its time, RequestAsked), only where the answer is when it is elsewhere on the card (`placed`), so empty notes do not repeat. Pure.
 */
function inTime(run: ReadonlyArray<{ b: Box; earlier: boolean }>, parts: ReadonlyArray<readonly Piece[]>, placed: (b: Box) => string | undefined, asks: readonly string[] = []): Seg[] {
  const said = (x: Piece): boolean => !!x.p.text?.trim() || !!x.p.live;
  const says = parts.some((ps) => ps.some(said));
  const all = run.flatMap(({ b, earlier }, i) => [
    ...b.messages.map((m) => ({ at: m.at, b, earlier, m })),
    ...parts[i]!.filter((x) => said(x) || !!b.handedTo || (!says && !!placed(b))).map((piece) => ({ at: piece.p.live || !piece.p.text?.trim() ? '9999' : piece.p.at, b, earlier, piece })),
  ]).map((x, i) => ({ ...x, i })).sort((x, y) => x.at.localeCompare(y.at) || x.i - y.i);
  const segs: Seg[] = [];
  let before = '';
  for (const x of all) {
    // A decision stands between them by its time (placeInside): what was said after it was drawn over it (2026-12-29).
    const parted = asks.some((d) => !!d && before <= d && x.at > d);
    before = x.at;
    let seg = segs[segs.length - 1];
    if (seg?.b !== x.b) segs.push(seg = { key: `${x.b.key}/${segs.filter((g) => g.b === x.b).length}`, b: x.b, earlier: x.earlier, last: false, items: [] });
    const end = seg.items[seg.items.length - 1];
    if ('m' in x) seg.items.push({ m: x.m }); else if (end && 'pieces' in end && !parted) end.pieces.push(x.piece); else seg.items.push({ pieces: [x.piece] });
  }
  for (const { b } of run) { const g = segs.filter((x) => x.b === b).pop(); if (g) g.last = true; }
  return segs;
}

/** What was answered that time, each Response with its status and its Acknowledge (EachResponse), and where on the card its answer stands when that is elsewhere. */
function Responses({ light, menus = true, answer, b, at, pieces, t, now, tasks, words: draw, title, leave, read, only, apart, to, onGave }: { /** Draws one answer of the lighter card, what he is through with put away already. */ light?: LightAnswerOf | undefined; /** Each message has a menu of its own. */ menus?: boolean; /** His answer to a decision, under it. */ answer?: (x: Piece) => ReactNode; /** What takes his answer to a question that stands here. */ to: BoxReplyTo | null; /** He answered it here, or it did not go after all. */ onGave?: (a: AnsweredHere, on: boolean) => void; b: Box; /** Where on the card its answer stands, in words: said where that answer would stand, under what it was told on the way (request-answered-at.ts). */ at?: string | undefined; pieces: readonly Piece[]; t: OrgThread; now: number; tasks: readonly Task[]; words: (b: Box) => ReactNode; title?: string; leave: CardLeave; read: (x: Piece) => boolean; only: (x: Piece) => ReactNode; apart: boolean }) {
  // An answer opens with his question in one line; under a Request that is named by it, it is said once.
  const words = (x: Box): ReactNode => draw(x.text ? { ...x, text: bodyWithoutTitle(x.text, title) || x.text } : x);
  const handed = b.handedTo && <div className="org-thread-box-handed"><HandedTo ids={b.handedTo} tasks={tasks} /></div>;
  const one = (x: Piece): ReactNode => <Fragment key={x.key}>{response(x)}{answer?.(x)}</Fragment>;
  const response = ({ key, p, own, each, gave }: Piece): ReactNode => (own && !b.text && !b.live ? (
    <Awaited key={key} title={b.handedTo ? null : at ?? null}>{handed}</Awaited>
  ) : light ? light({ key, b, p, own, each, ...(gave ? { gave } : {}) }, <>
    <div className="org-request-words"><LightOpening t={t} box={b.key} each={each} p={p} live={own && !!b.live}>{words(p)}</LightOpening>{own && handed}</div>
    {to && (p.asks || gave) && <AskedHere t={t} b={b} p={p} to={to} gave={gave} onGave={(q, on) => onGave?.({ t: q, p, key }, on)} />}
  </>) : (
    <EachResponse key={key} t={t} each={each} leave={leave} read={read({ key, b, p, own, each })} menu={menus} only={only({ key, b, p, own, each })} apart={apart}
      when={<><span title={p.at ? fullTime(p.at) : undefined}>{own ? <LiveWhen t={t} live={!!b.live}>{p.at ? clock(p.at, now) : ''}</LiveWhen> : clock(p.at, now)}</span></>}>
      <div className="org-request-words">{words(p)}{p.asks && <EarlierVersions versions={earlierAsksOf(t, p.text)} now={now} />}{own && handed}</div>
      {to && (p.asks || gave) && <AskedHere t={t} b={b} p={p} to={to} gave={gave} onGave={(q, on) => onGave?.({ t: q, p, key }, on)} />}
    </EachResponse>
  ));
  return <>{pieces.map(one)}{at && b.text && pieces.some((x) => x.own) && <div key="with" className="org-request-response"><div className="org-request-words"><EmptyState size="row" className="org-request-yet" role="presentation" title={at} /></div></div>}</>;
}

/** One thing drawn in a Request, in its place by time: words of his (`m`), an answer (`x`), or a decision's own box (`node`); `g`: the part it is of. */
interface Entry { key: string; g?: Seg; m?: OrgThreadMessage; x?: Piece; node?: ReactNode }
interface Handled { /** The key of the one line they are; null: they stand whole. */ line: string | null; of: Entry[] }

/**
 * What he is done with side by side, in one line whichever boxes it came in, his own words among it too (useSaidAway); the rest as it
 * stands. A decision between makes no two lines of it (2026-12-29): it goes in the one before. `put`: it goes in a line, the one named.
 * Words of his with no answer beside them make no line. Pure.
 */
function handledRuns(all: readonly Entry[], threadId: string, put: (e: Entry, line: string) => boolean): Handled[] {
  const out: Handled[] = [];
  for (const e of all) {
    const first = out.filter((r) => r.of.some((x) => !x.node)).pop(), line = first?.line ?? `request-read\n${threadId}\n${e.key}`;
    const goes = put(e, line) ? line : null, to = goes ? first : out[out.length - 1];
    if (to && to.line === goes) to.of.push(e); else out.push({ line: goes, of: [e] });
  }
  return out.map((r) => (r.of.some((e) => e.x) ? r : { ...r, line: null }));
}

/** Things of a Request side by side, as the parts and items they are drawn in. Pure. */
function partsOf(all: readonly Entry[]): Array<{ key: string; /** The last of its things. */ end: string; g?: Seg; node?: ReactNode; items: Item[] }> {
  const out: ReturnType<typeof partsOf> = [];
  for (const { key, g, m, x, node } of all) {
    let part = out[out.length - 1];
    if (!part || node || part.g !== g) out.push(part = { key: g ? `${g.key}/${g.items.findIndex((i) => ('m' in i ? i.m === m : !!x && i.pieces.includes(x)))}` : key, end: key, ...(g ? { g } : {}), node, items: [] });
    part.end = key;
    const end = part.items[part.items.length - 1];
    if (m) part.items.push({ m }); else if (x && end && 'pieces' in end) end.pieces.push(x); else if (x) part.items.push({ pieces: [x] });
  }
  return out;
}

/**
 * What he is done with, one line in its place; a decision with nothing but words of his beside it is its question and his answer. He may open it and mark a message in it
 * unread: it stays there while the line is open, and comes out of it as he shuts it (`onTurn`), as a Request does (drawn-open.ts foldsOf).
 */
function HandledRun({ id, t, of, onTurn, holds, children }: { /** His answer to that decision is in the line; else it stands beside it, and the line says no word of it. */ holds?: (x: Piece) => boolean; id: string; t: OrgThread; of: readonly Entry[]; onTurn: () => void; /** They as they stand open: the decision less the words its line says already. */ children: (of: readonly Entry[]) => ReactNode }) {
  const pieces = of.flatMap((e) => (e.x ? [e.x] : [])), x = pieces[0]!;
  if (pieces.length === 1 && isAnswered(x)) {
    const name = askedLine(x), { decided, ...p } = x.p;
    return <RunFold id={id} holds={of.length} replies={[x.each.own?.id]} answered={{ asked: name, gave: answeredLine(t, !holds || holds(x) ? x : { ...x, p: { ...x.p, answered: undefined } }) }}>{children(decided === name ? of.map((e) => (e.x ? { ...e, x: { ...x, p } } : e)) : of)}</RunFold>;
  }
  // What he chose stays readable at the line's end.
  const through = pieces.filter(isThrough), said = [...new Set(through.filter(isAnswered).map(answeredShort).filter(Boolean))].join(', ');
  return <RunFold id={id} holds={of.length} replies={pieces.map((y) => y.each.own?.id)} says={said} onTurn={through.length < pieces.length ? onTurn : undefined}>{children(of)}</RunFold>;
}

/** What was said on the way to a decision, over it: each message with its status and its Acknowledge, as in a Request (2026-12-24: news over a decision had no key, and his choice left the card asking for it). */
export function MessagesOver({ b, t, now, tasks, words, leave, his, bubble, heads, onShow }: { heads: Heads; onShow: ((m: OrgThreadMessage) => void) | null; b: Box; t: OrgThread; now: number; tasks: readonly Task[]; words: (b: Box) => ReactNode; leave: CardLeave; /** His short words on them (request-reactions.ts), each in its place by time, drawn by `bubble`. */ his: readonly OrgThreadMessage[]; bubble: (m: OrgThreadMessage) => ReactNode }) {
  const pieces = piecesOf(t, b).filter((x) => !x.own);
  const pressed = useAckStaysOf((m) => pieces.filter((x) => x.each.own && boxGreyed(m, t.id, x.each.own.id)).map((x) => x.key).join('\n')).split('\n');
  const waits = waitsOn(t), { folded } = useReadAsDrawn(t.id, pieces, true, (x) => pressed.includes(x.key), (x) => !!x.p.answered?.some(waits));
  const answer = (x: Piece): ReactNode => { const m = x.p.answered?.[0]; return m ? <AnswerGiven m={m} pick={x.p.chose?.pick} t={t} now={now} heads={heads} onShow={onShow} /> : null; };
  // Each of them in its place by time, and what he is done with side by side in one line, as in a Request.
  const from = (m: OrgThreadMessage): number => { const i = pieces.findIndex((x) => x.p.at > m.at); return i < 0 ? pieces.length : i; };
  const all: Entry[] = [...pieces.map((x, i) => ({ i, e: { key: x.key, x } })), ...his.map((m) => ({ i: from(m) - 0.5, e: { key: m.id, m } }))].sort((x, y) => x.i - y.i).map((x) => x.e);
  const saidAway = useSaidAway(all.map((e) => ({ id: e.key, his: !!e.m, waits: !!e.m && waits(e.m), away: !!e.x && folded(e.x) && isThrough(e.x) })), true);
  const isOpen = useLineOpen(), [, turned] = useReducer((n: number) => n + 1, 0);
  const runs = handledRuns(all, t.id, (e, line) => (e.m ? saidAway(e.m.id) : folded(e.x!) && (isThrough(e.x!) || isOpen(line))));
  const flat = (of: readonly Entry[]): ReactElement[] => partsOf(of).flatMap((p) => p.items.map((x) => ('m' in x ? <Fragment key={x.m.id}>{bubble(x.m)}</Fragment>
    : <Responses key={x.pieces[0]!.key} b={b} pieces={x.pieces} t={t} now={now} tasks={tasks} words={words} leave={leave} read={NOT_READ} answer={answer} only={NOWHERE} apart to={null} />)));
  return <>{runs.flatMap(({ line, of }) => (line ? [<HandledRun key={line} id={line} t={t} of={of} onTurn={turned}>{flat}</HandledRun>] : flat(of)))}</>;
}
/** His answer to a decision, a message of his with its time, under the question and its options; an option he picked is marked there, so only the words he sent with it are said. */
function AnswerGiven({ m, pick, ...said }: { m: OrgThreadMessage; pick: string | undefined; t: OrgThread; now: number; heads: Heads; onShow: ((m: OrgThreadMessage) => void) | null }) {
  const his = answerGiven(m, pick, said.t);
  return his ? <div className="org-request-answered" data-testid="org-request-answered"><RequestAsked bubbles={[his]} shown={said.heads.get(m.id)?.id} {...said} /></div> : null;
}
/** The words he sent with it, and its pictures; none for a pick alone. Pure. */
const answerGiven = (m: OrgThreadMessage, pick: string | undefined, t: OrgThread): OrgThreadMessage | null => { const all = hisWords(m, t), text = besidePick(all, pick); return text.trim() || m.images?.length ? (text === all ? m : { ...m, text }) : null; };
const NOWHERE = () => null;
const NOT_READ = () => false;
const NO_IDS: ReadonlySet<string> = new Set();

type Greyed = (ack: { id: string; at: string }) => boolean;
/** THE judge of what is still his to read among the Responses `all`: every key, count and grey of a Request asks it. `read`: his press of this visit read it. Pure. */
const leftOf = (all: readonly Piece[], read: (x: Piece) => boolean): Piece[] => all.filter((x) => x.each.acks.length > 0 && !read(x));
/** It is one of the messages `ids`. */
const isIn = (ids: ReadonlySet<string>) => (x: Piece): boolean => ids.has(messageOf(x.each) ?? '');
const byName = (greyed: Greyed) => (x: Piece): boolean => greyed(x.each.acks[0]!);
/** Each of them has a status of its own; not: an older server's, asked for by the box's one mark. */
const servedIn = (all: readonly Piece[]): boolean => all.every((x) => !!x.each.status || !x.p.text?.trim() || !!x.p.live);

/** A Response of box `b` is still his to read, with those `greyed` by his presses read. */
export const boxHoldsUnread = (t: OrgThread, b: Box, greyed: Greyed): boolean => leftOf(piecesOf(t, b), byName(greyed)).length > 0;

/**
 * What a press that reads the Responses `left` of `all` names: each by its own name, and `boxes`, the ones it reads whole, by theirs. One he is
 * through with is none of this press: his Undo of it would stand for that one too, and take its keys (2026-12-25). Pure.
 */
function namesOf(all: readonly Piece[], left: readonly Piece[], boxes: readonly Box[]): Each['acks'] {
  const through = new Set(all.flatMap((x) => (x.each.own && !left.includes(x) ? [x.each.own.id] : [])));
  return [...new Map([...left.flatMap((x) => x.each.acks), ...boxes.flatMap(acksOf)].filter((a) => !through.has(a.id)).map((a) => [`${a.id} ${a.at}`, a])).values()];
}

/** What a box holds for him, by the names a press reads it by: what is `left`, and what it `had` before his presses of this visit. */
export interface BoxHolds { left: Each['acks']; had: Each['acks'] }
/**
 * What box `b` holds for him, as a key that reads the box names it; nothing left: he is through with it. By its messages, never by the box's own
 * mark: that is the name of one of them, so his press on that one left an older message of the box out of "Acknowledge all", unread and
 * uncounted, and the box of a decision that waits has none, so what was said on the way to it was left out too (2026-12-27). The question itself
 * is no message to read: it is never named. The mark speaks only for a box whose messages have no status of their own (an older server).
 * `unopened`: long answers he has not opened (long-answer.ts), which such a key never names, nor the box's mark over one of them. Pure.
 */
export function holdsOf(t: OrgThread, b: Box, greyed: Greyed, unopened: ReadonlySet<string> = NO_IDS): BoxHolds {
  const all = piecesOf(t, b), unread = leftOf(all, byName(greyed)), left = unopened.size ? unread.filter((x) => !isIn(unopened)(x)) : unread;
  const had = b.ack ? acksOf(b) : all.flatMap(({ each }) => (each.acks.length ? each.acks : each.own && greyed(each.own) ? [each.own] : []));
  return { left: left.length || !servedIn(all) ? namesOf(all, left, b.ack && !b.live && !greyed(b.ack) && left.length === unread.length ? [b] : []) : [], had };
}

/** How many answers of box `b` he has not acted on; `of`: of those messages alone. */
export const leftIn = (t: OrgThread, b: Box, greyed: Greyed, of?: ReadonlySet<string>): number => leftOf(piecesOf(t, b), byName(greyed)).filter((x) => !of || isIn(of)(x)).length;

/** What brings the newest message of the card he is through with back as one he has not read (the lighter card's menu); null: none can be. */
export function bringBack(leave: CardLeave, t: OrgThread, { open, earlier }: { open: readonly Box[]; earlier: readonly Box[] }): (() => void) | null {
  const done = [...earlier, ...open].flatMap((b) => piecesOf(t, b)).filter((x) => x.each.unread && x.each.own).sort((a, b) => a.p.at.localeCompare(b.p.at)).pop();
  return done ? () => markUnread(leave, done.each.unread!, done.each.own!.id) : null;
}

const didOf = (x: Each): Did => ({ ...(x.untouched || x.unkept || x.passed ? { none: true as const } : {}), word: eachWord(x.status ?? 'acknowledged', x.ended, x.replied, x.later), ...(x.ended?.pick || x.ended?.lost ? { chose: true } : {}) });
/** What he did with each Response of box `b`, for the line it folds to. */
export const didIn = (t: OrgThread, b: Box): Did[] => piecesOf(t, b).filter((x) => !!x.p.text?.trim()).map((x) => didOf(x.each));

/** The Responses of each box, worked out once for a thread as it is: a card's draw asks them for its key, its count, its grey and its words. */
const PIECES = new WeakMap<OrgThread, WeakMap<Box, readonly Piece[]>>();
/** The Responses of box `b`, in the order they were said. */
function piecesOf(t: OrgThread, b: Box): readonly Piece[] {
  let of = PIECES.get(t);
  if (!of) PIECES.set(t, of = new WeakMap());
  let made = of.get(b);
  if (!made) of.set(b, made = makePieces(t, b));
  return made;
}
/**
 * One message is his to read in one place: where two pieces name it (its words as they were before it was put otherwise, or an older one
 * that a longer one holds and that stands by itself too), the piece that says its words has it, and the other asks him nothing (2026-12-28:
 * four stood unread on a card that held three). Pure.
 */
function askedOnce(all: Piece[]): Piece[] {
  const at = new Map<string, Piece>(), name = (a: { id: string; at: string }) => `${a.id} ${a.at}`, says = (x: Piece, a: { words?: string }) => a.words !== undefined && flat(ownPart(a.words)) === flat(ownPart(x.p.text ?? ''));
  for (const x of all) for (const a of x.each.acks) { const had = at.get(name(a)); if (!had || (says(x, a) && !says(had, a))) at.set(name(a), x); }
  return all.map((x) => {
    const acks = x.each.acks.filter((a) => at.get(name(a)) === x);
    if (acks.length === x.each.acks.length) return x;
    return { ...x, each: acks.length ? { ...x.each, acks } : { status: 'acknowledged', acks, untouched: true, passed: true } };
  });
}
function makePieces(t: OrgThread, b: Box): Piece[] {
  const { before, after } = besideOwn(b), own = ownWords(b);
  const piece = (p: Box, mine: boolean): Piece => ({ key: `${b.key}/${mine ? 'own' : `${p.at}/${p.text!.length}`}`, b, p, own: mine, each: mine && !b.text && !b.live ? { acks: [] } : eachOf(t, b, p) });
  const all = askedOnce([...before.map((p) => piece(p, false)), piece(own, true), ...after.map((p) => piece(p, false))]);
  // Words with no record are his to read still where the thread knows of no reading of them (a first post nobody read yet), or where nothing else in
  // the box is what it asks him to read, and his own where he wrote them: none is done with.
  const theirs = b.exchange?.known !== false && (b.kind !== 'opener' || !hisOpener(t.opener)), others = !(b.ack || b.unread) || all.some((x) => x.each.acks.length > 0);
  return theirs && others ? all : all.map((x) => { if (!x.each.unkept) return x; const { unkept: _unkept, ...each } = x.each; return { ...x, each }; });
}

/** He is through with it: he acted on it, or nothing asks him to (words that only tell how the work goes, and those with no record). Pure. */
const isThrough = (x: Piece): boolean => x.each.status === 'acknowledged' || !!x.each.unkept;

/**
 * Those he was through with when the card first drew them, in a Request that stands whole for something else (`holds`): a press of his folds
 * none under his eyes. Known by the message itself: the next answer moves its place in the card, and it is no new one for that
 * (known by place, a message just acknowledged would fold and lose its Undo as soon as another answer came). One with no action on it, or a
 * decision he answered, that comes while he looks stands whole till the card is drawn anew: it is news to him, or his own answer in front of him. In the
 * next drawing (drawn-open.ts: his Clear all, or back from out of his sight) every one he is done with is in a line, his press of this visit on it or not.
 * `owes`: his answer to it waits for a reply. With a place of its own (`place`) that alone stays out of the line, till the next drawing at least; with none, both stand whole.
 */
function useReadAsDrawn(threadId: string, pieces: readonly Piece[], holds: boolean, greyed: (x: Piece) => boolean, owes: (x: Piece) => boolean, place: (x: Piece) => boolean = NOT_READ): Record<'folded' | 'apart', (x: Piece) => boolean> {
  const drawing = useDrawingOf(threadId);
  const line = useInLine(), by = (x: Piece) => x.each.own?.id ?? x.key;
  const news = (x: Piece): boolean => greyed(x) || !!x.gave || didOf(x.each).none === true || isAnswered(x);
  const waited = (x: Piece): boolean => !!x.p.answered?.some((m) => waitedAsDrawn(drawing, m.id)), whole = (x: Piece): boolean => owes(x) && !place(x);
  for (const x of pieces) {
    const at = by(x), read = `pressed ${at}`, alone = `apart ${at}`;
    // Words of his thread's older shape get a name with the first thing he does there: drawn already, they fold for that no more than any (2026-12-29). Two that say the same are two.
    const same = line.has(at) ? '' : `words ${flat(x.p.text ?? '')}`, was = line.drawn && line.has(same) && !pieces.some((y) => y !== x && line.has(by(y)) && `words ${flat(y.p.text ?? '')}` === same) ? line.get(same) : null;
    if (!line.has(at)) { line.set(at, was !== null ? was && isThrough(x) : holds && isThrough(x) && !whole(x) && (place(x) || !waited(x)) && !(line.drawn && news(x)) && !x.p.answered?.some((m) => answeredInFront(drawing, m.id))); line.set(read, greyed(x)); line.set(alone, line.get(at) && place(x) && (owes(x) || waited(x))); if (x.p.text) line.set(same, line.get(at)); }
    // His press reads it in this drawing (he had marked it unread, in a line he opened): it greys where it stands.
    else if (greyed(x) && !line.get(read)) line.set(at, false);
  }
  // Done with, and whole all the same: the next drawing is another one.
  if (holds && pieces.some((x) => isThrough(x) && !whole(x) && !line.get(by(x)))) line.held.open = true;
  return { folded: (x) => line.get(by(x)), apart: (x) => line.get(by(x)) && line.get(`apart ${by(x)}`) };
}
