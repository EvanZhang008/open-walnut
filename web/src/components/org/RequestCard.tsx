/**
 * One Request of a thread: a box read from top to bottom in one column (experiment threads_request_response; 2026-12-24,
 * the user: "the request is the first line with its title, then its content, then the response"): its number and title, the line
 * that describes it, his words on grey, unchanged, and every message to him, by their time alone, each with its time and its status under it. Its
 * name stays in sight under the thread's while he scrolls it. One row at its end: Reply, one Acknowledge (it reads every
 * message of the box he has not read, in one write, so one Undo gives them back) and its menu. What he is done with is one line in its place (request-folds.tsx).
 *
 * Which boxes it holds is request-runs.ts; each is still a box of the card, its words drawn by the boxes' own renderer
 * (`words`). While he looks nothing joins a card or leaves it (drawn-open.ts firstDrawn).
 */
import { Fragment, useContext, useLayoutEffect, useReducer, useRef, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { answeredByHim, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { hisOpener } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { fullTime } from '@/utils/time';
import { boxGreyed } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { LiveRoom, LiveWhen, REPLY_ROOM } from './card-live-words';
import { ENTRY_ROWS } from './leave-motion-names';
import { MESSAGE_KEYS } from './message-keys';
import { EachResponse } from './EachResponse';
import { asksAnswer } from '../../../../src/core/org/thread-answer-facts';
import { AskedHere, useAnsweredHere, type AnsweredHere } from './KeptAnswer';
import { StandReadyContext } from './card-field-slot';
import { besidePick, newsOnAnswer, standingIn } from './decision-answer';
import { asksNow } from './decision-ended';
import { askedIn, eachOf, eachWord, type Each } from './request-each';
import { RunFold, requestLine, runName, useLine, usePinnedTitle, useTitledItem, type Did } from './request-folds';
import type { RequestHead } from './request-runs';
import { answeredAtWords } from './request-answered-words';
import { justCleared } from './ack-stay-release';
import { keepsRead, wasInLine } from './drawn-open';
import { answersAt, besideOwn, nobodyAnswered, ownWords } from './request-more-answers';
import { isWord, lastAsked } from './request-reactions';
import { acksOf } from './request-one-answer';
import { AtPressRoot, BoxAloneContext, useBoxStay } from './stay-label';
import { Bubble } from './thread-bubble';
import { repliesIn } from './thread-box-draft';
import { useBoxReply, type BoxReplyTo } from './thread-box-reply';
import { filedAs, footIn, saidInPlace, unansweredYet, type SentInPlace } from './sent-in-place';
import { useSentWhole } from './sent-whole';
import { Pictures } from '@/components/common/PictureStrip';
import { useBoxSeen } from './thread-box-seen';
import { ackAnswersPatch } from './thread-card-ack';
import { CardBoxMenu, type BoxSnooze } from './thread-card-box-menu';
import { filed, opening, type CardBox } from './thread-card-boxes-model';
import { clock, hisWords } from './thread-card-text';
import { useChatBeside } from './thread-chat-beside';
import { fromThreads } from './thread-merged-in-model';
import { bodyWithoutTitle } from './thread-tldr';
import { HandedTo } from './thread-handed-to';
import { CardWriteFailure } from './thread-write-failure';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-requests.css';
import { BoxLast } from './box-last';

type Box = CardBox<OrgThreadMessage>;
export type Heads = ReadonlyMap<string, RequestHead>;
type Show = (m: OrgThreadMessage, b?: Box) => void;

/** A Request's first line: its number and its title. One that is no Request says what it is (`his`: words of his). */
const Name = ({ h, his }: { h: RequestHead; his?: boolean }) => <><span className="org-request-name">{h.n ? `Request ${h.n}` : his ? 'Message' : 'Update'}</span>{h.title && <> <span className="org-request-asks" data-testid="org-request-asks">{h.title}</span></>}</>;

/** What a Request with no title is called where its words are not in sight: the first of them. */
const nameOf = (h: RequestHead, t: OrgThread, b: Box): string => { const m = t.messages.find((x) => x.id === h.id) ?? b.messages[0]; return h.title ?? opening(m ? hisWords(m, t) : b.text ?? ''); };

/** His messages of one box, each with its time under it; over a decision the Request it is of is named (`shown`: the one the card's head names already). */
export function RequestAsked({ bubbles, heads, shown, t, now, onShow, pictures, yet, rest }: { /** What opens the rest of words he just sent, beside their time (sent-whole.tsx). */ rest?: ReactNode; bubbles: readonly OrgThreadMessage[]; heads: Heads; shown?: string; t: OrgThread; now: number; onShow: Show | null; /** The pictures of words he just sent, as they were in the field. */ pictures?: SentInPlace['images']; /** Nobody replied to it yet: said beside its time. */ yet?: boolean }) {
  let at = shown;
  return <>{bubbles.map((m) => {
    const h = heads.get(m.id);
    const starts = !!h && h.id !== at;
    if (h) at = h.id;
    return (
      <div key={m.id} className="org-request-top">
        {starts && <h4 className="org-request-head"><Name h={h} his /></h4>}
        <div className="org-request-said" data-message={m.id}>
          <Bubble m={m} t={t} onShow={onShow}>{pictures && <Pictures images={pictures} />}</Bubble>
          <span className="org-request-when" title={fullTime(m.at)}>{clock(m.at, now)}{yet && <> {'\u00b7'} <span className="org-request-says">{NO_REPLY}</span></>}{rest}</span>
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
  heads: Heads; /** Its name; of a box in no Request: request-runs.ts looseHead. */ h: RequestHead; t: OrgThread; now: number; state: OrgThreadsState; leave: CardLeave; tasks: readonly Task[];
  /** Its own status word, beside its name; none while one of its messages says it. */
  status: ReactNode;
  /** Its name is the line it folds to. */
  fold: ((open: boolean) => void) | null;
  /** He opened it from its line: it stands where the line stood (thread-requests.css). */
  opened?: boolean;
  /** It asks him nothing and waits for nothing: grey. */
  grey: boolean;
  /** The Acknowledge of the box these words were cut from, which reads them too. */
  readWith: { id: string; at: string } | null;
  words: (b: Box) => ReactNode;
  onShow: Show;
  reply: BoxReplyTo | null;
  /** What its menu puts aside or brings back: every Response its Acknowledge reads; none: no such row. */
  snooze: BoxSnooze | null;
  /** Its boxes, done with by no press of his while it stood open (request-folds.tsx FoldLate). */
  late?: string;
}

/** A Request's name as the line that folds it and opens it again, its status at the end (`more`: his words, where it has no title). */
const FoldName = ({ open, turn, h, his, says, more }: { open: boolean; turn: (open: boolean) => void; h: RequestHead; his: boolean; says: ReactNode; more?: ReactNode }) => (
  <DisclosureButton expanded={open} block className="org-request-line-key" data-testid={open ? 'org-thread-box-less' : 'org-thread-box-line'} {...STAY_LIVE} onClick={() => turn(!open)} trailing={(says || open) && <span className="org-request-state">{says}</span>}><Name h={h} his={his} />{more}</DisclosureButton>
);

/** Nobody answered it yet: said where its reply will be, and on the line it folds to. */
const NO_REPLY = 'No reply yet';

interface RequestRowProps extends Omit<RequestCardProps, 'fold' | 'opened'> {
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
  useTitledItem(titleRef, !whole && !!h.title);
  if (whole) return <RequestCard {...card} fold={done ? setOpen : null} opened={done && rests} />;
  const last = run[run.length - 1]!.b;
  // Folded, it says what it says whole: a question nobody answered, never "Acknowledged" over it. One he put aside says until when.
  const parts = run.map(({ b }) => piecesOf(t, b)), at = answeredAtWords(last, t, heads, h.id, now);
  const says = (waitsIn(inTime(run, parts, () => undefined)) || run.map(({ b }) => b).some(nobodyAnswered(t))) && !parts.some((ps) => ps.some((x) => x.each.status === 'wait')) ? NO_REPLY : (parts.every((ps) => ps.every((x) => !x.p.text?.trim())) && at?.n ? at.words : status) ?? (last.kind === 'waiting' && last.waits !== false && !parts.at(-1)!.some((x) => x.asked) ? NO_REPLY : null);
  return (
    <li className="org-thread-box is-request is-line" data-testid="org-thread-entry" data-kind={last.kind} data-request={h.id} data-n={h.n || undefined} data-entry={last.key} data-ack-id={last.ackId} data-merged-from={fromThreads(run.map((x) => x.b))} data-folded="">
      <div ref={titleRef} className="org-request-title" data-titled={h.title ? '' : undefined}>
        <FoldName open={false} turn={setOpen} h={h} his={standingIn(run[0]!.b).length > 0} says={says} more={h.title ? null : ` ${nameOf(h, t, run[0]!.b)}`} />
      </div>
    </li>
  );
}

export function RequestCard({ id, fromFoot, run, heads, h, t, now, state, leave, tasks, status, grey: isGrey, readWith, words, onShow, reply: to, snooze, fold, opened, late }: RequestCardProps) {
  const beside = useChatBeside();
  const titleRef = useRef<HTMLDivElement>(null);
  usePinnedTitle(titleRef);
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
  const answers = useAnsweredHere(), parts = run.map(({ b }) => piecesOf(t, b).map(answers.held));
  const segs = inTime(run, parts, (b) => answeredAtWords(b, t, heads, h.id, now)?.words);
  // Something he asked here has no answer yet: still being written, or said so on the card ("No reply yet"), under words he has read too.
  // One he asked before a later answer has no row of its own: the Request's head says it.
  const inRows = (last !== lead && !!last.live) || waitsIn(segs), open = inRows || run.map(({ b }) => b).some(nobodyAnswered(t));
  const readThere = useAckStaysOf((all) => !!readWith && boxGreyed(all, t.id, readWith.id, readWith.at));
  const grey = isGrey || (readThere && !open);
  // Words of his on their way take no Reply yet: the last message there is.
  const at = [...run].reverse().find(({ b }) => filed(b))?.b;
  const reply = useBoxReply(t, at ?? last, at ? to : null, run.map(({ b }) => b), id);
  // What he sent from here is a message of his here: where the message it is filed as stands once the card draws that one, last till then.
  const sentAs = (m: OrgThreadMessage) => reply.sent.find((s) => filedAs(s, m)) ?? fromFoot.find((s) => s.from === 'foot' && !!s.images && filedAs(s, m));
  const saidThere = (m: OrgThreadMessage) => !sentAs(m) && saidInPlace(to?.standing, m);
  const [, taller] = useReducer((n: number) => n + 1, 0);
  const said = { room: reply.room, heads, t, now, taller };
  // Words he sent from here have only the room their field had, so they say themselves that nobody replied yet: a row for it there pressed them flat (2026-12-26).
  const sentIn = (b: Box) => b.messages.filter(sentAs).pop();
  const notYet = reply.sent.filter((s) => !run.some(({ b }) => b.messages.some((m) => filedAs(s, m))));
  // His words always, the title's own too: they are what the Request is, and its head line stands over them.
  const hisOwn = standingIn(run[0]!.b).length > 0;
  const live = !!lead?.live || (stay.on && reads.some((b) => b.live));
  const all = parts.flat();
  const pressed = useAckStaysOf((m) => all.filter((x) => { const a = x.each.acks[0] ?? x.each.own; return !!a && boxGreyed(m, t.id, a.id, a.at); }).map((x) => x.key).join('\n')).split('\n');
  const unread = all.filter((x) => x.each.acks.length > 0);
  // Each by its own mark: his press on the newest greys its box, and an older answer in that box is still his to read.
  const left = unread.filter((x) => !pressed.includes(x.key));
  // In a card it stands whole for something he has to see (words to read, a decision in a box of its own, a question nobody answered), so what he is
  // through with is in a line: not one he opened from its own line, to read it, which is what an item of the Time view with nothing for him is.
  // What nobody replied to yet and is his answer to a decision says so there, beside its time, once.
  const owed = new Set(segs.flatMap((g) => (g.items.some((x) => 'pieces' in x && x.pieces.some(noReplyYet)) ? g.b.messages.at(-1)?.id ?? [] : [])));
  // A decision he answered stands whole with his answer till he has read what came on that answer; the ones before it are lines again.
  const wrote = [...run.flatMap(({ b }) => b.messages), ...all.flatMap((x) => x.p.answered ?? [])];
  const unmet = new Set((t as { status5?: { unanswered?: string[] } }).status5?.unanswered), news = unread.map((y) => ({ at: y.p.at, id: y.each.reply?.id }));
  const waits = (x: Piece): boolean => { const said = x.p.answered ?? []; return said.some((m) => owed.has(m.id) || unmet.has(m.id)) || newsOnAnswer(said, wrote, news, last !== lead && !!last.live); };
  const folded = useReadAsDrawn(t.id, all, !fold && (!alone || unread.length > 0 || open), (x) => pressed.includes(x.key), waits);
  const answer = (x: Piece): ReactNode => { const m = x.p.answered?.[0]; return m && !saidThere(m) ? <AnswerGiven m={m} pick={x.p.chose?.pick} yet={owed.has(m.id)} t={t} now={now} heads={heads} onShow={beside ? (y) => onShow(y, x.b) : null} /> : null; };
  const saidIn = new Set(all.flatMap((x) => { const m = x.p.answered?.[0]; return m && (m.images?.length || besidePick(hisWords(m, t), x.p.chose?.pick).trim()) ? [m.id] : []; }));
  const saysThere = (b: Box): boolean => { const m = b.messages.at(-1); return !!m && !!b.inDecision?.includes(m.id) && !saidThere(m) && saidIn.has(m.id); };
  // A box with nothing left but his answer to a decision, drawn there, takes no room here.
  const empty = ({ b, items }: Seg): boolean => saysThere(b) && items.every((x) => ('m' in x ? !sentAs(x.m) && !!b.inDecision!.includes(x.m.id) : x.pieces.every(noReplyYet)));
  // The Request's one status, beside its name: what asks him to read it says so there, whatever the thread's own head says.
  // A message whose status nobody served is asked for by its box alone (an older server).
  const served = all.every((x) => !!x.each.status || !x.p.text?.trim() || !!x.p.live);
  // The card greyed whole by his press here has its label here with nothing of the box greyed: read too, so no key beside it.
  const cardRead = !!stay.whole, done = stay.on || cardRead;
  const key = lead && !live && (done || !served || unread.length > 0 || all.some((x) => x.each.status === 'wait')) ? lead : null;
  const needs = left.length > 0 || all.some((x) => x.each.status === 'decide') || (!!key && !served && !done);
  // All he can read is read and a question of his has no answer: "No reply yet" says it, never "Acknowledged" at its head. One he put aside says until when.
  // What he sent from here waits too, from his press on: till the card draws it as filed, no row is there to say it.
  const asks = notYet.some((s) => asksAnswer({ text: s.words }) && unansweredYet(s, t.messages));
  const says = (open || asks) && !needs && !all.some((x) => x.each.status === 'wait') ? (inRows ? null : NO_REPLY) : status;
  // `lead`, the newest of them, is what the press is named by; one he greyed before is read already. Every Response drawn unread is
  // named too: a box's own mark knows one of its answers, and five drawn were two read (2026-12-24, QA).
  // One he is through with is none of this press: his Undo of it would stand for that one too, and take its keys (2026-12-25).
  const through = new Set(all.flatMap((x) => (x.each.own && !left.includes(x) ? [x.each.own.id] : [])));
  const acks = [...new Map([...left.flatMap((x) => x.each.acks), ...reads.filter((b) => b === lead || (!b.live && !greyed(b))).flatMap(acksOf)].filter((a) => !through.has(a.id)).map((a) => [`${a.id} ${a.at}`, a])).values()];
  // Only one left: the Request's key is that message's, and stands in its row, before his press and after it.
  const lone = useRef<string | null>(null);
  if (left.length) lone.current = key && left.length === 1 ? left[0]!.key : null;
  const { b: his } = run[run.length - 1]!;
  // What his press left: here when it read several of them, in the row of the one it read otherwise; an earlier press's words are in their rows.
  const one = lead ? all.find((x) => x.each.own?.id === lead.ack!.id)?.each.acks.length || 1 : 1;
  const label = !left.length && stay.last > (cardRead || !served || (lone.current && !left.length) ? 0 : one) ? stay.label : null;
  const readAs = (x: Piece) => cardRead || (greyed(x.b) && !x.each.acks.length);
  const inRow = (x: { key: string }) => x.key === lone.current && !(left.length && done);
  const ackKey = (key || (cardRead && mark)) && (label || !done) ? <>
    <CardWriteFailure failure={leave.failure} box={mark!.id} />
    {label}
    {!done && <button type="button" className={MESSAGE_KEYS.ack} data-testid="org-thread-entry-ack" onClick={() => void leave.patch(ackAnswersPatch(acks), mark!.id)}>{left.length > 1 ? `Acknowledge all ${left.length}` : 'Acknowledge'}</button>}
  </> : null;
  return (
    <li className={`org-thread-box is-request is-${last.kind}`} data-testid="org-thread-entry" data-kind={last.kind} data-request={h.id} data-n={h.n || undefined} data-entry={(lead ?? last).key} data-at={last.asked ?? last.at ?? undefined} data-ack-id={lead?.ackId} data-late={late} data-opened={opened ? '' : undefined} data-merged-from={fromThreads(run.map((x) => x.b))} {...(grey ? { 'data-grey': '' } : {})} {...(open || (last !== lead && last.kind === 'holding' && last.waits !== false) ? { 'data-waits': '' } : {})} {...(open || left.length ? {} : { ...stay.attrs })}>
      <AtPressRoot scope={ENTRY_ROWS}>
        <div ref={titleRef} className="org-request-title" data-titled={h.title ? '' : undefined} data-open={fold ? '' : undefined}>
          {fold
            ? <FoldName open turn={fold} h={h} his={hisOwn} says={says} />
            : <><h4 className="org-request-head"><Name h={h} his={hisOwn} /></h4><span className="org-request-state" data-needs={needs ? '' : undefined} data-testid="org-request-state">{needs ? eachWord('read') : says}</span></>}
        </div>
        {h.about && <div className="org-thread-tldr org-request-about" data-testid="org-request-about">{h.about}</div>}
        <StandReadyContext.Provider value={reply.standReady}>{segs.filter((g) => !empty(g)).map((g) => (
          <Asked key={g.key} b={g.b} earlier={g.earlier} last={g.last} t={t} state={state} read={open && greyed(g.b)}>
            {g.items.map((x) => ('m' in x
              ? sentAs(x.m) ? <SentHere key={x.m.id} s={sentAs(x.m)!} m={x.m} {...said} yet={x.m === sentIn(g.b) && segs.some((y) => y.b === g.b && y.items.some((z) => 'pieces' in z && z.pieces.some(noReplyYet)))} />
              : saidThere(x.m) || g.b.inDecision?.includes(x.m.id) ? null : <RequestAsked key={x.m.id} bubbles={[x.m]} heads={heads} shown={h.id} t={t} now={now} onShow={beside ? (m) => onShow(m, g.b) : null} />
              : <Responses key={x.pieces[0]!.key} b={g.b} at={answeredAtWords(g.b, t, heads, h.id, now)?.words} pieces={sentIn(g.b) || saysThere(g.b) ? x.pieces.filter((y) => !noReplyYet(y)) : x.pieces} answer={answer} t={t} now={now} tasks={tasks} words={words} title={h.title} leave={leave} read={readAs} folded={folded} only={(y) => (inRow(y) ? ackKey : null)} apart={left.length > 0} to={to} onGave={answers.onGave} />))}
          </Asked>
        ))}</StandReadyContext.Provider>
        {/* What he sent from here, a message of his like the others, in exactly the room its field had: nothing under this Request moves. It says at
            once that nobody replied yet where the head does not: beside a message he has not read it never does (2026-12-26). */}
        {notYet.map((s, i) => <div key={s.at} className="org-request-asked org-request-sent" {...inRoom(s, reply.room)}><SentHere s={s} {...said} room={null} yet={asks && says !== NO_REPLY && i === notYet.length - 1} /></div>)}
        <BoxLast />
        <div className="org-thread-entry-meta" data-replies={reply.key ? '' : undefined}>
          {/* Always drawn: narrow, it keeps the status's line as his press takes the status away (thread-keys-below.css). */}
          <span className="org-thread-entry-by">{last.shared ? 'one reply to this and another thread' : ''}</span>
          <span className="org-thread-box-end">
            {/* A question that waits here has his own answer under its choices, so no Reply beside it: only its room. */}
            {all.some((x) => askedIn(t, x.b, x.p)) ? reply.key && REPLY_ROOM : reply.key}
            {live && <LiveRoom ack>Acknowledge</LiveRoom>}
            {all.some(inRow) ? null : ackKey}
            {((beside && his.messages.length > 0) || snooze) && <CardBoxMenu label={h.n ? 'More for this request' : hisOwn ? 'More for this message' : 'More for this update'} onShow={beside && his.messages.length > 0 ? () => onShow(his.messages[his.messages.length - 1]!, his) : null} snooze={snooze} />}
          </span>
        </div>
        {reply.field}
      </AtPressRoot>
    </li>
  );
}

/** Exactly as tall as the field he sent it from, before it is filed and after, till he opens the rest of longer words (sent-whole.tsx). */
const inRoom = (s: SentInPlace, room: SentInPlace | null): { style?: { height: number }; 'data-in-room'?: '' } => (s === room ? { style: { height: s.height + (s.more ?? 0) }, 'data-in-room': '' } : {});

/** What he sent from this Request (sent-in-place.ts), from his press on, with its pictures as they were in the field; `m`: the message it is filed as. */
function SentHere({ s, m, room, yet, taller, ...at }: { s: SentInPlace; m?: OrgThreadMessage; yet?: boolean; room: SentInPlace | null; /** He opened the rest of it. */ taller: () => void; heads: Heads; t: OrgThread; now: number }) {
  const whole = useSentWhole(s, '.org-thread-q', taller);
  return <div ref={whole.ref} className="org-request-sent-words" data-testid="org-thread-box-reply-sent" {...whole.attrs} {...inRoom(s, room)}>
    <RequestAsked {...at} rest={whole.key} bubbles={[{ id: m?.id ?? `sent-${s.at}`, at: m?.at ?? s.at, via: 'follow-up', text: s.words }]} shown={m && at.heads.get(m.id)?.id} pictures={s.images} yet={yet} onShow={null} />
  </div>;
}

/** The place of the words that have not come. */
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
  // Its newest words in view are what "seen" means: its last part.
  useBoxSeen(last ? ref : none, b, t, state, earlier);
  return <div ref={ref} className={`org-request-asked${read ? ' is-read' : ''}`} data-testid="org-request-asked" data-part={b.ackId}>{children}</div>;
}

/** One Response as the card draws it: a box's own words (`own`), or an answer beside them. */
interface Piece { key: string; b: Box; p: Box; own: boolean; each: Each; /** No words of its own: what it was answered with is the question he is asked now, in a box of its own. */ asked?: true; /** A question he answered here, as the thread asked it. */ gave?: OrgThread }

/** The place of an answer that has not come: "No reply yet" stands there. Pure. */
const noReplyYet = ({ b, own, asked }: Piece): boolean => own && !asked && !b.text && !b.live && !b.handedTo && b.waits !== false;

type Item = { m: OrgThreadMessage } | { pieces: Piece[] };
interface Seg { key: string; b: Box; earlier: boolean; last: boolean; items: Item[] }
/** Something he asked in the Request drawn as `segs` has no answer yet. Pure. */
const waitsIn = (segs: readonly Seg[]): boolean => segs.some((g) => g.items.some((x) => 'pieces' in x && x.pieces.some(noReplyYet)));

/**
 * A Request is one conversation, his words and the answers by their time alone (2026-12-24, the user: "I ask 1, 2, 3, answer
 * 1, 2, ask 4, answer 3: they are just sorted by time"), never an answer under the words it is for. His first words name the
 * Request, so they stand first; what is still to come stands last. In runs of one box, whose part each stays. Under words nothing answered and that
 * wait for nothing there is no row, only where the answer is when it is elsewhere on the card (`placed`; 2026-12-26: 12 of his said "No reply of its own"). Pure.
 */
function inTime(run: ReadonlyArray<{ b: Box; earlier: boolean }>, parts: ReadonlyArray<readonly Piece[]>, placed: (b: Box) => string | undefined): Seg[] {
  const said = (x: Piece): boolean => !!x.p.text?.trim() || !!x.p.live;
  const says = parts.some((ps) => ps.some(said));
  // "No reply yet" is true only while nothing was said after the last thing he asked (his short word on an answer asks nothing).
  const asked = run.flatMap(({ b }) => b.messages.filter((m) => !isWord(m)).map((m) => m.at)).sort().pop() ?? '';
  const answered = parts.some((ps) => ps.some((x) => answersAt(x.p, asked)));
  const all = run.flatMap(({ b, earlier }, i) => [
    ...b.messages.map((m) => ({ at: m.at, b, earlier, m })),
    ...parts[i]!.filter((x) => said(x) || !!b.handedTo || (b.waits === false ? !says && !!placed(b) : !x.asked && !answered)).map((piece) => ({ at: piece.p.live || !piece.p.text?.trim() ? '9999' : piece.p.at, b, earlier, piece })),
  ]).map((x, i) => ({ ...x, i })).sort((x, y) => x.at.localeCompare(y.at) || x.i - y.i);
  // A question of the agent's that heads the run, with his answer to it, stands first by its own time.
  const first = standingIn(run[0]!.b).length ? all.findIndex((x) => 'm' in x) : -1;
  if (first > 0) all.unshift(...all.splice(first, 1));
  const segs: Seg[] = [];
  for (const x of all) {
    let seg = segs[segs.length - 1];
    if (seg?.b !== x.b) segs.push(seg = { key: `${x.b.key}/${segs.filter((g) => g.b === x.b).length}`, b: x.b, earlier: x.earlier, last: false, items: [] });
    const end = seg.items[seg.items.length - 1];
    if ('m' in x) seg.items.push({ m: x.m }); else if (end && 'pieces' in end) end.pieces.push(x.piece); else seg.items.push({ pieces: [x.piece] });
  }
  for (const { b } of run) { const g = segs.filter((x) => x.b === b).pop(); if (g) g.last = true; }
  return segs;
}

/** When messages were said, a day they share said once: "yesterday 1:32 PM to 1:52 PM". Pure. */
export const spanOf = (from: string, to: string): string => {
  const day = (s: string) => s.replace(/\d{1,2}:\d{2}.*$/, '');
  return from === to ? from : `${from} to ${day(from) === day(to) ? to.slice(day(to).length) : to}`;
};

/** What was answered that time, each Response with its status and its Acknowledge (EachResponse); "No reply yet" while it waits for them, and where on the card its answer stands when that is elsewhere. */
function Responses({ answer, b, at, pieces, t, now, tasks, words: draw, title, leave, read, folded, only, apart, to, onGave }: { /** His answer to a decision, under it. */ answer?: (x: Piece) => ReactNode; /** What takes his answer to a question that stands here. */ to: BoxReplyTo | null; /** He answered it here, or it did not go after all. */ onGave?: (a: AnsweredHere, on: boolean) => void; b: Box; /** Where on the card its answer stands, in words: said where that answer would stand, under what it was told on the way (request-answered-at.ts). */ at?: string | undefined; pieces: readonly Piece[]; t: OrgThread; now: number; tasks: readonly Task[]; words: (b: Box) => ReactNode; title?: string; leave: CardLeave; read: (x: Piece) => boolean; folded: (x: Piece) => boolean; only: (x: Piece) => ReactNode; apart: boolean }) {
  // An answer opens with his question in one line; under a Request that is named by it, it is said once.
  const words = (x: Box): ReactNode => draw(x.text ? { ...x, text: bodyWithoutTitle(x.text, title) || x.text } : x);
  const handed = b.handedTo && <div className="org-thread-box-handed"><HandedTo ids={b.handedTo} tasks={tasks} /></div>;
  const one = (x: Piece): ReactNode => <Fragment key={x.key}>{response(x)}{answer?.(x)}</Fragment>;
  const response = ({ key, p, own, each, gave }: Piece): ReactNode => (own && !b.text && !b.live ? (
    <Awaited key={key} title={b.handedTo ? null : b.waits !== false ? NO_REPLY : at ?? null}>{handed}</Awaited>
  ) : (
    <EachResponse key={key} t={t} each={each} leave={leave} read={read({ key, b, p, own, each })} only={only({ key, b, p, own, each })} apart={apart}
      when={<><span title={p.at ? fullTime(p.at) : undefined}>{own ? <LiveWhen t={t} live={!!b.live}>{p.at ? clock(p.at, now) : ''}</LiveWhen> : clock(p.at, now)}</span></>}>
      <div className="org-request-words">{words(p)}{own && handed}</div>
      {to && (p.asks || gave) && <AskedHere t={t} b={b} p={p} to={to} gave={gave} onGave={(q, on) => onGave?.({ t: q, p, key }, on)} />}
    </EachResponse>
  ));
  const out: ReactNode[] = [];
  for (let i = 0; i < pieces.length;) {
    let end = i;
    while (end < pieces.length && folded(pieces[end]!)) end++;
    if (end === i) { out.push(one(pieces[i]!)); i++; continue; }
    const run = pieces.slice(i, end), from = clock(run[0]!.p.at, now), to = clock(run[run.length - 1]!.p.at, now);
    out.push(<RunFold key={`read/${run[0]!.key}`} id={`request-read\n${t.id}\n${run[0]!.key}`} name={runName(run.map(({ each }) => didOf(each)))} span={spanOf(from, to)}>{run.map(one)}</RunFold>);
    i = end;
  }
  if (at && b.text && pieces.some((x) => x.own)) out.push(<div key="with" className="org-request-response"><div className="org-request-words"><EmptyState size="row" className="org-request-yet" role="presentation" title={at} /></div></div>);
  return <>{out}</>;
}

/** What was said on the way to a decision, over it: each message with its status and its Acknowledge, as in a Request (2026-12-24: news over a decision had no key, and his choice left the card asking for it). */
export function MessagesOver({ b, t, now, tasks, words, leave, his, bubble, heads, onShow }: { heads: Heads; onShow: ((m: OrgThreadMessage) => void) | null; b: Box; t: OrgThread; now: number; tasks: readonly Task[]; words: (b: Box) => ReactNode; leave: CardLeave; /** His short words on them (request-reactions.ts), each in its place by time, drawn by `bubble`. */ his: readonly OrgThreadMessage[]; bubble: (m: OrgThreadMessage) => ReactNode }) {
  const pieces = piecesOf(t, b).filter((x) => !x.own);
  const pressed = useAckStaysOf((m) => pieces.filter((x) => x.each.own && boxGreyed(m, t.id, x.each.own.id)).map((x) => x.key).join('\n')).split('\n');
  const folded = useReadAsDrawn(t.id, pieces, true, (x) => pressed.includes(x.key));
  const answer = (x: Piece): ReactNode => { const m = x.p.answered?.[0]; return m ? <AnswerGiven m={m} pick={x.p.chose?.pick} yet={false} t={t} now={now} heads={heads} onShow={onShow} /> : null; };
  const from = (m: OrgThreadMessage | undefined): number => { const i = m ? pieces.findIndex((x) => x.p.at > m.at) : -1; return i < 0 ? pieces.length : i; };
  // Those said before his first word, then each word of his with those said after it.
  const run = (k: string, xs: Piece[]): ReactNode => xs.length > 0 && <Responses key={k} b={b} pieces={xs} t={t} now={now} tasks={tasks} words={words} leave={leave} read={NOT_READ} folded={folded} answer={answer} only={NOWHERE} apart to={null} />;
  return <>{run('first', pieces.slice(0, from(his[0])))}{his.map((m, i) => <Fragment key={m.id}>{bubble(m)}{run('after', pieces.slice(from(m), i + 1 < his.length ? from(his[i + 1]) : pieces.length))}</Fragment>)}</>;
}
/** His answer to a decision, a message of his with its time, under the question and its options; an option he picked is marked there, so only the words he sent with it are said. */
function AnswerGiven({ m, pick, ...said }: { m: OrgThreadMessage; pick: string | undefined; yet: boolean; t: OrgThread; now: number; heads: Heads; onShow: ((m: OrgThreadMessage) => void) | null }) {
  const all = hisWords(m, said.t), text = besidePick(all, pick);
  return text.trim() || m.images?.length ? <div className="org-request-answered" data-testid="org-request-answered"><RequestAsked bubbles={[text === all ? m : { ...m, text }]} shown={said.heads.get(m.id)?.id} {...said} /></div> : null;
}
const NOWHERE = () => null;
const NOT_READ = () => false;

/** A Response of box `b` is still his to read, with those `greyed` by his presses read. */
export const holdsUnread = (t: OrgThread, b: Box, greyed: (ack: { id: string; at: string }) => boolean): boolean => piecesOf(t, b).some((x) => !!x.each.acks[0] && !greyed(x.each.acks[0]));

/** Every Response of box `b` that is still his to read, each by its own name: what a key that reads the box names. */
export const unreadIn = (t: OrgThread, b: Box): Each['acks'] => piecesOf(t, b).filter((x) => !x.p.live).flatMap((x) => x.each.acks);

/** What he asked last in `b` was met by a question asked for it, which waits for him now or which he has answered: its own box draws that one, and nothing here is still to come. One put to him before he asked it, filed under it since, answers nothing. */
const askedOn = (t: OrgThread, b: Box): boolean => { const m = lastAsked(b) as (OrgThreadMessage & { replies?: ThreadReply[] }) | undefined, kept = m?.replies ?? []; return kept.some((r) => !r.noAnswer && r.at >= m!.at && (asksNow(r, kept, t) || (r.kind === 'ask' && answeredByHim(r)))); };

const didOf = (x: Each): Did => ({ ...(x.untouched || x.unkept || x.passed ? { none: true as const } : {}), word: eachWord(x.status ?? 'acknowledged', x.ended, x.replied), ...(x.ended?.pick || x.ended?.lost ? { chose: true } : {}) });
/** What he did with each Response of box `b`, for the line it folds to. */
export const didIn = (t: OrgThread, b: Box): Did[] => piecesOf(t, b).filter((x) => !!x.p.text?.trim()).map((x) => didOf(x.each));

/** The Responses of box `b`, in the order they were said. */
function piecesOf(t: OrgThread, b: Box): Piece[] {
  const { before, after } = besideOwn(b), own = ownWords(b);
  const piece = (p: Box, mine: boolean): Piece => ({ key: `${b.key}/${mine ? 'own' : `${p.at}/${p.text!.length}`}`, b, p, own: mine, each: mine && !b.text && !b.live ? { acks: [] } : eachOf(t, b, p), ...(mine && !b.text && !b.live && askedOn(t, b) ? { asked: true } : {}) });
  const all = [...before.map((p) => piece(p, false)), piece(own, true), ...after.map((p) => piece(p, false))];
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
 * (2026-12-25: what he had just acknowledged folded, its Undo gone, the moment another answer came). One he did nothing on that
 * comes while he looks stands whole till the card is drawn anew: it is news to him. His Clear all folds
 * every one he is done with, here too (2026-12-25: only whole Requests went), and its Undo brings back those his presses greyed (`greyed`)
 * and, made anew by it, every line that stood (wasInLine; 2026-12-26: "Acknowledged, 3" came back open).
 */
function useReadAsDrawn(threadId: string, pieces: readonly Piece[], holds: boolean, greyed: (x: Piece) => boolean, waits: (x: Piece) => boolean = NOT_READ): (x: Piece) => boolean {
  const was = useRef(new Map<string, boolean>()), drawn = useRef(false);
  const by = (x: Piece) => x.each.own?.id ?? x.key;
  for (const x of pieces) {
    if (greyed(x)) was.current.set(by(x), false);
    else if (isThrough(x) && !waits(x) && justCleared(threadId)) was.current.set(by(x), true);
    else if (!was.current.has(by(x))) was.current.set(by(x), wasInLine(threadId, by(x)) ?? (holds && isThrough(x) && !x.gave && !(drawn.current && didOf(x.each).none) && !waits(x)));
  }
  drawn.current = true;
  useLayoutEffect(() => keepsRead(threadId, was.current));
  return (x) => !!was.current.get(by(x)) && isThrough(x);
}
